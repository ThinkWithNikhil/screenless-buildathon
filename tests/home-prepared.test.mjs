import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { createBackgroundStore, preparedAccounts, previousStart, readTopics } from "./src/screen/home-prepared";
      export { admission, composeEdition, editionRequest, recentReads } from "./src/screen/home-edition";
      export { readPool, selectReads, homePhoto } from "./src/screen/home-reads";
    `,
  },
  bundle: true, write: false, jsx: "automatic", platform: "node", format: "cjs", packages: "external", outfile: "prepared.cjs",
});
const mod = {};
const storage = new Map();
compileFunction(outputFiles[0].text, ["module", "require", "localStorage"])(
  mod, createRequire(import.meta.url), { getItem: key => storage.get(key) ?? null });
const { createBackgroundStore, preparedAccounts, previousStart, readTopics, admission, composeEdition,
  editionRequest, recentReads, readPool, selectReads, homePhoto } = mod.exports;

const now = Date.now();
const date = new Date(now).toISOString().slice(0, 10);
const version = "1".repeat(64);
const settings = { enabled: true, timezone: "Asia/Kolkata", cadence: "daily",
  topics: ["Music"], sources: { googletasks: version } };
const account = { connected: true, home: true, name: "Google Tasks", toolkit: "googletasks",
  accountVersion: version, glance: { title: "Today", items: [{ label: "Tune guitar", at: date }] } };
const read = { kind: "discovery", title: "Recording sounds", date, url: "https://doi.org/10.4444/test",
  topic: "Music", description: "A recording technique for live music.", evidence: "paper", presentation: "feature" };
const snapshot = { accounts: [account], reads: [read], changes: 1, preparedAt: now - 60000, expiresAt: now + 3600000 };
const enabled = { settings, snapshot, issue: null, nextAt: now + 60000 };

test("explicit topics only, exact-source photo credits, expiry and unknown metadata", () => {
  assert.deepEqual(readTopics(""), []);
  assert.deepEqual(readTopics(" Music, music, മലയാളം , C++"), ["Music", "മലയാളം", "C++"]);
  for (const bad of ["a,b,c,d", "x".repeat(53), "me@example.com", "https://example.org", "12"])
    assert.equal(readTopics(bad), undefined);
  assert.deepEqual(readPool([read], now), []);
  assert.deepEqual(readPool([read, { ...read, topic: "Other" },
    { ...read, url: "https://example.com@attacker.test/" }], now, ["Music"]), [read]);
  const imageUrl = "https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/Guitar.jpg/300px-Guitar.jpg";
  const imageSource = "https://commons.wikimedia.org/wiki/File:Guitar.jpg";
  const image = { imageUrl, imageSource };
  assert.deepEqual(homePhoto(image), { src: imageUrl, source: imageSource });
  for (const patch of [{ imageSource: undefined }, { imageSource: imageSource + "1" },
    { imageUrl: imageUrl + "?foo=bar" }, { imageUrl: imageUrl.replace("300px-Guitar", "300px-Star") },
    { imageUrl: imageUrl.replace("upload.wikimedia.org", "example.org") }])
    assert.equal(homePhoto({ ...image, ...patch }), undefined);
});

test("unknown, stale and failed responses fail closed, and a pause beats an in-flight refresh", async () => {
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const queue = [wait, { ...enabled, settings: { ...settings, enabled: false } }, enabled, { ...enabled,
    snapshot: { ...snapshot, expiresAt: now - 1 } }, { ...enabled, settings: { ...settings, sources: { bad: version } } },
    enabled, null];
  const requests = [];
  const store = createBackgroundStore("user-a", async (path, init) => {
    assert.equal(path, "/api/home/background");
    assert.equal(init.headers["X-Screenless-Owner"], "user-a");
    requests.push(init);
    const body = await queue.shift();
    return body ? Response.json(body) : new Response(null, { status: 503 });
  });
  const first = store.load();
  const pause = { ...settings, enabled: false };
  assert.equal(await store.load(pause), true);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].body, undefined);
  assert.deepEqual(JSON.parse(requests[1].body), pause);
  finish(enabled);
  assert.equal(await first, false);
  assert.equal(store.snapshot().data.snapshot, null);
  assert.deepEqual(store.snapshot().data.settings, pause);
  assert.equal(await store.load(), true);
  assert.deepEqual(store.snapshot().data.snapshot, snapshot);
  assert.equal(await store.load(), true);
  assert.equal(store.snapshot().data.snapshot, null);
  assert.equal(await store.load(), false);
  assert.equal(store.snapshot().data, undefined);
  assert.equal(await store.load(), true);
  assert.equal(await store.load({ remove: true }), false);
  assert.equal(store.snapshot().data.snapshot, null);
  assert.equal(store.snapshot().failed, true);
});

test("never show a stale, mismatched, disabled or unselected prepared source", () => {
  const host = { owner: "user-a", settings: { prefs: { tools: { composio: true } } }, integrations: true,
    connections: { owner: "user-a", enabled: true, loading: true, accounts: [] } };
  const select = (patch = {}, at = now) =>
    preparedAccounts({ ...host, connections: { ...host.connections, ...patch } }, enabled, at)?.accounts ?? [];
  assert.deepEqual(select(), []);
  const key = "screenless:home-apps:v1:user-a";
  storage.set(key, JSON.stringify({ apps: ["googletasks"], googletasksVersion: version }));
  assert.deepEqual(select(), [account]);
  assert.deepEqual(select({ accounts: [account] }), [account]);
  for (const patch of [{ owner: "user-b" }, { enabled: false }, { updatedAt: new Date(now).toISOString() },
    { loading: false }, { homeError: "refresh failed" }, { disconnecting: "googletasks" },
    ...[{ accountCount: 2 }, { home: false }, { connected: false }, { accountVersion: "2".repeat(64) }]
      .map(change => ({ accounts: [{ ...account, ...change }] }))])
    assert.deepEqual(select(patch), []);
  assert.deepEqual(select({}, snapshot.expiresAt), []);
  storage.delete(key);
});

test("a concurrent removal wins over a stale editor without replaying the write", async () => {
  const calls = [];
  const revision = "a".repeat(32);
  const store = createBackgroundStore("user-a", async (_, { method, body }) => {
    calls.push([method, body && JSON.parse(body)]);
    if (calls.length === 1) return Response.json({ ...enabled, revision });
    if (calls.length === 2) return new Response(null, { status: 409 });
    return Response.json({ settings: null, snapshot: null, issue: null, nextAt: null });
  });
  assert.equal(await store.load(), true);
  assert.equal(await store.load(settings), false);
  assert.equal(store.snapshot().data.settings, null);
  assert.deepEqual(calls, [["GET", undefined], ["POST", { ...settings, revision }], ["GET", undefined]]);
});

test("opened research rests for seven days, duplicate links and unmatched public filler do not surface", () => {
  const prefs = { day: date, period: "morning" };
  const picks = selectReads([read, { ...read, title: "Another title" },
    { ...read, kind: "popular", title: "Something else", url: "https://en.wikipedia.org/wiki/Other" }], [], [], prefs);
  const lead = picks[0];
  assert.equal(lead.presentation, "feature");
  assert.equal(lead.context, "Music · Paper");
  assert.deepEqual(composeEdition([], picks, []), [lead]);
  const history = JSON.stringify([[lead.id, now], ["", now], ["other", now + 1]]);
  assert.deepEqual(composeEdition([], picks, recentReads(history, now)), []);
  assert.deepEqual(recentReads(JSON.stringify([[lead.id, now]]), now + 7 * 86400000), []);
  assert.deepEqual(recentReads("oops", now), []);
});

test("a prepared task's title cannot become model evidence via foreground ranking", () => {
  const row = { kind: "task", title: "Tune guitar", reason: "Scheduled today", id: "a" };
  assert.equal(editionRequest([row, { ...row, preparedAt: now }], "morning"), undefined);
  const result = admission(["a", "b"], { order: [1, 0], suggestions: [
    { index: 0, question: "How should I prepare?", presentation: "feature" },
    { index: 1, question: "Can I reschedule?", presentation: "oversized" },
  ] });
  assert.deepEqual([...result.sizes], [["a", "feature"]]);
});

test("a changed calendar start needs a fresh earlier snapshot, same consent and a unique occurrence link", () => {
  const at = +new Date(2026, 11, 16, 14);
  const event = { label: "Review", at: new Date(at).toISOString(), url:"https://calendar.google.com/event?eid=unique" };
  const lead = { title:event.label, kind:"meeting", toolkit:"googlecalendar", url:event.url, at };
  const earlier = { ...event, at: new Date(at - 3600000).toISOString() };
  const account = { toolkit:"googlecalendar", home:true, connected:true, accountVersion:version, glance:{items:[event]} };
  const snapshot = { preparedAt:now - 120000, expiresAt:now + 600000, accounts:[{...account,glance:{items:[earlier]}}] };
  const data = { settings:{enabled:true,sources:{googlecalendar:version}}, snapshot };
  const host = { owner:"one", integrations:true, settings:{prefs:{tools:{composio:true}}},
    connections:{ owner:"one", enabled:true, updatedAt:new Date(now).toISOString(), cards:[account] } };
  assert.equal(previousStart(host,data,lead,now),at - 3600000);
  for (const bad of [{owner:"two"}, {integrations:false}, {connections:{...host.connections, disconnecting:"googlecalendar"}}])
    assert.equal(previousStart({...host,...bad},data,lead,now), undefined);
  for (const change of [{preparedAt:now}, {expiresAt:now}, {accounts:[account]}, {accounts:[{...account,accountVersion:"other",glance:{items:[earlier]}}]},
    {accounts:[{...account,glance:{items:[earlier,earlier]}}]}, {accounts:[{...account,glance:{items:[{...earlier,url:"https://calendar.google.com/event?eid=another"}]}}]}])
    assert.equal(previousStart(host,{...data,snapshot:{...snapshot,...change}},lead,now),undefined);
});
