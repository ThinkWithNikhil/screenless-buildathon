// One paid, bounded comparison. No microphone, user data, storage or tools.
// node --env-file=.env tests/realtime-eval.mjs --live [--mixed]
import { setTimeout as delay } from "node:timers/promises";
import { audioStream } from "../src/server/speech.ts";
import { audioModels, profiles } from "../src/server/intelligence.ts";

const key = process.env.OPENAI_API_KEY;
const gateway = process.env.THESYS_API_KEY;
const now = () => Math.round(performance.now());
const live = "gpt-live-1.1";
const mixed = process.argv.includes("--mixed");
const fixture = mixed ? "Two plus two, కాదు, two plus three ఎంత?" : "What is two plus two?";
const expected = mixed ? /five|5|ఐదు|అయిదు/iu : /four|4/i;
const metrics = { mixed };
const run = AbortSignal.timeout(115000);

function socket(path, receive) {
  const wire = new WebSocket("wss://api.openai.com/v1/" + path, { headers: {
    Authorization: "Bearer " + key, "OpenAI-Safety-Identifier": "screenless-synthetic-audio-eval",
  } });
  wire.onmessage = ({ data }) => receive(JSON.parse(data));
  run.addEventListener("abort", () => wire.close(), { once: true });
  return wire;
}
function send(wire, data) { wire.send(JSON.stringify(data)); }

async function render(text, warm, label) {
  const parts = [];
  const started = now();
  const stream = await audioStream(text, audioModels.speech, key, run, {
    async finish({ inputTokens, outputTokens, audioOutputTokens, durationSeconds, status }) {
      metrics[label] = { status, inputTokens, outputTokens, audioOutputTokens, durationSeconds,
        usd: status === 200 ? (.6*inputTokens + 2.4*(outputTokens-audioOutputTokens) + 20*audioOutputTokens)/1e6 : undefined };
    },
  }, warm, { language: "en", ...(mixed && { mixing: "te" }), voice: "cedar", tone: "casual" });
  for await (const part of stream) {
    if (!parts.length) metrics[label + "FirstMs"] = now() - started;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

// Stream the same bytes at wall-clock speed through each transport.
async function input(wire, sample, native) {
  const type = native ? "session.input_audio.append" : "input_audio_buffer.append";
  for (let i = 0; i < sample.length; i += 1920) {
    const chunk = sample.subarray(i, i + 1920);
    send(wire, { type, audio: chunk.toString("base64") });
    await delay(chunk.length / 48, undefined, { signal: run });
  }
}

async function nativeProbe(sample) {
  const started = now();
  let finishedInput, closing = false, transcript = "";
  const done = Promise.withResolvers();
  const wire = socket("live/sessions", event => {
    if (event.type === "error") return done.reject(Error("Native provider rejected session"));
    if (event.type === "session.started") {
      metrics.nativeReadyMs = now() - started;
      void input(wire, sample, true).then(async () => {
        finishedInput = now();
        for (let i = 0; i < 225 && !closing; i++) {
          send(wire, { type: "session.input_audio.append", audio: Buffer.alloc(1920).toString("base64") });
          await delay(40, undefined, { signal: run });
        }
        if (!closing) close();
      }).catch(done.reject);
    }
    if (event.type === "session.delegation.created") metrics.nativeDelegated = true;
    if (event.type === "session.output_transcript.delta") {
      transcript += event.delta;
      if (mixed && metrics.nativeFirstMs !== undefined && expected.test(transcript) && !closing) close();
    }
    if (event.type === "session.output_audio.delta" && finishedInput && !closing && metrics.nativeFirstMs === undefined) {
      const data = Buffer.from(event.delta, "base64");
      for (let i = 0; i + 1 < data.length; i += 2) if (Math.abs(data.readInt16LE(i)) > 192) {
        metrics.nativeFirstMs = now() - finishedInput;
        if (!mixed || expected.test(transcript)) close();
        break;
      }
    }
    if (event.type === "session.closed") {
      if (mixed) metrics.nativeCorrected = expected.test(transcript);
      metrics.nativeSeconds = event.usage?.seconds;
      metrics.nativeUsdAtActiveRate = metrics.nativeSeconds * .05 / 60;
      done.resolve();
    }
  });
  function close() { closing = true; send(wire, { type: "session.close" }); }
  wire.onclose = wire.onerror = () => done.reject(Error("Native disconnected"));
  wire.onopen = () => send(wire, { type: "session.start", session: {
    model: live, instructions: "Wait for a question. Answer simple arithmetic in one short sentence. Never call a tool.",
    audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } }, delegation: { type: "client" },
  } });
  const cap = setTimeout(() => done.reject(Error("Native deadline")), 42000);
  try { await done.promise; } finally { closing = true; clearTimeout(cap); wire.close(); }
}

async function chainedProbe(sample) {
  const started = now();
  const ready = Promise.withResolvers(), final = Promise.withResolvers();
  const warm = socket("realtime?model=" + audioModels.speech, e => {
    if (e.type === "session.created") ready.resolve();
    if (e.type === "error") ready.reject(Error("Narration unavailable"));
  });
  warm.onerror = warm.onclose = () => ready.reject(Error("Narration disconnected"));
  let finishedInput;
  const mic = socket("realtime?intent=transcription", event => {
    if (event.type === "session.created" || event.type === "transcription_session.created")
      send(mic, { type: "session.update", session: { type: "transcription", audio: { input: {
        format: { type: "audio/pcm", rate: 24000 }, transcription: { model: audioModels.realtime }, turn_detection: null,
      } } } });
    if (event.type === "session.updated" || event.type === "transcription_session.updated") {
      metrics.transcribeReadyMs = now() - started;
      void input(mic, sample, false).then(async () => {
        finishedInput = now();
        await delay(560, undefined, { signal: run });
        send(mic, { type: "input_audio_buffer.commit" });
      }).catch(final.reject);
    }
    if (event.type === "conversation.item.input_audio_transcription.completed") final.resolve(event.transcript);
    if (event.type === "error") final.reject(Error("Transcription unavailable"));
  });
  mic.onclose = mic.onerror = () => final.reject(Error("Transcription disconnected"));
  const cap = setTimeout(() => final.reject(Error("Transcription deadline")), 38000);
  ready.promise.catch(() => {});
  try {
    const text = await final.promise;
    mic.close();
    metrics.transcriptMs = now() - finishedInput;
    metrics.transcribed = (mixed ? /three|3|మూడు/iu : /two|2/i).test(text);
    metrics.transcriptionEstimateUsd = sample.length / 48000 * .017 / 60;
    const { model, effort, input: priceIn, output } = profiles.quick;
    const prompt = now();
    const res = await fetch("https://api.thesys.dev/v1/chat/completions", {
      method: "POST", headers: { authorization: "Bearer " + gateway, "content-type": "application/json" },
      redirect: "error", signal: AbortSignal.any([run, AbortSignal.timeout(30000)]),
      body: JSON.stringify({ model, reasoning_effort: effort, max_completion_tokens: 240, stream: false,
        messages: [{ role: "system", content: "Answer simple arithmetic in one short English sentence, no markup." },
          { role: "user", content: text }] }),
    });
    if (!res.ok) throw Error("Gateway unavailable");
    const { choices, usage } = await res.json();
    metrics.agentMs = now() - prompt;
    metrics.agentUsd = (usage.prompt_tokens*priceIn + usage.completion_tokens*output)/1e6;
    const answer = choices[0]?.message?.content;
    if (typeof answer !== "string" || answer.length > 120 || !expected.test(answer)) throw Error("Unexpected answer");
    if (mixed) metrics.chainedCorrected = true;
    await ready.promise;
    const rendering = now();
    await render(answer, warm, "render");
    metrics.chainedFirstMs = rendering - finishedInput + metrics.renderFirstMs;
  } finally { clearTimeout(cap); mic.close(); warm.close(); }
}

if (process.argv.includes("--live")) {
  if (!key || !gateway) throw Error("Both providers are required.");
  try {
    const sample = await render(fixture, undefined, "fixture");
    if (!sample.length || sample.length > 48000 * 9) throw Error("Invalid synthetic input");
    // Repeatable low-level noise on the identical mixed-language test clip.
    if (mixed) {
      let seed = 31;
      for (let i = 0; i < sample.length; i += 2) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        sample.writeInt16LE(Math.min(32767, Math.max(-32768, sample.readInt16LE(i) + (seed >>> 23) - 256)), i);
      }
    }
    const results = await Promise.allSettled([nativeProbe(sample), chainedProbe(sample)]);
    metrics.status = results.map(r => r.status);
    if (metrics.nativeFirstMs === undefined || !metrics.chainedFirstMs || (mixed && !metrics.nativeCorrected)) process.exitCode = 1;
  } catch { metrics.failed = true; process.exitCode = 1; }
  console.log(JSON.stringify(metrics));
}
