import { useEffect, useMemo, useSyncExternalStore } from "react";
import { admitIdea, homeStreamType, type Idea } from "@/lib/home-idea";
import { createBackgroundStore } from "./home-prepared";
import { useHost } from "./context";
import { briefing, ideaInput, type Brief } from "./home-plan";
import { preferenceKey, readPreferences, type Preferences } from "./preferences";
import { sharedMemoryTopics } from "./memory";
import { dailyTopic } from "./home-memory";

export type { Idea };
type Batch = {
  key: string; ideas: Idea[]; index: number;
  retryAfter?: number; error?: string;
};

async function receive(response: Response, add: (candidate: unknown) => void) {
  if (!response.headers.get("content-type")?.startsWith(homeStreamType)) {
    // An older Worker may still be serving the whole JSON response.
    const result = await response.json();
    if (response.ok && Array.isArray(result?.ideas)) result.ideas.slice(0, 3).forEach(add);
    else if (typeof result?.error === "string") return result.error;
    return;
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let text = "", bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16384) break;
      text += decoder.decode(value, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        const row = JSON.parse(line);
        if (typeof row?.error === "string") return row.error;
        if (response.ok) add(row?.idea);
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

// A background tab may wake after consent changed but before its storage
// event. Recheck both sources at the request boundary and fail closed.
export function stillAllowed(owner: string, topic?: string) {
  try {
    const prefs = readPreferences(localStorage.getItem(preferenceKey(owner)));
    if (prefs.homeIdeas === false) return false;
    if (!topic) return true;
    const interests = prefs.shareInterest ? prefs.personalContext?.likes : "";
    return topic === dailyTopic([interests, ...sharedMemoryTopics(owner)].join(","));
  } catch { return false; }
}

// One request per period. The signed-in shell owns it so navigation between
// Home and a space doesn't throw away the in-flight request or selected idea.
export function createIdeaStore(owner: string, enabled: boolean, homeTopic?: string) {
  // A locally inferred interest can influence the layout. Only the explicitly
  // approved topic may leave this device, including on a background request.
  const keyFor = (brief: Brief) => JSON.stringify(ideaInput({ ...brief, interest: homeTopic }, !!homeTopic));
  const storageKey = "screenless:home:v1:" + owner;
  const listeners = new Set<() => void>();
  let batch: Batch | undefined;
  let active: AbortController | undefined;
  function publish(next: Batch | undefined) {
    batch = next;
    for (const notify of listeners) notify();
  }
  function restore(key: string, minutes: number) {
    if (homeTopic) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw || raw.length > 8192) return;
      const data = JSON.parse(raw);
      if (data?.key !== key || !Array.isArray(data.ideas)) return;
      const ideas: Idea[] = [];
      for (const item of data.ideas.slice(0, 3)) {
        const idea = admitIdea(item, minutes, ideas);
        if (idea) ideas.push(idea);
      }
      const index = Number.isInteger(data.index) && ideas[data.index] ? data.index : 0;
      if (ideas.length) return { key, ideas, index };
    } catch { /* Storage is optional. */ }
  }
  function persist() {
    // Only impersonal ideas survive a same-tab reload. Never store a topic,
    // personalized copy, provider errors or transient loading states.
    if (homeTopic || !batch?.ideas.length) return;
    try {
      const { key, ideas, index } = batch;
      sessionStorage.setItem(storageKey, JSON.stringify({ key, ideas, index }));
    } catch { /* The in-memory copy is still usable. */ }
  }
  function cancel() {
    active?.abort();
    active = undefined;
  }
  function allowed() {
    if (stillAllowed(owner, homeTopic)) return true;
    cancel();
    if (batch) publish(undefined);
    return false;
  }
  async function load(brief: Brief) {
    if (!enabled || document.hidden || !allowed()) return;
    const key = keyFor(brief);
    const { minutes } = brief;
    if (batch?.key === key && (active || batch.ideas.length || (batch.retryAfter ?? 0) > Date.now())) return;
    cancel();
    const cached = restore(key, minutes);
    if (cached) return publish(cached);
    if (navigator.onLine === false) return;
    const request = new AbortController();
    active = request;
    publish({ key, ideas: [], index: 0 });
    const timeout = setTimeout(() => request.abort(), 30000);
    let error: string | undefined;
    try {
      const response = await fetch("/api/home", {
        method: "POST", body: key, cache: "no-store", redirect: "error",
        headers: { Accept: homeStreamType, "Content-Type": "application/json", "X-Screenless-Owner": owner },
        signal: request.signal,
      });
      error = await receive(response, candidate => {
        if (active !== request || request.signal.aborted || !batch || !allowed()) return;
        const item = admitIdea(candidate, minutes, batch.ideas);
        if (item) publish({ ...batch, ideas: [...batch.ideas, item] });
      });
    } catch { /* Retain any complete ideas if the network drops. */ }
    finally { clearTimeout(timeout); }
    if (active !== request || !allowed()) return;
    active = undefined;
    if (batch?.ideas.length) persist();
    else publish({ key, ideas: [], index: 0, error, retryAfter: Date.now() + 300000 });
  }
  return {
    load, cancel, keyFor,
    snapshot: () => batch,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    next() {
      if (!batch?.ideas.length) return;
      publish({ ...batch, index: (batch.index + 1) % batch.ideas.length });
      persist();
    },
    clearIfPrivate() {
      if (enabled && !homeTopic) return;
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
    },
  };
}

export type IdeaCache = { background?: ReturnType<typeof createBackgroundStore>; store: ReturnType<typeof createIdeaStore>; batch?: Batch };

export function useHomeCache(owner: string, prefs: Preferences, prefetch = false, homeTopic?: string): IdeaCache {
  const enabled = prefs.homeIdeas !== false;
  const background = useMemo(() => createBackgroundStore(owner), [owner]);
  const store = useMemo(() => createIdeaStore(owner, enabled, homeTopic), [owner, enabled, homeTopic]);
  const batch = useSyncExternalStore(store.subscribe, store.snapshot, () => undefined);
  useEffect(() => {
    store.clearIfPrivate();
    return store.cancel;
  }, [store]);
  useEffect(() => {
    if (!enabled || !prefetch || (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    // Wait until the user's active space has settled. Share the same request
    // with Home instead of speculatively generating a second batch.
    const timer = setTimeout(() => {
      void store.load(briefing(new Date()));
    }, 1800);
    return () => clearTimeout(timer);
  }, [store, enabled, prefetch]);
  return { batch, store, background };
}

export function useIdeas(brief: Brief, enabled: boolean) {
  const { homeCache: { batch, store } } = useHost();
  const key = enabled ? store.keyFor(brief) : "";
  const visible = batch?.key === key ? batch : undefined;
  const { date, period, minutes } = brief;
  useEffect(() => {
    if (!key) return;
    const load = () => void store.load({ date, period, minutes });
    // Yield to the first paint and collapse StrictMode mounts.
    const frame = requestAnimationFrame(load);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("online", load);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("online", load);
    };
  }, [key, date, period, minutes, store]);
  return {
    preparing: !!visible && !visible.ideas.length && !visible.retryAfter,
    idea: visible?.ideas[visible.index], error: visible?.error,
    next: visible && visible.ideas.length > 1 ? store.next : undefined,
  };
}
