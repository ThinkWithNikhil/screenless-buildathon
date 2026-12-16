import type { RealtimeTranscriptionSessionCreateRequest } from "openai/resources/realtime/realtime";
import { authenticated, problem } from "@/server/api";
import { readBody } from "@/server/input";
import { audioModels } from "@/server/intelligence";
import { reserveUsage } from "@/server/usage";

const failure = (status: number) => problem(status === 429 ? 429 : 502, "Couldn’t connect to voice.");

export const POST = authenticated("voice", async (request, userId) => {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return problem(503, "Voice unavailable");
  const owner = request.headers.get("x-screenless-owner");
  if (!owner) return problem(403, "Sign in again to use the microphone.");
  const language = request.headers.get("x-screenless-language");
  if (language !== null && !/^[a-z]{2}$/.test(language)) return problem(400, "Invalid voice language");
  const offer = await readBody(request, "application/sdp", 32 * 1024);
  if (typeof offer === "number") return problem(offer, "Invalid voice offer");
  if (!/^v=0\r?\n/.test(offer) || offer.match(/^m=audio /gm)?.length !== 1 ||
      offer.match(/^m=application /gm)?.length !== 1 || /^m=(?!audio |application )/m.test(offer)) {
    return problem(400, "Expected audio and data channels");
  }

  // WebRTC media flows directly to OpenAI. Reserve the whole app session,
  // not a client-reported duration. Secret expiry limits handshake time only.
  const usage = await reserveUsage("realtime", 300, userId);
  if (!usage) return problem(429, "Voice allowance reached.");
  const timeout = AbortSignal.timeout(18000);
  const options = {
    method: "POST", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([request.signal, timeout]),
  } satisfies RequestInit;
  let status = 502;
  try {
    // The unified Calls API accepts a realtime (answering) session. Bind a
    // transcription-only credential first and redeem it here exactly once.
    // No browser-controlled model, instructions, tools or reusable secret.
    const session: RealtimeTranscriptionSessionCreateRequest = {
      type: "transcription",
      audio: { input: {
        transcription: {
          model: audioModels.realtime, keywords: ["Screenless"],
          ...(language && { languages: [language] }),
        },
        turn_detection: null, // gpt-live-transcribe requires local turn detection
      } },
    };
    const secret = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
      ...options,
      headers: {
        authorization: "Bearer " + key, "content-type": "application/json",
        "OpenAI-Safety-Identifier": owner,
      },
      body: JSON.stringify({ session, expires_after: { anchor: "created_at", seconds: 30 } }),
    });
    if (!secret.ok) {
      status = secret.status;
      return failure(status);
    }
    const result = await secret.json();
    if (typeof result?.value !== "string" || !result.value.trim() ||
        !Number.isSafeInteger(result.expires_at) || result.expires_at <= Date.now() / 1000 ||
        result.session?.type !== "transcription" ||
        result.session.audio?.input?.transcription?.model !== audioModels.realtime) return failure(502);

    const call = await fetch("https://api.openai.com/v1/realtime/calls", {
      ...options,
      headers: { authorization: "Bearer " + result.value, "content-type": "application/sdp" },
      body: offer,
    });
    if (!call.ok) {
      status = call.status;
      return failure(status);
    }
    // workerd treats application/sdp as binary.
    const answer = new TextDecoder().decode(await call.arrayBuffer());
    if (!/^v=0\r?\n/.test(answer)) return failure(502);
    status = call.status;
    return new Response(answer, { headers: { "content-type": "application/sdp" } });
  } catch {
    if (timeout.aborted) status = 504;
    return problem(status, "Couldn’t connect to voice.");
  } finally {
    await usage.finish({ status });
  }
});
