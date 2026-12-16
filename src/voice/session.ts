type EndReason = "stopped" | "idle" | "timeout" | "denied" | "limit" | "account" | "disconnected" | "unavailable";
export type VoiceEvents = {
  onReady(): void;
  onStart(): void;
  onEnd(): void;
  onLevel(level: number): void;
  onTurn(text: string): void;
  onEmpty?(): void;
  busy?(): boolean;
  onClose(reason: EndReason): void;
};

let inUse = false;

// gpt-live-transcribe streams while we speak but requires explicit commits.
// Measure locally so barge-in doesn't wait for the network or a transcript.
// Never connect the microphone to the audio output.
function microphoneLevel(mic: MediaStream, sender: RTCRtpSender, signal: AbortSignal) {
  let audio: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  const samples = new Float32Array(2048);
  try {
    audio = new AudioContext();
    const context = audio;
    signal.addEventListener("abort", () => { void context.close().catch(() => {}); }, { once: true });
    analyser = audio.createAnalyser();
    analyser.fftSize = samples.length;
    audio.createMediaStreamSource(mic).connect(analyser);
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch { /* A WebRTC sender can meter its track without Web Audio. */ }
  return async () => {
    if (analyser && audio?.state === "running") {
      analyser.getFloatTimeDomainData(samples);
      let power = 0;
      for (const sample of samples) power += sample * sample;
      return Math.sqrt(power / samples.length);
    }
    const stats = await sender.getStats();
    for (const report of stats.values()) {
      if (report.type === "media-source" && report.kind === "audio" && Number.isFinite(report.audioLevel))
        return report.audioLevel as number;
    }
  };
}

type Turn = { deadline: number; id?: string; text?: string };

// Only the direct user activation path may call startVoice. There is no
// playback track, model response, tool execution or automatic reconnect here.
export function startVoice(owner: string, callbacks: VoiceEvents, lang?: string) {
  if (!owner) throw new Error("Voice requires a signed-in account");
  if (inUse) throw new Error("Voice already active");
  if (document.hidden) throw new Error("Open Screenless to use the microphone");
  const peer = new RTCPeerConnection();
  const events = peer.createDataChannel("oai-events");
  const controller = new AbortController();
  const { signal } = controller;
  const pending: Turn[] = [];
  const acknowledged = new Set<string>();
  let mic: MediaStream | undefined;
  let readLevel: ReturnType<typeof microphoneLevel>;
  let ready = false, speaking = false, measuring = false;
  let onset = 0, lastSpeech = 0, activity = 0, measured = 0, lastLevel = 0;
  let floor = .003, quietest = 1, samples = 0;
  let timer = setTimeout(() => finish("unavailable"), 25000);
  let meter: ReturnType<typeof setInterval>;
  inUse = true;

  function finish(reason: EndReason) {
    if (signal.aborted) return;
    controller.abort();
    clearTimeout(timer);
    clearInterval(meter);
    pending.length = 0;
    mic?.getTracks().forEach(track => {
      track.onmute = track.onunmute = track.onended = null;
      track.stop();
    });
    events.close();
    peer.close();
    inUse = false;
    callbacks.onClose(reason);
  }

  // Only completed, explicitly committed microphone turns can reach the
  // workspace. A second phrase spoken while the first finalizes belongs to
  // the same request. Arrival order of the two final events can be reversed.
  function deliver() {
    if (speaking || !pending.length || pending.some(turn => turn.text === undefined)) return;
    const text = pending.map(turn => turn.text).join(" ").trim();
    pending.length = 0;
    if (text.length > 4096) return finish("unavailable");
    if (text) callbacks.onTurn(text);
    else callbacks.onEmpty?.();
  }

  function observe(level: number, now: number) {
    measured = now;
    // Re-estimate the floor from quiet gaps once a second. A steady fan
    // above the initial threshold mustn't keep a turn open indefinitely.
    quietest = Math.min(quietest, level);
    if (++samples === 25) {
      floor = Math.min(.025, quietest);
      quietest = 1;
      samples = 0;
    }
    const threshold = Math.max(.008, floor * 2.6);
    if (level >= threshold * (speaking ? .65 : 1)) {
      if (!speaking && ++onset < 2) return; // Reject an isolated click.
      lastSpeech = activity = now;
      if (!speaking) {
        speaking = true;
        lastLevel = 0;
        callbacks.onStart();
      }
    } else {
      onset = 0;
      floor += (level - floor) * .06;
      if (speaking && now - lastSpeech >= 560) {
        if (events.readyState !== "open") return finish("disconnected");
        pending.push({ deadline: now + 12000 });
        events.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        speaking = false;
        callbacks.onEnd();
      }
    }
    const intensity = Math.min(1, level * 12);
    if (speaking && Math.abs(intensity - lastLevel) > .045) {
      lastLevel = intensity;
      callbacks.onLevel(intensity);
    }
  }

  async function tick() {
    const now = performance.now();
    if (signal.aborted) return;
    if (document.hidden) return finish("stopped");
    if (now - measured > 2500 || (pending.length && now > pending[0].deadline)) return finish("disconnected");
    if (callbacks.busy?.()) activity = now;
    if (now - activity >= 45000) return finish("idle");
    if (measuring) return;
    measuring = true;
    try {
      const level = await readLevel();
      if (!signal.aborted && level !== undefined) observe(level, now);
    } catch { finish("disconnected"); }
    finally { measuring = false; }
  }

  window.addEventListener("pagehide", () => finish("stopped"), { signal });
  window.addEventListener("offline", () => finish("disconnected"), { signal });
  document.addEventListener("visibilitychange", () => { if (document.hidden) finish("stopped"); }, { signal });
  peer.onconnectionstatechange = () => {
    if (["failed", "disconnected", "closed"].includes(peer.connectionState)) finish("disconnected");
  };
  events.onerror = events.onclose = () => finish("disconnected");
  events.onmessage = ({ data }) => {
    if (signal.aborted) return;
    if (document.hidden) return finish("stopped");
    let event;
    try { event = JSON.parse(data); }
    catch { return finish("disconnected"); }
    if (!event || typeof event.type !== "string") return finish("disconnected");
    const { type, item_id: id } = event;
    if (type === "error" || type === "conversation.item.input_audio_transcription.failed") return finish("unavailable");
    if (type === "session.created" || type === "transcription_session.created") {
      if (ready) return;
      if (event.session?.type !== "transcription") return finish("unavailable");
      ready = true;
      clearTimeout(timer);
      timer = setTimeout(() => finish("timeout"), 300000);
      activity = measured = performance.now();
      meter = setInterval(tick, 40);
      callbacks.onReady();
    }
    if (!ready || typeof id !== "string" || !id) return;
    if (type === "input_audio_buffer.committed" && !acknowledged.has(id)) {
      const turn = pending.find(turn => !turn.id);
      if (!turn) return;
      turn.id = id;
      acknowledged.add(id);
    } else if (type === "conversation.item.input_audio_transcription.completed") {
      const turn = pending.find(turn => turn.id === id);
      if (!turn || turn.text !== undefined) return;
      if (typeof event.transcript !== "string" || event.transcript.length > 4096) return finish("unavailable");
      turn.text = event.transcript.trim();
      deliver();
    }
  };

  async function connect() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    if (signal.aborted) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    mic = stream;
    const [track] = mic.getAudioTracks();
    if (!track || mic.getTracks().length !== 1 || track.readyState === "ended" || !track.enabled)
      return finish("unavailable");
    track.onended = () => finish("disconnected");
    // Mobile browsers sometimes open a track before the route has settled.
    // Wait for an actual microphone before reserving a paid session.
    if (track.muted) {
      await new Promise<void>(resolve => {
        track.onunmute = () => resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
      if (signal.aborted) return;
      track.onunmute = null;
    }
    track.onmute = () => finish("disconnected");
    readLevel = microphoneLevel(mic, peer.addTrack(track, mic), signal);
    const offer = await peer.createOffer();
    if (signal.aborted) return;
    await peer.setLocalDescription(offer);
    if (signal.aborted || !offer.sdp) return finish("unavailable");
    const language = lang?.split("-")[0].toLowerCase();
    const response = await fetch("/api/voice/session", {
      method: "POST", body: offer.sdp, signal, redirect: "error", cache: "no-store",
      headers: { "content-type": "application/sdp", "X-Screenless-Owner": owner,
        ...(language && /^[a-z]{2}$/.test(language) && { "X-Screenless-Language": language }) },
    });
    if (response.status === 429) return finish("limit");
    if (response.status === 401 || response.status === 403) return finish("account");
    if (!response.ok || !response.headers.get("content-type")?.startsWith("application/sdp")) {
      return finish("unavailable");
    }
    const sdp = await response.text();
    if (!signal.aborted) await peer.setRemoteDescription({ type: "answer", sdp });
  }

  void connect().catch(error => finish(error?.name === "NotAllowedError" || error?.name === "SecurityError" ?
    "denied" : "unavailable"));
  return () => finish("stopped");
}
