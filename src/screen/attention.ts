import type { GlanceItem } from "@/server/connections";
import type { Host } from "./context";
import { relatedWork, type HomeMemory, type RelatedWork } from "./home-memory";

export type Attention = {
  id: string;
  kind: "meeting" | "conflict" | "task" | "inbox" | "resume" | "saved" | "interest" | "connection" | "article" | "forecast";
  title: string;
  reason: string;
  source: string;
  context?: string;
  reading?: import("@/server/home-reads").HomeRead["kind"];
  score: number;
  presentation?: "compact" | "regular" | "feature";
  photo?: { src: string; source: string; album?: boolean };
  spans?: Array<{ start: number; end: number; title: string }>;
  preparedAt?: number;
  cardCount?: number;
  /** Timed items have an instant. A date-only deadline never has a synthetic hour. */
  at?: number;
  day?: string;
  url?: string;
  toolkit?: string;
  related?: RelatedWork;
  localOnly?: boolean;
};

// One locale formatter per clock face. A single agenda can display each
// endpoint in its label, accessible summary and the active voice reference.
const twelve = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hourCycle: "h12" });
const twentyFour = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const clockLabel = (time: Date | number, hour24: boolean) => (hour24 ? twentyFour : twelve).format(time);

const minute = 60_000;
const localDay = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map(n => String(n).padStart(2, "0")).join("-");
function validDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day);
}

// Calendar times are instants. Todoist also supports floating deadlines,
// which follow the device timezone. Reject invalid and nonexistent times.
function instant(raw?: string, floating = false) {
  if (!raw || !validDay(raw.slice(0, 10)) ||
      !/^.{10}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/.test(raw)) return NaN;
  const time = new Date(raw);
  if (!/(?:Z|[+-]\d\d:\d\d)$/.test(raw) && (!floating ||
      time.getHours() !== Number(raw.slice(11, 13)) || time.getMinutes() !== Number(raw.slice(14, 16)))) return NaN;
  return +time;
}

// A replayable key for local dismissal. Do not store titles or links in
// feedback records. Relative labels and scores change as the clock ticks.
export function attentionKey(value: string) {
  let hash = 2166136261;
  for (const c of value) hash = Math.imul(hash ^ c.codePointAt(0)!, 16777619);
  return (hash >>> 0).toString(36);
}

type Meeting = { item: GlanceItem; at: number; end: number };

const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const titleKey = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

// A match can move a track or playlist up, but the user's own play history
// and playlists are already useful signals without a profile. Keep one
// alternate per app behind other sources for when an item is dismissed.
function mediaPicks(items: GlanceItem[], spotify: boolean, matches: (text: string) => boolean) {
  const playable = spotify ? /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/[a-zA-Z0-9]+\/?$/ :
    /^https:\/\/www\.youtube\.com\/playlist\?list=[a-zA-Z0-9_-]{1,120}$/;
  const seen = new Set<string>();
  const picks = [];
  for (const item of items) {
    const title = item.label.trim(), key = titleKey(title);
    if (!title || !item.url || !playable.test(item.url) || seen.has(key)) continue;
    const detail = item.detail?.trim();
    if (!spotify && detail === "0 videos") continue;
    const artist = spotify ? detail : undefined;
    const count = !spotify && detail && /^[1-9]\d* videos?$/.test(detail) ? detail : undefined;
    const reason = spotify ? artist ? "Recently played · " + artist : "Recently played" :
      count ? "Playlist · " + count : "From your playlists";
    const matched = matches(title) || !!(artist && matches(artist));
    const photo = spotify && item.artwork && /^https:\/\/i\.scdn\.co\/image\/[a-z0-9]{16,100}$/i.test(item.artwork)
      ? { src: item.artwork, source: item.url, album: true } : undefined;
    picks.push({ title, url: item.url, reason, matched, photo });
    seen.add(key);
  }
  return picks.sort((a, b) => Number(b.matched) - Number(a.matched)).slice(0, 2);
}

export function attention(host: Host, now: Date, local: HomeMemory,
  prepared?: { accounts: import("@/server/connections").ConnectionAccount[]; preparedAt: number }): Attention[] {
  const { owner, settings, connections, saved, workspace, spaces } = host;
  if (!owner || !settings.ready || !Number.isFinite(+now)) return [];
  const list = new Map<string, Attention>();
  const shared = (settings.prefs.shareInterest || host.memory?.shareHome) && host.homeTopic;
  const topic = host.memory && host.memory.owner !== owner ? undefined : shared || host.localTopic;
  const interests = new Set(words(topic ?? "").filter(word => word.length >= 3 && word !== "and" && word !== "the"));
  const matches = (value: string) => interests.size > 0 && words(value).some(term => interests.has(term));
  function add(candidate: Omit<Attention, "id">, identity: string) {
    const id = attentionKey([owner, candidate.kind, candidate.toolkit, identity].join("\n"));
    // A local match can break close ties. Never let an interest displace
    // a schedule conflict or a meeting that's about to start.
    if (candidate.score < 90 && candidate.kind !== "interest" && matches(candidate.title)) candidate.score += 3;
    if (!list.has(id)) list.set(id, { ...candidate, id });
  }
  const today = localDay(now);
  const offset = (days: number) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  const tomorrow = offset(1);
  const week = offset(7);
  const dateLabel = (day: string) => new Date(day + "T12:00:00").toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: day.startsWith(today.slice(0, 4)) ? undefined : "numeric",
  });
  const when = (day: string) => day === today ? "Today" : day === tomorrow ? "Tomorrow" : dateLabel(day);
  const clock = (ms: number) => clockLabel(ms, settings.prefs.hour24);
  const age = connections.updatedAt ? +now - Date.parse(connections.updatedAt) : +now - (prepared?.preparedAt ?? NaN);
  const fresh = host.integrations && settings.prefs.tools.composio && connections.enabled &&
    connections.owner === owner && !connections.error && !connections.homeError && age >= -minute && age <= (prepared && !connections.updatedAt ? 24 * 60 : 10) * minute;
  const sources = fresh ? (connections.updatedAt ? connections.cards : prepared?.accounts ?? []).filter(app => app.connected && app.home === true && app.glance &&
    !app.error && (app.accountCount ?? 1) === 1 && connections.disconnecting !== app.toolkit) : [];
  const calendar = sources.find(app => app.toolkit === "googlecalendar");
  const meetings: Meeting[] = [];
  if (calendar) {
    const details = { source: calendar.name, toolkit: calendar.toolkit, ...(prepared && { preparedAt: prepared.preparedAt }) };
    for (const item of calendar.glance!.items) {
      if (!item.label.trim() || !item.at) continue;
      // Google Calendar uses an exclusive end date. Work entirely in local
      // dates here. All-day entries never enter overlap or countdown math.
      if (validDay(item.at)) {
        if (item.at > week || (item.endsAt ?
          !validDay(item.endsAt) || item.endsAt <= item.at || item.endsAt <= today : item.at < today)) continue;
        const day = item.at < today ? today : item.at;
        const identity = [calendar.accountVersion, item.label, item.at].join("|");
        add({ ...details, kind: "meeting", title: item.label, day, url: item.url,
          reason: when(day) + " · All day", score: day === today ? 54 : day === tomorrow ? 41 : 29 }, identity);
        continue;
      }
      const at = instant(item.at), end = instant(item.endsAt);
      if (!Number.isFinite(at) || (at < +now && !(end > +now)) || (item.endsAt && !(end > at)) ||
          localDay(new Date(at)) > week) continue;
      if (!meetings.some(m => m.item.label === item.label && m.at === at)) meetings.push({ item, at, end });
    }
    meetings.sort((a, b) => a.at - b.at);
    const paired = new Set<Meeting>();
    for (const meeting of meetings) {
      if (paired.has(meeting)) continue;
      const { item, at, end } = meeting;
      const other = meetings.find(b => b !== meeting && !paired.has(b) && b.at >= at &&
        b.at < end && b.end > b.at);
      const identity = [calendar.accountVersion, item.label, at].join("|");
      const soon = at <= +now + 90 * minute;
      const day = localDay(new Date(at));
      if (other) {
        paired.add(meeting);
        paired.add(other);
        const overlapDay = localDay(new Date(other.at));
        const overlap = other.at <= +now ? "until " + clock(Math.min(end, other.end)) :
          (overlapDay === today ? "at " : overlapDay === tomorrow ? "tomorrow at " : "on " + dateLabel(overlapDay) + " at ") +
          clock(other.at);
        add({ ...details, kind: "conflict", title: item.label, at: other.at, url: item.url,
          spans: [{ start: at, end, title: item.label }, { start: other.at, end: other.end, title: other.item.label }],
          reason: "Overlaps " + other.item.label + " " + overlap,
          score: other.at <= +now + 90 * minute ? 100 : overlapDay <= tomorrow ? 76 : 43 }, identity + "|" + other.at + other.item.label);
      } else {
        // Use only observed boundaries. An incomplete calendar cannot tell
        // us that a gap is free or that the day has no more commitments.
        const following = meetings.find(m => m.at >= end);
        const gap = following ? (following.at - end) / minute : Infinity;
        const context = gap === 0 ? "Back-to-back events" :
          gap > 0 && gap <= 30 && Number.isInteger(gap) ? gap + " min between events" : undefined;
        const minutes = Math.ceil((at - +now) / minute);
        const reason = minutes === 0 ? "Starts now" : minutes < 0 ? "In progress · Ends " + clock(end) :
          soon ? "Starts in " + minutes + " min" : when(day) + " at " + clock(at);
        add({ ...details, kind: "meeting", title: item.label, at, reason, context, url: item.url,
          ...(Number.isFinite(end) && { spans: [{ start: at, end, title: item.label }] }),
          score: minutes < 0 ? 81 : minutes <= 15 ? 96 : soon ? 84 : day === today ? 58 : day === tomorrow ? 44 : 30 }, identity);
      }
    }
  }
  const next = meetings.find(m => m.at > +now);
  const yesterday = offset(-1);
  for (const app of sources) {
    const details = { source: app.name, toolkit: app.toolkit, ...(prepared && { preparedAt: prepared.preparedAt }) };
    const items = app.glance!.items;
    if (app.toolkit === "gmail") {
      const first = items[0];
      if (first?.url !== "https://mail.google.com/" || !/^[1-9]\d*$/.test(first.label)) continue;
      const count = Number(first.label);
      if (Number.isSafeInteger(count)) add({ ...details, kind: "inbox", score: 24, url: first.url,
        title: count.toLocaleString("en-US") + (count === 1 ? " unread message" : " unread messages"),
        reason: "Inbox count at " + clock(+now - age) }, app.accountVersion ?? app.toolkit);
    }
    if (app.toolkit === "spotify" || app.toolkit === "youtube") {
      if (host.memory && host.memory.owner !== owner) continue;
      const picks = mediaPicks(items, app.toolkit === "spotify", matches);
      for (const [i, { title, url, reason, matched, photo }] of picks.entries()) {
        add({ ...details, kind: "connection", title, reason, url, ...(photo && { photo }), score: i ? 12 : matched ? 25 : 22 }, url);
      }
    }
    if (app.toolkit !== "googletasks" && app.toolkit !== "todoist") continue;
    for (const item of items) {
      if (!item.label.trim() || !item.at) continue;
      const at = instant(item.at, app.toolkit === "todoist");
      const timed = Number.isFinite(at);
      const day = timed ? localDay(new Date(at)) : item.at;
      if (!validDay(day) || day > week) continue;
      const elapsed = timed ? at < +now : day < today;
      const before = timed && !elapsed && next && at < next.at && next.at - at <= 90 * minute;
      const soon = timed && !elapsed && at <= +now + 90 * minute;
      const date = day === today ? "today" : day === tomorrow ? "tomorrow" : day === yesterday ? "yesterday" :
        "on " + dateLabel(day);
      // A scheduled task is not necessarily a hard deadline.
      const deadline = app.toolkit === "todoist" && item.detail === "Deadline";
      const label = deadline ? "Due " : "Scheduled ";
      const reason = before && day === today && localDay(new Date(next.at)) === today
        ? label + "at " + clock(at) + " before " + next.item.label
        : (elapsed ? "Still open · " + label.toLowerCase() : label) + date + (timed ? " at " + clock(at) : "");
      const score = soon ? 94 : day < yesterday ? 45 : deadline && day <= today ? 79 :
        day === today ? 68 : elapsed ? 53 : day === tomorrow ? 47 : 32;
      add({ ...details, kind: "task", title: item.label, reason, score, url: item.url,
        ...(timed ? { at } : { day }) }, [app.accountVersion, item.label, item.at].join("|"));
    }
  }

  // The most recent thread may not have a usable heading. Only use a local
  // card heading for a space that still exists. Never use a conversation title.
  const previews = new Map(spaces.entries.map(entry => [entry.id, entry]));
  const recent = new Set<string>();
  for (const { id, updatedAt } of workspace.recent) {
    const preview = previews.get(id);
    const title = preview?.heading?.trim();
    const age = +now - updatedAt;
    if (!title || !Number.isFinite(age) || age < 0 || age > 7 * 24 * 60 * minute || recent.has(titleKey(title))) continue;
    const day = localDay(new Date(updatedAt));
    const opened = day === today || day === yesterday ?
      (day === today ? "Today" : "Yesterday") + " at " + clock(updatedAt) : dateLabel(day);
    const count = preview?.count;
    const reason = count ? opened + " · " + count + (count === 1 ? " card" : " cards") : opened;
    const score = recent.size ? 15 : age < 60 * minute ? 62 : age <= 24 * 60 * minute ? 40 : 26;
    add({ kind: "resume", title, source: "Recents", score, reason, ...(count && { cardCount: count }),
      related: { kind: "continue", title, id } }, id);
    recent.add(titleKey(title));
    if (recent.size === 2) break;
  }
  if (local.saved && saved.owner === owner) {
    let count = 0;
    for (const { title } of local.saved.items.slice(0, 3)) {
      if (!saved.items.some(item => item.title === title)) continue;
      add({ kind: "saved", source: "Saved", title, reason: local.saved.label, score: count ? 16 - count : 31,
        related: { kind: "saved", title } }, title);
      count++;
    }
  }
  if (topic) {
    add({ kind: "interest", title: topic, source: "Interests", reason: shared ? "Shared with Home" : "On this device",
      localOnly: !shared, score: 18 }, topic);
  }

  const ranked = Array.from(list.values()).sort((a, b) => b.score - a.score || (a.at ?? Infinity) - (b.at ?? Infinity));
  // Limit title matching against large saved libraries to a single useful
  // preparation action per refresh. A title match never grants model access.
  const prep = ranked.find(item => item.kind === "meeting" || item.kind === "task" || item.kind === "conflict");
  if (prep) prep.related = relatedWork(prep.title, { owner, saved, workspace, spaces });
  const shown = new Set(prep?.related ? [titleKey(prep.related.title)] : []);
  return ranked.filter(item => {
    // Keep real occurrences of recurring events and tasks. Avoid suggesting
    // the same track, open space or Saved title again under another source.
    if (item.kind !== "saved" && item.kind !== "resume" && item.kind !== "connection") return true;
    const label = titleKey(item.title);
    if (shown.has(label)) return false;
    shown.add(label);
    return true;
  });
}
