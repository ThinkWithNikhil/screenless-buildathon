import type { speechChannel } from "./speech-channel";
import type { Delivery } from "./delivery";

// Realtime audio has a separate token ceiling per response. Break long
// explanations at sentence or word boundaries without splitting a grapheme.
// Estimate more reading time for compact scripts and deliberate speech.
export function speechSegments(text: string, pace?: Delivery["pace"]) {
  if (!text.trim() || text.length > 2400) throw new Error("Invalid reading length");
  const limit = pace === "slow" ? 225 : 310;
  const glyphs = typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), g => g.segment)
    : Array.from(text);
  const parts: string[] = [];
  let start = 0;
  while (start < glyphs.length) {
    let end = start, units = 0, chars = 0, word = start, sentence = start;
    for (; end < glyphs.length; end++) {
      const glyph = glyphs[end];
      chars += glyph.length;
      // Both speech and the output transcript count against the cap. A
      // 385-unit Telugu segment hit it during a live check. Count combining
      // marks and reserve more room for non-Latin transcript tokens.
      if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(glyph)) units += 4;
      else units += glyph.length * (/\p{Letter}/u.test(glyph) && !/\p{Script=Latin}/u.test(glyph) ? 1.5 : 1);
      if (chars > 420 || units > limit) break;
      if (/\s/u.test(glyph)) word = end + 1;
      if (units >= limit * .4 && (/[!?…。！？।]/u.test(glyph) ||
          (glyph === "." && /\s/u.test(glyphs[end + 1] ?? "")))) sentence = end + 1;
    }
    if (end === start) throw new Error("Unbreakable reading");
    if (end < glyphs.length) {
      if (sentence > start) end = sentence;
      else if (word > start + (end - start) * .5) end = word;
    }
    const piece = glyphs.slice(start, end).join("").trim();
    if (piece) parts.push(piece);
    start = end;
  }
  return parts;
}

// Wait until the current part is nearly used up. Barge-in discards any
// scheduled audio and stops later parts before they can reach the provider.
function waitForQueue(audio: AudioContext, next: number, signal: AbortSignal) {
  const wait = next - audio.currentTime - 1.6;
  if (wait <= 0) return;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, wait * 1000);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

// The first microphone gesture unlocks Web Audio even on mobile Safari.
// PCM packets are scheduled on the audio clock, including split samples.
export function speechPlayer(owner: string, channel?: () => ReturnType<typeof speechChannel> | undefined,
  open?: () => ReturnType<typeof speechChannel>) {
  let context: AudioContext | undefined;
  let current: AbortController | undefined;
  let prepared: ReturnType<typeof speechChannel> | undefined;
  const playing = new Set<AudioBufferSourceNode>();
  function prepare() {
    // Called after consent to a spoken answer. No text, audio or billing
    // request is sent while the workspace is still deciding what to say.
    if (!current && !prepared && !channel?.()) prepared = open?.();
  }
  function warm() {
    try {
      if (!context || context.state === "closed") context = new AudioContext();
      if (context.state !== "running") return context.resume().catch(() => {});
    } catch { /* Report output failures only when voice was requested. */ }
  }
  function stop() {
    prepared?.stop();
    prepared = undefined;
    current?.abort();
    current = undefined;
    for (const source of playing) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    playing.clear();
  }
  async function play(text: string, started: () => void, delivery?: Delivery) {
    const oneShot = prepared;
    prepared = undefined;
    stop();
    const controller = current = new AbortController();
    try {
      const parts = speechSegments(text, delivery?.pace);
      const waking = warm();
      const audio = context;
      if (!audio) throw new Error("Audio blocked");
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(parts.length === 1 ? 65000 : 300000)]);
      // A mobile audio route change can suspend a previously unlocked context.
      // A locked browser may also leave resume() pending until the next tap.
      if (waking) {
        const wake = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
        await Promise.race([waking, new Promise<void>(resolve => {
          wake.addEventListener("abort", () => resolve(), { once: true });
        })]);
        signal.throwIfAborted();
      }
      if (audio.state !== "running") throw new Error("Audio blocked");
      let next = 0, announced = false;
      let drained: (() => void) | undefined;
      for (const part of parts) {
        const wait = waitForQueue(audio, next, signal);
        if (wait) await wait;
        signal.throwIfAborted();
        if (audio.state !== "running") throw new Error("Audio blocked");
        // A quoted JSON object must stay inert even over the legacy plain
        // text channel. Always wrap it as text inside an explicit envelope.
        const styled = (delivery && Object.keys(delivery).length) || part.startsWith("{");
        const body = styled ? JSON.stringify({ text: part, delivery: delivery ?? {} }) : part;
        const stream = oneShot ?? channel?.();
        const warmed = stream && await stream.speak(body, signal, delivery?.voice);
        signal.throwIfAborted();
        const response = warmed ?? await fetch("/api/voice/speech", {
          method: "POST", cache: "no-store", redirect: "error", signal, body,
          headers: { "content-type": styled ? "application/json" : "text/plain", "X-Screenless-Owner": owner },
        });
        if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("audio/pcm"))
          throw new Error(response.status === 429 ? "limit" : "Audio unavailable");
        const reader = response.body.getReader();
        let odd: number | undefined;
        const before = next;
        while (true) {
          const { value, done } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          if (!value.length) continue;
          let bytes = value;
          if (odd !== undefined) {
            bytes = new Uint8Array(1 + value.length);
            bytes[0] = odd;
            bytes.set(value, 1);
          }
          odd = bytes.length % 2 ? bytes[bytes.length - 1] : undefined;
          const count = Math.floor(bytes.length / 2);
          if (!count) continue;
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const buffer = audio.createBuffer(1, count, 24000);
          const samples = buffer.getChannelData(0);
          for (let i = 0; i < count; ++i) samples[i] = view.getInt16(i * 2, true) / 32768;
          const node = audio.createBufferSource();
          node.buffer = buffer;
          node.connect(audio.destination);
          node.onended = () => {
            playing.delete(node);
            node.disconnect();
            if (!playing.size) drained?.();
          };
          playing.add(node);
          next = Math.max(next, audio.currentTime + .025);
          node.start(next);
          if (!announced) {
            announced = true;
            started();
          }
          next += buffer.duration;
        }
        if (before === next || odd !== undefined) throw new Error("Incomplete audio");
      }
      if (playing.size) await new Promise<void>((resolve, reject) => {
        drained = resolve;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    } finally {
      oneShot?.stop();
      if (current === controller) stop();
    }
  }
  return { warm, prepare, play, stop, dispose() {
    stop();
    if (context && context.state !== "closed") void context.close().catch(() => {});
    context = undefined;
  } };
}
