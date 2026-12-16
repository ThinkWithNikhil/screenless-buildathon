import type { D1Database } from "@cloudflare/workers-types";
import { isYouTubeQuotaError, readOnlyPolicy, toolkitKey, youtubeQuotaMessage } from "../lib/tools/composio-policy.mjs";

// Owner-scoped Composio v3.1 calls. Only static, read-only tool names and
// arguments from this module can run here. No model or conversation is involved.
export type GlanceItem = { label: string; detail?: string; at?: string; endsAt?: string; url?: string; artwork?: string };
export type ConnectionAccount = {
  toolkit: string;
  name: string;
  connected: boolean;
  accountCount?: number;
  // Identifies replacements without sending provider account IDs to the browser.
  accountVersion?: string;
  // Only apps offering a Home card include this flag.
  home?: boolean;
  signInUnavailable?: string;
  error?: string;
  glance?: { title: string; items: GlanceItem[]; empty?: string };
};
export type CatalogApp = { toolkit: string; name: string; description?: string };
export type CatalogResponse = { apps: CatalogApp[]; nextCursor?: string };
export type ConnectionsResponse = { accounts: ConnectionAccount[]; updatedAt: string };

type Json = Record<string, unknown>;
type Glance = NonNullable<ConnectionAccount["glance"]>;
type Integration = {
  name: string;
  tool: string;
  args: () => Json;
  render: (data: unknown) => Glance;
};

class ConnectionError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

function object(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function label(value: unknown) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 180) : "";
}

function safeLink(value: unknown, ...hosts: string[]) {
  if (typeof value !== "string" || value.length > 4096 || !URL.canParse(value)) return;
  const url = new URL(value);
  if (url.protocol === "https:" && !url.port && !url.username && !url.password &&
    hosts.includes(url.hostname)) return url.href;
}

function spotifyTrackUrl(track: Json) {
  if (track.is_local || track.is_playable === false) return;
  const url = safeLink(object(track.external_urls).spotify, "open.spotify.com");
  const path = url ? new URL(url).pathname.match(/^\/(?:intl-[a-z]{2}\/)?track\/([a-zA-Z0-9]+)\/?$/) : undefined;
  const id = path?.[1] ?? (typeof track.id === "string" && /^[a-zA-Z0-9]{22}$/.test(track.id)
    ? track.id : label(track.uri).match(/^spotify:track:([a-zA-Z0-9]{22})$/)?.[1]);
  if (id) return "https://open.spotify.com/track/" + id;
}

// Preserve the original square art and its attribution link. Never accept
// an arbitrary image host, tracking query, redirect or embedded credentials.
function spotifyArtwork(track: Json) {
  const images = object(track.album).images;
  if (!Array.isArray(images)) return;
  const covers = images.slice(0, 8).map(object).filter(image =>
    typeof image.url === "string" && /^https:\/\/i\.scdn\.co\/image\/[a-z0-9]{16,100}$/i.test(image.url) &&
    image.height === image.width && typeof image.width === "number" && image.width > 0);
  return covers.sort((a,b) => Math.abs(Number(a.width) - 300) - Math.abs(Number(b.width) - 300))[0]?.url as string | undefined;
}

function list(data: unknown, key: string) {
  const items = Array.isArray(data) ? data : object(data)[key];
  if (!Array.isArray(items)) throw new ConnectionError("Couldn’t read the list from this app.");
  return items.map(object);
}

function iso(value: unknown, floating = false) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) return;
  if (value.length > 10 && !floating && !/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return;
  return value;
}

function titled<T extends GlanceItem>(title: string, items: T[], empty: string) {
  if (!items.length) return { title, items, empty };
  const readable = items.filter(item => item.label);
  if (!readable.length) throw new ConnectionError("Some results could not be read.");
  return { title, items: readable.slice(0, 3) };
}

// Retain provider order within each group. A repeat play, an empty playlist
// or a missing deep link shouldn't displace another playable choice.
function mediaPreview(items: GlanceItem[]) {
  const distinct = new Map<string, GlanceItem>();
  for (const item of items) {
    const key = JSON.stringify([item.url ?? item.detail, item.label]);
    if (!distinct.has(key)) distinct.set(key, item);
  }
  return [...distinct.values()].sort((a, b) => Number(!!b.url) - Number(!!a.url));
}

// Reference: https://docs.composio.dev/toolkits/<toolkit>.md
const integrations = new Map<string, Integration>([
  ["googlecalendar", {
    name: "Google Calendar",
    tool: "GOOGLECALENDAR_EVENTS_LIST",
    args: () => {
      const now = Date.now();
      return {
        calendarId: "primary", singleEvents: true, orderBy: "startTime", maxResults: 6,
        timeMin: new Date(now).toISOString(), timeMax: new Date(now + 7 * 86400000).toISOString(),
        fields: "items(status,summary,start,end,htmlLink),nextPageToken",
      };
    },
    render(data) {
      const events = list(data, "items").filter(event => event.status !== "cancelled");
      if (!events.length && object(data).nextPageToken) throw new ConnectionError("Calendar returned an incomplete page.");
      const entries = events.flatMap(event => {
        const start = object(event.start);
        const at = iso(start.dateTime ?? start.date);
        if (!at) return [];
        // Google uses an exclusive end date for all-day events. Never infer
        // a duration when a provider omits the end or changes its precision.
        const end = object(event.end);
        const until = iso(at.length === 10 ? end.date : end.dateTime);
        const endsAt = until && (until.length === 10) === (at.length === 10) &&
          Date.parse(until) > Date.parse(at) ? until : undefined;
        return [{
          label: label(event.summary) || "Untitled event", at, endsAt, detail: at.length === 10 ? "All day" : undefined,
          url: safeLink(event.htmlLink, "calendar.google.com", "www.google.com"),
        }];
      });
      if (events.length && !entries.length) throw new ConnectionError("Calendar returned an unreadable time.");
      // All-day entries often come first. Preserve the next two timed events
      // for overlap detection and leave a slot for the earliest other event.
      const horizon = Date.now() + 86400000;
      const timed = entries.filter(item => item.at.length > 10 && Date.parse(item.at) <= horizon).slice(0, 2);
      const picks = [...new Set([...timed, ...entries])].slice(0, 3);
      return titled("Up next", entries.filter(item => picks.includes(item)), "No events in the next 7 days.");
    },
  }],
  ["spotify", {
    name: "Spotify",
    tool: "SPOTIFY_GET_RECENTLY_PLAYED_TRACKS",
    args: () => ({ limit: 6 }),
    render(data) {
      const tracks = list(data, "items").map(item => {
        const track = object(item.track);
        const artists = Array.isArray(track.artists) ? track.artists.map(a => label(object(a).name)).filter(Boolean) : [];
        const url = spotifyTrackUrl(track);
        return {
          label: label(track.name),
          detail: label(artists.join(", ")),
          url, artwork: url && spotifyArtwork(track),
        };
      });
      return titled("Recently played", mediaPreview(tracks), "No recent tracks.");
    },
  }],
  ["youtube", {
    name: "YouTube",
    tool: "YOUTUBE_LIST_USER_PLAYLISTS",
    args: () => ({ part: "id,snippet,contentDetails", maxResults: 6 }),
    render(data) {
      const empty = (item: Json) => Number(object(item.contentDetails).itemCount === 0);
      const playlists = list(data, "items").sort((a, b) => empty(a) - empty(b)).map(item => {
        const count = object(item.contentDetails).itemCount;
        return {
          label: label(object(item.snippet).title),
          detail: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ?
            count + (count === 1 ? " video" : " videos") : undefined,
          url: typeof item.id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(item.id) ?
            "https://www.youtube.com/playlist?list=" + item.id : undefined,
        };
      });
      return titled("Your playlists", mediaPreview(playlists), "No playlists in your channel.");
    },
  }],
  ["gmail", {
    name: "Gmail",
    tool: "GMAIL_GET_LABEL",
    args: () => ({ id: "INBOX", user_id: "me" }),
    render(data) {
      const count = object(data).messagesUnread;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        throw new ConnectionError("Gmail didn’t return an unread count.");
      }
      return { title: "Inbox", items: [{
        label: String(count), detail: count === 1 ? "unread message" : "unread messages",
        url: "https://mail.google.com/",
      }] };
    },
  }],
]);

// Tasks stay in the managed catalog. Linking an account never enables Home
// reads. Discard notes, linked emails, project metadata and provider IDs.
function taskPreview(data: unknown, google: boolean): Glance {
  const page = object(data);
  // Google's native Tasks resource uses items. Some connector versions
  // return tasks instead, while Todoist v1 returns results.
  const rows = google && page.kind === "tasks#tasks" && page.items === undefined && page.tasks === undefined
    ? [] : list(data, Array.isArray(page.tasks) ? "tasks" : google ? "items" : "results");
  const tasks = rows.flatMap(task => {
    if (task.deleted || task.hidden || task.completed || task.is_deleted || task.checked || task.is_completed || task.completed_at ||
        (google && task.status !== "needsAction")) return [];
    // Google stores a scheduled day at midnight UTC, not an instant. Todoist
    // also supports floating local times and an independent hard deadline.
    const due = object(task.due);
    const scheduled = google ? iso(task.due)?.slice(0, 10) : iso(due.datetime ?? due.date, !due.timezone);
    const deadline = !google && iso(object(task.deadline).date);
    const hard = deadline && (!scheduled || deadline < scheduled.slice(0, 10) || deadline === scheduled);
    const at = hard ? deadline : scheduled;
    if (!at) return [];
    const url = google ? safeLink(task.webViewLink, "tasks.google.com") :
      typeof task.id === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(task.id) ? "https://app.todoist.com/app/task/" + task.id : undefined;
    return [{ label: label(google ? task.title : task.content), at, detail: hard ? "Deadline" : "Scheduled", url }];
  });
  if (!tasks.length && (page.nextPageToken || page.next_cursor))
    throw new ConnectionError("This app returned an incomplete task list.");
  // An upcoming time should survive a full day of untimed tasks. Compare
  // dates by day so tomorrow doesn't move ahead of today in the evening.
  const now = Date.now();
  const today = Math.floor(now / 86400000) * 86400000;
  const distance = (at: string) => at.length === 10 ?
    Math.abs(Date.parse(at) - today) + 90 * 60000 : Math.abs(Date.parse(at) - now);
  tasks.sort((a, b) => distance(a.at) - distance(b.at));
  const preview = titled(google ? "My Tasks" : "Open tasks", tasks, "No scheduled tasks in this preview.");
  preview.items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return preview;
}

// https://docs.composio.dev/toolkits/googletasks.md and /toolkits/todoist.md
const taskIntegrations = new Map<string, Integration>([
  ["googletasks", {
    name: "Google Tasks", tool: "GOOGLETASKS_LIST_TASKS",
    args: () => ({
      tasklist_id: "@default", showCompleted: false, showDeleted: false, showHidden: false, maxResults: 50,
      dueMin: new Date(Date.now() - 8 * 86400000).toISOString(),
      dueMax: new Date(Date.now() + 8 * 86400000).toISOString(),
    }),
    render: data => taskPreview(data, true),
  }],
  ["todoist", {
    name: "Todoist", tool: "TODOIST_FILTER_TASKS",
    args: () => ({ query: "overdue | 7 days | deadline before: in 7 days", lang: "en", limit: 50 }),
    render: data => taskPreview(data, false),
  }],
]);

// Ordered discovery candidates only. Composio determines which can sign in.
// Home apps are already supplied by the account overview.
const featured = new Map([
  ["notion", "Notion"], ["googledrive", "Google Drive"], ["slack", "Slack"], ["linear", "Linear"],
  ["github", "GitHub"], ["todoist", "Todoist"], ["figma", "Figma"], ["googledocs", "Google Docs"],
  ["googlesheets", "Google Sheets"], ["discord", "Discord"], ["dropbox", "Dropbox"], ["trello", "Trello"],
  ["asana", "Asana"], ["airtable", "Airtable"], ["canva", "Canva"], ["linkedin", "LinkedIn"],
  ["reddit", "Reddit"], ["pinterest", "Pinterest"], ["outlook", "Outlook"], ["microsoft_teams", "Microsoft Teams"],
  ["zoom", "Zoom"], ["calendly", "Calendly"], ["jira", "Jira"], ["clickup", "ClickUp"],
  ["miro", "Miro"], ["googlephotos", "Google Photos"], ["googletasks", "Google Tasks"], ["instagram", "Instagram"],
]);

type Call = (path: string, body?: Json, method?: "DELETE") => Promise<Json>;
const origin = "https://backend.composio.dev/api/v3.1";

function provider(signal: AbortSignal, fetcher: typeof fetch, key?: string): Call {
  return async (path, body, method) => {
    if (!key) throw new ConnectionError("Set COMPOSIO_API_KEY on the server to connect apps.", 503);
    let response: Response;
    try {
      response = await fetcher(origin + path, {
        method: method ?? (body ? "POST" : "GET"), cache: "no-store", redirect: "error", signal,
        headers: { "x-api-key": key, "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch {
      if (signal.aborted) throw new ConnectionError("Connection check timed out. Try again.", 504);
      throw new ConnectionError("Couldn’t reach Composio. Try again.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if ([401, 403].includes(response.status)) throw new ConnectionError("Check Composio access and app permissions.");
      if (response.status === 429) throw new ConnectionError("Composio is busy. Try again later.", 429);
      throw new ConnectionError("Composio returned HTTP " + response.status + ". Try again.");
    }
    try { return object(await response.json()); }
    catch { throw new ConnectionError("Couldn’t read the Composio response."); }
  };
}

// The account API can return credentials and private connection metadata.
// Extract only what is needed for the allowlisted reads and discard the rest.
async function accountsFor(call: Call, userId: string, onlyToolkit?: string) {
  const active = new Map<string, string>();
  const reconnect = new Set<string>();
  const all = new Map<string, string[]>();
  const counts = new Map<string, number>();
  let spotifyGrant: string | undefined;
  const query = new URLSearchParams({ user_ids: userId, account_type: "PRIVATE", limit: "100", order_by: "updated_at", order_direction: "desc" });
  if (onlyToolkit) query.set("toolkit_slugs", onlyToolkit);
  for (let page = 0; page < 5; page++) {
    const result = await call("/connected_accounts?" + query);
    if (!Array.isArray(result.items)) throw new ConnectionError("Couldn’t verify connected accounts.");
    for (const value of result.items) {
      const account = object(value);
      // v3.1 may omit experimental fields. The server-side PRIVATE filter is
      // always applied, and a conflicting sharing model must never be used.
      const sharing = object(account.experimental).account_type;
      if (account.user_id !== userId || (sharing !== undefined && sharing !== "PRIVATE") ||
          (account.account_type !== undefined && account.account_type !== "PRIVATE")) continue;
      const toolkit = toolkitKey(object(account.toolkit).slug);
      if (!toolkit || (onlyToolkit && toolkit !== onlyToolkit)) continue;
      if (typeof account.id !== "string" || !/^ca_[A-Za-z0-9_-]+$/.test(account.id)) {
        if (account.status === "ACTIVE") throw new ConnectionError("Couldn’t verify the linked account.");
        continue;
      }
      const ids = all.get(toolkit) ?? [];
      if (ids.includes(account.id)) continue;
      ids.push(account.id); all.set(toolkit, ids);
      if (account.status === "ACTIVE" && !account.is_disabled && !object(account.auth_config).is_disabled) {
        // Callers may only use this ID if the count is exactly one.
        if (!active.has(toolkit)) active.set(toolkit, account.id);
        const config = object(account.auth_config).id;
        if (toolkit === "spotify" && typeof config === "string") spotifyGrant = config;
        counts.set(toolkit, (counts.get(toolkit) ?? 0) + 1);
      } else if (["EXPIRED", "INACTIVE", "FAILED", "REVOKED"].includes(String(account.status)) ||
                 account.is_disabled || object(account.auth_config).is_disabled) {
        reconnect.add(toolkit);
      }
    }
    if (!result.next_cursor) return { active, reconnect, all, counts, spotifyGrant };
    if (typeof result.next_cursor !== "string") break;
    query.set("cursor", result.next_cursor);
  }
  throw new ConnectionError("Composio returned an incomplete account list.");
}

export async function privateAccountId(slug: string, userId: string, signal: AbortSignal, fetcher: typeof fetch, key: string) {
  const toolkit = toolkitKey(slug);
  if (!toolkit) return;
  const { active, counts } = await accountsFor(provider(signal, fetcher, key), userId, toolkit);
  return counts.get(toolkit) === 1 ? active.get(toolkit) : undefined;
}

// YouTube resets daily quotas at midnight Pacific, including across DST changes.
// Reuse a single D1 counter for this account so reloads and new isolates respect the pause.
type QuotaStore = Pick<D1Database, "prepare">;

async function loadGlance(call: Call, userId: string, accountId: string, app: Integration,
  quotaStore?: QuotaStore, version?: string) {
  const youtube = app.tool === "YOUTUBE_LIST_USER_PLAYLISTS";
  const quotaKey = youtube && version ? "youtube-quota:" + version : undefined;
  const started = Date.now();
  if (quotaKey && quotaStore) {
    const last = await quotaStore.prepare("SELECT started FROM usage_window WHERE key = ?")
      .bind(quotaKey).first<number>("started");
    if (last !== null) {
      const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles" });
      if (day.format(last) === day.format(started)) throw new ConnectionError(youtubeQuotaMessage, 429);
    }
  }
  const result = await call("/tools/execute/" + app.tool, {
    user_id: userId, connected_account_id: accountId, arguments: app.args(),
  });
  if (result.successful !== true || result.error || !result.log_id || result.data == null) {
    if (youtube && isYouTubeQuotaError(result.error ?? object(result.data).error)) {
      if (quotaKey && quotaStore) {
        await quotaStore.prepare(`
          INSERT INTO usage_window (key, started, count) VALUES (?, ?, 1)
          ON CONFLICT(key) DO UPDATE SET started = MAX(started, excluded.started), count = 1
        `).bind(quotaKey, started).run();
      }
      throw new ConnectionError(youtubeQuotaMessage, 429);
    }
    throw new ConnectionError("Couldn’t refresh " + app.name + ". Check permissions and try again.");
  }
  // Some tools wrap a native array or dictionary in a second data field.
  const data = object(result.data).data ?? result.data;
  return app.render(typeof data === "string" ? JSON.parse(data) : data);
}

const spotifyUnavailable = "Live Spotify sign-in isn’t available for this account yet.";

async function accountVersion(userId: string, toolkit: string, id: string) {
  const input = new TextEncoder().encode(JSON.stringify([userId, toolkit, id]));
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}

type Overview = {
  // Only server-scheduled work supplies this stricter, version-bound grant.
  background?: { versions: Readonly<Record<string, string | undefined>>; current(): Promise<boolean> };
  quotaStore?: QuotaStore; listOnly: boolean; home?: string; gmailVersion?: string; googletasksVersion?: string; todoistVersion?: string; spotifyConfig?: string };
type Operation = Overview | { connect: unknown; spotifyConfig?: string } | { disconnect: unknown }
  | { featured: true } | { catalog: string; cursor?: string };

async function overview(call: Call, userId: string, options: Overview): Promise<ConnectionsResponse> {
  const { listOnly, home, spotifyConfig, quotaStore } = options;
  const visible = home === "" ? [] : home?.split(",").map(toolkitKey);
  if (visible && (visible.length !== new Set(visible).size ||
      visible.some(toolkit => !toolkit || (!integrations.has(toolkit) && !taskIntegrations.has(toolkit))))) {
    throw new ConnectionError("Choose a supported Home card.", 400);
  }
  const { active, reconnect, counts, spotifyGrant } = await accountsFor(call, userId);
  if (options.background && !await options.background.current()) throw new ConnectionError("Read permission changed.", 403);
  const toolkits = new Set([...integrations.keys(), ...active.keys(), ...reconnect.keys()]);
  const accounts = await Promise.all(Array.from(toolkits, async toolkit => {
    const app = integrations.get(toolkit) ?? taskIntegrations.get(toolkit);
    const name = app?.name ?? featured.get(toolkit) ?? toolkit.replaceAll("_", " ").replace(/\b\w/g, s => s.toUpperCase());
    const id = active.get(toolkit);
    const account: ConnectionAccount = { toolkit, name, connected: !!id, accountCount: counts.get(toolkit) ?? 0 };
    if (id && account.accountCount === 1) account.accountVersion = await accountVersion(userId, toolkit, id);
    if (toolkit === "spotify" && !spotifyConfig) return { ...account, signInUnavailable: spotifyUnavailable };
    // An old personal grant cannot continue under a different OAuth client.
    if (toolkit === "spotify" && account.accountCount === 1 && spotifyGrant !== spotifyConfig) {
      return { ...account, error: "Spotify access changed. Disconnect and reconnect to resume." };
    }
    if (app) account.home = visible?.includes(toolkit) ?? true;
    if (toolkit === "gmail" || toolkit === "googletasks" || toolkit === "todoist") {
      account.home = !!visible?.includes(toolkit) && !!account.accountVersion &&
        options[`${toolkit}Version`] === account.accountVersion;
    }
    if ((counts.get(toolkit) ?? 0) > 1) account.error = "Multiple accounts linked. Disconnect and reconnect your preferred account to use this app.";
    if (!id && reconnect.has(toolkit)) account.error = "Reconnect " + name + " to restore access.";
    if (options.background && (!account.accountVersion || options.background.versions[toolkit] !== account.accountVersion))
      account.home = false;
    if (id && app && account.home && !listOnly && counts.get(toolkit) === 1) {
      try { account.glance = await loadGlance(call, userId, id, app, quotaStore, account.accountVersion); }
      catch (error) {
        account.error = error instanceof ConnectionError ? error.message : "Couldn’t load " + name + ".";
      }
    }
    return account;
  }));
  return { accounts, updatedAt: new Date().toISOString() };
}

function managedOAuth(item: Json) {
  return item.type === "native" && item.enabled !== false && item.is_local_toolkit !== true &&
    item.no_auth !== true && Array.isArray(item.composio_managed_auth_schemes) &&
    item.composio_managed_auth_schemes.some(scheme => typeof scheme === "string" && /^oauth[12]$/i.test(scheme));
}

async function connect(call: Call, userId: string, input: unknown, spotifyConfig?: string) {
  const toolkit = toolkitKey(object(input).toolkit);
  if (!toolkit || Object.keys(object(input)).length !== 1) {
    throw new ConnectionError("Choose a supported app.", 400);
  }
  if (toolkit === "spotify" && !spotifyConfig) throw new ConnectionError(spotifyUnavailable, 503);
  // Recheck availability on connect, even for apps the gallery featured earlier.
  if (!integrations.has(toolkit)) {
    const item = await call("/toolkits/" + encodeURIComponent(toolkit));
    if (toolkitKey(item.slug) !== toolkit || !managedOAuth(item)) {
      throw new ConnectionError("Choose a supported app with managed sign-in.", 400);
    }
  }
  const existing = await accountsFor(call, userId, toolkit);
  if (existing.active.has(toolkit)) throw new ConnectionError("This app is already connected. Disconnect it before linking another account.", 409);
  const { session_id: id } = await call("/tool_router/session", {
    user_id: userId, toolkits: { enable: [toolkit] }, ...readOnlyPolicy,
    ...(toolkit === "spotify" && { auth_configs: { spotify: spotifyConfig } }),
  });
  if (typeof id !== "string" || !/^trs_[A-Za-z0-9_-]+$/.test(id)) {
    throw new ConnectionError("Composio didn’t start the sign-in session.");
  }
  const result = await call("/tool_router/session/" + id + "/link", { toolkit });
  const connectUrl = safeLink(result.redirect_url, "app.composio.dev", "connect.composio.dev");
  if (!connectUrl || !new URL(connectUrl).pathname.startsWith("/link/")) {
    throw new ConnectionError("Composio didn’t return a valid sign-in link.");
  }
  return { connectUrl };
}

function managedApps(result: Json) {
  if (!Array.isArray(result.items)) throw new ConnectionError("Couldn’t read the integration catalog.");
  const apps = new Map<string, CatalogApp>();
  for (const value of result.items) {
    const item = object(value), toolkit = toolkitKey(item.slug);
    if (!toolkit || toolkit === "spotify" || apps.has(toolkit) || !managedOAuth(item)) continue;
    const name = featured.get(toolkit) ?? label(item.name);
    if (name) apps.set(toolkit, { toolkit, name, description: label(object(item.meta).description) || undefined });
  }
  return apps;
}

async function featuredCatalog(call: Call): Promise<CatalogResponse> {
  const toolkits = Array.from(featured.keys());
  const apps = managedApps(await call("/toolkits/multi", { toolkits, managed_by: "composio", limit: toolkits.length }));
  return { apps: toolkits.flatMap(toolkit => apps.get(toolkit) ?? []) };
}

async function catalog(call: Call, userId: string, search: string, cursor?: string): Promise<CatalogResponse> {
  const query = new URLSearchParams({ user_id: userId, type: "native", sort_by: "usage", limit: "100" });
  if (search) query.set("search", search);
  const seen = new Set<string>();
  // Some pages contain only API-key or self-managed apps. Look ahead a
  // bounded number of pages so one request cannot crawl the entire catalog.
  for (let page = 0; ; page++) {
    if (cursor) {
      seen.add(cursor);
      query.set("cursor", cursor);
    }
    const result = await call("/toolkits?" + query);
    const apps = Array.from(managedApps(result).values());
    const next = result.next_cursor;
    if (!next) return { apps };
    if (typeof next !== "string" || next.length > 1000 || seen.has(next)) {
      throw new ConnectionError("Couldn’t load the next page of apps.");
    }
    if (apps.length || page === 2) return { apps, nextCursor: next };
    cursor = next;
  }
}

async function disconnect(call: Call, userId: string, input: unknown) {
  const toolkit = toolkitKey(object(input).toolkit);
  if (!toolkit || Object.keys(object(input)).length !== 1) {
    throw new ConnectionError("Choose an app to disconnect.", 400);
  }
  const { all } = await accountsFor(call, userId, toolkit);
  const ids = all.get(toolkit) ?? [];
  // Delete only IDs discovered by the server for this authenticated user.
  // Do not revoke the provider grant globally: it could affect another app.
  for (const id of ids) {
    const result = await call("/connected_accounts/" + id, undefined, "DELETE");
    if (result.success !== true) throw new ConnectionError("Couldn’t remove every connection. Refresh to check remaining accounts.");
  }
  return { disconnected: true };
}

export async function completeConnection(userId: string, sessionUri: string, signal: AbortSignal,
  fetcher: typeof fetch = fetch, key = process.env.COMPOSIO_API_KEY) {
  if (!sessionUri || sessionUri.length > 8192) return false;
  try {
    const call = provider(AbortSignal.any([signal, AbortSignal.timeout(16000)]), fetcher, key);
    const result = await call("/connected_accounts/complete_auth", { user_id: userId, session_uri: sessionUri });
    const id = result.connected_account_id, toolkit = toolkitKey(result.toolkit_slug);
    if (typeof id !== "string" || !/^ca_[A-Za-z0-9_-]+$/.test(id) || !toolkit) return false;
    const { active, counts } = await accountsFor(call, userId, toolkit);
    return counts.get(toolkit) === 1 && active.get(toolkit) === id;
  } catch { return false; }
}

export async function connectionResponse(userId: string, signal: AbortSignal,
  operation: Operation,
  fetcher: typeof fetch = fetch, key = process.env.COMPOSIO_API_KEY) {
  const timeout = AbortSignal.timeout("connect" in operation ? 16000 : 10000);
  const call = provider(AbortSignal.any([signal, timeout]), fetcher, key);
  try {
    const result = "connect" in operation
      ? await connect(call, userId, operation.connect, operation.spotifyConfig)
      : "disconnect" in operation ? await disconnect(call, userId, operation.disconnect)
      : "featured" in operation ? await featuredCatalog(call)
      : "catalog" in operation ? await catalog(call, userId, operation.catalog, operation.cursor)
      : await overview(call, userId, operation);
    return Response.json(result);
  } catch (error) {
    if (error instanceof ConnectionError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Couldn’t reach connected apps." }, { status: 502 });
  }
}
