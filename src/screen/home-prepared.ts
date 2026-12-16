import { useSyncExternalStore } from "react";
import type { BackgroundHome, BackgroundSettings } from "@/server/background-types";
import { snapshotSchema } from "@/connections/store";
import { useHost, type Host } from "./context";
import { readPool } from "./home-reads";

export const sourceNames = {
  googlecalendar: "Google Calendar", googletasks: "Google Tasks", todoist: "Todoist",
  spotify: "Spotify", youtube: "YouTube", gmail: "Gmail",
};
export type Source = keyof typeof sourceNames;
export const keys = Object.keys(sourceNames) as Source[];
export const version = /^[a-f0-9]{64}$/;
type Change = BackgroundSettings | { remove: true } | { dismiss: string };
type State = { data?: BackgroundHome; failed?: boolean; saving?: boolean };
const empty: State = {};
const server = () => empty;
const noop = () => () => {};

export function readTopics(value: string) {
  const topics = value.split(/[,\n]/u).map(value => value.trim().replace(/\s+/gu, " ")).filter(Boolean)
    .filter((topic, index, all) => all.findIndex(term => term.toLowerCase() === topic.toLowerCase()) === index);
  if (topics.length > 3 || !topics.every(topic => topic.length <= 52 && /\p{L}/u.test(topic) &&
    /^[\p{L}\p{N}\p{M} +&'’#-]+$/u.test(topic))) return;
  return topics;
}

function admitted(data: BackgroundHome, now: number) {
  const { settings, snapshot } = data;
  if (data.revision !== undefined && (typeof data.revision !== "string" || !/^[a-f0-9]{32}$/.test(data.revision))) throw Error();
  if (settings !== null && (!settings || typeof settings.enabled !== "boolean" ||
      !["daily", "weekends"].includes(settings.cadence) || typeof settings.timezone !== "string" ||
      !settings.sources || typeof settings.sources !== "object" || Array.isArray(settings.sources) ||
      !Array.isArray(settings.topics) || !settings.topics.every(t => typeof t === "string") ||
      readTopics(settings.topics.join(","))?.length !== settings.topics.length ||
      !Object.entries(settings.sources).every(([name, ver]) => keys.includes(name as Source) && typeof ver === "string" && version.test(ver))))
    throw Error();
  if (!settings?.enabled || !snapshot || !Number.isSafeInteger(snapshot.preparedAt) || !Number.isSafeInteger(snapshot.expiresAt) ||
      snapshot.preparedAt > now + 60000 || snapshot.expiresAt <= now) return { ...data, snapshot: null };
  const parsed = snapshotSchema.safeParse({ accounts: snapshot.accounts, updatedAt: new Date(snapshot.preparedAt).toISOString() });
  return { ...data, snapshot: { ...snapshot, accounts: parsed.success ? parsed.data.accounts : [],
    reads: readPool(snapshot.reads, now, settings.topics).filter(row => row.kind === "discovery") } };
}

// Scoped to the mounted owner's shell. Settings and Home share one request.
// No topic or snapshot is persisted in this browser or placed on the bus.
export function createBackgroundStore(owner: string, request: typeof fetch = fetch) {
  const listeners = new Set<() => void>();
  let state: State = empty, refreshing: AbortController | undefined, checked = 0;
  let channel: BroadcastChannel | undefined;
  let timer: ReturnType<typeof setInterval>;
  function publish(next: State) {
    state = next;
    listeners.forEach(fn => fn());
  }
  async function load(change?: Change): Promise<boolean> {
    if (!owner || state.saving || (!change && refreshing)) return false;
    refreshing?.abort();
    const controller = new AbortController();
    refreshing = controller;
    if (change) publish({ ...state, saving: true });
    try {
      const body = change && "enabled" in change && state.data?.revision
        ? { ...change, revision: state.data.revision } : change;
      const response = await request("/api/home/background", {
        method: change ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
        headers: { "X-Screenless-Owner": owner, ...(change && { "Content-Type": "application/json" }) },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]), cache: "no-store", redirect: "error",
      });
      if (response.status === 409 && change && !controller.signal.aborted) {
        // A different device changed the plan. Reload for review, without
        // retrying any write against the newer version.
        refreshing = undefined;
        publish(empty);
        await load();
        return false;
      }
      if (!response.ok) throw Error();
      const data = admitted(await response.json(), Date.now());
      if (controller.signal.aborted) return false;
      checked = Date.now();
      publish({ data });
      if (change) {
        try {
          // The panel may have unmounted while the server applied the change.
          const bus = channel ?? new BroadcastChannel("screenless:prepared:" + owner);
          bus.postMessage("changed");
          if (!channel) bus.close();
        } catch { /* Visibility refresh is also available. */ }
      }
      return true;
    } catch {
      if (!controller.signal.aborted) {
        checked = Date.now();
        // Discard prepared data after any failure. Keep the last known
        // controls available to retry a failed change in this session.
        publish({ failed: true, data: change && state.data ? { ...state.data, snapshot: null } : undefined });
      }
      return false;
    } finally {
      if (refreshing === controller) refreshing = undefined;
    }
  }
  function refresh() {
    if (!document.hidden && Date.now() - checked >= 60000) void load();
  }
  function invalidate() {
    if (state.saving) return;
    refreshing?.abort();
    refreshing = undefined;
    checked = 0;
    publish(empty);
    refresh();
  }
  return {
    snapshot: () => state, load,
    subscribe(fn: () => void) {
      listeners.add(fn);
      if (listeners.size === 1) {
        try {
          channel = new BroadcastChannel("screenless:prepared:" + owner);
          channel.onmessage = invalidate;
        } catch { /* Visibility refresh is also available. */ }
        document.addEventListener("visibilitychange", refresh);
        window.addEventListener("online", invalidate);
        timer = setInterval(() => { if (state.data?.settings?.enabled) refresh(); }, 10 * 60000);
        refresh();
      }
      return () => {
        listeners.delete(fn);
        if (!listeners.size) {
          if (!state.saving) { refreshing?.abort(); refreshing = undefined; }
          clearInterval(timer);
          channel?.close();
          channel = undefined;
          document.removeEventListener("visibilitychange", refresh);
          window.removeEventListener("online", invalidate);
        }
      };
    },
  };
}

export function useBackground() {
  const { homeCache, settings } = useHost();
  const store = settings.ready ? homeCache?.background : undefined;
  const state = useSyncExternalStore(store?.subscribe ?? noop, store?.snapshot ?? server, server);
  return { ...state, load: store?.load };
}

// Pending local app refresh may use a prepared source only when both the
// server account version and this device's original selection still agree.
export function preparedAccounts(host: Host, background: BackgroundHome | undefined, now: number) {
  const { connections, settings, owner } = host;
  const plan = background?.settings;
  const snapshot = background?.snapshot;
  if (!plan?.enabled || !snapshot || snapshot.expiresAt <= now || !settings.prefs.tools.composio ||
      !host.integrations || !connections.enabled || connections.owner !== owner || connections.error ||
      connections.homeError || !connections.loading || connections.updatedAt) return;
  let local;
  try {
    const raw = localStorage.getItem("screenless:home-apps:v1:" + owner);
    local = raw === null ? null : JSON.parse(raw);
    if (raw !== null && !Array.isArray(local?.apps)) return;
  } catch { return; }
  const accounts = snapshot.accounts.filter(account => {
    const source = account.toolkit as Source;
    if (!account.connected || !account.home || account.error || !account.glance || !account.accountVersion ||
        plan.sources[source] !== account.accountVersion || connections.disconnecting === source ||
        (account.accountCount ?? 1) !== 1 || (local && !local.apps.includes(source))) return false;
    if (["googletasks", "todoist", "gmail"].includes(source) && local?.[source + "Version"] !== account.accountVersion) return false;
    return !connections.accounts.length || connections.accounts.some(live => live.toolkit === account.toolkit && live.home &&
      live.connected && !live.error && live.accountVersion === account.accountVersion && (live.accountCount ?? 1) === 1);
  });
  return { accounts, preparedAt: snapshot.preparedAt };
}

// Compare two authenticated views of the same occurrence, never titles or
// list positions alone. An expired preview, ambiguous recurring link or
// account change is insufficient evidence that an event moved.
export function previousStart(host: Host, background: BackgroundHome | undefined,
  meeting: import("./attention").Attention, now: number) {
  const { settings: plan, snapshot } = background ?? {};
  if (!plan?.enabled || !snapshot || snapshot.expiresAt <= now || meeting.kind !== "meeting" ||
      meeting.preparedAt || !meeting.at || !meeting.url || meeting.toolkit !== "googlecalendar") return;
  const { connections, owner } = host;
  const version = plan.sources.googlecalendar;
  const updated = Date.parse(connections.updatedAt ?? "");
  if (!version || owner !== connections.owner || !connections.enabled || !host.integrations ||
      !host.settings.prefs.tools.composio || connections.disconnecting === "googlecalendar" ||
      connections.error || connections.homeError || !(updated > snapshot.preparedAt && updated <= now + 60000) ||
      now - updated > 600000) return;
  try {
    const url = new URL(meeting.url);
    if (url.protocol !== "https:" || !["www.google.com","calendar.google.com"].includes(url.hostname) ||
      !url.searchParams.get("eid")) return;
  } catch { return; }
  function uniqueStart(accounts: NonNullable<typeof snapshot>["accounts"]) {
    const rows = accounts.filter(a => a.toolkit === "googlecalendar" && a.accountVersion === version &&
      a.home && a.connected && !a.error && (a.accountCount ?? 1) === 1)
      .flatMap(a => a.glance?.items ?? []).filter(item => item.url === meeting.url);
    const item = rows[0];
    if (rows.length !== 1 || item.label !== meeting.title || !item.at || !/(Z|[+-]\d\d:\d\d)$/.test(item.at)) return;
    return Date.parse(item.at);
  }
  const before = uniqueStart(snapshot.accounts);
  if (!before || !Number.isFinite(before) || uniqueStart(connections.cards) !== meeting.at ||
      new Date(before).toDateString() !== new Date(meeting.at).toDateString() ||
      Math.abs(before - meeting.at) < 60000) return;
  return before;
}
