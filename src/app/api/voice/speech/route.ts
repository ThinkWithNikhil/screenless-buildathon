import { getCloudflareContext } from "@opennextjs/cloudflare";
import { authenticated, problem } from "@/server/api";
import { audioModels } from "@/server/intelligence";
import { readBody } from "@/server/input";
import { audioStream, serveSpeech } from "@/server/speech";
import { reserveUsage } from "@/server/usage";
import { deliverySchema, type Delivery } from "@/voice/delivery";
import { z } from "zod";

declare global {
  interface CloudflareEnv { SPEECH_CHANNEL?: WebSocket }
}

const segment = z.strictObject({ text: z.string().max(420), delivery: deliverySchema });

function readLine(socket?: WebSocket) {
  return authenticated("speech", async (request, userId) => {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return problem(503, "Speech is unavailable");
    const styled = request.headers.get("content-type")?.split(";")[0].trim() === "application/json";
    const input = await readBody(request, styled ? "application/json" : "text/plain", styled ? 4096 : 1680);
    if (typeof input === "number") return problem(input, "Invalid speech request");
    let text = input.trim(), delivery: Delivery | undefined;
    if (styled) {
      try {
        const payload = segment.parse(JSON.parse(input));
        text = payload.text.trim();
        delivery = payload.delivery;
      } catch { return problem(400, "Invalid speech request"); }
    }
    if (!text || text.length > 420 || /\broot\s*=\s*\w+\s*\(/.test(text)) return problem(400, "Invalid speech request");
    request.signal.throwIfAborted();
    const usage = await reserveUsage("speech", text.length, userId);
    if (!usage) return problem(429, "Voice limit reached");
    try {
      const owner = request.headers.get("x-screenless-owner") ?? undefined;
      const stream = await audioStream(text, audioModels.speech, key, request.signal, usage, socket, delivery, owner);
      return new Response(stream, { headers: { "Content-Type": "audio/pcm; rate=24000", "X-Accel-Buffering": "no" } });
    } catch {
      await usage.finish({ status: 502 });
      return problem(502, "Couldn’t play this answer.");
    }
  });
}

export async function POST(request: Request) {
  const client = "WebSocketPair" in globalThis && getCloudflareContext().env.SPEECH_CHANNEL;
  if (!client) return readLine()(request);
  return authenticated("speech-channel", async () => {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return problem(503, "Speech is unavailable");
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    serveSpeech(client, audioModels.speech, key, (body, signal, socket) => {
      headers.set("content-type", body.startsWith("{") ? "application/json" : "text/plain");
      return readLine(socket)(new Request(request.url, { method: "POST", headers, body, signal }));
    }, headers.get("x-screenless-owner") ?? undefined);
    return new Response(null, { status: 204 });
  })(request);
}
