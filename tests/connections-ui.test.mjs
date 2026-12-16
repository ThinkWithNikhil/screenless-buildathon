import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { appDirectory, matches } from "../src/connections/directory.ts";
import { createConnections, verifiedLink } from "../src/connections/store.ts";

const { outputFiles } = buildSync({
  entryPoints: ["src/connections/index.tsx"], format: "cjs", jsx: "automatic", platform: "node",
  packages: "external", bundle: true, write: false, outfile: "connections-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { Glance, Accounts } = compiled.exports;
const render = (Component, store, id, requestedApp) => renderToStaticMarkup(
  createElement(Component, { connections: { enabled: true, ...store.getSnapshot() }, id, requestedApp }),
);

const base = { toolkit: "gmail", name: "Gmail", connected: false };
const version = "a".repeat(64);
const inbox = { ...base, connected: true, home: false, accountVersion: version };
const unread = {
  ...inbox, home: true, glance: { title: "Inbox", items: [
    { label: "0", detail: "unread messages", url: "https://mail.google.com/mail/u/0/#inbox" },
  ] },
};
const music = { toolkit: "spotify", name: "Spotify", connected: true, accountCount: 1, home: true, accountVersion: version };
const recent = { ...music, glance: { title: "Recently played", items: [{ label: "First account" }] } };
const list = (...accounts) => ({ accounts, updatedAt: new Date().toISOString() });
const wait = () => new Promise(resolve => setImmediate(resolve));

function setup(t, results, { enabled = true, popup = null, storage = new Map() } = {}) {
  const window = Object.assign(new EventTarget(), { open: () => popup });
  const document = new EventTarget();
  const disposals = [];
  t.after(() => disposals.forEach(close => close()));
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  for (const [name, value] of Object.entries({ window, document, localStorage })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, name, prior) : delete globalThis[name]);
  }
  const requests = [];
  const send = async (url, options) => {
    requests.push({ url, options });
    assert.ok(url.startsWith("/api/connections"));
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    const result = results.shift();
    if (typeof result === "function") return result();
    return result instanceof Response ? result : Response.json(result);
  };
  return { requests, window, document, storage, open(owner) {
    const store = createConnections(enabled, send, owner);
    const dispose = store.subscribe(() => {});
    disposals.push(dispose);
    return { ...store, dispose };
  } };
}

test("disabled connected apps never fetch, including after focus and explicit refresh", async t => {
  const { open, requests, window } = setup(t, [], { enabled: false });
  const controller = open();
  window.dispatchEvent(new Event("focus"));
  await controller.refresh();
  await controller.connect(base.toolkit);
  assert.deepEqual(requests, []);
  assert.deepEqual(controller.getSnapshot().cards, []);
});

test("a popup-blocked authorization remains unconfirmed until reload from the provider", async t => {
  const link = "https://connect.composio.dev/link/test";
  const { open, requests, window } = setup(t, [list(base), { connectUrl: link }, list(inbox), list(inbox), list(inbox)]);
  const controller = open();
  await wait();
  const panel = render(Accounts, controller);
  assert.match(panel, /Connect/);
  assert.match(panel, /Review permissions/);
  assert.match(panel, /aria-label="Search integrations"/);
  assert.doesNotMatch(panel, /type="password"/);
  await controller.connect(base.toolkit);
  assert.equal(requests[1].options.method, "POST");
  assert.deepEqual(JSON.parse(requests[1].options.body), { toolkit: "gmail" });
  assert.equal(controller.getSnapshot().authorization.link, link);
  assert.deepEqual(controller.getSnapshot().cards, []);
  assert.match(render(Accounts, controller), /Sign in/);
  assert.match(render(Accounts, controller), /Stop waiting/);
  window.dispatchEvent(new Event("focus"));
  await wait();
  assert.equal(controller.getSnapshot().authorization, null);
  assert.equal(controller.getSnapshot().accounts[0].connected, true);
  assert.deepEqual(controller.getSnapshot().cards, []);
  assert.doesNotMatch(render(Accounts, controller), /composio.dev\/link/);
  controller.dispose();
  const reloaded = open();
  assert.equal(reloaded.getSnapshot().cards.length, 0);
  await wait();
  assert.match(render(Accounts, reloaded), /aria-pressed="false"/);
  assert.equal(requests.length, 5);
  assert.equal(requests[2].url, "/api/connections?list=1");
});

test("returning after a background sign-in timeout reconciles the original app", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"] });
  const { open, requests, document } = setup(t, [
    list(base), { connectUrl: "https://connect.composio.dev/link/test" }, list(inbox),
  ]);
  const store = open("one");
  await wait();
  await store.connect("gmail");
  document.hidden = true;
  t.mock.timers.tick(5 * 60000);
  assert.match(store.getSnapshot().authError, /wasn’t confirmed/);
  assert.equal(requests.length, 2);
  document.hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await wait();
  assert.equal(store.getSnapshot().authError, null);
  assert.equal(store.getSnapshot().accounts[0].connected, true);
});

test("untrusted, missing, or unexpected sign-in links are rejected without navigating", async t => {
  for (const value of [null, "javascript:alert(1)", "https://connect.composio.dev.evil.example/path",
    "https://user@app.composio.dev/link/a", "http://app.composio.dev/link/test"]) assert.equal(verifiedLink(value), null);
  const tab = { opener: {}, closed: false, location: { href: "about:blank" }, close() { this.closed = true; } };
  const { open } = setup(t, [list(base), { connectUrl: "https://example.org" }], { popup: tab });
  const controller = open();
  await wait();
  await controller.connect(base.toolkit);
  assert.equal(tab.opener, null);
  assert.equal(tab.closed, true);
  assert.equal(controller.getSnapshot().authorization, null);
  assert.match(controller.getSnapshot().authError, /verify/);
});

test("stale cards are identified during a service failure and wiped on lost access", async t => {
  const { open } = setup(t, [list(recent), Response.json({ error: "Unavailable" }, { status: 502 }),
    Response.json({ error: "Sign in" }, { status: 401 })]);
  const controller = open();
  await wait();
  await controller.refresh();
  assert.match(render(Glance, controller, "spotify"), /Out of date/);
  await controller.refresh();
  assert.equal(controller.getSnapshot().error, "Sign in");
  assert.equal(controller.getSnapshot().cards.length, 0);
  assert.equal(controller.getSnapshot().accounts.length, 0);
});

test("list checks and failed reads never postpone a full Home refresh", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const { open, requests, window } = setup(t, [list(recent), list(music),
    Response.json({ error: "Offline" }, { status: 502 }), list(music), list(recent), list(music), list(recent)]);
  const store = open("one");
  await wait();
  t.mock.timers.tick(45000);
  window.dispatchEvent(new Event("focus"));
  await wait();
  assert.equal(requests[1].url, "/api/connections?list=1");
  assert.match(render(Glance, store, "spotify"), /First account/);
  t.mock.timers.tick(45000);
  window.dispatchEvent(new Event("focus"));
  await wait();
  assert.equal(requests[2].url, "/api/connections");
  await store.refresh(true);
  assert.match(render(Glance, store, "spotify"), /Out of date/);
  window.dispatchEvent(new Event("online"));
  await wait();
  assert.equal(requests[4].url, "/api/connections");
  assert.equal(store.getSnapshot().error, null);
  t.mock.timers.tick(45000);
  window.dispatchEvent(new Event("focus"));
  await wait();
  t.mock.timers.tick(255000);
  await wait();
  assert.equal(requests[6].url, "/api/connections");
});

test("an account replacement immediately discards the old preview before fetching another", async t => {
  const pending = Promise.withResolvers();
  const replacement = { ...music, accountVersion: "b".repeat(64) };
  const { open, requests, window } = setup(t, [list(recent), list(replacement), () => pending.promise]);
  const store = open("one");
  await wait();
  window.dispatchEvent(new Event("focus"));
  await wait();
  assert.equal(requests[2].url, "/api/connections");
  assert.deepEqual(store.getSnapshot().cards, []);
  assert.equal(store.getSnapshot().accounts[0].glance, undefined);
  pending.resolve(Response.json(list({ ...replacement, glance: { title: "Recently played", items: [{ label: "New account" }] } })));
  await wait();
  assert.match(render(Glance, store, "spotify"), /New account/);
});

test("late account responses are discarded after turning off connections", async t => {
  const pending = Promise.withResolvers();
  const { open, requests } = setup(t, [() => pending.promise]);
  const controller = open();
  await wait();
  controller.dispose();
  assert.ok(requests[0].options.signal.aborted);
  pending.resolve(Response.json(list(recent)));
  await wait();
  assert.deepEqual(controller.getSnapshot().cards, []);
});

test("sign-in uses a detached tab and ignores cancelled or repeated attempts", async t => {
  const pending = Promise.withResolvers();
  const visited = [];
  const tab = { opener: {}, closed: false, location: { href: "about:blank", replace: url => visited.push(url) },
    close() { this.closed = true; } };
  const link = "https://connect.composio.dev/link/test";
  const { open, requests } = setup(t, [list(base), () => pending.promise, { connectUrl: link }], { popup: tab });
  const controller = open();
  await wait();
  const stale = controller.connect("gmail");
  await controller.connect("gmail");
  assert.equal(requests.length, 2);
  controller.cancel();
  assert.equal(tab.closed, true);
  pending.resolve(Response.json({ connectUrl: link }));
  await stale;
  assert.deepEqual(visited, []);
  tab.closed = false;
  await controller.connect("gmail");
  assert.equal(tab.opener, null);
  assert.deepEqual(visited, [link]);
  assert.equal(controller.getSnapshot().authorization.link, undefined);
  assert.equal(controller.getSnapshot().cards.length, 0);
});

test("read-only cards safely render real item shapes and keep calendar dates local", async t => {
  const event = { label: '<a href="malformed">event</a>', at: "2032-05-09", url: "https://example.com/phish" };
  const calendar = { toolkit: "googlecalendar", name: "Google Calendar", connected: true,
    glance: { title: "Up next", items: [event] } };
  const { open } = setup(t, [list(calendar, { toolkit: "spotify", name: "Spotify", home: true, connected: true, error: "Unavailable" },
    { toolkit: "youtube", name: "YouTube", home: true, connected: true, glance: { title: "Your playlists", items: [], empty: "No playlists." } })]);
  const controller = open();
  await wait();
  const html = render(Glance, controller, calendar.toolkit);
  assert.match(html, /All day/);
  assert.match(html, /&lt;a/);
  assert.doesNotMatch(html, /<a |example.com/);
  assert.match(render(Glance, controller, "youtube"), /No playlists/);
  assert.match(render(Glance, controller, "spotify"), /Unavailable/);
});

 test("catalog browsing enables non-featured connection and disconnect refreshes state", async t => {
  const app = {toolkit:"other",name:"Other App"};
  const {open,requests} = setup(t,[list(unread),{apps:[app],nextCursor:"page2"},{apps:[{toolkit:"next",name:"Next"}]},{disconnected:true},list(base),{connectUrl:"https://connect.composio.dev/link/other"}]);
  const controller=open(); await wait();
  await controller.browse("other");
  assert.match(render(Accounts,controller,undefined,"other"), /Other App/);
  await controller.browse("other","page2");
  assert.equal(controller.getSnapshot().catalog.apps.length,2);
  await controller.disconnect("gmail"); await wait();
  assert.equal(controller.getSnapshot().cards.length,0);
  assert.deepEqual(JSON.parse(requests[3].options.body),{disconnect:"gmail"});
  await controller.connect("other");
  assert.equal(controller.getSnapshot().authorization.toolkit,"other");
});

test("a contextual request offers only the right app, without starting sign-in or showing an old search", async t => {
  const calendar = { toolkit: "googlecalendar", name: "Google Calendar", connected: false };
  const music = { toolkit: "spotify", name: "Spotify", connected: false, signInUnavailable: "Spotify OAuth needs setup." };
  const { open, requests } = setup(t, [list(base, calendar, music), { apps: [{ toolkit: "github", name: "GitHub" }] }]);
  const controller = open();
  await wait();
  await controller.browse("github");
  const panel = render(Accounts, controller, undefined, "Google Calendar");
  assert.match(panel, /Connect Google Calendar/);
  assert.doesNotMatch(panel, /Gmail|GitHub|Spotify/);
  const unavailable = render(Accounts, controller, undefined, "spotify");
  assert.match(unavailable, /Spotify OAuth needs setup/);
  assert.doesNotMatch(unavailable, /Connect Spotify/);
  await controller.connect("spotify");
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => !r.options.method));
});

test("media previews use the matching provider host and escaped titles", async t => {
  const { open } = setup(t, [list(
    { toolkit:"spotify", name:"Spotify", connected:true, home:true, glance:{ title:"Recently played", items:[
      {label:"<Track>",detail:"Artist",url:"https://open.spotify.com/track/1"},
      {label:"Elsewhere",url:"https://www.youtube.com/playlist?list=spoofed"},
    ]}},
    { toolkit:"youtube",name:"YouTube",connected:true,home:true,glance:{title:"Your playlists",items:[
      {label:"Guitar",detail:"3 videos",url:"https://www.youtube.com/playlist?list=PLabc"},
    ]}},
    {toolkit:"github",name:"GitHub",connected:true},
  )]);
  const controller = open();
  await wait();
  assert.deepEqual(controller.getSnapshot().cards.map(c => c.id), ["spotify", "youtube"]);
  const html = render(Glance, controller, "spotify");
  assert.match(html, /&lt;Track&gt;/);
  assert.match(html, /https:\/\/open.spotify.com\/track\/1/);
  assert.doesNotMatch(html, /spoofed/);
  assert.match(render(Glance, controller, "youtube"), /3 videos/);
});

test("Home preferences survive reload per owner, hide immediately, and never persist provider results", async t => {
  const off = list(inbox);
  const on = list(unread);
  const { open, requests, storage } = setup(t, [off, on, on, off, Response.json({error:"Offline"}, {status:502})]);
  const first = open("one");
  await wait();
  assert.deepEqual(first.getSnapshot().cards, []);
  assert.match(render(Accounts, first), /aria-pressed="false"/);
  first.setHome("gmail", true);
  await wait();
  assert.equal(requests[1].url, "/api/connections?home=gmail&gmailVersion=" + version);
  assert.equal(requests[1].options.headers["X-Screenless-Owner"], "one");
  assert.equal(first.getSnapshot().cards[0].id, "gmail");
  assert.match(render(Glance, first, "gmail"), /<strong>0<\/strong>/);
  assert.deepEqual([...storage.values()].map(value => JSON.parse(value)), [{ apps: ["gmail"], gmailVersion: version }]);
  first.dispose();
  const reloaded = open("one");
  await wait();
  assert.equal(requests[2].url, "/api/connections?home=gmail&gmailVersion=" + version);
  assert.match(render(Glance, reloaded, "gmail"), /unread messages/);
  const other = open("two");
  await wait();
  assert.equal(requests[3].url, "/api/connections");
  assert.equal(requests[3].options.headers["X-Screenless-Owner"], "two");
  assert.deepEqual(other.getSnapshot().cards, []);
  reloaded.setHome("gmail", false);
  assert.deepEqual(reloaded.getSnapshot().cards, []);
  await wait();
  assert.equal(requests[4].url, "/api/connections?home=");
  assert.equal(reloaded.getSnapshot().accounts[0].glance, undefined);
  assert.equal(reloaded.getSnapshot().error, "Offline");
});

test("legacy Home preferences keep other apps but require new consent for Gmail", async t => {
  const storage = new Map([["screenless:home-apps:v1:one", "spotify,gmail"]]);
  const { open, requests } = setup(t, [list(recent, unread)], { storage });
  const store = open("one");
  await wait();
  assert.equal(requests[0].url, "/api/connections?home=spotify");
  assert.deepEqual(store.getSnapshot().cards.map(card => card.id), ["spotify"]);
  assert.equal(store.getSnapshot().accounts[1].glance, undefined);
});

test("disconnecting Gmail clears consent immediately even if the next refresh fails", async t => {
  const { open, requests } = setup(t, [list(inbox), list(unread), { disconnected: true },
    Response.json({ error: "Offline" }, { status: 502 }), list(inbox)]);
  const store = open("one");
  await wait();
  store.setHome("gmail", true);
  await wait();
  assert.match(render(Glance, store, "gmail"), /unread messages/);
  await store.disconnect("gmail");
  await wait();
  assert.equal(store.getSnapshot().error, "Offline");
  assert.deepEqual(store.getSnapshot().cards, []);
  store.dispose();
  open("one");
  await wait();
  assert.equal(requests[4].url, "/api/connections?home=");
});

test("another tab opting into a new inbox cannot leave an earlier inbox visible", async t => {
  const pending = Promise.withResolvers();
  const { open, requests, window, storage } = setup(t, [list(inbox), list(unread), () => pending.promise]);
  const store = open("one");
  await wait();
  store.setHome("gmail", true);
  await wait();
  const key = "screenless:home-apps:v1:one";
  const next = "b".repeat(64);
  storage.set(key, JSON.stringify({ apps: ["gmail"], gmailVersion: next }));
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  assert.deepEqual(store.getSnapshot().cards, []);
  assert.equal(store.getSnapshot().accounts[0].glance, undefined);
  assert.equal(requests[2].url, "/api/connections?home=gmail&gmailVersion=" + next);
  pending.resolve(Response.json(list({ ...unread, accountVersion: next })));
  await wait();
  assert.equal(store.getSnapshot().cards[0].accountVersion, next);
});

for (const [change, account] of [
  ["disconnection", base],
  ["account switch", { ...inbox, accountVersion: "b".repeat(64) }],
  ["multiple accounts", { ...inbox, accountCount: 2, accountVersion: undefined }],
]) {
  test("Gmail Home permission is forgotten after external " + change, async t => {
    const { open, requests, window } = setup(t, [list(inbox), list(unread), list(inbox), list(account), list(inbox)]);
    const store = open("one");
    await wait();
    store.setHome("gmail", true);
    await wait();
    window.dispatchEvent(new Event("focus"));
    await wait();
    assert.match(render(Glance, store, "gmail"), /unread messages/);
    window.dispatchEvent(new Event("focus"));
    await wait();
    assert.deepEqual(store.getSnapshot().cards, []);
    assert.equal(store.getSnapshot().accounts[0].home, false);
    store.dispose();
    const next = open("one");
    await wait();
    assert.equal(requests[4].url, "/api/connections?home=");
    assert.equal(next.getSnapshot().accounts[0].home, false);
  });
}

test("losing access during sign-in cannot revive stale private results from outstanding requests", async t => {
  const pending = Promise.withResolvers();
  const { open, requests } = setup(t, [
    list(unread), () => pending.promise, Response.json({ error: "Your account changed" }, { status: 403 }),
  ]);
  const controller = open();
  await wait();
  const browsing = controller.browse("spotify");
  await controller.refresh();
  assert.ok(requests[1].options.signal.aborted);
  pending.resolve(Response.json({ apps:[{ toolkit: "spotify", name: "Spotify" }] }));
  await browsing;
  assert.deepEqual(controller.getSnapshot().accounts, []);
  assert.equal(controller.getSnapshot().catalog, null);
  assert.match(controller.getSnapshot().error, /account changed/);
});

test("a non-featured account completes authorization without creating a blank Home tile", async t => {
  const app = { toolkit: "other", name: "Other", connected: true };
  const { open, window } = setup(t, [
    list(base), { apps:[app] }, { connectUrl:"https://connect.composio.dev/link/one" }, list(base,app), list(base,app),
  ]);
  const controller = open();
  await wait();
  await controller.browse("other");
  await controller.connect("other");
  window.dispatchEvent(new Event("focus"));
  await wait();
  assert.equal(controller.getSnapshot().authorization, null);
  assert.deepEqual(controller.getSnapshot().cards, []);
  assert.equal(controller.getSnapshot().accounts.at(-1).toolkit, "other");
});

test("discovery loads on demand, preserves real account status and connects an app outside Home", async t => {
  const notion = { toolkit: "notion", name: "Notion" };
  const { open, requests } = setup(t, [list(inbox), { apps: [notion, base] }, { apps: [] },
    { connectUrl: "https://connect.composio.dev/link/notion" }]);
  const store = open("gallery-owner");
  await wait();
  assert.equal(requests.length, 1);
  assert.doesNotMatch(render(Accounts, store), /Notion|GitHub|Slack/);
  await store.discover();
  assert.equal(requests[1].url, "/api/connections?catalog=1&featured=1");
  assert.equal(requests[1].options.headers["X-Screenless-Owner"], "gallery-owner");
  const html = render(Accounts, store);
  assert.match(html, /Connect Notion/);
  assert.match(html, /Manage Gmail/);
  assert.doesNotMatch(html, /Connect Gmail|Connect Slack/);
  assert.match(render(Accounts, store, undefined, "project notes"), /Connect Notion/);
  await store.browse("unrelated");
  await store.connect("notion");
  assert.equal(store.getSnapshot().authorization.toolkit, "notion");
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { toolkit: "notion" });
});

test("gallery search understands tasks and respects account restrictions across duplicate results", () => {
  const music = { toolkit: "spotify", name: "Spotify", connected: false, signInUnavailable: "Setup required" };
  const apps = appDirectory([inbox, music], [{ toolkit: "github", name: "GitHub" }], [base, { toolkit: "spotify", name: "Spotify" }]);
  assert.deepEqual(apps.map(app => app.toolkit), ["gmail", "spotify", "github"]);
  assert.equal(apps[0].connected, true);
  assert.equal(apps[1].signInUnavailable, "Setup required");
  assert.equal(apps[2].category, "Development");
  assert.deepEqual(apps.filter(app => matches(app, "PULL requests")).map(app => app.name), ["GitHub"]);
  assert.ok(matches(apps[0], "receipt"));
  assert.equal(matches(apps[2], "Google Calendar"), false);
});

test("Swiggy is one public shortcut, even when a catalog result shares the service name", async t => {
  const { open, requests } = setup(t, [list(inbox), { apps: [
    { toolkit: "swiggy", name: "Swiggy" }, { toolkit: "alternate", name: "Instamart" },
  ] }]);
  const controller = open();
  await wait();
  await controller.discover();
  const html = render(Accounts, controller);
  assert.equal(html.match(/data-app="swiggy"/g)?.length, 1);
  assert.match(html, /Explore Swiggy/);
  assert.match(html, /Quick link/);
  assert.match(html, /Connected<span>1<\/span>/);
  assert.doesNotMatch(html, /(?:Connect|Manage) (?:Swiggy|Instamart)|data-app="alternate"/);
  for (const term of ["food", "groceries"]) {
    const results = render(Accounts, controller, undefined, term);
    assert.match(results, /Explore Swiggy/);
    assert.doesNotMatch(results, /Manage Gmail/);
  }
  for (const term of ["Swiggy", "Instamart", "Swiggy Food"]) {
    const detail = render(Accounts, controller, undefined, term);
    assert.match(detail, /Dish or restaurant on Swiggy/);
    assert.match(detail, /href="https:\/\/www\.swiggy\.com\/search" target="_blank" rel="noopener noreferrer"/);
    assert.match(detail, /href="https:\/\/www\.swiggy\.com\/instamart" target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(detail, /Connect Swiggy|Show on Home|Ask Screenless|Manage Gmail|composio\.dev/);
  }
  assert.equal(requests.length, 2);
});

test("Swiggy links remain available with connected apps disabled and make no account requests", async t => {
  const { open, requests } = setup(t, [], { enabled: false });
  const store = open();
  const connections = { enabled: false, ...store.getSnapshot() };
  const html = renderToStaticMarkup(createElement(Accounts, { connections }));
  assert.match(html, /Open Swiggy Food/);
  assert.match(html, /Open Instamart/);
  assert.doesNotMatch(html, /Connect Swiggy|<input/);
  const direct = renderToStaticMarkup(createElement(Accounts, { connections, requestedApp: "swiggy" }));
  assert.match(direct, /Dish or restaurant on Swiggy/);
  assert.doesNotMatch(direct, /Connect Swiggy|Search integrations/);
  assert.deepEqual(requests, []);
});

test("discover recovers after failure and clears catalog data on session loss", async t => {
  const { open, requests } = setup(t, [list(base), Response.json({ error: "Offline" }, { status: 503 }),
    { apps: [{ toolkit: "asana", name: "Asana" }] }, Response.json({ error: "Signed out" }, { status: 401 })]);
  const store = open();
  await wait();
  await store.discover();
  assert.match(render(Accounts, store), /Offline/);
  await store.discover();
  assert.match(render(Accounts, store), /Connect Asana/);
  await store.browse("old", "expired");
  assert.equal(requests.length, 3);
  await store.discover();
  assert.equal(store.getSnapshot().featured, null);
  assert.equal(store.getSnapshot().accounts.length, 0);
  assert.doesNotMatch(render(Accounts, store), /Asana/);
});

for (const toolkit of ["googletasks", "todoist"]) {
  test(toolkit + " Home consent is independent of Gmail and expires on replacement or hide", async t => {
    const task = { toolkit, name: toolkit, connected: true, home: false, accountVersion: "c".repeat(64) };
    const visible = { ...task, home: true, glance: { title: "Open tasks", items: [
      { label: "Personal plan", at: "2027-01-03", detail: "Scheduled", url: toolkit === "todoist" ?
        "https://app.todoist.com/app/task/f" : "https://tasks.google.com/task/f" },
    ] } };
    const { open, requests, storage } = setup(t, [
      list(inbox, task), list(unread, task), list(unread, visible), list(unread, task), list(unread, visible),
      list(unread, { ...visible, accountVersion: "d".repeat(64) }), list(unread, task),
    ]);
    const first = open("first");
    await wait();
    first.setHome("gmail", true);
    await wait();
    first.setHome(toolkit, true);
    await wait();
    assert.equal(requests[2].url, "/api/connections?home=gmail%2C" + toolkit + "&gmailVersion=" + version + "&" + toolkit + "Version=" + task.accountVersion);
    assert.match(render(Glance, first, toolkit), /Personal plan/);
    assert.doesNotMatch(render(Glance, first, toolkit), /All day/);
    assert.doesNotMatch(JSON.stringify([...storage.values()]), /Personal plan|2027-01-03/);
    first.setHome(toolkit, false);
    assert.deepEqual(first.getSnapshot().cards.map(card => card.id), ["gmail"]);
    await wait();
    first.setHome(toolkit, true);
    await wait();
    first.dispose();
    const next = open("first");
    await wait();
    assert.deepEqual(next.getSnapshot().cards.map(card => card.id), ["gmail"]);
    assert.deepEqual(JSON.parse(storage.get("screenless:home-apps:v1:first")), { apps: ["gmail"], gmailVersion: version });
    await next.refresh();
    assert.equal(requests.at(-1).url, "/api/connections?home=gmail&gmailVersion=" + version);
  });
}

test("the store retains an event's exact end for overlap checks", async t => {
  const row = { label: "Review", at: "2027-01-01T17:00:00+05:30", endsAt: "2027-01-01T17:45:00+05:30" };
  const { open } = setup(t, [list({ toolkit: "googlecalendar", name: "Calendar", home: true, connected: true,
    glance: { title: "Up next", items: [row] } })]);
  const store = open("one");
  await wait();
  assert.deepEqual(store.getSnapshot().cards[0].glance.items, [row]);
});
