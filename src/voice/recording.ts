// The recorder and all its resources belong to exactly one user gesture.
// No device access at mount, no continuous session and no retry of audio.
const types = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm", "audio/ogg",
  "audio/mp4;codecs=mp4a.40.2", "video/mp4", "video/webm"];
const maxBytes = 2 * 1024 * 1024;
const noSpeech = "I couldn’t hear you. Hold a little longer.";
const unavailable = "Microphone unavailable. Check your input device.";
const interrupted = "Microphone interrupted. Hold again to retry.";
const failed = "Transcription unavailable. Hold to try again.";

type Events = {
  listening(): void;
  level(value: number): void;
  finish(text: string, error: string | null): void;
};

function micError(error: unknown) {
  switch ((error as DOMException)?.name) {
    case "NotAllowedError": case "SecurityError": return "Allow microphone access in browser and system settings.";
    case "NotReadableError": case "AbortError": return "Microphone busy. Close other audio apps and try again.";
    case "NotSupportedError": return "This browser can’t record a supported audio format.";
    default: return unavailable;
  }
}

function responseError(status: number) {
  switch (status) {
    case 401: case 403: return "Sign in again to use the microphone.";
    case 413: return "Recording too long. Try a shorter request.";
    case 415: return "This browser’s audio format isn’t supported.";
    case 422: return noSpeech;
    case 429: return "Voice limit reached. Try again in a minute.";
    case 504: return "Transcription timed out. Hold to try again.";
    default: return failed;
  }
}

// Safari can suspend Web Audio on a permission prompt. Metering is optional
// and never routes the mic to the speakers or asks for a second stream.
function meter(stream: MediaStream, notify: Events["level"]) {
  let context: AudioContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let samples = 0, peak = 0;
  try {
    const audio = context = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    const data = new Float32Array(analyser.fftSize);
    let previous = 0;
    timer = setInterval(() => {
      if (audio.state !== "running") return;
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const value of data) sum += value * value;
      const level = Math.min(1, Math.sqrt(sum / data.length) * 12);
      peak = Math.max(peak, level);
      samples++;
      if (Math.abs(level - previous) > .045) notify(previous = level);
    }, 80);
  } catch { /* Recording still works without Web Audio. */ }
  return () => {
    clearInterval(timer);
    if (context && context.state !== "closed") void context.close().catch(() => {});
    return samples >= 4 && peak < .002;
  };
}

function formats() {
  const Recorder = window.MediaRecorder;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof Recorder !== "function") return [];
  // Older implementations choose the format themselves.
  if (!Recorder.isTypeSupported) return [""];
  let probed = false;
  const supported = types.filter(type => {
    try {
      const available = Recorder.isTypeSupported(type);
      probed = true;
      return available;
    } catch { return false; }
  });
  if (!probed) return [""];
  return supported.length ? [...supported, ""] : [];
}

function stopRecorder(recorder: MediaRecorder) {
  recorder.ondataavailable = recorder.onstop = recorder.onerror = recorder.onpause = null;
  try { if (recorder.state !== "inactive") recorder.stop(); } catch { /* Already closed. */ }
}

// Some engines label an audio-only recording with the container's video
// MIME type. No camera is requested. Only microphone streams are admitted.
function audioType(mime: string) {
  const type = mime.split(";")[0].trim().toLowerCase();
  if (type === "video/mp4" || type === "audio/mp4") return "audio/mp4";
  if (type === "video/webm" || type === "audio/webm") return "audio/webm";
  if (type === "application/ogg" || type === "audio/ogg") return "audio/ogg";
}

export function recorderFor(owner: string) {
  return {
    supported: () => !!owner && formats().length > 0,
    start(lang: string | undefined, events: Events) {
      const abort = new AbortController();
      const chunks: Blob[] = [];
      let stream: MediaStream | undefined;
      let recorder: MediaRecorder | undefined;
      let closeMeter: (() => boolean) | undefined;
      let released = false, submitted = false, size = 0, started = 0;
      let timeout = setTimeout(() => fail("Microphone startup timed out. Check site permissions."), 20000);

      function closeMic() {
        const silent = closeMeter?.();
        closeMeter = undefined;
        stream?.getTracks().forEach(track => {
          track.onended = track.onmute = track.onunmute = null;
          track.stop();
        });
        stream = undefined;
        return silent;
      }
      function cancel() {
        if (abort.signal.aborted) return;
        abort.abort();
        clearTimeout(timeout);
        chunks.length = 0;
        if (recorder) stopRecorder(recorder);
        closeMic();
      }
      function finish(text: string, error: string | null) {
        if (abort.signal.aborted) return;
        cancel();
        events.finish(text, error);
      }
      function fail(message: string) { finish("", message); }

      async function transcribe() {
        if (abort.signal.aborted || submitted) return;
        if (!released || document.hidden) return fail(unavailable);
        if (!size) return fail(noSpeech);
        const type = audioType(chunks[0]?.type || recorder?.mimeType || "");
        if (!type) return fail(responseError(415));
        submitted = true;
        const audio = new Blob(chunks, { type });
        chunks.length = 0;
        const language = lang?.split("-")[0].toLowerCase();
        try {
          const response = await fetch("/api/voice/transcribe", {
            method: "POST", body: audio, cache: "no-store", redirect: "error", signal: abort.signal,
            headers: { "Content-Type": type, "X-Screenless-Owner": owner,
              ...(language && /^[a-z]{2}$/.test(language) && { "X-Screenless-Language": language }) },
          });
          if (!response.ok) return fail(responseError(response.status));
          const { text } = await response.json();
          if (typeof text !== "string" || !text.trim() || text.length > 4096) return fail(noSpeech);
          if (document.hidden) return finish("", null);
          finish(text.trim(), null);
        } catch { fail("Transcription failed. Check your connection and retry."); }
      }

      function begin(media: MediaStream, candidates: string[]) {
        if (abort.signal.aborted || recorder) return;
        const [track] = media.getAudioTracks();
        if (!track || track.readyState === "ended" || track.enabled === false || document.hidden) return fail(unavailable);
        // An input route can take a moment to settle on mobile. Wait to
        // announce Listening until it carries audio. Losing it during a
        // command discards the partial recording instead of submitting it.
        if (track.muted) {
          track.onunmute = () => begin(media, candidates);
          return;
        }
        track.onunmute = null;
        track.onmute = () => fail(interrupted);
        // A positive type probe does not guarantee the encoder will start.
        // Negotiate on the same stream, only for synchronous format errors.
        for (const mimeType of candidates) {
          try {
            recorder = mimeType ? new window.MediaRecorder(media, { mimeType, audioBitsPerSecond: 64000 })
              : new window.MediaRecorder(media);
            recorder.ondataavailable = ({ data }) => {
              if (abort.signal.aborted || !data.size) return;
              size += data.size;
              if (size > maxBytes) return fail(responseError(413));
              chunks.push(data);
            };
            recorder.onerror = () => fail(unavailable);
            recorder.onpause = () => fail(interrupted);
            recorder.onstop = () => { void transcribe(); };
            recorder.start();
          } catch (error) {
            if (recorder) stopRecorder(recorder);
            recorder = undefined;
            const name = (error as DOMException)?.name;
            if (name !== "NotSupportedError" && name !== "TypeError") return fail(micError(error));
            continue;
          }
          if (abort.signal.aborted) return;
          started = performance.now();
          clearTimeout(timeout);
          timeout = setTimeout(() => fail("One minute reached. Try a shorter request."), 60000);
          closeMeter = meter(media, events.level);
          events.listening();
          return;
        }
        fail(responseError(415));
      }
      async function open() {
        try {
          const candidates = formats();
          if (!candidates.length) return fail(unavailable);
          const media = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (abort.signal.aborted) {
            media.getTracks().forEach(track => track.stop());
            return;
          }
          stream = media;
          const [track] = media.getAudioTracks();
          if (!track || media.getTracks().length !== 1) return fail(unavailable);
          track.onended = () => fail(unavailable);
          begin(media, candidates);
        } catch (error) { fail(micError(error)); }
      }

      // Open from the activation event, even if the permission prompt takes
      // longer than the hold. The caller can cancel while the promise waits.
      void open();
      return {
        cancel,
        stop() {
          if (released || abort.signal.aborted) return;
          if (!recorder || recorder.state !== "recording") return fail(unavailable);
          const track = stream?.getAudioTracks()[0];
          if (!track || track.readyState === "ended" || track.muted || track.enabled === false) return fail(interrupted);
          if (performance.now() - started < 180) return fail(noSpeech);
          released = true;
          clearTimeout(timeout);
          timeout = setTimeout(() => fail(responseError(504)), 20000);
          // The final dataavailable precedes stop. Close the device now,
          // without waiting for encoding, upload or a server response.
          try { recorder.stop(); } catch { return fail(unavailable); }
          if (closeMic()) fail(noSpeech);
        },
      };
    },
  };
}

export type Recorder = ReturnType<typeof recorderFor>;
