import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/home-ideas.ts"], bundle: true, platform: "node",
  format: "cjs", packages: "external", write: false,
});
const load = compileFunction(outputFiles[0].text, ["module", "require", "localStorage", "sessionStorage", "fetch", "document", "navigator"]);
const idea = { title: "Paper city", body: "Fold paper into a skyline.", minutes: 5, motif: "peaks" };
const second = { title: "Sailboats", body: "Make a sail from a triangle.", minutes: 5, motif: "sea" };
const third = { title: "Slow orbit", body: "Draw nested circles.", minutes: 5, motif: "orbit" };
const basic = { date: "2026-12-16", period: "morning", minutes: 15 };
const brief = { ...basic, next: { label: "Private appointment" }, timer: { name: "Private timer" },
  interest: "Local only", revisit: { kind: "saved", collection: { items: [{ title: "Sensitive" }] } } };
const record = idea => new TextEncoder().encode(JSON.stringify({ idea }) + "\n");

function setup(serve = () => Response.json({ ideas: [idea, second] })) {
  const calls = [], values = new Map();
  const storage = { getItem: k => values.get(k), setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) };
  const compiled = {}, page = { hidden: false }, connection = { onLine: true };
  const disk = new Map();
  const local = { getItem: key => disk.get(key) ?? null };
  function consent(topic) {
    disk.set("screenless:preferences:v1:one", JSON.stringify({
      hour24: false, speak: false, lang: "", widgets: { timers: true, sounds: true },
      tools: { weather: true, web: true, images: true, calculator: true, composio: true },
      shareInterest: !!topic, personalContext: topic ? { likes: topic, city: "", preferences: "" } : undefined,
    }));
  }
  load(compiled, createRequire(import.meta.url), local, storage, async (url, init) => {
    calls.push({ url, ...init });
    return serve();
  }, page, connection);
  return { disk, consent, storage, values, calls, page, connection, create: compiled.exports.createIdeaStore };
}

test("Home shares a stream with background work and preserves a selection as new ideas arrive", async () => {
  let send;
  const { create, calls } = setup(() => new Response(new ReadableStream({ start(s) { send = s; } }),
    { headers: { "content-type": "application/x-ndjson" } }));
  const cache = create("one", true);
  const fetching = cache.load(brief);
  await cache.load(brief);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["X-Screenless-Owner"], "one");
  assert.equal(calls[0].headers.Accept, "application/x-ndjson");
  assert.deepEqual(JSON.parse(calls[0].body), basic);
  const waitFor = count => new Promise(resolve => {
    const unsubscribe = cache.subscribe(() => {
      if (cache.snapshot()?.ideas.length === count) { unsubscribe(); resolve(); }
    });
  });
  const firstReady = waitFor(1);
  send.enqueue(record(idea).slice(0, 20));
  send.enqueue(record(idea).slice(20));
  await firstReady;
  const first = cache.snapshot().ideas[0];
  const secondReady = waitFor(2);
  send.enqueue(record(second));
  await secondReady;
  cache.next();
  send.enqueue(record(third));
  send.close();
  await fetching;
  assert.equal(cache.snapshot().index, 1);
  assert.equal(cache.snapshot().ideas[0], first);
  assert.deepEqual(cache.snapshot().ideas, [idea, second, third]);
  await cache.load(brief);
  assert.equal(calls.length, 1);
});

test("Only non-personalized results survive same-tab reload, scoped to account and local time period", async () => {
  const { create, calls, values, connection, consent } = setup();
  const first = create("one", true);
  await first.load(brief);
  first.next();
  const reload = create("one", true);
  connection.onLine = false;
  await reload.load(brief);
  assert.equal(reload.snapshot().index, 1);
  assert.equal(calls.length, 1);
  connection.onLine = true;
  await create("two", true).load(brief);
  await reload.load({ ...brief, period: "afternoon", minutes: 25 });
  await reload.load({ ...brief, date: "2026-12-17" });
  assert.equal(calls.length, 4);
  assert.equal(values.size, 2);
  consent("Origami");
  const personalized = create("one", true, "Origami");
  personalized.clearIfPrivate();
  await personalized.load(brief);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { ...basic, interest: "Origami" });
  assert.equal(values.size, 1);
  assert.doesNotMatch([...values.values()].join(""), /Origami|Private|Sensitive|Local only/);
  const disabled = create("two", false);
  disabled.clearIfPrivate();
  await disabled.load(brief);
  assert.equal(values.size, 0);
  assert.equal(calls.length, 5);
});

test("Home discards late data after consent changes and ignores obsolete responses", async () => {
  let release;
  const { create, calls, values, consent } = setup(() => new Promise(resolve => { release = resolve; }));
  consent("Music");
  const cache = create("one", true, "Music");
  const old = cache.load(brief);
  const respond = release;
  const current = cache.load({ ...brief, period: "evening", minutes: 10 });
  assert.ok(calls[0].signal.aborted);
  respond(Response.json({ ideas: [idea] }));
  await old;
  assert.equal(cache.snapshot().ideas.length, 0);
  cache.cancel();
  assert.ok(calls[1].signal.aborted);
  release(Response.json({ ideas: [second] }));
  await current;
  assert.equal(cache.snapshot().ideas.length, 0);
  const pending = cache.load(brief);
  consent(undefined);
  release(Response.json({ ideas: [third] }));
  await pending;
  assert.equal(cache.snapshot(), undefined);
  assert.equal(values.size, 0);
});

test("Home validates cached output, tolerates blocked storage, and avoids hidden, offline or repeated failed requests", async () => {
  const { create, calls, values, storage, page, connection } = setup();
  const cache = create("one", true);
  page.hidden = true;
  await cache.load(brief);
  page.hidden = false;
  connection.onLine = false;
  await cache.load(brief);
  assert.equal(calls.length, 0);
  connection.onLine = true;
  await cache.load(brief);
  const [key] = values.keys();
  values.set(key, JSON.stringify({ key: cache.keyFor(brief), ideas: [{ ...idea, title: "<a>" }] }));
  await create("one", true).load(brief);
  assert.equal(calls.length, 2);
  storage.getItem = storage.setItem = () => { throw Error("blocked"); };
  const noStorage = create("one", true);
  await noStorage.load(brief);
  assert.deepEqual(noStorage.snapshot().ideas, [idea, second]);
  const failed = setup(() => Response.json({ error: "Limit reached" }, { status: 429 }));
  const denied = failed.create("one", true);
  await denied.load(brief);
  await denied.load(brief);
  assert.equal(failed.calls.length, 1);
  assert.equal(denied.snapshot().error, "Limit reached");
});

test("a stale prefetch cannot use a profile or memory topic without current permission", async () => {
  const { create, calls, consent, disk } = setup();
  consent("Origami");
  const profile = create("one", true, "Origami");
  consent(undefined);
  await profile.load(brief);
  assert.equal(calls.length, 0);
  const memory = create("one", true, "Origami");
  const item = { id: crypto.randomUUID(), updatedAt: Date.now(), text: "I like Origami" };
  const setMemory = shareHome => disk.set("screenless:memory:v1:one", JSON.stringify({ sharing: true, shareHome, items: [item] }));
  setMemory(false);
  await memory.load(brief);
  assert.equal(calls.length, 0);
  setMemory(true);
  await memory.load(brief);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), { ...basic, interest: "Origami" });
  setMemory(false);
  await memory.load(brief);
  assert.equal(memory.snapshot(), undefined);
  await memory.load({ ...brief, period: "night" });
  assert.equal(calls.length, 1);
});
