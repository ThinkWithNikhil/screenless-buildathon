export const tracks = {
  ocean: "Ocean waves",
  rain: "Soft rain",
  forest: "Forest birds",
};
export type Track = keyof typeof tracks;
type BuildSynth = typeof import("./synth").createSynth;
type Preferences = { track: Track; volume: number; stopAfter: number };
type State = Preferences & {
  playing: boolean;
  busy: boolean;
  endsAt: number | null;
  error: string | null;
};
const initial: State = {
  track: "ocean", volume: 0.45, stopAfter: 0,
  playing: false, busy: false, endsAt: null, error: null,
};
const validTime = (v: number) => Number.isInteger(v) && v >= 0 && v <= 1440;
const validVolume = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
const unavailable = "Sound couldn’t start. Check audio permissions for this site and try again.";

export function createPlayer(owner: string, build: BuildSynth) {
  const key = "screenless:sounds:v1:" + owner;
  const listeners = new Set<() => void>();
  let state = initial;
  let context: AudioContext | null = null;
  let synth: ReturnType<BuildSynth> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(change: Partial<State>) {
    state = { ...state, ...change };
    listeners.forEach(fn => fn());
  }

  function save(change: Partial<Preferences>) {
    const { track, volume, stopAfter } = { ...state, ...change };
    try {
      localStorage.setItem(key, JSON.stringify({ track, volume, stopAfter }));
      update(change);
    } catch {
      update({ ...change, error: "Sound settings couldn’t be saved on this device." });
    }
  }

  function stop(error: string | null = null) {
    clearTimeout(timer);
    if (context) {
      context.onstatechange = null;
      if (synth) synth.close();
      else void context.close().catch(() => {});
    }
    context = null;
    synth = null;
    update({ busy: false, playing: false, endsAt: null, error });
  }

  function schedule() {
    clearTimeout(timer);
    const ms = state.stopAfter * 60000;
    const endsAt = ms ? Date.now() + ms : null;
    synth?.setDeadline(endsAt);
    if (ms) timer = setTimeout(() => stop(), ms);
    update({ endsAt });
  }

  async function toggle() {
    if (context) return stop();
    if (typeof AudioContext === "undefined") return stop("This browser doesn’t support ambient audio.");
    let audio: AudioContext;
    try {
      audio = new AudioContext();
    } catch {
      return stop(unavailable);
    }
    context = audio;
    update({ busy: true, error: null });
    timer = setTimeout(() => stop(unavailable), 6000);
    try {
      await audio.resume();
      if (context !== audio) return; // Stopped or replaced while awaiting permission.
      if (audio.state !== "running") return stop(unavailable);
      audio.onstatechange = () => {
        if (audio.state !== "running" && context === audio) stop("Audio was interrupted. Press play to restart.");
      };
      synth = build(audio);
      synth.setVolume(state.volume);
      synth.select(state.track);
      schedule();
      update({ playing: true, busy: false });
    } catch {
      if (context === audio) stop(unavailable);
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    const hide = () => stop();
    const check = () => {
      if (state.endsAt && state.endsAt <= Date.now()) stop();
    };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", check);
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (saved && Object.hasOwn(tracks, saved.track) && typeof saved.track === "string"
        && validVolume(saved.volume) && validTime(saved.stopAfter)) {
        update({ track: saved.track, volume: saved.volume, stopAfter: saved.stopAfter });
      }
    } catch { /* Use defaults when no usable settings are available. */ }
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", check);
      listeners.delete(listener);
      if (!listeners.size) stop();
    };
  }

  return {
    subscribe,
    getSnapshot: () => state,
    getServerSnapshot: () => initial,
    actions: {
      toggle,
      stop: () => stop(),
      clearError: () => update({ error: null }),
      select(track: Track) {
        if (state.track === track || !Object.hasOwn(tracks, track)) return;
        try {
          synth?.select(track);
          save({ track });
        } catch {
          stop("Couldn’t switch sounds. Press play to try again.");
        }
      },
      setVolume(volume: number) {
        if (!validVolume(volume)) return;
        synth?.setVolume(volume);
        save({ volume });
      },
      setStopAfter(stopAfter: number) {
        if (!validTime(stopAfter)) return;
        save({ stopAfter });
        if (synth) schedule();
      },
    },
  };
}
