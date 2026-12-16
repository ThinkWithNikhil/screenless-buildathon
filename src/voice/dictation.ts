import type { VoiceDecision } from "./decision";
import type { Delivery } from "./delivery";
import type { Recorder } from "./recording";
import type { startVoice } from "./session";
import type { speechPlayer } from "./playback";

type VoiceState = {
  supported: boolean; live: boolean; level: number; speaking: boolean; preparing: boolean;
  status: "idle" | "starting" | "listening" | "finishing";
  error: string | null;
  temporary?: Delivery;
};
export const initialVoice: VoiceState = {
  supported: false, live: false, speaking: false, preparing: false, status: "idle", level: 0, error: null,
};

type Controls = {
  owner: string;
  connect: typeof startVoice;
  player: ReturnType<typeof speechPlayer>;
  feedback(enabled: boolean): void;
  decide(text: string, live: boolean, signal: AbortSignal): Promise<VoiceDecision | undefined>;
  local(text: string): boolean;
  saved(): Delivery | undefined;
  persist(style?: Delivery): boolean;
  notify(text: string): void;
  capture(): void;
  interrupt(): void;
  meter(level: number): void;
  read(): string | undefined;
  busy(): boolean;
};
type Conversation = { close?: () => void; ready?: boolean; whenReady?: () => void };
type Final = (text: string, reply: boolean, delivery?: Delivery, workHint?: string) => Promise<string | undefined> | void;

// Only emergency stops bypass the interpreter. Neither path can grant
// capture or audio permission, and the rail and Escape need no transcript.
function emergency(text: string): VoiceDecision | undefined {
  const plain = text.trim().replace(/[.!?,]+$/, "").toLowerCase();
  if (/^(?:stop|pause|wait|stop (?:reading|speaking|talking))$/.test(plain)) return { kind: "interrupt" };
  if (/^(?:go silent|stop listening|end conversation|turn off (?:the )?mic(?:rophone)?)$/.test(plain))
    return { kind: "quiet" };
}

const denied = "Allow microphone access in browser and system settings.";
const ended = {
  stopped: null, idle: "Conversation ended after a quiet spell.", timeout: "Conversation ended. Hold to talk again.",
  disconnected: "Connection lost. Hold to try again.", denied, account: "Sign in again to use the microphone.",
  limit: "Voice limit reached. Try again later.", unavailable: "Can’t start a conversation here. Hold to speak.",
};

export function createDictation(onChange: (state: VoiceState) => void, recorder?: Recorder) {
  let controls: Controls | undefined;
  let state = initialVoice;
  let current: { device?: ReturnType<Recorder["start"]> } | undefined;
  let session: Conversation | undefined;
  let submit: Final | undefined;
  let generation = 0;
  let decision: AbortController | undefined;
  // Browser-local timings only. Keep just the last sample for each phase.
  let releasedAt = 0;
  function timing(phase: string, start: number) {
    const name = "screenless:" + phase;
    performance.clearMeasures?.(name);
    performance.measure?.(name, { start });
  }
  function update(patch: Partial<VoiceState>) {
    if (patch.status && patch.status !== "listening") controls?.meter(0);
    state = { ...state, ...patch };
    onChange(state);
  }
  function silence() {
    generation++;
    if (session) session.whenReady = undefined;
    if (decision) {
      decision.abort();
      decision = undefined;
      update({ status: "idle" });
    }
    controls?.player.stop();
    if (state.preparing || state.speaking) update({ speaking: false, preparing: false });
  }
  function measure(level: number) {
    if (controls) controls.meter(level);
    else update({ level });
  }
  function release(error: string | null = null) {
    const active = current;
    current = undefined;
    active?.device?.cancel();
    update({ status: "idle", level: 0, error });
  }
  function cancel() {
    silence();
    const previous = session;
    session = undefined;
    previous?.close?.();
    if (previous) update({ live: false, temporary: undefined });
    if (previous || current) release();
  }
  function live(controls?: Controls) {
    if (!controls || session || document.hidden) return;
    const token: Conversation = {};
    session = token;
    const connecting = performance.now();
    update({ live: true, status: "starting", error: null });
    try {
      token.close = controls.connect(controls.owner, {
        onReady() {
          if (session !== token || token.ready) return;
          token.ready = true;
          update({ status: "idle" });
          timing("live-ready", connecting);
          controls.feedback(true);
          token.whenReady?.();
          token.whenReady = undefined;
        },
        onStart() {
          if (session !== token) return;
          silence();
          update({ status: "listening", error: null });
        },
        onLevel(level) { if (session === token && state.status === "listening") measure(level); },
        onEnd() {
          if (session !== token) return;
          releasedAt = performance.now();
          controls.capture();
          update({ status: "finishing", level: 0 });
        },
        onEmpty() { if (session === token) update({ status: "idle", level: 0 }); },
        onTurn(text) {
          if (session !== token || document.hidden) return;
          update({ status: "idle", level: 0 });
          timing("live-transcript", releasedAt);
          void accept(text);
        },
        onClose(reason) {
          if (session !== token) return;
          session = undefined;
          silence();
          update({ live: false, status: "idle", level: 0, temporary: undefined, error: ended[reason] });
        },
        busy: () => !!decision || state.speaking || state.preparing || controls.busy(),
      });
    } catch {
      session = undefined;
      update({ live: false, status: "idle", error: ended.unavailable });
    }
  }
  function saveStyle(style?: Delivery) {
    if (!controls?.persist(style)) {
      if (!style) update({ temporary: undefined });
      return false;
    }
    update({ temporary: undefined });
    return true;
  }
  function applyStyle(intent: VoiceDecision) {
    if (intent.scope === "forget") {
      if (saveStyle()) controls?.notify("Speaking preference removed.");
      return;
    }
    const saved = controls?.saved();
    const previous = state.temporary ?? saved;
    if (!intent.delivery && intent.scope !== "save") return previous;
    function merge(base?: Delivery) {
      const next = { ...base, ...intent.delivery };
      if (intent.delivery?.language && !intent.delivery.mixing) delete next.mixing;
      return next;
    }
    const style = merge(previous);
    if (intent.scope === "save") {
      // Saving one named preference must not persist unrelated temporary
      // choices. Only a reference to the whole style carries all of them.
      const defaults = Object.keys(intent.delivery ?? {}).length ? merge(saved) : style;
      if (!Object.keys(defaults).length) controls?.notify("Describe how you’d like me to speak first.");
      else if (saveStyle(defaults)) controls?.notify("Speaking preference saved on this device.");
    } else if (intent.scope === "session" || (!intent.scope && !intent.task)) {
      update({ temporary: style });
      if (!intent.task && intent.kind === "style") controls?.notify("Speaking style updated for this session.");
    }
    return style;
  }

  // Only final recorder transcripts and committed WebRTC input can enter
  // this closure. No actions, rendered text or asynchronous tool callbacks.
  async function accept(text: string) {
    if (!submit || document.hidden) return;
    silence();
    let intent = emergency(text);
    if (!intent && controls && !controls.local(text)) {
      const pending = decision = new AbortController();
      const deciding = performance.now();
      update({ status: "finishing" });
      try {
        intent = await controls.decide(text, !!session, pending.signal);
      } catch (error) {
        if (pending.signal.aborted) return;
        if (error instanceof Error && error.message === "account") {
          cancel();
          update({ error: ended.account });
          return;
        }
      }
      if (pending.signal.aborted || decision !== pending || document.hidden) return;
      decision = undefined;
      timing("voice-decision", deciding);
      update({ status: "idle" });
      // An outage can never activate a mic, save a preference or speak. A
      // live session also closes if a possible withdrawal cannot be read.
      if (!intent && session) {
        cancel();
        update({ error: "Conversation paused. Hold to speak again." });
        return;
      }
    }
    intent ??= { kind: "ask" };
    if (intent.kind === "unclear") {
      cancel();
      update({ error: "Mic off. Ask for a conversation or one spoken reply." });
      return;
    }
    if (intent.kind === "interrupt") { controls?.interrupt(); return; }
    if (intent.kind === "quiet" || intent.kind === "once" || intent.kind === "read") {
      if (session) controls?.feedback(false);
      cancel();
    }
    const delivery = applyStyle(intent);
    const inviting = !session && intent.kind === "live" && intent.task === false;
    if (intent.kind === "live" && intent.explicit && intent.evidence && text.includes(intent.evidence)) live(controls);
    const read = intent.kind === "read" || (intent.kind === "once" && !intent.task);
    const reply = !!session || intent.kind === "once" || read;
    const issued = generation;
    try {
      if (intent.kind === "once" && intent.task) controls?.player.prepare?.();
      const words = read ? controls?.read() :
        (intent.kind === "ask" || intent.task) ? await submit(text, reply, delivery, intent.workHint) :
        inviting ? intent.welcome : undefined;
      if (!reply || !controls || issued !== generation || document.hidden) return;
      if (!words) {
        if (intent.kind === "once") controls.player.stop();
        if (read) update({ error: "Select text or a card." });
        return;
      }
      // A denied handshake must not produce a greeting or a premature
      // answer. No model-generated line is ever passed back to accept().
      if (session && !session.ready) {
        session.whenReady = () => { void speak(words, delivery, issued); };
      } else await speak(words, delivery, issued);
    } catch {
      if (issued !== generation) return;
      cancel();
      update({ error: "Couldn’t prepare that answer. Hold to try again." });
    }
  }
  async function speak(words: string, delivery: Delivery | undefined, issued: number) {
    if (!controls || issued !== generation || document.hidden) return;
    const preparing = performance.now();
    update({ preparing: true });
    try {
      await controls.player.play(words, () => {
        if (issued !== generation) return;
        timing("first-audio", preparing);
        timing("speech-from-release", releasedAt);
        update({ speaking: true, preparing: false });
      }, delivery);
      if (issued === generation) update({ speaking: false, preparing: false });
    } catch (error) {
      if (issued !== generation) return;
      cancel();
      update({ error: error instanceof Error && error.message === "limit" ? ended.limit : "Couldn’t play that answer. Hold to try again." });
    }
  }
  function start(lang?: string) {
    if (!submit || current || session || document.hidden) return;
    silence();
    if (!state.supported || !recorder) return update({ error: !window.isSecureContext ?
      "Use HTTPS or localhost for the microphone." : "Microphone unavailable. Check access and try again." });
    const token: { device?: ReturnType<Recorder["start"]> } = {};
    const requesting = performance.now();
    current = token;
    update({ status: "starting", error: null });
    token.device = recorder.start(lang, {
      listening() {
        if (current !== token) return;
        timing("mic-ready", requesting);
        update({ status: "listening" });
      },
      level(level) { if (current === token && state.status === "listening") measure(level); },
      finish(text, error) {
        if (current !== token) return;
        const final = state.status === "finishing" && !error && text.trim();
        release(error);
        if (final) {
          timing("hold-transcript", releasedAt);
          void accept(final);
        }
      },
    });
    controls?.player.warm();
  }
  function stop() {
    if (session || decision) return cancel();
    if (!current) return;
    if (state.status === "starting") return release("Allow microphone access, then hold again to speak.");
    if (state.status !== "listening") return;
    update({ status: "finishing", level: 0 });
    releasedAt = performance.now();
    current.device?.stop();
  }
  function attach(callback: Final, connection?: Controls) {
    controls = connection;
    submit = callback;
    update({ ...initialVoice, supported: !!recorder?.supported() });
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape" && (current || session || decision || state.preparing || state.speaking)) {
        event.preventDefault();
        cancel();
      }
    }
    function blur() {
      const starting = current && state.status === "starting";
      cancel();
      if (starting) update({ error: "After allowing the microphone, hold again to speak." });
    }
    function hide() { if (document.hidden) cancel(); }
    let attached = true;
    let permission: PermissionStatus | undefined;
    function changed() {
      if (permission?.state === "denied" || (permission?.state === "prompt" && (session || decision))) { cancel(); update({ error: denied }); }
      else if (state.error === denied) update({ error: null });
    }
    async function watch() {
      try {
        const status = await navigator.permissions?.query({ name: "microphone" as PermissionName });
        if (!attached || !status) return;
        permission = status;
        status.addEventListener("change", changed);
      } catch { /* Some engines do not expose microphone permissions. */ }
    }
    if (state.supported) void watch();
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("offline", cancel);
    document.addEventListener("visibilitychange", hide);
    return () => {
      attached = false;
      submit = undefined;
      permission?.removeEventListener?.("change", changed);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("offline", cancel);
      document.removeEventListener("visibilitychange", hide);
      cancel();
      controls?.player.dispose();
      controls = undefined;
    };
  }
  return {
    attach, start, stop, cancel, silence, saveStyle,
    resetStyle: () => update({ temporary: undefined }),
    clearError: () => update({ error: null }),
  };
}
