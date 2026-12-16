import { authenticated, problem } from "@/server/api";
import { audioModels } from "@/server/intelligence";
import { reserveUsage } from "@/server/usage";

const maxBytes = 2 * 1024 * 1024;
const media = /^audio\/(webm|ogg|mp4)(?:\s*;\s*codecs\s*=\s*(?:"[a-z0-9._-]+"|[a-z0-9._-]+))?$/i;

function matchesContainer(bytes: Uint8Array, format: string) {
  if (bytes.length < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === "mp4") return view.getUint32(4) === 0x66747970; // ftyp
  if (format === "ogg") return view.getUint32(0) === 0x4f676753; // OggS
  return view.getUint32(0) === 0x1a45dfa3; // WebM EBML header
}

// Limit the actual stream even for requests without a Content-Length.
async function recording(request: Request, format: string) {
  const declared = Number(request.headers.get("content-length"));
  if (declared > maxBytes) return problem(413, "Recording too large");
  const reader = request.body?.getReader();
  if (!reader) return problem(422, "No speech detected");
  // Allocate once for normal requests. Grow for chunked or misreported bodies
  // without retaining an unbounded list of individual packets.
  let buffer = new Uint8Array(declared > 0 ? declared : 32 * 1024);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > maxBytes) {
      await reader.cancel();
      return problem(413, "Recording too large");
    }
    if (size + value.byteLength > buffer.length) {
      const next = new Uint8Array(Math.min(maxBytes, Math.max(size + value.byteLength, 2 * buffer.length)));
      next.set(buffer);
      buffer = next;
    }
    buffer.set(value, size);
    size += value.byteLength;
  }
  if (!size) return problem(422, "No speech detected");
  const bytes = buffer.subarray(0, size);
  if (!matchesContainer(bytes, format)) return problem(415, "Unsupported recording");
  return new Blob([bytes], { type: "audio/" + format });
}

export const POST = authenticated("transcribe", async (request, userId) => {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return problem(503, "Transcription unavailable");
  const format = media.exec(request.headers.get("content-type") ?? "")?.[1].toLowerCase();
  if (!format) return problem(415, "Unsupported recording");
  const lang = request.headers.get("x-screenless-language");
  if (lang !== null && !/^[a-z]{2}$/.test(lang)) return problem(400, "Invalid voice language");
  const file = await recording(request, format);
  if (file instanceof Response) return file;

  const usage = await reserveUsage("transcribe", 60, userId);
  if (!usage) return problem(429, "Voice allowance reached.");
  let status = 502, durationSeconds: number | undefined;
  const form = new FormData();
  form.set("file", file, "voice." + format);
  form.set("model", audioModels.transcribe);
  form.set("keywords[]", "Screenless");
  if (lang) form.set("languages[]", lang);
  const timeout = AbortSignal.timeout(12000);
  try {
    const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { authorization: "Bearer " + key }, body: form,
      signal: AbortSignal.any([request.signal, timeout]), redirect: "error", cache: "no-store",
    });
    if (!response.ok) {
      status = response.status;
      return problem(status === 429 ? 429 : 502, "Transcription unavailable");
    }
    const result = await response.json();
    if (result?.usage?.type === "duration" && Number.isFinite(result.usage.seconds) && result.usage.seconds > 0) {
      durationSeconds = result.usage.seconds;
    }
    if (typeof result?.text !== "string" || result.text.length > 4096) return problem(502, "Invalid transcription");
    const text = result.text.trim();
    status = text ? 200 : 422;
    return text ? Response.json({ text }) : problem(422, "No speech detected");
  } catch {
    if (timeout.aborted) status = 504;
    return problem(status, timeout.aborted ? "Transcription timed out" : "Transcription unavailable");
  } finally {
    await usage.finish({ status, durationSeconds });
  }
});
