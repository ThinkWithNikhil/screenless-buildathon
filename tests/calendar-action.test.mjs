import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const compiled = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { POST } from "./src/app/api/connections/calendar/route.ts";
    export { browserOwner } from "./src/server/access.ts";
    export { calendarReview } from "./src/screen/plan.ts";
  ` }, bundle: true, platform: "node",
  format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const route = compileFunction(compiled, ["module", "require", "process", "fetch"]);
const origin = "http://localhost:3000";
const path = origin + "/api/connections/calendar";
const owner = "workspace:local-development";
const account = "person@example.com";
const active = { user_id: owner, toolkit: { slug: "googlecalendar" }, status: "ACTIVE", id: "ca_owned" };
const preview = {
  action: "preview", title: "Dinner", start: "2099-04-02T19:30+05:30", end: "2099-04-02T21:00:00+05:30",
  location: "City centre", timeZone: "Asia/Kolkata",
};
const primary = "https://www.googleapis.com/calendar/v3/calendars/primary";
const freeBusy = "https://www.googleapis.com/calendar/v3/freeBusy";
const events = primary + "/events";
const proxy = (status, data) => Response.json({ status, data });
const free = () => proxy(200, { calendars: { [account]: { busy: [] } } });
const busy = () => proxy(200, { calendars: { [account]: { busy: [{ start: preview.start, end: preview.end }] } } });
const saved = body => ({
  ...body, status: "confirmed", htmlLink: "https://calendar.google.com/calendar/event?eid=receipt",
  description: "private metadata",
});

function fixture(key = crypto.randomUUID()) {
  const calls = [];
  const replies = [];
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", COMPOSIO_API_KEY: key };
  const handler = {};
  const fetcher = async (value, options) => {
    const url = new URL(value);
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, body, options });
    const reply = replies.shift();
    if (typeof reply === "function") return reply(body);
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  };
  route(handler, createRequire(import.meta.url), { env }, fetcher);
  async function post(input, headers = {}, query = "") {
    const response = await handler.exports.POST(new Request(path + query, {
      method: "POST", headers: { host: "localhost:3000", origin, "content-type": "application/json", ...headers },
      body: typeof input === "string" ? input : JSON.stringify(input),
    }));
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    return { status: response.status, data: await response.json() };
  }
  function linked() { replies.push({ items: [active] }, proxy(200, { id: account })); }
  async function review() {
    linked();
    replies.push(free());
    const result = await post(preview);
    assert.equal(result.status, 200);
    return result.data;
  }
  return { post, calls, replies, linked, review, env, ...handler.exports };
}

function tabStorage() {
  const items = new Map();
  return {
    get length() { return items.size; },
    key: i => [...items.keys()][i] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: key => items.delete(key),
  };
}

test("a tab reload during confirmation recovers the save by ID and persists a minimal receipt", async () => {
  const f = fixture();
  const user = await f.browserOwner("local-development");
  const storage = tabStorage();
  let dropReply = false;
  const actions = [];
  const send = async (resource, options) => {
    actions.push(JSON.parse(options.body).action);
    if (dropReply) assert.equal(storage.length, 1, "recovery data must be recorded before the write");
    const response = await f.POST(new Request(origin + resource, {
      ...options, headers: { ...options.headers, origin, host: "localhost:3000" },
    }));
    if (dropReply) throw new Error("Lost reply");
    return response;
  };
  f.linked();
  f.replies.push(free());
  const { title, start, end, location, timeZone } = preview;
  const event = { title, start, end, location };
  const open = (owner = user, card = "personal:1", data = event) => f.calendarReview(owner, card, data, storage, send);
  const original = await open();
  const review = await original.advance(original.initial, timeZone);
  assert.equal(review.phase, "review");
  assert.equal(storage.length, 0, "a draft is never an authorization");
  const edited = await open(user, "personal:1", { ...event, title: "Edited" });
  assert.equal((await edited.advance(review, timeZone)).phase, "error");
  assert.deepEqual(actions, ["preview"]);
  f.linked();
  let inserted;
  f.replies.push(free(), ({ body }) => {
    inserted = saved(body);
    return proxy(200, inserted);
  });
  dropReply = true;
  const pending = await original.advance(review, timeZone);
  assert.equal(pending.phase, "unknown");
  assert.ok(inserted);
  assert.match(storage.key(0), /^screenless:calendar:v1:[0-9a-f]{64}$/);
  assert.doesNotMatch(storage.getItem(storage.key(0)), /example\.com|Dinner|personal:1|2099|City centre/);
  assert.equal((await open("another-owner")).initial.phase, "draft");
  assert.equal((await open(user, "personal:2")).initial.phase, "draft");
  assert.equal((await open(user, "personal:1", { ...event, start: "2099-04-02T19:35+05:30" })).initial.phase, "draft");
  const restored = await open();
  assert.equal(restored.initial.phase, "unknown");
  assert.ok(restored.initial.proof === pending.proof);
  assert.deepEqual(actions, ["preview", "confirm"], "opening a card never executes a provider action");
  dropReply = false;
  f.linked();
  f.replies.push(proxy(200, inserted));
  const result = await restored.advance(restored.initial, timeZone);
  assert.deepEqual(result, { phase: "saved", url: inserted.htmlLink });
  assert.deepEqual(JSON.parse(storage.getItem(storage.key(0))), { phase: "saved" });
  assert.deepEqual((await open()).initial, { phase: "saved" });
  assert.deepEqual(await original.advance(review, timeZone), { phase: "saved" });
  assert.deepEqual(actions, ["preview", "confirm", "status"]);
  assert.equal(f.calls.filter(call => call.body?.endpoint === events).length, 1);
});

test("failed tab storage, expired proposals and definitive refusals never retry a write", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture();
  const storage = tabStorage();
  const { setItem } = storage;
  const { title, start, end, location, timeZone } = preview;
  const event = { title, start, end, location };
  const actions = [];
  let interrupt = false;
  const send = async (_, options) => {
    const { action } = JSON.parse(options.body);
    actions.push(action);
    if (action === "preview") return Response.json({
      ...event, start: new Date(start).toISOString(), end: new Date(end).toISOString(), timeZone,
      proof: crypto.randomUUID(), account, expiresAt: new Date(Date.now() + 600_000).toISOString(),
    });
    if (interrupt) throw Error("Network failure");
    return Response.json({ code: "conflict", error: "Unavailable" }, { status: 409 });
  };
  const open = () => f.calendarReview("first", "card", event, storage, send);
  const record = await open();
  const review = () => record.advance(record.initial, timeZone);
  const first = await review();
  t.mock.timers.tick(601_000);
  assert.equal((await record.advance(first, timeZone)).phase, "error");
  storage.setItem = () => { throw Error("Quota"); };
  await assert.rejects(record.advance(await review(), timeZone), /Quota/);
  assert.deepEqual(actions, ["preview", "preview"]);
  storage.setItem = setItem;
  assert.equal((await record.advance(await review(), timeZone)).phase, "error");
  assert.equal(storage.length, 0, "definitive conflict clears the pending proof");
  interrupt = true;
  assert.equal((await record.advance(await review(), timeZone)).phase, "unknown");
  const restored = await open();
  assert.equal((await restored.advance(restored.initial, timeZone)).phase, "unknown");
  assert.equal(actions.at(-1), "status");
  t.mock.timers.tick(86_400_001);
  const expired = await open();
  assert.deepEqual(expired.initial, { phase: "expired" });
  assert.deepEqual(JSON.parse(storage.getItem(storage.key(0))), { phase: "expired" });
  assert.deepEqual(await expired.advance(expired.initial, timeZone), { phase: "draft" });
  assert.equal(storage.length, 0);
  assert.equal(actions.filter(action => action === "confirm").length, 2);
});

test("calendar route rejects untrusted origins, switched tabs and unreviewable events before provider access", async () => {
  const f = fixture();
  assert.equal((await f.post(preview, { host: "untrusted.test" })).status, 401);
  assert.equal((await f.post(preview, { origin: "https://untrusted.test" })).status, 403);
  assert.equal((await f.post(preview, { "x-screenless-owner": "stale" })).status, 403);
  assert.equal((await f.post(preview, {}, "?user_id=another")).status, 400);
  assert.equal((await f.post(preview, { "content-type": "text/plain" })).status, 415);
  assert.equal((await f.post("x".repeat(8193))).status, 413);
  assert.equal((await f.post("{")).status, 400);
  for (const overrides of [
    { title: "  " }, { title: "Misleading\u202etext" }, { timeZone: "IST" }, { timeZone: "Fake/Zone" },
    { start: "2099-04-02T19:30" }, { start: "2099-02-29T19:30Z" }, { start: "2020-02-01T12:00Z" },
    { end: preview.start }, { action: "confirm" }, { attendees: ["someone@example.com"] },
    { account: "somebody" }, { method: "DELETE" }, { connected_account_id: "ca_other" },
  ]) assert.equal((await f.post({ ...preview, ...overrides })).status, 400);
  delete f.env.COMPOSIO_API_KEY;
  assert.equal((await f.post(preview)).status, 503);
  assert.equal(f.calls.length, 0);
});

test("preview and confirmation both require exactly one owned private, enabled calendar", async () => {
  const f = fixture();
  for (const accounts of [[], [active, { ...active, id: "ca_2" }], [{ ...active, user_id: "someone" }],
    [{ ...active, status: "REVOKED" }], [{ ...active, is_disabled: true }], [{ ...active, account_type: "SHARED" }],
    [{ ...active, experimental: { account_type: "SHARED" } }], [{ ...active, toolkit: { slug: "gmail" } }]]) {
    f.replies.push({ items: accounts });
    assert.equal((await f.post(preview)).data.code, "connect");
  }
  assert.ok(f.calls.every(({ options }) => options.method === "GET"));
  const { proof } = await f.review();
  f.replies.push({ items: [] });
  assert.equal((await f.post({ action: "confirm", proof })).data.code, "connect");
  f.replies.push({ items: [{ ...active, id: "ca_changed" }] });
  assert.equal((await f.post({ action: "confirm", proof })).data.code, "expired");
  f.replies.push({ items: [active] }, proxy(200, { id: "other@example.com" }));
  assert.equal((await f.post({ action: "confirm", proof })).data.code, "expired");
  assert.ok(!f.calls.some(call => call.body?.endpoint === events));
});

test("preview only checks availability, a later Worker inserts precisely the approved private event", async () => {
  const f = fixture();
  const review = await f.review();
  const { proof, expiresAt, ...details } = review;
  assert.deepEqual(details, {
    title: "Dinner", account, timeZone: "Asia/Kolkata", location: "City centre",
    start: "2099-04-02T14:00:00.000Z", end: "2099-04-02T15:30:00.000Z",
  });
  assert.ok(Date.parse(expiresAt) > Date.now());
  assert.doesNotMatch(proof, /ca_owned|Dinner|example\.com|local-development/);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls[2].body.body, { timeMin: details.start, timeMax: details.end, items: [{ id: account }] });
  const afterReload = fixture(f.env.COMPOSIO_API_KEY);
  afterReload.linked();
  afterReload.replies.push(free(), ({ body }) => proxy(200, saved(body)));
  const result = await afterReload.post({ action: "confirm", proof });
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { saved: true, eventId: result.data.eventId, url: saved({}).htmlLink });
  assert.match(result.data.eventId, /^[0-9a-f]{32}$/);
  assert.deepEqual(afterReload.calls[3].body.body, {
    id: result.data.eventId, summary: details.title, visibility: "private", location: details.location,
    start: { dateTime: details.start, timeZone: details.timeZone }, end: { dateTime: details.end, timeZone: details.timeZone },
  });
  assert.deepEqual(afterReload.calls.slice(1).map(({ body }) => [body.endpoint, body.method]),
    [[primary, "GET"], [freeBusy, "POST"], [events, "POST"]]);
  for (const { url, options, body } of [...f.calls, ...afterReload.calls]) {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(url.origin, "https://backend.composio.dev");
    if (options.method === "GET") {
      assert.equal(url.searchParams.get("toolkit_slugs"), "googlecalendar");
      assert.equal(url.searchParams.get("user_ids"), owner);
      assert.equal(url.searchParams.get("account_type"), "PRIVATE");
    } else {
      assert.equal(url.pathname, "/api/v3.1/tools/execute/proxy");
      assert.equal(body.connected_account_id, active.id);
      assert.equal(body.user_id, owner);
    }
  }
});

test("proof is bound to the initiating user, fields, secret and a short confirmation window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const f = fixture();
  const { proof } = await f.review();
  const confirm = { action: "confirm", proof };
  assert.equal((await f.post({ ...confirm, title: "Replacement" })).status, 400);
  const parts = proof.split(".");
  parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
  assert.equal((await f.post({ ...confirm, proof: parts.join(".") })).data.code, "expired");
  const other = fixture(f.env.COMPOSIO_API_KEY);
  other.env.APP_ID = "different-owner";
  assert.equal((await other.post(confirm)).data.code, "expired");
  assert.equal((await fixture().post(confirm)).data.code, "expired");
  t.mock.timers.tick(601_000);
  assert.equal((await f.post(confirm)).data.code, "expired");
  assert.equal(f.calls.length, 3);
  assert.equal(other.calls.length, 0);
});

test("conflicts and incomplete Google availability prevent inserts before and after review", async () => {
  const f = fixture();
  for (const [reply, code] of [
    [busy(), "conflict"], [proxy(200, { calendars: {} }), "unavailable"],
    [proxy(200, { calendars: { [account]: { busy: [], errors: [{ reason: "forbidden" }] } } }), "unavailable"],
    [proxy(401, {}), "connect"], [proxy(403, {}), "permission"], [new Error("private"), "unavailable"],
  ]) {
    f.linked();
    f.replies.push(reply);
    const result = await f.post(preview);
    assert.equal(result.data.code, code);
    assert.doesNotMatch(result.data.error, /private/);
  }
  const { proof } = await f.review();
  f.linked();
  f.replies.push(busy(), proxy(404, {}));
  assert.equal((await f.post({ action: "confirm", proof })).data.code, "conflict");
  assert.ok(!f.calls.some(call => call.body?.endpoint === events));
});

test("a lost insert response reconciles by ID, and checking or confirming again never duplicates it", async () => {
  const f = fixture();
  const { proof } = await f.review();
  const confirm = { action: "confirm", proof };
  f.linked();
  const read = () => proxy(200, { ...saved(f.calls[6].body.body), htmlLink: "https://other.invalid/" });
  f.replies.push(free(), new Error("network"), read);
  const result = await f.post(confirm);
  assert.deepEqual(result.data, { saved: true, eventId: f.calls[6].body.body.id });
  f.linked();
  f.replies.push(busy(), read);
  assert.deepEqual(await f.post(confirm), result);
  f.linked();
  f.replies.push(read);
  assert.deepEqual(await f.post({ action: "status", proof }), result);
  assert.equal(f.calls.filter(call => call.body?.endpoint === events).length, 1);
  assert.equal(f.calls.at(-1).body.endpoint, events + "/" + result.data.eventId);
});

test("a duplicate insert race reuses the original ID and checks the provider before reporting success", async () => {
  const f = fixture();
  const { proof } = await f.review();
  const confirm = { action: "confirm", proof };
  f.linked();
  f.replies.push(free(), new Error("interrupted"), proxy(404, {}));
  assert.equal((await f.post(confirm)).data.code, "uncertain");
  f.linked();
  f.replies.push(free(), proxy(409, {}), () => proxy(200, saved(f.calls[6].body.body)));
  const result = await f.post(confirm);
  assert.equal(result.status, 200);
  const writes = f.calls.filter(call => call.body?.endpoint === events);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].body.body.id, writes[1].body.body.id);
  f.linked();
  f.replies.push(proxy(200, { ...saved(writes[0].body.body), summary: "Different" }));
  assert.equal((await f.post({ action: "status", proof })).data.code, "uncertain");
});
