import { z } from "zod";

const duration = z.number().int().min(1).max(359999); // 99:59:59 on the dial
const saved = z.array(z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(80),
  durationSeconds: duration,
  status: z.enum(["running", "paused", "finished", "missed"]),
  deadline: z.number().int().positive().nullable(),
  pausedMs: z.number().int().nonnegative(),
}).refine(timer => timer.status === "paused"
  ? timer.deadline === null && timer.pausedMs > 0 && timer.pausedMs <= timer.durationSeconds * 1000
  : timer.deadline !== null && timer.pausedMs === 0,
)).refine(list => new Set(list.map(item => item.id)).size === list.length);

type SavedTimer = z.infer<typeof saved>[number];
export type TimerItem = Omit<SavedTimer, "pausedMs"> & { remainingSeconds: number };
type Snapshot = { items: TimerItem[]; error: string | null; alert: string | null };
const empty: Snapshot = { items: [], error: null, alert: null };

function remaining(timer: SavedTimer, now: number) {
  if (timer.status === "paused") return timer.pausedMs;
  if (timer.status !== "running" || timer.deadline === null) return 0;
  return Math.min(timer.durationSeconds * 1000, Math.max(0, timer.deadline - now));
}

function present(timer: SavedTimer, now: number): TimerItem {
  const { id, name, durationSeconds, status, deadline } = timer;
  return { id, name, durationSeconds, status, deadline, remainingSeconds: Math.ceil(remaining(timer, now) / 1000) };
}

function announcement(due: SavedTimer[]) {
  return due.map(timer => timer.status === "missed"
    ? `${timer.name} ended while you were away.`
    : `${timer.name} finished.`).join(" ");
}

// Browser audio policies can suppress the chime. The visible alert is always primary.
function chime() {
  if (typeof AudioContext === "undefined") return;
  try {
    const context = new AudioContext();
    for (const [offset, hz] of [[0, 659.25], [0.18, 987.77]]) {
      const tone = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime + offset;
      tone.frequency.value = hz;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.12, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.85);
      tone.connect(gain).connect(context.destination);
      tone.start(start);
      tone.stop(start + 0.9);
    }
    setTimeout(() => void context.close().catch(() => {}), 1200);
  } catch { /* The document may lack audio output. */ }
}

export function createTimerStore(owner: string) {
  const key = "screenless:timers:v1:" + owner;
  const listeners = new Set<() => void>();
  let snapshot = empty;
  let records: SavedTimer[] = [];
  let tick: ReturnType<typeof setTimeout> | undefined;

  function publish(next: Snapshot) {
    snapshot = next;
    listeners.forEach(listener => listener());
  }

  function fail(error: string) {
    publish({ ...snapshot, error });
    return false;
  }

  // Work from absolute deadlines. Only the countdown on screen needs a clock.
  function display(now: number, alert = snapshot.alert, error = snapshot.error) {
    clearTimeout(tick);
    const items = records.map(timer => present(timer, now));
    const running = items.filter(timer => timer.status === "running");
    if (!document.hidden && running.length && listeners.size) {
      const delay = Math.min(1000, ...running.map(timer => timer.deadline! - now));
      tick = setTimeout(() => {
        const time = Date.now();
        if (running.some(timer => timer.deadline! <= time)) sync();
        else display(time);
      }, Math.max(1, delay));
    }
    publish({ items, error, alert });
  }

  type Edit = (list: SavedTimer[], now: number) => SavedTimer[] | null;

  // Re-read before editing so an older tab can't restore a cancelled timer.
  // A transition is recorded before alerting. Reloads never replay a chime.
  function sync(edit?: Edit, restoring = false) {
    let stored: string | null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      return fail("Allow site storage to use timers in this browser.");
    }
    const now = Date.now();
    try {
      records = saved.parse(stored === null ? [] : JSON.parse(stored));
    } catch {
      return fail("Saved timers couldn’t be read. Their data hasn’t been changed.");
    }

    const due: SavedTimer[] = [];
    const current = records.map((timer): SavedTimer => {
      if (timer.status !== "running" || timer.deadline === null || timer.deadline > now) return timer;
      const missed = restoring || now - timer.deadline > 2500;
      const ended: SavedTimer = { ...timer, status: missed ? "missed" : "finished" };
      due.push(ended);
      return ended;
    });
    const next = edit ? edit(current, now) : current;
    if ((edit && next) || due.length) {
      try {
        localStorage.setItem(key, JSON.stringify(next ?? current));
      } catch {
        // A failed edit must not stop other countdowns. Only play a chime
        // once the completion has been persisted to prevent duplicate audio.
        records = current;
        display(now, due.length ? announcement(due) : snapshot.alert,
          "Couldn’t save timers. Check available browser storage and try again.");
        return false;
      }
    }
    records = next ?? current;
    let alert = snapshot.alert;
    if (due.length) {
      alert = announcement(due);
      if (due.some(timer => timer.status === "finished")) chime();
    }
    display(now, alert, next ? null : "This timer has changed. Check its current state.");
    return Boolean(next);
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    const restore = () => {
      if (document.hidden) clearTimeout(tick);
      else sync(undefined, true);
    };
    const storage = (event: StorageEvent) => {
      if ((event.key === key || event.key === null) && !document.hidden) sync();
    };
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", restore);
    window.addEventListener("pageshow", restore);
    restore();
    return () => {
      listeners.delete(listener);
      if (!listeners.size) clearTimeout(tick);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", restore);
      window.removeEventListener("pageshow", restore);
    };
  }

  function change(id: string, action: "pause" | "resume" | "cancel" | "restart") {
    return sync((list, now) => {
      const timer = list.find(item => item.id === id);
      if (!timer) return null;
      if (action === "cancel") return list.filter(item => item.id !== id);
      if (action === "pause" && timer.status !== "running") return null;
      if (action === "resume" && timer.status !== "paused") return null;
      const updated: SavedTimer = action === "pause"
        ? { ...timer, status: "paused", pausedMs: remaining(timer, now), deadline: null }
        : { ...timer, status: "running", pausedMs: 0,
            deadline: now + (action === "resume" ? timer.pausedMs : timer.durationSeconds * 1000) };
      return list.map(item => item === timer ? updated : item);
    });
  }

  return {
    subscribe,
    getSnapshot: () => snapshot,
    getServerSnapshot: () => empty,
    actions: {
      start(name: string, seconds: number) {
        if (!duration.safeParse(seconds).success) return fail("Choose a duration from 1 second to 99:59:59.");
        if (typeof name !== "string" || name.trim().length > 80) return fail("Use a timer name with up to 80 characters.");
        if (!globalThis.crypto?.randomUUID) return fail("This browser can’t create a timer ID.");
        return sync((list, now) => [{
          id: crypto.randomUUID(), name: name.trim() || "Timer", status: "running",
          durationSeconds: seconds, deadline: now + seconds * 1000, pausedMs: 0,
        }, ...list]);
      },
      pause: (id: string) => change(id, "pause"),
      resume: (id: string) => change(id, "resume"),
      cancel: (id: string) => change(id, "cancel"),
      restart: (id: string) => change(id, "restart"),
      dismissAlert: () => publish({ ...snapshot, alert: null }),
    },
  };
}
