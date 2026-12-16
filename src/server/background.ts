import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { sources, type BackgroundSettings, type BackgroundHome } from "./background-types";

export const hour = 3600000, day = hour * 24;
export const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  timezone: z.string().min(1).max(80).refine(timeZone => {
    try { new Intl.DateTimeFormat("en", { timeZone }); return true; }
    catch { return false; }
  }),
  cadence: z.enum(["daily", "weekends"]),
  sources: z.partialRecord(z.enum(sources), z.string().regex(/^[a-f0-9]{64}$/)),
  topics: z.array(z.string().trim().min(1).max(52).regex(/^[\p{L}\p{N}\p{M} +&'’#-]+$/u)
    .regex(/\p{L}/u)).max(3).refine(t => new Set(t.map(x => x.toLowerCase())).size === t.length),
}).refine(s => !s.enabled || s.topics.length > 0 || Object.keys(s.sources).length > 0);
export const backgroundAction = z.union([
  settingsSchema.safeExtend({ revision: z.string().regex(/^[a-f0-9]{32}$/).optional() }),
  z.strictObject({ remove: z.literal(true) }), z.strictObject({ dismiss: z.string().min(1).max(4096) }),
]);

export type HomeRow = {
  owner: string;
  user_id: string;
  settings: string;
  revision: string;
  last_active: number;
  due_at: number;
  feedback: string;
  articles: string;
  issue: BackgroundHome["issue"];
  snapshot: string | null;
  expires_at: number | null;
};

// Convert the time of an eligible local morning to an instant. The second
// pass accounts for an offset change overnight or during the weekend.
export function localSchedule(settings: BackgroundSettings, time: number) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: settings.timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  });
  function wallClock(ms: number) {
    const p = Object.fromEntries(parts.formatToParts(ms).map(part => [part.type, part.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  const current = wallClock(time);
  const today = Math.floor(current / day) * day;
  const eligible = (t: number) => settings.cadence === "daily" || [0,6].includes(new Date(t).getUTCDay());
  const open = eligible(today) && current >= today + 6*hour && current < today + 22*hour;
  let target = today + 6*hour;
  while (target <= current || !eligible(target)) target += day;
  const guess = Math.floor(time / 60000)*60000 + target - current;
  return { open, date: new Date(today).toISOString().slice(0,10), morning: guess + target - wallClock(guess) };
}

const empty: BackgroundHome = { settings: null, snapshot: null, nextAt: null, issue: null };
export async function readBackground(db: D1Database, owner: string, integrations: boolean, now = Date.now()): Promise<BackgroundHome> {
  const row = (await db.prepare("SELECT * FROM background_home WHERE owner=?").bind(owner).all<HomeRow>()).results[0];
  if (!row) return empty;
  const settings: BackgroundSettings = JSON.parse(row.settings);
  const inactive = now - row.last_active >= 30*day;
  if (inactive && settings.enabled) {
    settings.enabled = false;
    const revision = await db.prepare(`UPDATE background_home SET enabled=0, settings=?, lease=NULL, lease_until=0,
      revision=lower(hex(randomblob(16))), snapshot=NULL, expires_at=NULL, articles='[]', purge_articles=NULL
      WHERE owner=? AND last_active=? AND revision=? RETURNING revision`)
      .bind(JSON.stringify(settings), owner, row.last_active, row.revision).first<string>("revision");
    if (!revision) return empty;
    row.revision = revision;
  } else if (settings.enabled && now - row.last_active > hour) {
    await db.prepare("UPDATE background_home SET last_active=? WHERE owner=? AND last_active=?")
      .bind(now, owner, row.last_active).run();
  }
  const snapshot: BackgroundHome["snapshot"] = settings.enabled && row.snapshot && row.expires_at && row.expires_at > now
    ? JSON.parse(row.snapshot) : null;
  if (snapshot && !integrations) snapshot.accounts = [];
  const issue = !integrations && Object.keys(settings.sources).length ? "unavailable" : row.issue;
  return { revision: row.revision, settings, snapshot, issue, nextAt: settings.enabled ? row.due_at : null };
}

export async function saveBackground(db: D1Database, owner: string, linked: boolean,
  { revision, ...settings }: BackgroundSettings & { revision?: string }, now = Date.now()) {
  const prefix = process.env.APP_ID + ":";
  if (!owner.startsWith(prefix + (linked ? "" : "user_"))) return false;
  const subject = owner.slice(prefix.length);
  const schedule = localSchedule(settings, now);
  const due = schedule.open ? now : schedule.morning;
  // Derive the FK from the authenticated session, including the linked
  // workspace. A change of scope invalidates the lease and erases old data
  // before a new read can start. Guard both insert and update so a stale
  // browser cannot resurrect an enrollment paused or removed elsewhere.
  const result = await db.prepare(`
    INSERT INTO background_home(owner,user_id,settings,enabled,last_active,due_at)
    SELECT ?1, u.id, ?2, ?3, ?4, ?5 FROM "user" u
      LEFT JOIN workspace_owner w ON w.userId=u.id
      WHERE u.emailVerified=1 AND ${linked ? "w.subject=?6" : "u.id=?6 AND w.subject IS NULL"}
        AND (?7 IS NULL OR EXISTS (SELECT 1 FROM background_home WHERE owner=?1 AND revision=?7))
    ON CONFLICT(owner) DO UPDATE SET
      settings=excluded.settings, enabled=excluded.enabled, last_active=excluded.last_active, revision=lower(hex(randomblob(16))),
      lease=NULL, lease_until=0, snapshot=NULL, expires_at=NULL, articles='[]', purge_articles=NULL, issue=NULL, attempts=0,
      due_at=excluded.due_at
      WHERE background_home.user_id=excluded.user_id AND background_home.settings<>excluded.settings AND revision=?7
    RETURNING owner
  `).bind(owner, JSON.stringify(settings), +settings.enabled, now, due, linked ? subject : subject.slice(5), revision ?? null).first("owner");
  return !!result || !!await db.prepare("SELECT owner FROM background_home WHERE owner=? AND settings=?")
    .bind(owner, JSON.stringify(settings)).first("owner");
}

export async function removeBackground(db: D1Database, owner: string) {
  await db.prepare("DELETE FROM background_home WHERE owner=?").bind(owner).run();
}

export async function revokeBackgroundSource(db: D1Database, owner: string, toolkit: unknown) {
  if (typeof toolkit !== "string" || !sources.some(s => s === toolkit)) return;
  const path = "$.sources." + toolkit;
  // A successful disconnect must not leave a cached copy, even if a read
  // was already in flight. Do not re-enable a paused workspace.
  const remain = "(json_remove(settings, ?1)->'sources' <> '{}' OR json_array_length(settings, '$.topics')>0)";
  await db.prepare(`UPDATE background_home SET
    settings=CASE WHEN ${remain} THEN json_remove(settings,?1)
      ELSE json_set(json_remove(settings,?1),'$.enabled',json('false')) END,
    enabled=enabled AND ${remain}, snapshot=NULL, expires_at=NULL, articles='[]', purge_articles=NULL, issue=NULL,
    revision=lower(hex(randomblob(16))), lease=NULL, lease_until=0, due_at=?2, attempts=0
    WHERE owner=?3 AND json_type(settings,?1) IS NOT NULL`).bind(path, Date.now(), owner).run();
}

export async function readKey(url: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export function retainedFeedback(serialized: string, now: number) {
  const previous: Record<string, number> = JSON.parse(serialized);
  return Object.fromEntries(Object.entries(previous).filter(([, expiry]) => expiry > now).slice(-89));
}

export async function dismissRead(db: D1Database, owner: string, url: string, now = Date.now()) {
  const row = (await db.prepare("SELECT snapshot,feedback,articles FROM background_home WHERE owner=? AND enabled=1 AND expires_at>?")
    .bind(owner, now).all<HomeRow>()).results[0];
  if (!row?.snapshot) return false;
  const snapshot: NonNullable<BackgroundHome["snapshot"]> = JSON.parse(row.snapshot);
  if (!snapshot.reads.some(r => r.url === url)) return false;
  snapshot.reads = snapshot.reads.filter(r => r.url !== url);
  const articles = (JSON.parse(row.articles) as { item: { url: string } }[]).filter(r => r.item.url !== url);
  const feedback = retainedFeedback(row.feedback, now);
  feedback[await readKey(url)] = now + 30*day;
  return !!await db.prepare(`UPDATE background_home SET snapshot=?, articles=?, feedback=?, lease=NULL, lease_until=0
    WHERE owner=? AND snapshot=? AND feedback=? RETURNING owner`)
    .bind(JSON.stringify(snapshot), JSON.stringify(articles), JSON.stringify(feedback), owner, row.snapshot, row.feedback).first("owner");
}
