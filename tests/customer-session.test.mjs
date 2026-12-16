import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  entryPoints: ["src/auth/session.tsx"], platform: "node", format: "cjs", jsx: "automatic",
  packages: "external", bundle: true, write: false, outfile: "customer-session.cjs",
});
const load = compileFunction(outputFiles[0].text, ["module", "require", "window", "document", "fetch", "localStorage"]);
const owner = "owner-hash";
const settle = () => new Promise(resolve => setImmediate(resolve));

function browser() {
  const compiled = {};
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const calls = [], replies = [], views = [];
  const values = new Map([["saved-items", "private"]]);
  const storage = { setItem: (key, value) => values.set(key, value) };
  const send = async (url, init) => {
    calls.push({ url, init });
    if (!replies.length) throw new TypeError("Offline");
    return replies.shift();
  };
  load(compiled, createRequire(import.meta.url), window, document, send, storage);
  const fire = (name, props = {}) => window.dispatchEvent(Object.assign(new Event(name), props));
  const watch = (ms = 60000) => compiled.exports.watchSession(owner, Date.now() + ms, view => views.push(view));
  return { ...compiled.exports, document, calls, replies, views, values, storage, fire, watch };
}

test("only an active customer context supplies a verified account row", () => {
  const { CustomerSession, CustomerAccount } = browser();
  const row = createElement(CustomerAccount);
  assert.equal(renderToStaticMarkup(row), "");
  const render = children => renderToStaticMarkup(createElement(CustomerSession, {
    owner, email: "owner@example.test", expiresAt: Date.now() + 60000,
  }, children));
  assert.equal(render("Workspace"), "Workspace");
  assert.match(render(row), /owner@example.test.*Sign out/);
  assert.doesNotMatch(render(row), /owner-hash/);
});

test("only confirmed sign-out broadcasts to the same owner's other tabs and preserves browser data", async t => {
  const b = browser();
  t.after(b.watch());
  for (const [reply, expected] of [
    [new Response("Error", { status: 502 }), "failed"], [new Response("HTML"), "failed"],
    [Response.json({ success: false }), "failed"], [new Response(null, { status: 403 }), "stale"],
  ]) {
    b.replies.push(reply);
    assert.equal(await b.endSession(owner), expected);
  }
  assert.equal(await b.endSession(owner), "failed");
  assert.equal(b.values.size, 1);
  b.replies.push(Response.json({ success: true }));
  assert.equal(await b.endSession(owner), "signed-out");
  const { url, init } = b.calls.at(-1);
  assert.equal(url, "/api/auth/sign-out");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "same-origin");
  assert.equal(init.redirect, "manual");
  assert.deepEqual(init.headers, { "Content-Type": "application/json", "X-Screenless-Owner": owner });
  assert.equal(init.body, "{}");
  assert.equal(b.values.get("saved-items"), "private");
  const [key, newValue] = Array.from(b.values)[1];
  b.fire("storage", { key: "other-key", newValue });
  assert.deepEqual(b.views, []);
  b.fire("storage", { key, newValue });
  assert.deepEqual(b.views, ["locked"]);
  b.storage.setItem = () => { throw new Error("Storage disabled"); };
  b.replies.push(new Response(null, { status: 204 }));
  assert.equal(await b.endSession(owner), "signed-out");
});

test("focus checks reject a changed owner, expired session or login redirect but retain offline tools", async t => {
  for (const denied of [{ status: 401 }, { status: 403 }, { type: "opaqueredirect" }]) {
    const b = browser();
    t.after(b.watch());
    b.fire("focus");
    await settle();
    assert.deepEqual(b.views, []);
    b.replies.push(denied);
    b.document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    assert.deepEqual(b.views, ["locked"]);
    const { url, init } = b.calls.at(-1);
    assert.equal(url, "/api/health");
    assert.equal(init.headers["X-Screenless-Owner"], owner);
    assert.equal(init.redirect, "manual");
    assert.equal(init.cache, "no-store");
  }
});

test("a cached page only resumes after owner revalidation, never after sign-out", async t => {
  const b = browser();
  t.after(b.watch());
  b.fire("pagehide", { persisted: true });
  b.replies.push(Response.json({ ok: true }));
  b.fire("pageshow", { persisted: true });
  assert.deepEqual(b.views, ["checking"]);
  await settle();
  assert.deepEqual(b.views, ["checking", "active"]);
  b.fire("pagehide", { persisted: true });
  b.fire("pageshow", { persisted: true });
  await settle();
  b.fire("focus");
  assert.deepEqual(b.views, ["checking", "active", "checking", "locked"]);
  assert.equal(b.calls.length, 2);
});

test("expiry locks even offline, and cleanup removes pending timers and event listeners", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const b = browser();
  const detach = b.watch(1000);
  t.mock.timers.tick(999);
  assert.deepEqual(b.views, []);
  t.mock.timers.tick(1);
  assert.deepEqual(b.views, ["locked"]);
  detach();
  b.watch(1000)();
  b.fire("focus");
  t.mock.timers.tick(1000);
  assert.equal(b.calls.length, 0);
  assert.deepEqual(b.views, ["locked"]);
});
