import { z } from "zod";
import type { CatalogResponse, ConnectionAccount, ConnectionsResponse } from "@/server/connections";

const optionalText = z.string().optional();
const accountVersion = z.string().regex(/^[a-f0-9]{64}$/);
const optIn = ["gmail", "googletasks", "todoist"] as const;
type Versions = Partial<Record<`${typeof optIn[number]}Version`, string>>;
function versionKey(toolkit: string): keyof Versions | undefined {
  const app = optIn.find(value => value === toolkit);
  if (app) return `${app}Version`;
}
const preferenceSchema = z.object({
  apps: z.array(z.enum(["googlecalendar", "spotify", "youtube", ...optIn])).max(6),
  gmailVersion: accountVersion.optional(), googletasksVersion: accountVersion.optional(), todoistVersion: accountVersion.optional(),
});
export const snapshotSchema = z.object({
  updatedAt: z.iso.datetime(),
  accounts: z.array(z.object({
    toolkit: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().min(1),
    connected: z.boolean(),
    accountCount: z.number().int().nonnegative().optional(),
    accountVersion: accountVersion.optional(),
    home: z.boolean().optional(),
    signInUnavailable: optionalText,
    error: optionalText,
    glance: z.object({
      title: z.string(),
      items: z.array(z.object({
        artwork: z.string().regex(/^https:\/\/i\.scdn\.co\/image\/[a-z0-9]{16,100}$/i).optional(),
        label: z.string(), detail: optionalText, at: optionalText, endsAt: optionalText, url: optionalText,
      })),
      empty: optionalText,
    }).optional(),
  })),
});

const catalogSchema = z.object({ apps: z.array(z.object({ toolkit: z.string().regex(/^[a-zA-Z0-9_-]+$/), name: z.string().min(1), description: optionalText })), nextCursor: optionalText });
type Card = ConnectionAccount & { id: string };
type Authorization = { toolkit: string; stage: "opening" | "waiting"; link?: string };
type Snapshot = {
  accounts: ConnectionAccount[];
  cards: Card[];
  loading: boolean;
  updatedAt: string | null;
  error: string | null;
  authorization: Authorization | null;
  authError: string | null;
  homeError: string | null;
  featured: CatalogResponse | null;
  featuredLoading: boolean;
  featuredError: string | null;
  catalog: CatalogResponse | null;
  catalogLoading: boolean;
  catalogSearch: string | null;
  catalogError: string | null;
  disconnecting: string | null;
};

const empty: Snapshot = {
  accounts: [], cards: [], loading: false, updatedAt: null, error: null, authorization: null, authError: null,
  featured: null, featuredLoading: false, featuredError: null,
  catalog: null, catalogLoading: false, catalogSearch: null, catalogError: null, disconnecting: null, homeError: null,
};

class Unavailable extends Error {
  readonly accessLost: boolean;
  constructor(message: string, accessLost = false) { super(message); this.accessLost = accessLost; }
}

function message(error: unknown) {
  if (error instanceof Unavailable) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "Your apps took too long to respond. Try again.";
  return "Couldn’t reach your apps. Check your connection and try again.";
}

export function verifiedLink(raw: unknown) {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !url.pathname.startsWith("/link/")) return null;
    return ["connect.composio.dev", "app.composio.dev"].includes(url.hostname) ? url.href : null;
  } catch { return null; }
}

// Keep provider data and temporary authorization links in this owner view only.
export function createConnections(enabled: boolean, send = fetch, owner?: string) {
  let state = empty;
  const preferenceKey = owner ? "screenless:home-apps:v1:" + owner : undefined;
  let home: ({ apps: string[] } & Versions) | undefined;
  const listeners = new Set<() => void>();
  let active: AbortController | null = null;
  let signingIn: AbortController | null = null;
  let featuring: AbortController | null = null;
  let browsing: AbortController | null = null;
  let removing: AbortController | null = null;
  let lastFullUpdate: number | undefined;
  let nextPoll = 0;
  let timedOutToolkit: string | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  function update(changes: Partial<Snapshot>) {
    state = { ...state, ...changes };
    listeners.forEach(listener => listener());
  }

  function clearPrivateState(reason?: string) {
    active?.abort(); active = null;
    featuring?.abort(); featuring = null;
    browsing?.abort(); browsing = null;
    removing?.abort(); removing = null;
    signingIn?.abort(); signingIn = null;
    clearTimeout(timeout);
    lastFullUpdate = undefined;
    timedOutToolkit = undefined;
    nextPoll = Date.now() + 5 * 60000;
    update({ ...empty, error: reason ?? null });
  }

  function readHome() {
    if (!preferenceKey) return;
    try {
      const value = localStorage.getItem(preferenceKey);
      if (value === null) home = undefined;
      else {
        // Legacy comma-separated preferences didn't identify a particular inbox.
        const saved = preferenceSchema.parse(value.startsWith("{") ? JSON.parse(value) : { apps: value ? value.split(",") : [] });
        home = homeSelection(saved.apps, saved);
      }
      if (state.homeError) update({ homeError: null });
    } catch {
      home = { apps: [] };
      update({ homeError: "Couldn’t read your Home settings. App cards are hidden." });
    }
  }

  function visibleOnHome(app: ConnectionAccount) {
    const key = versionKey(app.toolkit);
    if (key) return app.connected && (app.accountCount ?? 1) === 1 && !!home?.[key] && app.accountVersion === home[key];
    if (app.home === undefined) return undefined;
    return home?.apps.includes(app.toolkit) ?? true;
  }

  function applyHome() {
    active?.abort();
    active = null;
    const accounts = state.accounts.map(app => {
      const show = visibleOnHome(app);
      return { ...app, home: show, ...(!show && { glance: undefined }) };
    });
    // Remove hidden data immediately, even if the next request fails.
    update({ accounts, loading: false, cards: state.cards.filter(card => accounts.some(app => app.toolkit === card.id && app.home)) });
    void refresh();
  }

  function homeSelection(apps: string[], versions: Versions) {
    const accepted: Versions = {};
    const enabled = apps.filter(toolkit => {
      const key = versionKey(toolkit);
      if (!key) return true;
      if (!versions[key]) return false;
      accepted[key] = versions[key];
      return true;
    });
    return { apps: enabled, ...accepted };
  }

  function saveHome(apps: string[], versions: Versions) {
    home = homeSelection(apps, versions);
    try {
      if (preferenceKey) localStorage.setItem(preferenceKey, JSON.stringify(home));
      update({ homeError: null });
    } catch {
      update({ homeError: "Couldn’t save your Home settings. This change lasts until you reload." });
    }
  }

  function forgetConsent(toolkit: string) {
    const key = versionKey(toolkit);
    if (key && home?.[key]) saveHome(home.apps.filter(app => app !== toolkit), home);
  }

  function setHome(toolkit: string, visible: boolean) {
    const app = state.accounts.find(item => item.toolkit === toolkit);
    if (!enabled || removing || !app?.connected || (app.accountCount ?? 1) !== 1 || app.home === undefined || app.home === visible) return;
    const key = versionKey(toolkit);
    if (key && visible && !app.accountVersion) {
      update({ homeError: "Refresh your apps to verify this account before showing it on Home." });
      return;
    }
    const apps = new Set(home?.apps ?? state.accounts.filter(item => item.home).map(item => item.toolkit));
    if (visible) apps.add(toolkit);
    else apps.delete(toolkit);
    const versions: Versions = { ...home };
    if (key) versions[key] = app.accountVersion;
    saveHome([...apps], versions);
    applyHome();
  }

  async function request(signal: AbortSignal, params?: RequestInit, query = "") {
    const response = await send("/api/connections" + query, {
      credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]), ...params,
      headers: { ...params?.headers, ...(owner && { "X-Screenless-Owner": owner }) },
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const reason = typeof data?.error === "string" ? data.error : "Couldn’t load your apps. Try again.";
      throw new Unavailable(reason, response.status === 401 || response.status === 403);
    }
    return data;
  }

  async function refresh(listOnly = false) {
    if (!enabled || active || removing) return;
    const controller = active = new AbortController();
    update({ loading: true });
    let verifyGlances = false;
    try {
      const query = listOnly ? "?list=1" : !home ? "" : "?home=" + encodeURIComponent(home.apps.join(",")) +
        optIn.map(toolkit => {
          const key = `${toolkit}Version` as const;
          return home?.[key] ? "&" + key + "=" + home[key] : "";
        }).join("");
      const data = await request(controller.signal, undefined, query);
      if (active !== controller) return;
      const parsed = snapshotSchema.safeParse(data);
      if (!parsed.success || new Set(parsed.data.accounts.map(app => app.toolkit)).size !== parsed.data.accounts.length) {
        throw new Unavailable("Your apps returned an unexpected response. Try again.");
      }
      const { accounts: fetched, updatedAt }: ConnectionsResponse = parsed.data;
      for (const toolkit of optIn) {
        if (!fetched.some(app => app.toolkit === toolkit && visibleOnHome(app))) forgetConsent(toolkit);
      }
      const accounts = fetched.map(app => {
        const show = visibleOnHome(app);
        if (!listOnly) return show === false ? { ...app, home: false, glance: undefined } : app;
        const old = state.accounts.find(item => item.toolkit === app.toolkit);
        // A single active account can be replaced without changing the count.
        const preview = show && app.connected && !app.error && (app.accountCount ?? 1) === 1;
        if (preview && app.accountVersion && old?.connected && old.accountVersion === app.accountVersion) {
          return { ...app, home: show, glance: old.glance, error: old.error };
        }
        if (preview) verifyGlances = true;
        return { ...app, home: show, glance: undefined };
      });
      const cards = accounts.filter(app => app.connected && app.home !== false && (app.glance || app.error && app.home))
        .map(app => ({ ...app, id: app.toolkit }));
      const waiting = state.authorization?.stage === "waiting" ? state.authorization.toolkit : timedOutToolkit;
      const confirmed = waiting && accounts.some(app => app.connected && app.toolkit === waiting);
      if (confirmed) { clearTimeout(timeout); timedOutToolkit = undefined; verifyGlances = listOnly; }
      if (!listOnly) {
        lastFullUpdate = Date.now();
        nextPoll = lastFullUpdate + 5 * 60000;
      }
      update({ accounts, cards, ...(!listOnly && { updatedAt, error: null }), ...(confirmed && { authorization: null, authError: null }) });
    } catch (error) {
      if (active !== controller) return;
      const lost = error instanceof Unavailable && error.accessLost;
      if (lost) clearPrivateState(message(error));
      else {
        if (!listOnly) nextPoll = Date.now() + 60000;
        update({ error: message(error) });
      }
    } finally {
      if (active === controller) {
        active = null;
        update({ loading: false });
        if (verifyGlances) void refresh();
      }
    }
  }

  function cancel() {
    signingIn?.abort();
    signingIn = null;
    timedOutToolkit = undefined;
    clearTimeout(timeout);
    update({ authorization: null, authError: null });
  }

  async function connect(toolkit: string) {
    const account = state.accounts.find(app => app.toolkit === toolkit)
      ?? state.featured?.apps.find(app => app.toolkit === toolkit)
      ?? state.catalog?.apps.find(app => app.toolkit === toolkit);
    if (!enabled || state.authorization || removing || !account || state.accounts.some(app => app.toolkit === toolkit && (app.connected || app.signInUnavailable))) return;
    const controller = signingIn = new AbortController();
    timedOutToolkit = undefined;
    update({ authorization: { toolkit, stage: "opening" }, authError: null });
    // Safari only allows a new tab during the click. If blocked, the owner
    // gets the verified authorization link in place of the Connect button.
    let tab: Window | null = null;
    try {
      tab = window.open("about:blank", "_blank");
      if (tab) {
        tab.opener = null;
        // Show immediate feedback while the server prepares a one-use link.
        if (tab.document?.body) {
          const doc = tab.document;
          doc.title = "Connecting to " + account.name + "…";
          doc.documentElement.style.colorScheme = "light dark";
          doc.body.style.cssText = "display:grid;place-content:center;min-height:100dvh;margin:0";
          const progress = doc.createElement("progress");
          progress.setAttribute("aria-label", doc.title);
          doc.body.append(progress);
        }
      }
    } catch { tab = null; }
    const closeBlank = () => {
      try { if (tab && !tab.closed && tab.location.href === "about:blank") tab.close(); }
      catch { /* The tab has navigated away. */ }
    };
    controller.signal.addEventListener("abort", closeBlank, { once: true });
    try {
      const data = await request(controller.signal, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolkit }),
      });
      if (signingIn !== controller) return;
      const url = verifiedLink(data?.connectUrl);
      if (!url) throw new Unavailable("Couldn’t verify this sign-in link. Try connecting again.");
      let link: string | undefined = url;
      try {
        if (tab && !tab.closed && tab.location.href === "about:blank") {
          tab.location.replace(url);
          link = undefined;
        }
      } catch { closeBlank(); }
      update({ authorization: { toolkit, stage: "waiting", link } });
      timeout = setTimeout(() => {
        timedOutToolkit = toolkit;
        update({ authorization: null, authError: "Sign-in wasn’t confirmed. Refresh to check your apps or connect again." });
      }, 5 * 60000);
    } catch (error) {
      if (signingIn !== controller) return;
      closeBlank();
      if (error instanceof Unavailable && error.accessLost) {
        clearPrivateState(message(error));
      } else update({ authorization: null, authError: message(error) });
    } finally {
      if (signingIn === controller) signingIn = null;
    }
  }

  // Fetch editorial picks when the gallery opens, separately from transient
  // searches so typing cannot cancel the initial catalog or strand a Connect action.
  async function discover() {
    if (!enabled || featuring) return;
    const controller = featuring = new AbortController();
    update({ featuredLoading: true, featuredError: null });
    try {
      const data = catalogSchema.parse(await request(controller.signal, undefined, "?catalog=1&featured=1"));
      if (controller === featuring) update({ featured: data });
    } catch (error) {
      if (controller !== featuring) return;
      if (error instanceof Unavailable && error.accessLost) clearPrivateState(message(error));
      else update({ featuredError: message(error) });
    } finally {
      if (controller === featuring) { featuring = null; update({ featuredLoading: false }); }
    }
  }

  async function browse(search = "", cursor?: string) {
    if (!enabled) return;
    if (cursor && (search !== state.catalogSearch || state.catalog?.nextCursor !== cursor)) return;
    browsing?.abort();
    const controller = browsing = new AbortController();
    update({ catalogLoading: true, catalogSearch: search, catalogError: null, ...(!cursor && { catalog: null }) });
    const query = new URLSearchParams({ catalog: "1", search });
    if (cursor) query.set("cursor", cursor);
    try {
      const data = catalogSchema.parse(await request(controller.signal, undefined, "?" + query));
      if (browsing !== controller) return;
      const apps = [...(cursor ? state.catalog?.apps ?? [] : []), ...data.apps];
      update({ catalog: { apps: Array.from(new Map(apps.map(app => [app.toolkit, app])).values()), nextCursor: data.nextCursor } });
    } catch (error) {
      if (browsing === controller) {
        if (error instanceof Unavailable && error.accessLost) clearPrivateState(message(error));
        else update({ catalogError: message(error) });
      }
    } finally {
      if (browsing === controller) { browsing = null; update({ catalogLoading: false }); }
    }
  }

  async function disconnect(toolkit: string) {
    if (!enabled || removing || state.authorization || !state.accounts.some(app => app.toolkit === toolkit && (app.connected || app.error))) return;
    active?.abort(); active = null;
    const controller = removing = new AbortController();
    update({ disconnecting: toolkit, authError: null, loading: false });
    try {
      const data = await request(controller.signal, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ disconnect: toolkit }) });
      if (removing !== controller) return;
      if (data?.disconnected !== true) throw new Unavailable("Couldn’t confirm disconnection. Refresh to check.");
      // A future connection may point to a different account.
      forgetConsent(toolkit);
      update({ accounts: state.accounts.map(app => app.toolkit === toolkit ? { toolkit, name: app.name, connected: false, accountCount: 0 } : app), cards: state.cards.filter(app => app.toolkit !== toolkit) });
    } catch (error) {
      if (removing === controller) {
        if (error instanceof Unavailable && error.accessLost) clearPrivateState(message(error));
        else update({ authError: message(error) });
      }
    } finally {
      if (removing === controller) { removing = null; update({ disconnecting: null }); void refresh(); }
    }
  }

  function subscribe(listener: () => void) {
    if (!enabled) return () => {};
    listeners.add(listener);
    if (listeners.size === 1) readHome();
    function syncHome(event: StorageEvent) {
      if (preferenceKey && (event.key === preferenceKey || event.key === null)) {
        readHome();
        applyHome();
      }
    }
    function check() {
      if (document.hidden || state.authorization?.stage === "opening") return;
      if (state.error || lastFullUpdate === undefined || Date.now() - lastFullUpdate >= 60000) void refresh();
      else if (state.authorization || (owner && state.accounts.length)) void refresh(true);
    }
    // Coalesce initial subscriptions during Strict Mode's setup check.
    queueMicrotask(() => { if (listeners.has(listener)) void refresh(); });
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    window.addEventListener("storage", syncHome);
    document.addEventListener("visibilitychange", check);
    const poll = setInterval(() => {
      if (state.authorization || Date.now() >= nextPoll) check();
    }, 15000);
    return () => {
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      window.removeEventListener("storage", syncHome);
      document.removeEventListener("visibilitychange", check);
      clearInterval(poll);
      listeners.delete(listener);
      if (!listeners.size) clearPrivateState();
    };
  }

  return { subscribe, getSnapshot: () => state, getServerSnapshot: () => empty, refresh, connect, cancel, discover, browse, disconnect, setHome };
}
