import { useCallback, useEffect, useState } from "react";

type PartialTone = [fromHz: number, toHz: number, peak: number, lengthMs: number, delayMs?: number, attackMs?: number];

// A short, slightly inharmonic contact over a softer resonating body.
// Paired gestures use the same material with different weights.
function tap(hz: number, length: number, level = .029): PartialTone[] {
  return [
    [hz * 1.19, hz, level, length],
    [hz * 3.14, hz * 2.86, level * .23, 13, 0, .8],
  ];
}

const palette = {
  on: tap(659, 51), off: tap(494, 42),
  open: tap(440, 80), close: tap(330, 62),
  start: tap(587, 66), stop: tap(392, 48),
  // Keep the microphone gesture quiet and dry. Longer tones come after release.
  hold: tap(494, 32, .022), cancel: tap(247, 49),
  send: [[462, 494, .024, 77], [645, 659, .013, 89, 22, 4]],
  // The fifth and the octave arrive as the particles settle.
  ready: [[654, 659, .023, 164, 0, 5], [985, 988, .011, 132, 24, 8], [1319, 1319, .006, 161, 48, 9]],
  error: [[392, 370, .024, 76], [304, 294, .022, 104, 62]],
} satisfies Record<string, PartialTone[]>;
type Cue = keyof typeof palette;

function sound(audio: AudioContext, action: Cue) {
  const now = audio.currentTime;
  const output = audio.createGain();
  output.connect(audio.destination);
  // Small variations on physical taps, stable intervals for voice responses.
  const pitch = action === "ready" || action === "send" || action === "error" ? 1 : .988 + Math.random() * .024;
  for (const [from, to, level, length, delay = 0, attack = 2] of palette[action]) {
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    const start = now + delay / 1000;
    const end = start + length / 1000;
    tone.frequency.setValueAtTime(from * pitch, start);
    tone.frequency.exponentialRampToValueAtTime(to * pitch, start + Math.min(.023, length / 3000));
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(level, start + attack / 1000);
    envelope.gain.exponentialRampToValueAtTime(.0001, end - .002);
    envelope.gain.linearRampToValueAtTime(0, end);
    tone.connect(envelope).connect(output);
    tone.start(start);
    tone.stop(end);
  }
  return output;
}

export function createFeedback() {
  let context: AudioContext | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let last: { action: Cue; time: number; output: GainNode } | undefined;
  let serial = 0;

  function release() {
    clearTimeout(idle);
    const audio = context;
    context = undefined;
    last = undefined;
    if (audio && audio.state !== "closed") void audio.close().catch(() => {});
  }

  function attach() {
    const visibility = () => { if (document.hidden) release(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", release);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", release);
      release();
    };
  }

  function play(action: Cue, enabled: boolean, preview = false) {
    if ((!enabled && !(preview && action === "on")) || typeof AudioContext === "undefined" || document.hidden) return;
    const time = performance.now();
    if (last?.action === action && time - last.time < 80) return;
    const id = ++serial;
    try {
      const audio = context ??= new AudioContext({ latencyHint: "interactive" });
      clearTimeout(idle);
      idle = setTimeout(release, 4000);
      const start = () => {
        // A suspended context may only resume on the next gesture. Never replay stale input.
        if (context !== audio || id !== serial || audio.state !== "running" || document.hidden ||
            performance.now() - time > (action === "hold" ? 45 : 100)) return;
        if (last && time - last.time < 230) {
          last.output.gain.setTargetAtTime(0, audio.currentTime, .002);
        }
        last = { action, time, output: sound(audio, action) };
        // Keep the gesture-activated context through dictation and the subsequent reply.
        if (action === "hold" || action === "send") {
          clearTimeout(idle);
          idle = setTimeout(release, 70000);
        }
      };
      if (audio.state === "running") start();
      else void audio.resume().then(start).catch(() => {
        if (context === audio && id === serial) release();
      });
    } catch {
      // Sound is optional. A blocked device must never prevent an action.
      release();
    }
  }

  return { play, attach };
}

export function useFeedback(enabled: boolean) {
  const [feedback] = useState(createFeedback);
  useEffect(() => feedback.attach(), [feedback]);
  return useCallback((action: Cue, preview = false) => feedback.play(action, enabled, preview), [enabled, feedback]);
}
