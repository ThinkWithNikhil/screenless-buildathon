import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  entryPoints: ["src/server/usage.ts"], bundle: true, platform: "node",
  format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "console", "Date"]);

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync("migrations/0001_auth.sql", "utf8"));
  const records = [];
  const capture = text => records.push(JSON.parse(text));
  const clock = { time: Date.UTC(2026, 11, 31, 23, 59, 59) };
  const env = { NODE_ENV: "production", SCREENLESS_AUTH: "customer" };
  const host = { env: { AUTH_DB: {
    prepare: query => ({ bind: (...args) => ({
      first: async key => sql.prepare(query).get(...args)?.[key] ?? null,
      run: async () => sql.prepare(query).run(...args),
    }) }),
  } } };
  const worker = () => {
    const compiled = {};
    load(compiled, name => {
      assert.equal(name, "@opennextjs/cloudflare");
      return { getCloudflareContext: () => host };
    }, { env }, { warn: capture, info: capture }, class extends Date { static now() { return clock.time; } });
    return compiled.exports.reserveUsage;
  };
  const spent = (month = "2026-12") =>
    sql.prepare("SELECT count FROM usage_window WHERE key = ?").get("openai:" + month)?.count;
  return { worker, sql, records, env, host, clock, spent };
}

test("all models and Workers share atomic UTC monthly reservations, including pending calls", async t => {
  const { worker, env, clock, spent } = fixture(t);
  env.OPENAI_MONTHLY_BUDGET_USD = "0.09";
  const one = worker(), two = worker();
  const requests = await Promise.all([one("realtime", 300), two("realtime", 300)]);
  assert.equal(requests.filter(Boolean).length, 1);
  assert.equal(spent(), 85000);
  assert.equal(await two("speech", 400), null);
  const hold = await two("transcribe", 60);
  assert.equal(spent(), 89500);
  assert.equal(await one("home", 1200), null);
  clock.time += 1000;
  assert.ok(await two("realtime", 300));
  await Promise.all([hold.finish({ durationSeconds: 4 }), hold.finish({ durationSeconds: 3 })]);
  assert.equal(spent(), 85300);
  assert.equal(spent("2027-01"), 85000);
});

test("usage follows provider tokens, including audio output, and keeps only allow-listed fields", async t => {
  const { worker, spent, records, clock } = fixture(t);
  const reserve = worker();
  const rates = { home: 150, intent: 150, background: 150, quick: 3000, standard: 3000, deep: 12000, speech: 1720 };
  let sum = 0;
  for (const [kind, expected] of Object.entries(rates)) {
    const usage = await reserve(kind, 250, "private");
    assert.ok(spent() > sum + expected);
    clock.time += 30;
    await usage.finish({
      inputTokens: 1000, outputTokens: 100, audioOutputTokens: kind === "speech" ? 50 : undefined,
      account: "private", provider: { prompt: "private" }, transcript: "private",
    });
    sum += expected;
    assert.equal(spent(), sum);
    assert.equal(records.at(-1).estimatedMicros, expected);
    assert.equal(records.at(-1).elapsedMs, 30);
    assert.equal(records.at(-1).measured, true);
  }
  assert.doesNotMatch(JSON.stringify(records), /private/);
});

test("completed stateless speech settles against reported audio even with zero input", async t => {
  const { worker, spent, records } = fixture(t);
  const call = await worker()("speech", 80);
  await call.finish({ status: 200, inputTokens: 0, outputTokens: 59, audioOutputTokens: 41 });
  assert.equal(spent(), 864);
  assert.equal(records.at(-1).measured, true);
});

test("unreported and interrupted calls keep their reservation, confirmed refusals release it", async t => {
  const { worker, spent, records } = fixture(t);
  const reserve = worker();
  const call = await reserve("speech", 300);
  const estimate = spent();
  await call.finish({ status: 499, inputTokens: 0, outputTokens: 0, elapsedMs: "private" });
  assert.equal(spent(), estimate);
  assert.equal(records.at(-1).measured, false);
  assert.doesNotMatch(JSON.stringify(records), /private/);
  const failed = await reserve("transcribe", 60);
  await failed.finish({ status: 429 });
  assert.equal(spent(), estimate);
  const empty = await reserve("transcribe", 60);
  await empty.finish({ status: 422, durationSeconds: 1.25 });
  assert.equal(spent(), estimate + 150);
});

test("oversized actuals block the next call and the configured limit can only lower the cap", async t => {
  const { worker, spent, env, sql } = fixture(t);
  const reserve = worker();
  env.OPENAI_MONTHLY_BUDGET_USD = "0.005";
  const hold = await reserve("transcribe", 60);
  await hold.finish({ durationSeconds: 120 });
  assert.equal(spent(), 9000);
  assert.equal(await reserve("home"), null);
  for (const config of ["invalid", "-1", "0"]) {
    env.OPENAI_MONTHLY_BUDGET_USD = config;
    assert.equal(await reserve("home"), null);
  }
  sql.exec("UPDATE usage_window SET count = 99999999");
  env.OPENAI_MONTHLY_BUDGET_USD = "500";
  assert.equal(await reserve("home"), null);
  assert.equal(spent(), 99999999);
});

test("runaway requests are paced across isolates and the transient limit refills", async t => {
  const { worker, clock, spent } = fixture(t);
  clock.time -= 120000;
  const reserve = worker();
  for (let n = 0; n < 23; n++) assert.ok(await reserve("realtime", 300));
  assert.equal(await worker()("realtime", 300), null);
  assert.equal(spent(), 23 * 85000);
  clock.time += 60000;
  assert.ok(await worker()("realtime", 300));
  assert.equal(spent(), 24 * 85000);
});

test("refunds can finish in the Worker background, with the hold intact until settlement", async t => {
  const { worker, host, spent, env } = fixture(t);
  const reserve = worker();
  env.OPENAI_MONTHLY_BUDGET_USD = "0.005";
  const background = [];
  host.ctx = { waitUntil: promise => background.push(promise) };
  const db = host.env.AUTH_DB;
  const prepare = db.prepare;
  const refund = Promise.withResolvers();
  db.prepare = query => query.startsWith("UPDATE") ? {
    bind: (...args) => ({ run: async () => { await refund.promise; return prepare(query).bind(...args).run(); } }),
  } : prepare(query);
  const recording = await reserve("transcribe", 60);
  await recording.finish({ durationSeconds: 5 });
  assert.equal(background.length, 1);
  assert.equal(spent(), 4500);
  assert.equal(await reserve("transcribe", 60), null);
  refund.resolve();
  await Promise.all(background);
  assert.equal(spent(), 375);
  assert.ok(await reserve("transcribe", 60));
});

test("customer D1 failures fail closed without reporting raw errors, dev without D1 remains bounded", async t => {
  const { worker, env, host, sql, records } = fixture(t);
  const reserve = worker();
  const pending = await reserve("transcribe", 60);
  sql.exec("DROP TABLE usage_window");
  await pending.finish({ durationSeconds: 5 });
  assert.equal(await reserve("home"), null);
  delete host.env.AUTH_DB;
  assert.equal(await reserve("home"), null);
  assert.doesNotMatch(JSON.stringify(records), /usage_window|sqlite/i);
  delete env.SCREENLESS_AUTH;
  env.NODE_ENV = "development";
  env.OPENAI_MONTHLY_BUDGET_USD = "0.09";
  assert.ok(await reserve("realtime", 300));
  assert.equal(await reserve("realtime", 300), null);
});

test("provider cache reads and writes are disjoint and invalid totals cannot release funds", async t => {
  const { worker, records, spent } = fixture(t);
  const reserve = worker();
  const call = await reserve("standard", 2000, "a");
  await call.finish({ inputTokens: 2000, cachedInputTokens: 1500, cacheWriteTokens: 100, outputTokens: 200 });
  assert.equal(spent(), 1500 * .1 + 100 * 2.5 + 400 * 2 + 200 * 10);
  assert.equal(records.at(-1).cacheWriteTokens, 100);
  for (const bad of [{ cachedInputTokens: -1 }, { cacheWriteTokens: "private" },
    { cachedInputTokens: 34, cacheWriteTokens: 68 }]) {
    const next = await reserve("quick", 1000, "a");
    const held = spent();
    await next.finish({ inputTokens: 100, outputTokens: 25, ...bad });
    assert.equal(spent(), held);
    assert.equal(records.at(-1).measured, false);
  }
  assert.doesNotMatch(JSON.stringify(records), /private/);
});

test("one tenant reaching their allowance never blocks or charges another tenant", async t => {
  const { worker, env, sql, spent, records } = fixture(t);
  env.OPENAI_USER_BUDGET_USD = ".085";
  const a = worker(), b = worker();
  const calls = await Promise.all([a("realtime", 300, "a@private.test"), b("realtime", 300, "a@private.test")]);
  assert.equal(calls.filter(Boolean).length, 1);
  assert.equal(spent(), 85000);
  assert.equal(await a("intent", 200, "a@private.test"), null);
  assert.equal(spent(), 85000);
  const own = await b("realtime", 300, "b@private.test");
  assert.equal(spent(), 170000);
  await own.finish({ status: 400 });
  assert.equal(spent(), 85000);
  assert.ok(await a("realtime", 300, "b@private.test"));
  const keys = sql.prepare("SELECT key FROM usage_window").all();
  assert.equal(keys.length, 3);
  assert.doesNotMatch(JSON.stringify({ keys, records }), /private/);
});

test("background work is bounded independently and atomic across all four counters", async t => {
  const { worker, env, sql, host, spent } = fixture(t);
  env.OPENAI_BACKGROUND_BUDGET_USD = ".001";
  const reserve = worker();
  assert.equal(await reserve("background", 300), null);
  const own = await reserve("background", 300, "first", host.env.AUTH_DB);
  assert.ok(own);
  assert.equal(sql.prepare("SELECT count(*) n FROM usage_window").get().n, 4);
  const before = sql.prepare("SELECT * FROM usage_window ORDER BY key").all();
  assert.equal(await worker()("background", 300, "second"), null);
  assert.deepEqual(sql.prepare("SELECT * FROM usage_window ORDER BY key").all(), before);
  await own.finish({ inputTokens: 300, outputTokens: 90 });
  assert.equal(spent(), 75);
  assert.ok(sql.prepare("SELECT count FROM usage_window").all().every(r => r.count === 75));
  assert.ok(await worker()("background", 300, "second"));
  env.OPENAI_BACKGROUND_BUDGET_USD = "0";
  assert.equal(await reserve("background", 100, "first"), null);
  assert.ok(await reserve("quick", 2000, "first"));
});

test("background share per user and global share remain bounded even with high configuration", async t => {
  const { worker, env, spent } = fixture(t);
  env.OPENAI_MONTHLY_BUDGET_USD = ".02";
  env.OPENAI_USER_BUDGET_USD = ".01";
  env.OPENAI_BACKGROUND_BUDGET_USD = "200";
  const reserve = worker();
  assert.ok(await reserve("background", 300, "one"));
  assert.equal(await reserve("background", 300, "one"), null);
  assert.ok(await reserve("background", 300, "two"));
  assert.ok(spent() < 2000);
  assert.equal(await reserve("background", 300, "three"), null);
  assert.ok(await reserve("transcribe", 60, "one"));
});

test("development mode keeps the same account and background limits and rotates the month", async t => {
  const { worker, env, clock } = fixture(t);
  env.OPENAI_USER_BUDGET_USD = ".01";
  delete env.SCREENLESS_AUTH;
  const reserve = worker();
  assert.ok(await reserve("background", 300, "one"));
  assert.equal(await reserve("background", 300, "one"), null);
  assert.ok(await reserve("background", 300, "two"));
  clock.time += 1000;
  assert.ok(await reserve("background", 300, "one"));
});

test("a longer narration charges each played segment once and stops when its user runs out", async t => {
  const { worker, env, records, spent } = fixture(t);
  const reserve = worker();
  env.OPENAI_USER_BUDGET_USD = ".025";
  const segment = { inputTokens: 100, outputTokens: 500, audioOutputTokens: 480, durationSeconds: 10 };
  for (let i = 1; i <= 2; i++) {
    const speech = await reserve("speech", 310, "speaker");
    assert.ok(speech);
    await Promise.all([speech.finish(segment), speech.finish({ status: 499 })]);
    assert.equal(spent(), 9708 * i);
  }
  assert.equal(await reserve("speech", 310, "speaker"), null);
  assert.ok(await reserve("speech", 310, "someone-else"));
  assert.doesNotMatch(JSON.stringify(records), /speaker|someone-else/);
});
