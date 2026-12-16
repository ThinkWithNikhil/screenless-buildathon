import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const code = buildSync({ stdin: { contents: `
  export * from "./src/server/background";
  export * from "./src/server/background-runner";
`, resolveDir: process.cwd() }, platform: "node", format: "cjs", bundle: true, packages: "external", write: false }).outputFiles[0].text;
const load = compileFunction(code, ["module", "require", "process", "fetch", "console"]);
const first = Date.UTC(2026,11,16,10), day = 86400000, hour = 3600000, minute = 60000;
const owner = "app:user_a";
const plan = { enabled: true, timezone: "UTC", cadence: "daily", sources: {}, topics: ["Architecture", "Science"] };
const row = (topic, url = "https://example.org/" + topic) => ({ kind: "discovery", topic, title: "Report",
  url, description: "A study", date: "2026-12-16" });
const method = async (key = "googlecalendar", id = "ca_calendar") => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([owner, key, id])));
  return Buffer.from(digest).toString("hex");
};

function fixture(t, fetcher = () => { throw Error("Unexpected network"); }) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const migration of ["0001_auth", "0002_background_home"]) sql.exec(readFileSync("migrations/"+migration+".sql","utf8"));
  for (const id of ["a","b","c"]) sql.prepare("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)")
    .run(id, id, id+"@example.test");
  const db = {
    prepare: query => ({ bind: (...params) => ({
      first: async key => sql.prepare(query).get(...params)?.[key] ?? null,
      all: async () => ({ results: sql.prepare(query).all(...params) }),
      run: async () => sql.prepare(query).run(...params),
    }) }),
    batch: async statements => Promise.all(statements.map(s => s.all())),
  };
  const env = { APP_ID: "app", SCREENLESS_AUTH: "customer", COMPOSIO_API_KEY: "private", COMPOSIO_CALLBACK_VERIFIED: "1" };
  const logs = [], capture = line => logs.push(JSON.parse(line));
  const instance = () => {
    const mod = {};
    load(mod, createRequire(import.meta.url), { env }, fetcher, { info: capture, warn: capture });
    return mod.exports;
  };
  const api = instance();
  return { ...api, db, sql, logs, env, instance,
    get: (time = first, who = owner) => api.readBackground(db, who, true, time),
    save: (settings = plan, time = first, who = owner) => api.saveBackground(db, who, false, {
      revision: sql.prepare("SELECT revision FROM background_home WHERE owner=?").get(who)?.revision, ...settings,
    }, time),
  };
}

test("explicit source scopes, IANA scheduling and bounded public topics", async t => {
  const f = fixture(t);
  assert.ok(f.backgroundAction.safeParse(plan).success);
  for (const change of [{ owner }, { topics: ["test@example.com"] }, { topics: ["x", "X"] },
    { topics: ["a","b","c","d"] }, { topics: [] }, { timezone: "Wrong/Zone" }, { cadence: "always" },
    { sources: { gmail: "wrong" } }, { sources: { github: "a".repeat(64) } }, { memories: ["local"] }])
    assert.equal(f.backgroundAction.safeParse({ ...plan, ...change }).success, false);
  assert.ok(f.backgroundAction.safeParse({ ...plan, topics: ["డిజైన్", "C++", "O’Keeffe"] }).success);
  const india = { ...plan, timezone: "Asia/Kolkata" };
  assert.equal(f.localSchedule(india, Date.UTC(2026,11,16,0,29)).morning, Date.UTC(2026,11,16,0,30));
  assert.equal(f.localSchedule(india, Date.UTC(2026,11,16,0,30)).open, true);
  const weekend = { ...plan, cadence: "weekends", timezone: "America/New_York" };
  assert.equal(f.localSchedule(weekend, Date.UTC(2026,2,7,20)).morning, Date.UTC(2026,2,8,10));
  assert.equal(f.localSchedule(weekend, Date.UTC(2026,2,8,20)).morning, Date.UTC(2026,2,14,10));
  assert.ok(await f.save(weekend));
  assert.deepEqual(await f.runBackground(f.db, () => assert.fail(), first), []);
  assert.equal((await f.get()).snapshot, null);
});

test("a stale tab cannot restore paused or removed consent", async t => {
  const f = fixture(t);
  await f.save();
  const { revision } = await f.get();
  assert.match(revision, /^[a-f0-9]{32}$/);
  const request = f.backgroundAction.parse({ ...plan, revision });
  await f.save({ ...plan, enabled: false });
  assert.equal(await f.save(request), false);
  assert.equal(await f.save({ ...plan, revision: undefined }), false);
  assert.equal((await f.get()).settings.enabled, false);
  await f.removeBackground(f.db, owner);
  assert.equal(await f.save(request), false);
  assert.equal((await f.get()).settings, null);
});

test("Cron works without a session, skips unchanged runs and isolates simultaneous Workers", async t => {
  const f = fixture(t);
  assert.equal((await f.get()).settings,null);
  assert.equal(await f.save(plan,first,"app:user_fake"),false);
  assert.ok(await f.save());
  let calls = 0;
  const discover = async (topic, signal, ctx) => {
    calls++;
    assert.equal(ctx.userId,owner);
    assert.equal(signal.aborted,false);
    return [row(topic),row(topic),row("foreign")];
  };
  const runs = await Promise.all([f.runBackground(f.db,discover,first), f.instance().runBackground(f.db,discover,first)]);
  assert.deepEqual(runs.flat(),["prepared"]);
  assert.equal((await f.get()).snapshot.reads.length,1);
  assert.deepEqual(await f.runBackground(f.db,discover,first+hour),[]);
  assert.equal(calls,1);
  assert.equal((await f.get(first, "app:user_b")).snapshot,null);
  assert.ok(await f.save());
  assert.equal((await f.get()).snapshot.reads.length,1);
  assert.doesNotMatch(JSON.stringify(f.logs),/Architecture|Science|app:user|example\.org|private/);
  f.sql.exec("DELETE FROM user WHERE id='a'");
  assert.equal((await f.get()).settings,null);
});

test("rotate topics, keep three fresh items, omit hidden URLs and expire records", async t => {
  const f = fixture(t);
  await f.save();
  const queries = [];
  async function discover(topic, _, ctx) {
    queries.push([topic, ctx.previous.length]);
    return [row(topic), row(topic,"https://example.org/"+topic+"-more")];
  }
  await f.runBackground(f.db,discover,first);
  assert.equal(await f.dismissRead(f.db, owner, "https://unknown.example/",first),false);
  assert.equal(await f.dismissRead(f.db, owner, row("Architecture").url,first),true);
  await f.runBackground(f.db,discover,first+day);
  const next = (await f.get(first+day)).snapshot;
  assert.equal(next.reads[0].topic,"Science");
  assert.equal(next.reads[1].topic,"Architecture");
  assert.equal(next.reads.length,3);
  await f.runBackground(f.db,discover,first+2*day);
  assert.deepEqual(queries,[["Architecture",0],["Science",1],["Architecture",3]]);
  assert.ok(!(await f.get(first+2*day)).snapshot.reads.some(r => r.url === row("Architecture").url));
  await f.runBackground(f.db,discover,first+3*day);
  assert.equal((await f.get(first+3*day)).snapshot.reads.some(r => r.topic==="Architecture"),false);
  assert.equal((await f.get(first+5*day)).snapshot,null);
  await f.runBackground(f.db,discover,first+36*day);
  assert.equal((await f.get(first+36*day)).settings.enabled,false);
  assert.equal(f.sql.prepare("SELECT articles FROM background_home").get().articles,"[]");
  await f.runBackground(f.db,discover,first+98*day);
  assert.equal((await f.get(first+98*day)).settings,null);
});

test("late research cannot restore a paused, deleted or replaced account", async t => {
  const f = fixture(t);
  await f.save();
  const wait = Promise.withResolvers(), started = Promise.withResolvers();
  const run = f.runBackground(f.db, () => { started.resolve(); return wait.promise; },first);
  await started.promise;
  await f.save({ ...plan,enabled:false });
  wait.resolve([row("Architecture")]);
  assert.deepEqual(await run,["cancelled"]);
  assert.equal((await f.get()).snapshot,null);
  await f.save(plan, first+hour);
  const noDuplicate = await f.runBackground(f.db, () => assert.fail(),first+hour);
  assert.deepEqual(noDuplicate,["prepared"]);
  assert.equal((await f.get(first+hour)).issue,null);
  await f.removeBackground(f.db,owner);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM background_home").get().n,0);
  await f.save(plan, first+day);
  await f.runBackground(f.db, async () => { await f.removeBackground(f.db,owner); return [row("Architecture")]; }, first+day);
  assert.equal((await f.get(first+day)).snapshot,null);
});

const account = (slug, id) => ({ toolkit: {slug}, user_id: owner, status:"ACTIVE", id,
  auth_config:{id:"ac_test"}, state: { val:{access_token:"secret"} } });

test("queued reads check exact provider version, recover expired leases and refresh before meetings", async t => {
  let active = "ca_calendar", calls = 0, fail = true;
  const f = fixture(t, async (url, init) => {
    if (url.includes("/connected_accounts?")) return Response.json({ items: [
      account("googlecalendar",active),account("gmail","ca_inbox"),account("todoist","ca_tasks"),
    ] });
    calls++;
    assert.equal(JSON.parse(init.body).connected_account_id,"ca_calendar");
    if (fail) return new Response(null,{status:503});
    return Response.json({ successful:true, log_id:"read", data:{ items:[{
      summary:"Private event", description:"private description",start:{dateTime:new Date(first+hour).toISOString()},
    }] } });
  });
  const settings = { ...plan, topics:[], sources:{ googlecalendar:await method() } };
  await f.save(settings);
  f.sql.prepare("UPDATE background_home SET lease='old',lease_until=?").run(first+minute);
  assert.deepEqual(await f.runBackground(f.db,()=>[],first),[]);
  assert.deepEqual(await f.runBackground(f.db,()=>[],first+2*minute),["partial"]);
  assert.equal((await f.get()).nextAt,first+12*minute);
  fail = false;
  await f.runBackground(f.db,()=>[],first+12*minute);
  const data = await f.get(first+13*minute);
  assert.deepEqual(data.snapshot.accounts.map(a=>a.toolkit),["googlecalendar"]);
  assert.equal(data.snapshot.accounts[0].glance.items[0].label,"Private event");
  assert.doesNotMatch(JSON.stringify(data),/secret|description|ca_calendar/);
  assert.doesNotMatch(JSON.stringify(f.logs),/Private event/);
  assert.equal(data.nextAt,first+30*minute);
  assert.equal((await f.readBackground(f.db,owner,false,first+15*minute)).snapshot.accounts.length,0);
  active = "ca_new";
  await f.runBackground(f.db,()=>[],first+31*minute);
  assert.equal((await f.get(first+31*minute)).issue,"reconnect");
  assert.equal((await f.get(first+31*minute)).snapshot,null);
  assert.deepEqual((await f.get(first+31*minute)).settings.sources,{});
  assert.deepEqual(await f.runBackground(f.db,()=>[],first+day),[]);
  assert.equal(calls,2);
});

test("disconnect while checking grants stops the actual private read and clears stored results",async t=>{
  let reads=0;
  const f = fixture(t, async url => {
    if (url.includes("/connected_accounts?")) {
      await f.revokeBackgroundSource(f.db,owner,"googlecalendar");
      return Response.json({ items:[account("googlecalendar","ca_calendar")] });
    }
    reads++;
    throw Error("Not permitted");
  });
  await f.save({ ...plan, topics:[], sources:{ googlecalendar:await method() } });
  assert.deepEqual(await f.runBackground(f.db,()=>[],first),["cancelled"]);
  const data = await f.get();
  assert.equal(data.settings.enabled,false);
  assert.deepEqual(data.settings.sources,{});
  assert.equal(reads,0);
});

test("Spotify art comes from the original attributed track and rejects foreign images",async t=>{
  const allowed="https://i.scdn.co/image/"+"a".repeat(40);
  const f = fixture(t,async url => url.includes("/connected_accounts?")
    ? Response.json({ items:[account("spotify","ca_music")] })
    : Response.json({ successful:true, log_id:"read",data:{items:[allowed,allowed+"?token=secret","https://example.org/test"].map((url,i)=>({
      track:{id:String(i+1).repeat(22),name:"Track "+i,album:{images:[{url,width:300,height:300}]}} }))} }));
  f.env.COMPOSIO_SPOTIFY_ACCESS="business";
  f.env.COMPOSIO_SPOTIFY_AUTH_CONFIG_ID="ac_test";
  await f.save({ ...plan, topics:[], sources:{spotify:await method("spotify","ca_music")} });
  await f.runBackground(f.db,()=>[],first);
  const data = await f.get();
  assert.deepEqual(data.snapshot.accounts[0].glance.items.map(item=>item.artwork),[allowed,undefined,undefined]);
  assert.doesNotMatch(JSON.stringify(data),/secret/);
});

test("pause disables topic-only research, scopes are checked again before paid curation",async t=>{
  const f = fixture(t);
  await f.save({ ...plan, enabled:false });
  assert.deepEqual(await f.runBackground(f.db,()=>assert.fail(),first),[]);
  await f.save();
  let checks = 0;
  const result = await f.runBackground(f.db,async (topic, _, context) => {
    assert.equal(await context.current(),true);
    checks++;
    await f.save({ ...plan,enabled:false });
    checks++;
    assert.equal(await context.current(),false);
    return [row(topic)];
  },first);
  assert.equal(checks,2);
  assert.deepEqual(result,["cancelled"]);
  assert.deepEqual(await f.runBackground(f.db,()=>assert.fail(),first+day),[]);
});

test("device topic, provider authorization and the connected preview are separate scopes",async t=>{
  let checks = 0;
  const f = fixture(t,async () => { checks++; throw Error("No account work"); });
  f.env.COMPOSIO_CALLBACK_VERIFIED = "0";
  await f.save({ ...plan, sources:{ googlecalendar:await method() } });
  const research = [];
  await f.runBackground(f.db,async query => { research.push(query); return [row(query)]; }, first);
  const value = await f.get();
  assert.equal(value.issue,"unavailable");
  assert.deepEqual(value.snapshot.accounts,[]);
  assert.equal(value.snapshot.reads[0].topic,"Architecture");
  assert.equal(checks,0);
  assert.deepEqual(research,["Architecture"]);
  const firstTry = value.nextAt;
  await f.runBackground(f.db,async query => { research.push(query); return []; },firstTry);
  assert.deepEqual(research,["Architecture"]);
  assert.equal(checks,0);
});

test("a settings change cannot spend repeatedly and cannot leave an old discovery readable",async t=>{
  const f = fixture(t);
  let calls = 0;
  const search = async topic => { calls++; return [row(topic)]; };
  await f.save();
  await f.runBackground(f.db,search,first);
  await f.save({ ...plan,topics:["Biographies"] },first+hour);
  assert.equal((await f.get(first+hour)).snapshot,null);
  assert.equal(f.sql.prepare("SELECT articles FROM background_home").get().articles,"[]");
  await f.runBackground(f.db,search,first+hour);
  assert.equal(calls,1);
  await f.removeBackground(f.db,owner);
  await f.save({ ...plan,topics:["Biographies"] },first+2*hour);
  await f.runBackground(f.db,search,first+2*hour);
  assert.equal(calls,1);
  const claim = f.sql.prepare("SELECT * FROM home_research_claim").get();
  assert.doesNotMatch(JSON.stringify(claim), /user_a|Architecture|Biographies/);
  await f.runBackground(f.db,search,first+day);
  assert.equal(calls,2);
  assert.equal((await f.get(first+day)).snapshot.reads[0].topic,"Biographies");
  await f.removeBackground(f.db,owner);
  await f.runBackground(f.db,search,first+3*day);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM home_research_claim").get().n,0);
});

test("a topic outage and a timezone change cannot sidestep the daily allowance", async t => {
  const f = fixture(t);
  await f.save();
  const queries = [];
  const outage = async topic => { queries.push(topic); throw Error("Private failed query"); };
  assert.deepEqual(await f.runBackground(f.db,outage,first),["partial"]);
  assert.equal((await f.get()).issue,"unavailable");
  const tomorrowInTokyo = first + 14*hour;
  await f.save({ ...plan, timezone: "Asia/Tokyo" }, tomorrowInTokyo);
  await f.runBackground(f.db,outage,tomorrowInTokyo);
  const next = (await f.get(tomorrowInTokyo)).nextAt;
  assert.equal(next,first+20*hour);
  assert.deepEqual(queries,["Architecture"]);
  await f.runBackground(f.db,outage,next);
  assert.deepEqual(queries,["Architecture","Science"]);
  assert.doesNotMatch(JSON.stringify(f.logs),/Private|Architecture|Science/);
});

test("unverified and remapped user identities never receive jobs for previous grants", async t => {
  const f = fixture(t);
  await f.save();
  f.sql.exec("UPDATE user SET emailVerified=0 WHERE id='a'");
  assert.deepEqual(await f.runBackground(f.db,()=>assert.fail(),first),[]);
  f.sql.exec("UPDATE user SET emailVerified=1 WHERE id='a'; INSERT INTO workspace_owner(userId,subject) VALUES('a','pilot');");
  assert.deepEqual(await f.runBackground(f.db,()=>assert.fail(),first),[]);
  assert.equal(await f.save({ ...plan,topics:["Other"] }),false);
  assert.equal(await f.save(plan,first,"app:pilot"),false);
  assert.equal(await f.saveBackground(f.db,"app:pilot",true,plan,first),true);
  const prepared = await f.runBackground(f.db,async (topic,signal,ctx) => {
    assert.equal(ctx.userId,"app:pilot");
    return [row(topic)];
  },first);
  assert.deepEqual(prepared,["prepared"]);
  assert.equal((await f.get()).snapshot,null);
  assert.equal((await f.get(first,"app:pilot")).snapshot.reads.length,1);
});
