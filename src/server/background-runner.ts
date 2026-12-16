import type { D1Database } from "@cloudflare/workers-types";
import { spotifyAuthConfig } from "../lib/spotify";
import { connectionResponse, type ConnectionAccount, type ConnectionsResponse } from "./connections";
import type { HomeRead } from "./home-reads";
import { day, hour, localSchedule, readKey, retainedFeedback, settingsSchema, type HomeRow } from "./background";
import type { BackgroundHome, BackgroundSource } from "./background-types";

type Job = HomeRow & { lease: string; attempts: number; research_index: number };
type Snapshot = NonNullable<BackgroundHome["snapshot"]>;
type Article = { until: number; item: HomeRead };
type Discover = (topic: string, signal: AbortSignal, context: {
  db: D1Database; userId: string; previous: HomeRead[]; current(): Promise<boolean>;
}) => Promise<HomeRead[]>;
const minute = 60_000;
const retry = [10, 30, 90, 240]; // minutes, then the regular schedule
const limit = 2;

function accountChanges(before: Snapshot | null, accounts: ConnectionAccount[], reads: HomeRead[]) {
  if (!before) return 0;
  const seen = new Map(before.accounts.map(a => [a.toolkit, JSON.stringify(a.glance?.items)]));
  const links = new Set(before.reads.map(item => item.url));
  return accounts.filter(a => seen.get(a.toolkit) !== JSON.stringify(a.glance?.items)).length +
    reads.filter(r => !links.has(r.url)).length;
}

// Pull a check forward just before the next timed commitment. Date-only
// entries and floating task deadlines never imply a precise time.
function nextCheck(accounts: ConnectionAccount[], now: number, lastActive: number) {
  let at = now + (now - lastActive <= day ? 2 : 4)*hour;
  for (const account of accounts) {
    if (account.toolkit !== "googlecalendar") continue;
    for (const item of account.glance?.items ?? []) {
      if (!item.at || item.at.length <= 10) continue;
      const remind = Date.parse(item.at) - 30*minute;
      if (remind > now + 10*minute) at = Math.min(at, remind);
    }
  }
  return at;
}

async function prepare(db: D1Database, row: Job, now: number, discover: Discover) {
  const { owner, lease } = row;
  const signal = AbortSignal.timeout(25_000);
  const authorized = async () => !signal.aborted && !!await db.prepare(
    "SELECT 1 AS granted FROM background_home WHERE owner=? AND lease=? AND enabled=1")
    .bind(owner, lease).first("granted");
  const settings = settingsSchema.parse(JSON.parse(row.settings));
  const clock = localSchedule(settings, now);
  if (!clock.open) {
    await db.prepare("UPDATE background_home SET due_at=?, lease=NULL, lease_until=0 WHERE owner=? AND lease=?")
      .bind(clock.morning, owner, lease).run();
    return "sleep";
  }

  const keys = Object.keys(settings.sources) as BackgroundSource[];
  const previous: Snapshot | null = row.snapshot && Number(row.expires_at) > now ? JSON.parse(row.snapshot) : null;
  const feedback = retainedFeedback(row.feedback, now);
  const topic = settings.topics.length ? settings.topics[row.research_index % settings.topics.length] : undefined;
  let publicDue = clock.morning, runResearch = false;
  const linked = owner !== process.env.APP_ID + ":user_" + row.user_id;
  const rollout = process.env.COMPOSIO_CALLBACK_VERIFIED;
  let issue: BackgroundHome["issue"] = null;
  const accounts: ConnectionAccount[] = [];
  let articles = (JSON.parse(row.articles) as Article[]).filter(r =>
    r.until > now && r.item.topic && settings.topics.includes(r.item.topic));
  if (keys.length) {
    // Match the signed-in foreground policy, including closed rollout and
    // Spotify client restrictions. Never persist the account list itself.
    if (!process.env.COMPOSIO_API_KEY || !(rollout === "1" || (rollout === undefined && linked))) {
      issue = "unavailable";
    } else if (await authorized()) {
      const response = await connectionResponse(owner, signal, {
        quotaStore: db, listOnly: false, home: keys.join(","), spotifyConfig: spotifyAuthConfig(linked),
        gmailVersion: settings.sources.gmail, googletasksVersion: settings.sources.googletasks,
        todoistVersion: settings.sources.todoist, background: { versions: settings.sources, current: authorized },
      });
      if (!response.ok) issue = "unavailable";
      else {
        const data = await response.json() as ConnectionsResponse;
        for (const key of keys) {
          const a = data.accounts.find(item => item.toolkit === key);
          if (!a?.connected || a.accountVersion !== settings.sources[key] || !a.home) {
            // A replaced or revoked account must be selected again, even
            // if a later reconnection reuses a prior provider identifier.
            delete settings.sources[key];
            issue = "reconnect";
          } else if (a.glance && !a.error) accounts.push(a);
          else issue ??= "unavailable";
        }
      }
    }
  }

  const hasAccounts = Object.keys(settings.sources).length > 0;
  settings.enabled = !!topic || hasAccounts;
  const accountIssue = issue;
  if (topic && !signal.aborted) {
    // Claim the day *before* starting paid work. A crash or overlapping
    // dispatch may cause a skipped discovery, never duplicate model spend.
    const digest = await readKey("research\n" + owner);
    const acquired = await db.prepare(`INSERT INTO home_research_claim(digest, local_day, attempted_at)
      SELECT ?1, ?2, ?3 FROM background_home WHERE owner=?4 AND lease=?5 AND enabled=1
      ON CONFLICT(digest) DO UPDATE SET local_day=excluded.local_day, attempted_at=excluded.attempted_at
      WHERE local_day<>?2 AND attempted_at<=?6 RETURNING digest`)
      .bind(digest, clock.date, now, owner, lease, now - 20*hour).first("digest");
    runResearch = !!acquired;
    if (!runResearch) {
      const prior = await db.prepare("SELECT attempted_at FROM home_research_claim WHERE digest=? AND local_day<>?")
        .bind(digest, clock.date).first<number>("attempted_at");
      if (prior) publicDue = prior + 20*hour;
    }
  }
  if (topic && runResearch) {
    try {
      const hits = await discover(topic, AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        { db, userId: owner, previous: articles.map(r => r.item), current: authorized });
      const seen = new Set(articles.map(r => r.item.url));
      const fresh: Article[] = [];
      for (const item of hits.slice(0, 10)) {
        if (item.kind !== "discovery" || item.topic !== topic || seen.has(item.url) || feedback[await readKey(item.url)]) continue;
        seen.add(item.url);
        fresh.push({ until: now + 3*day, item });
        if (fresh.length === 3) break;
      }
      // A new item takes the lead. Reserve room for distinct watched topics,
      // then fill remaining places with the most recent unique publications.
      const candidates = [...fresh, ...articles];
      const first = candidates.filter(({ item }, i) => candidates.findIndex(r => r.item.topic === item.topic) === i);
      articles = [...new Set([...first, ...candidates])].slice(0, 3);
    } catch {
      issue ??= "unavailable";
    }
  }
  const reads = articles.map(r => r.item);
  const retryable = accountIssue === "unavailable" && row.attempts < retry.length;
  const accountDue = retryable ? now + retry[row.attempts]*minute :
    hasAccounts ? nextCheck(accounts, now, row.last_active) : Infinity;
  const upcoming = Math.min(accountDue, publicDue);
  const due = localSchedule(settings, upcoming);
  const next = due.open ? upcoming : due.morning;
  // Only a fresh, version-matched response may supply account previews. A
  // failed provider read cannot resurrect data after access was revoked.
  const purge = articles.length ? Math.min(...articles.map(a => a.until)) : null;
  const snapshot: Snapshot = {
    accounts, reads, preparedAt: now, expiresAt: Math.min(now + (accounts.length ? 4.5*hour : day), purge ?? Infinity),
    changes: accountChanges(previous, accounts, reads),
  };
  const encoded = JSON.stringify(snapshot);
  if (encoded.length > 96_000) throw Error("Snapshot limit");
  const saved = await db.prepare(`UPDATE background_home SET lease=NULL, lease_until=0, snapshot=?, expires_at=?,
    articles=?, purge_articles=?, feedback=?, due_at=?, attempts=?, issue=?, settings=?, enabled=?,
    revision=CASE WHEN settings=? THEN revision ELSE lower(hex(randomblob(16))) END, research_index=research_index+?
    WHERE owner=? AND lease=? AND enabled=1 RETURNING owner`)
    .bind(settings.enabled ? encoded : null, settings.enabled ? snapshot.expiresAt : null,
      JSON.stringify(articles), purge, JSON.stringify(feedback), Math.min(next, purge ?? Infinity),
      retryable ? row.attempts + 1 : 0, issue, JSON.stringify(settings), +settings.enabled, JSON.stringify(settings), +runResearch, owner, lease)
    .first("owner");
  if (!saved) return "cancelled";
  console.info(JSON.stringify({ event: "home_prepared", sources: accounts.length, topics: +runResearch,
    reads: reads.length, changes: snapshot.changes, issue, lagMs: Math.max(0, now - row.due_at) }));
  return issue ? "partial" : "prepared";
}

export async function runBackground(db: D1Database, discover: Discover, now = Date.now()) {
  const prefix = process.env.APP_ID;
  if (!prefix || process.env.SCREENLESS_AUTH !== "customer") return [];
  // Indexed expiry runs without touching any upstream service. A signed-in
  // account's removal also cascades through D1 even between these sweeps.
  await db.batch([
    db.prepare("DELETE FROM home_research_claim WHERE attempted_at<=?").bind(now - 2*day),
    db.prepare("DELETE FROM background_home WHERE last_active<=?").bind(now - 90*day),
    db.prepare(`UPDATE background_home SET enabled=0, revision=lower(hex(randomblob(16))), settings=json_set(settings,'$.enabled',json('false')),
      snapshot=NULL, expires_at=NULL, articles='[]', purge_articles=NULL, lease=NULL, lease_until=0 WHERE last_active<=? AND enabled=1`).bind(now - 30*day),
    db.prepare("UPDATE background_home SET snapshot=NULL, expires_at=NULL WHERE expires_at<=?").bind(now),
    db.prepare(`UPDATE background_home SET
      articles=(SELECT json_group_array(json(value)) FROM json_each(articles) WHERE json_extract(value, '$.until')>?1),
      purge_articles=(SELECT min(json_extract(value, '$.until')) FROM json_each(articles) WHERE json_extract(value,'$.until')>?1)
      WHERE purge_articles<=?1`).bind(now),
  ]);
  // A single conditional statement both selects and leases. Overlapping
  // Cron deliveries see separate rows. An abandoned lease expires in 2 min.
  const { results } = await db.prepare(`
    UPDATE background_home SET lease=?1, lease_until=?2 WHERE owner IN (
      SELECT b.owner FROM background_home b JOIN "user" u ON u.id=b.user_id
      LEFT JOIN workspace_owner w ON w.userId=b.user_id
      WHERE b.enabled=1 AND b.due_at<=?3 AND b.lease_until<=?3 AND u.emailVerified=1
      AND b.owner=?4||':'||coalesce(w.subject, 'user_'||u.id)
      ORDER BY b.due_at, b.owner LIMIT ?5
    ) RETURNING *
  `).bind(crypto.randomUUID(), now + 2*minute, now, prefix, limit).all<Job>();
  return Promise.all(results.map(async row => {
    try { return await prepare(db, row, now, discover); }
    catch {
      const attempt = Math.min(row.attempts, retry.length - 1);
      // Provider payloads, D1 errors and user details must not reach logs.
      await db.prepare(`UPDATE background_home SET attempts=?, due_at=?, issue='unavailable',
        snapshot=NULL, expires_at=NULL, lease=NULL, lease_until=0 WHERE owner=? AND lease=?`)
        .bind(attempt + 1, now + retry[attempt]*minute, row.owner, row.lease).run();
      console.warn(JSON.stringify({ event: "home_retry", attempt: attempt + 1 }));
      return "retry";
    }
  }));
}
