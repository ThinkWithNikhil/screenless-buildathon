import { getCloudflareContext, type CloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { audioModels, profiles } from "./intelligence";

type Kind = keyof typeof profiles | keyof typeof audioModels;
type Details = {
  status?: number;
  elapsedMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  audioOutputTokens?: number;
  durationSeconds?: number;
};
export type Usage = { finish(details?: Details): Promise<void> };

// All accounting uses whole millionths of a US dollar. These are estimates
// for Screenless requests, not an invoice or a limit on other API clients.
const million = 1_000_000;
const minute = 60_000;
const pricing = {
  ...profiles,
  transcribe: { model: audioModels.transcribe, perMinute: 4500, seconds: 60 },
  realtime: { model: audioModels.realtime, perMinute: 17000, seconds: 300 },
  speech: { model: audioModels.speech, input: .6, output: 2.4, audio: 20, maxTokens: 640 },
};

function cost(kind: Kind, units?: number, measured?: Details) {
  const rates = pricing[kind];
  if ("perMinute" in rates) {
    const seconds = measured?.durationSeconds ?? units ?? rates.seconds;
    return Math.ceil(Math.ceil(seconds) * rates.perMinute / 60);
  }
  const output = measured?.outputTokens ?? rates.maxTokens;
  if ("audio" in rates) {
    const input = measured?.inputTokens ?? (units ?? 420) * 3 + 512;
    const audio = measured?.audioOutputTokens ?? output;
    return Math.ceil(input * rates.input + (output - audio) * rates.output + audio * rates.audio);
  }
  // Reserve full output and assume newly written input until the provider
  // reports a breakdown. Cache reads, writes and ordinary input are disjoint.
  const input = measured?.inputTokens ?? (units ?? (kind === "home" ? 512 : 16000)) * 1.25 + 256;
  const read = measured?.cachedInputTokens ?? 0;
  const write = measured ? measured.cacheWriteTokens ?? 0 : input;
  return Math.ceil((input - read - write) * rates.input + read * rates.cached + write * rates.write +
    output * rates.output);
}

type Limit = { key: string; cap: number; delay: number };
type Counter = { count: number; started: number };
const local = new Map<string, Counter>();

// Each job holds the shared and user allowance. Background jobs also hold
// two smaller sub-allowances so they can never drain the foreground budget.
// Delay is proportional to the share of the one-minute burst used by a call.
async function limits(month: string, kind: Kind, owner: string | undefined, amount: number) {
  const key = "openai:" + month;
  const shared = Math.floor(Math.min(100, Number(process.env.OPENAI_MONTHLY_BUDGET_USD ?? 100)) * million);
  const user = Math.min(shared, Math.floor(Number(process.env.OPENAI_USER_BUDGET_USD ?? 25) * million));
  const scope = owner ? await accountKey(key, owner) : "anonymous";
  const delay = Math.ceil(amount * minute / (2 * million));
  const rows: Limit[] = [{ key, cap: shared, delay }, { key: key + ":" + scope, cap: user, delay }];
  if (kind === "background") {
    const cap = Math.min(Math.floor(shared / 10), Math.floor(Number(process.env.OPENAI_BACKGROUND_BUDGET_USD ?? 10) * million));
    const personal = Math.min(cap, Math.floor(user / 10), million);
    rows.push({ key: key + ":background", cap, delay: delay * 10 },
      { key: key + ":background:" + scope, cap: personal, delay: delay * 10 });
  }
  return rows;
}

async function accountKey(monthKey: string, owner: string) {
  const bytes = new TextEncoder().encode(monthKey + "\n" + owner);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
}

async function reserve(db: D1Database | undefined, rows: Limit[], now: number, amount: number) {
  if (rows.some(row => !valid(row.cap) || amount > row.cap || row.delay > minute)) return null;
  if (!db) {
    if (process.env.SCREENLESS_AUTH === "customer") throw Error();
    // Dev-only per-isolate fallback. Never reached on D1 operation failures.
    for (const key of local.keys()) if (!key.startsWith(rows[0].key)) local.delete(key);
    const pending = rows.map(({ key }) => local.get(key) ?? { count: 0, started: 0 });
    if (rows.some(({ cap, delay }, i) => pending[i].count + amount > cap ||
        Math.max(now, pending[i].started) + delay > now + minute)) return null;
    rows.forEach(({ key, delay }, i) => {
      const counter = pending[i];
      counter.started = Math.max(now, counter.started) + delay;
      counter.count += amount;
      local.set(key, counter);
    });
    return async (delta: number) => { for (const row of pending) row.count += delta; };
  }
  // One SQLite statement. Check every counter before changing any of them.
  // A refusal on a user's last row must not strand a global reservation.
  const values = rows.map(() => "(?, ?, ?)").join(", ");
  const accepted = await db.prepare(`
    WITH budgets(key, cap, delay) AS (VALUES ${values}),
      claim(at, amount) AS (VALUES (?, ?)),
      eligible AS MATERIALIZED (
        SELECT * FROM claim WHERE NOT EXISTS (
          SELECT 1 FROM budgets b JOIN usage_window u ON b.key = u.key
          WHERE u.count + amount > b.cap OR MAX(u.started, at) + b.delay > at + 60000
        )
      )
    INSERT INTO usage_window (key, started, count)
    SELECT key, at + delay, amount FROM budgets CROSS JOIN eligible WHERE true
    ON CONFLICT(key) DO UPDATE SET
      started = MAX(started - (SELECT at FROM claim), 0) + excluded.started,
      count = count + excluded.count
    RETURNING count
  `).bind(...rows.flatMap(r => [r.key, r.cap, r.delay]), now, amount).first<number>("count");
  if (accepted == null) return null;
  return async (delta: number) => {
    const keys = rows.map(row => row.key);
    await db.prepare("UPDATE usage_window SET count = count + ? WHERE key IN (" + keys.map(() => "?").join(", ") + ")")
      .bind(delta, ...keys).run();
  };
}

function valid(value?: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < 1_000_000_000;
}

// Units are estimated prompt tokens, speech characters or capture seconds.
// owner must be the authenticated server subject. Scheduled callers can pass
// the bound D1 instance directly outside an OpenNext request.
export async function reserveUsage(kind: Kind, units?: number, owner?: string, db?: D1Database): Promise<Usage | null> {
  const now = Date.now();
  const amount = cost(kind, units);
  if (!valid(amount) || !amount || (units !== undefined && !(units > 0)) || (kind === "background" && !owner)) return null;
  let host: CloudflareContext | undefined;
  let settle;
  try {
    const customer = process.env.SCREENLESS_AUTH === "customer";
    if (!db && (customer || "WebSocketPair" in globalThis)) host = getCloudflareContext();
    const rows = await limits(new Date(now).toISOString().slice(0, 7), kind, owner, amount);
    settle = await reserve(db ?? host?.env.AUTH_DB, rows, now, amount);
  } catch {
    console.warn(JSON.stringify({ usage: kind, error: "counter_unavailable" }));
    return null;
  }
  if (!settle) {
    console.info(JSON.stringify({ usage: kind, status: 429, error: "allowance" }));
    return null;
  }
  let finished = false;
  return {
    async finish(details = {}) {
      if (finished) return;
      finished = true;
      const { inputTokens, outputTokens, audioOutputTokens, durationSeconds, cachedInputTokens, cacheWriteTokens } = details;
      const status = valid(details.status) && details.status >= 100 && details.status < 600 ? details.status : 200;
      // Stateless narration can report zero input with valid audio output.
      const rendered = kind === "speech" && status === 200 && valid(audioOutputTokens) && audioOutputTokens > 0;
      const tokens = valid(inputTokens) && (inputTokens > 0 || rendered) && valid(outputTokens) &&
        (audioOutputTokens === undefined || valid(audioOutputTokens) && audioOutputTokens <= outputTokens) &&
        (cachedInputTokens === undefined || valid(cachedInputTokens)) &&
        (cacheWriteTokens === undefined || valid(cacheWriteTokens)) &&
        (cachedInputTokens ?? 0) + (cacheWriteTokens ?? 0) <= inputTokens;
      const duration = typeof durationSeconds === "number" && durationSeconds > 0 && durationSeconds <= 86400;
      const measured = kind === "transcribe" || kind === "realtime" ? duration : tokens;
      // Unknown outcomes, including disconnects, keep the original hold.
      const refused = [400, 401, 403, 413, 415, 429].includes(status);
      const actual = measured ? cost(kind, units, details) : refused ? 0 : amount;
      if (actual !== amount) {
        const update = settle(actual - amount).catch(() => {
          console.warn(JSON.stringify({ usage: kind, error: "settlement_unavailable" }));
        });
        if (actual < amount && host?.ctx?.waitUntil) host.ctx.waitUntil(update);
        else await update;
      }
      // No account identifiers, text, audio, tool payloads or raw errors.
      console.info(JSON.stringify({
        usage: kind, status, model: pricing[kind].model,
        elapsedMs: valid(details.elapsedMs) ? details.elapsedMs : Math.max(0, Date.now() - now),
        ...(tokens && { inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens, audioOutputTokens }),
        ...(duration && { durationSeconds }), estimatedMicros: actual, measured,
      }));
    },
  };
}
