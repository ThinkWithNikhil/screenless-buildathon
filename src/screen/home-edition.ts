import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Attention } from "./attention";
import type { Host } from "./context";
import { useBackground } from "./home-prepared";
import { usePicks, useReads } from "./home-reads";
import { stillAllowed } from "./home-ideas";
import { preferenceKey, readPreferences } from "./preferences";

type Plan = { order: string[]; questions: Map<string, string>; sizes: Map<string, Attention["presentation"]> };
const eligible = new Set(["meeting", "conflict", "task", "saved", "resume"]);
const safe = (text: string) => !/[<>@\p{Cc}]|(?:https?:|www\.|\b[\w-]+\.[a-z]{2,}\b)/iu.test(text);

// Only the short evidence behind each candidate. Never include identifiers,
// URLs, media history, inbox data, raw memories or the contents of spaces.
export function editionRequest(signals: Attention[], period: string, focus?: string) {
  const candidates = signals.filter(row => !row.preparedAt && eligible.has(row.kind) &&
    safe(row.title) && safe(row.reason) && row.title.length <= 180 && row.reason.length <= 300).slice(0, 6);
  if (candidates.length < 2) return;
  const items = candidates.map(({ kind, title, reason }) => ({ kind, title, reason }));
  return { ids: candidates.map(row => row.id), body: { period, items, ...(focus && safe(focus) && { focus }) } };
}

// Countdown ticks leave the evidence intact. Changed titles, relationships,
// periods and consent must invalidate both the proposed order and questions.
export function editionKey(date: string, request: ReturnType<typeof editionRequest>) {
  if (!request) return "";
  const { ids, body: { items, focus, period } } = request;
  return JSON.stringify([date, period, focus, items.map(({ kind, title, reason }, i) =>
    [ids[i], kind, title, kind === "meeting" && /^Starts in [0-9]+ min$/.test(reason) ? "Upcoming" : reason])]);
}

export function admission(ids: string[], data: { order: number[]; suggestions: { index: number; question: string; presentation?: Attention["presentation"] }[] }): Plan | undefined {
  if (!Array.isArray(data?.order) || data.order.length !== ids.length ||
      new Set(data.order).size !== ids.length || !data.order.every(i => Number.isInteger(i) && !!ids[i]) ||
      !Array.isArray(data.suggestions)) return;
  const questions = new Map<string, string>();
  const sizes = new Map<string, Attention["presentation"]>();
  for (const item of data.suggestions) {
    if (item && Number.isInteger(item.index) && ids[item.index] && typeof item.question === "string" &&
        item.question.length <= 124 && safe(item.question) && item.question.endsWith("?")) {
      questions.set(ids[item.index], item.question);
      if (["compact", "regular", "feature"].includes(item.presentation ?? "")) sizes.set(ids[item.index], item.presentation);
    }
  }
  return { order: data.order.map(i => ids[i]), questions, sizes };
}

export function orderItems(items: Attention[], plan?: Plan) {
  if (!plan) return items;
  // Let the model break ties without burying an imminent deadline.
  const rank = (row: Attention) => {
    const i = plan.order.indexOf(row.id);
    return i < 0 ? Infinity : i;
  };
  const band = (item: Attention) => item.score >= 80 ? 3 : item.score >= 60 ? 2 : item.score >= 30 ? 1 : 0;
  return [...items].sort((a, b) => band(b) - band(a) || (band(a) === 3 ? b.score - a.score : 0) ||
    rank(a) - rank(b) || b.score - a.score);
}

export function dailyHidden(raw: string | null, date: string): string[] {
  try {
    if (raw && raw.length < 1600) {
      const saved = JSON.parse(raw);
      if (saved?.date === date && Array.isArray(saved.ids) && saved.ids.length <= 50 &&
          saved.ids.every((item: unknown) => typeof item === "string" && /^[a-z0-9]{1,16}$/i.test(item))) return saved.ids;
    }
  } catch { /* Ignore obsolete or damaged feedback. */ }
  return [];
}

// Store opaque IDs of seen discoveries locally. Opening an article is enough
// feedback to avoid repeating it next visit. No history goes to the server.
export function recentReads(raw: string | null, now: number): [string, number][] {
  try {
    const data = raw && raw.length < 2000 && JSON.parse(raw);
    if (Array.isArray(data)) return data.slice(-32).filter(entry => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === "string" && /^[a-z0-9]{1,16}$/i.test(entry[0]) && Number.isSafeInteger(entry[1]) &&
      now >= entry[1] && now - entry[1] < 7 * 86400000);
  } catch { /* Damaged local history has no effect on ranking. */ }
  return [];
}

export function composeEdition(personal: Attention[], picks: Attention[], seen: [string, number][]) {
  const recent = new Set(seen.map(([id]) => id));
  // Require a real topic/location/work match or explicit subscription.
  // Country rank or a public anniversary never qualifies on its own.
  const stories = picks.filter(item => item.score >= 21 && !recent.has(item.id));
  const visible = personal.slice();
  for (const story of stories.slice(0, 3)) {
    const i = visible.findIndex(row => row.score < story.score && row.score < 40);
    visible.splice(i < 0 ? visible.length : i, 0, story);
  }
  return visible;
}

// The parent keys this view by owner and local day. A clock tick or a
// return to the same set of cards doesn't trigger another model request.
export type EditionCache = { key?: string; result?: Plan; expires?: number };
export function useEdition(host: Host, items: Attention[], date: string, period: string, now: number) {
  const { owner, homeTopic, configured, settings, connections, covered, edition } = host;
  const storageKey = "screenless:brief:v1:" + owner;
  const [hidden, setHidden] = useState(() => {
    try { return dailyHidden(localStorage.getItem(storageKey), date); } catch { return []; }
  });
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || !event.key) setHidden(dailyHidden(event.newValue, date));
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [date, storageKey]);
  const [selected, select] = useState<string>();
  const prepared = useBackground();
  const recentKey = "screenless:seen:v1:" + owner;
  const [seen] = useState(() => {
    try { return recentReads(localStorage.getItem(recentKey), now); } catch { return []; }
  });
  function opened(id: string) {
    try {
      const prior = recentReads(localStorage.getItem(recentKey), Date.now()).filter(row => row[0] !== id);
      localStorage.setItem(recentKey, JSON.stringify([...prior, [id, Date.now()]].slice(-32)));
    } catch { /* Browsing still works without storage. */ }
  }
  const [stored, save] = useState<EditionCache>();
  const enabled = configured && settings.ready && settings.prefs.homeFocus;
  const payload = enabled ? editionRequest(items.filter(i => !hidden.includes(i.id)), period, settings.prefs.homeIdeas === false ? undefined : homeTopic) : undefined;
  const key = editionKey(date, payload);
  const entry = stored?.key === key ? stored : edition?.key === key ? edition : undefined;
  const cached = !!key && (entry?.expires ?? 0) > now;
  const plan = cached ? entry?.result : undefined;
  const latest = useRef(payload);
  useLayoutEffect(() => { latest.current = payload; });
  useEffect(() => {
    if (!key || covered || connections.loading || cached) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const request = latest.current;
      if (!request || document.hidden || navigator.onLine === false) return;
      try {
        const prefs = readPreferences(localStorage.getItem(preferenceKey(owner)));
        if (!prefs.homeFocus || (!prefs.tools.composio && request.body.items.some(row =>
          ["meeting", "conflict", "task"].includes(row.kind))) ||
          (request.body.focus && !stillAllowed(owner, request.body.focus))) return;
        const response = await fetch("/api/home/focus", {
          method: "POST", redirect: "error", cache: "no-store",
          headers: { "Content-Type": "application/json", "X-Screenless-Owner": owner },
          body: JSON.stringify(request.body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        const result = response.ok ? admission(request.ids, await response.json()) : undefined;
        if (controller.signal.aborted) return;
        const entry = { key, result, expires: Date.now() + (result ? 3600000 : 300000) };
        if (edition) Object.assign(edition, entry);
        save(entry);
      } catch { /* Keep the local evidence if the connection is unavailable. */ }
    }, 600);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [edition, key, owner, covered, connections.loading, cached]);

  const personal = orderItems(items, plan).filter(i => !hidden.includes(i.id));
  const web = settings.ready && !!owner && settings.prefs.tools.web === true;
  const snapshot = prepared.data?.snapshot;
  const research = web && snapshot && snapshot.expiresAt > now ? snapshot.reads : undefined;
  const { city, likes } = settings.prefs.personalContext ?? {};
  const topic = host.memory && host.memory.owner !== owner ? undefined : host.localInterests || host.localTopic;
  // Voice-level updates can rerender Home many times a second. Match only
  // when the actual titles, interests or feed change.
  const titleKey = personal.filter(row => eligible.has(row.kind)).map(row => row.title.replaceAll("\n", " ")).join("\n");
  const reads = useReads(owner, date, web && !!(city || likes || topic || titleKey) && !research?.length, covered, now, host.reads);
  const pool = research?.length ? research : reads.pool;
  const picks = usePicks(pool, titleKey, hidden, date, period, city, likes, topic);
  const visible = composeEdition(personal, picks, seen);
  const lead = visible.find(item => item.id === selected) ?? visible[0];
  function change(ids: string[], selected?: string) {
    setHidden(ids);
    select(selected);
    try { localStorage.setItem(storageKey, JSON.stringify({ date, ids })); }
    catch { /* Dismissals still work until the view closes. */ }
  }
  return { lead, visible, select, reads, opened, prepared, size: lead && (plan?.sizes.get(lead.id) ?? lead.presentation),
    question: lead && plan?.questions.get(lead.id),
    dismiss: lead ? () => change([...hidden, lead.id].slice(-50)) : undefined,
    undo: hidden.length ? () => change(hidden.slice(0, -1), hidden.at(-1)) : undefined };
}
