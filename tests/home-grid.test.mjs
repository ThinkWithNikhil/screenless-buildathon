import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { glances, homeLayout } from "./src/screen/glances";
      export { HomeGrid } from "./src/screen/home-grid";
      export { HomeBrief } from "./src/screen/home-brief";
      export { attention } from "./src/screen/attention";
      export { AttentionHome } from "./src/screen/attention-home";
      export { readPool, selectReads } from "./src/screen/home-reads";
      export { admission, dailyHidden, editionKey, editionRequest, orderItems } from "./src/screen/home-edition";
      export { briefing } from "./src/screen/home-plan";
      export { HostContext } from "./src/screen/context";
    `,
  },
  platform: "node", format: "cjs", jsx: "automatic", packages: "external",
  bundle: true, write: false, outfile: "home-test.cjs",
});
const compiled = {};
const storage = new Map();
compileFunction(outputFiles[0].text, ["module", "require", "localStorage"])(
  compiled, createRequire(import.meta.url), { getItem: key => storage.get(key) ?? null });
const { glances, homeLayout, HomeGrid, HomeBrief, briefing, HostContext } = compiled.exports;
const { attention, AttentionHome, admission, dailyHidden, editionKey, editionRequest, orderItems } = compiled.exports;
const { readPool, selectReads } = compiled.exports;

function source(id, count = 3) {
  return { id, name: id, toolkit: id, connected: true, home: true,
    glance: { title: "Latest", items: Array.from({ length: count }, (_, i) => ({ label: id + i })) } };
}

function home(cards = []) {
  return {
    owner: "test", integrations: true,
    settings: { prefs: { widgets: { timers: true, sounds: true }, tools: { composio: true, weather: true } } },
    connections: { enabled: true, accounts: cards, cards },
    timers: { items: [] }, sounds: { playing: false }, saved: { items: [] },
    workspace: { recent: [] }, spaces: { entries: [] },
  };
}

const render = value => renderToStaticMarkup(createElement(HostContext.Provider, { value }, createElement(HomeGrid)));
const kinds = host => glances(host).map(t => t.kind);

const now = new Date(2026, 11, 16, 12);
function deskHost(...cards) {
  const host = home(cards);
  host.configured = host.settings.ready = true;
  host.homeCache = { store: { keyFor: () => "daily" } };
  host.connections.owner = host.owner;
  if (cards.length) host.connections.updatedAt = now.toISOString();
  return host;
}

function desk(host, items = attention(host, now, {})) {
  return renderToStaticMarkup(createElement(HostContext.Provider, { value: host },
    createElement(AttentionHome, { brief: briefing(now), now: +now, items })));
}

test("without web reads, empty Home offers setup, names quiet apps and reports refresh failures", () => {
  const host = deskHost();
  host.settings.prefs.tools.web = false;
  const cold = desk(host);
  assert.match(cold, /Connect apps/);
  assert.match(cold, /Add interests/);
  assert.doesNotMatch(cold, /Hide for today|<article|<canvas|sl-print|A quiet moment|<time\b/);
  host.integrations = false;
  assert.match(desk(host), /Explore tools/);
  host.integrations = true;
  host.connections.loading = true;
  assert.match(desk(host), /role="status"/);
  const linked = deskHost({ ...source("googlecalendar", 0), name: "Google Calendar" });
  assert.match(desk(linked), /No new items from Google Calendar/);
  linked.connections.homeError = "Internal error details";
  const failed = desk(linked);
  assert.match(failed, /Check apps/);
  assert.doesNotMatch(failed, /No new items|Internal error details/);
});

test("a date-only task offers next steps without an invented clock or deadline", () => {
  const tasks = source("googletasks", 0);
  tasks.glance.items.push({ label: "Print itinerary", at: "2026-12-16", url: "https://tasks.google.com/" });
  const host = deskHost(tasks);
  const html = desk(host);
  assert.match(html, /Scheduled today/);
  assert.match(html, /Plan next steps/);
  assert.match(html, /href="https:\/\/tasks\.google\.com\//);
  assert.doesNotMatch(html, /<time\b|sl-desk-clock|Due today|\d{1,2}:\d\d/);
  tasks.glance.items[0].url = "https://tasks.google.com.example.org/";
  assert.doesNotMatch(desk(host), /example\.org/);
});

test("an imminent event links its verified space alongside the original calendar event", () => {
  const calendar = source("googlecalendar", 0);
  const at = new Date(+now + 600000).toISOString();
  calendar.glance.items.push({ label: "Tokyo photo walk", at, url: "https://calendar.google.com/event" });
  const host = deskHost(calendar);
  host.workspace.recent.push({ id: "trip", title: "Private voice prompt", updatedAt: +now });
  host.spaces.entries.push({ id: "trip", heading: "Tokyo photo walk notes" });
  const html = desk(host);
  assert.ok(html.includes(at));
  assert.match(html, /Tokyo photo walk notes/);
  assert.match(html, /Open space/);
  assert.match(html, /View event/);
  assert.doesNotMatch(html, /Private voice prompt|Help me prepare/);
  host.workspace.recent = [];
  assert.match(desk(host), /Help me prepare/);
  assert.doesNotMatch(desk(host), /Open space|Tokyo photo walk notes/);
});

const task = { id: "a", kind: "task", title: "Print itinerary", reason: "Scheduled today", source: "Tasks", score: 68 };
const resume = { id: "b", kind: "resume", title: "Tokyo map", reason: "Today at 11:40", source: "Recents", score: 62 };

test("optional ranking gets short evidence only, with IDs and private details kept on the device", () => {
  const excluded = ["interest", "inbox", "connection", "article", "forecast"].map(kind => ({ ...task, kind, title: "Local topic" }));
  excluded.push({ ...task, title: "a@example.org" }, { ...task, reason: "Visit https://example.org/" },
    { ...task, title: "x".repeat(181) }, { ...task, reason: "x".repeat(301) });
  assert.equal(editionRequest([...excluded, task], "morning"), undefined);
  const input = [{ ...task, url: "https://tasks.google.com/", related: { kind: "saved", title: "Private guide" } },
    ...excluded, { ...resume, related: { kind: "continue", id: "private", title: resume.title } }];
  const request = editionRequest(input, "morning", "a@example.org");
  assert.deepEqual(request.ids, ["a", "b"]);
  assert.deepEqual(request.body, { period: "morning", items: [
    { kind: task.kind, title: task.title, reason: task.reason },
    { kind: resume.kind, title: resume.title, reason: resume.reason },
  ] });
  const many = Array.from({ length: 9 }, (_, i) => ({ ...task, id: String(i), title: "Task " + i }));
  const limited = editionRequest(many, "evening", "Photography");
  assert.equal(limited.body.focus, "Photography");
  assert.equal(limited.body.items.length, 6);
  assert.deepEqual(limited.ids, ["0", "1", "2", "3", "4", "5"]);
});

test("ranking rejects malformed permutations and discards invalid questions individually", () => {
  const ids = ["a", "b"];
  for (const order of [null, "10", [1], [1, 0, 2], [1, 1], [-1, 0], [0, 2], [0.5, 1], ["0", 1]])
    assert.equal(admission(ids, { order, suggestions: [] }), undefined);
  assert.equal(admission(ids, null), undefined);
  assert.equal(admission(ids, { order: [1, 0], suggestions: {} }), undefined);
  const question = "Which routes are on the map?";
  const plan = admission(ids, { order: [1, 0], suggestions: [
    null, { index: 1, question }, { index: 2, question }, { index: "0", question },
    ...[null, 10, "Open this", "<b>Map?</b>?", "Go to example.org?", "a".repeat(124) + "?"]
      .map(question => ({ index: 0, question })),
  ] });
  assert.deepEqual(plan.order, ["b", "a"]);
  assert.deepEqual([...plan.questions], [["b", question]]);
});

test("a cached plan is applied only with ranking enabled and the same shared topic", () => {
  const host = deskHost();
  const { date, period } = briefing(now);
  const question = "Which routes are on the map?";
  const items = [task, resume];
  host.homeTopic = "Photography";
  host.edition = { key: editionKey(date, editionRequest(items, period, host.homeTopic)), expires: +now + 60000,
    result: admission(["a", "b"], { order: [1, 0], suggestions: [{ index: 1, question }] }) };
  assert.ok(!desk(host, items).includes(question));
  host.settings.prefs.homeFocus = true;
  assert.ok(desk(host, items).includes(question));
  assert.ok(!desk(host, [task, { ...resume, title: "New project" }]).includes(question));
  assert.ok(!desk(host, [{ ...task, reason: "Before design review" }, resume]).includes(question));
  assert.ok(!desk({ ...host, edition: { ...host.edition, expires: +now } }, items).includes(question));
  const key = min => editionKey(date, editionRequest([{ ...task, kind: "meeting", reason: "Starts in " + min + " min" }, resume], period));
  assert.equal(key(20), key(19));
  host.settings.prefs.homeIdeas = false;
  assert.ok(!desk(host, items).includes(question));
});

test("ranking can rearrange peers but keeps urgent work ahead and preserves unranked items", () => {
  const items = [{ id: "conflict", score: 100 }, { id: "due", score: 94 }, task, resume,
    { id: "saved", score: 31 }, { id: "inbox", score: 24 }];
  const plan = admission(items.slice(0, 5).map(item => item.id), { order: [4, 3, 2, 1, 0], suggestions: [] });
  assert.deepEqual(orderItems(items, plan).map(item => item.id), ["conflict", "due", "b", "a", "saved", "inbox"]);
  assert.deepEqual(orderItems(items).map(item => item.id), ["conflict", "due", "a", "b", "saved", "inbox"]);
});

test("dismissals are scoped to the owner and offer undo even after the last item", t => {
  const host = deskHost();
  const key = "screenless:brief:v1:" + host.owner;
  storage.set(key, JSON.stringify({ date: briefing(now).date, ids: [task.id] }));
  t.after(() => storage.delete(key));
  const html = desk(host, [task]);
  assert.match(html, /Undo hide/);
  assert.doesNotMatch(html, /Print itinerary|Hide for today|A quiet moment|<canvas|sl-print/);
  host.settings.prefs.tools.web = true;
  const refreshing = desk(host, [task]);
  assert.doesNotMatch(refreshing, /Finding today’s reads/);
  assert.match(refreshing, /Undo hide/);
  assert.match(refreshing, /aria-current="date"/);
  assert.doesNotMatch(refreshing, /Print itinerary|Add interests|<article/);
  host.owner = "other";
  assert.match(desk(host, [task]), /Print itinerary/);
});

test("dismissals expire by local date and malformed stored feedback never hides work", () => {
  const date = "2026-12-16";
  const encode = ids => JSON.stringify({ date, ids });
  const valid = encode(["5fx", "a2"]);
  assert.deepEqual(dailyHidden(valid, date), ["5fx", "a2"]);
  assert.deepEqual(dailyHidden(valid, "2026-12-17"), []);
  for (const raw of [null, "{", "null", encode("a2"), encode(["a2", 2]), encode(["a2", "unsafe id"]),
    encode(["x".repeat(17)]), encode(Array(51).fill("a")), " ".repeat(1600) + valid])
    assert.deepEqual(dailyHidden(raw, date), []);
});

const readTime = Date.UTC(2026, 11, 16, 12);
const readPrefs = { day: "2026-12-16", period: "afternoon" };
function article(title, patch = {}) {
  return { title, kind: "featured", description: "A short history", date: readPrefs.day,
    url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(title.replaceAll(" ", "_")), ...patch };
}
const regional = article("Sitar", { kind: "regional", rank: 4, country: "IN", date: "2026-12-15" });

test("Home admits recent, dated Wikipedia articles and discards malformed rows independently", () => {
  const invalid = [
    { date: "2026-12-11" }, { date: "2026-12-17" }, { date: "2026-12-16T00:00:00Z" },
    { kind: "ad" }, { rank: 0 }, { rank: 3.5 }, { year: "1950" },
    { title: "<script>" }, { title: "  " }, { description: "a".repeat(501) },
    { description: "Hidden" + String.fromCharCode(0x202e) }, { description: "Two\nlines" },
    ...["javascript:alert(1)", "https://en.wikipedia.org.example.org/wiki/Sitar",
      "https://fr.wikipedia.org/wiki/Sitar", regional.url + "?action=edit",
      "https://en.wikipedia.org/wiki/Special%3ASearch"].map(url => ({ url })),
    ...[undefined, null, "IND", "in", 42, ["IN"], {}].map(country => ({ country })),
  ];
  assert.deepEqual(readPool({ items: [regional] }, readTime), []);
  assert.deepEqual(readPool([null, {}, ...invalid.map(row => ({ ...regional, ...row })), regional], readTime), [regional]);
  assert.deepEqual(readPool([{ ...regional, date: "2026-02-31" }], Date.UTC(2026, 2, 4)), []);
  assert.deepEqual(readPool([...Array(100).fill(null), regional], readTime), []);
});

test("regional attribution records the measurement date while city, interests and work guide selection locally", () => {
  const local = article("Aga Khan Palace", { description: "Landmark in Pune, India" });
  const camera = article("Camera", { description: "An instrument for street photography" });
  const sky = article("Observatory", { description: "An astronomical research station" });
  const pool = [regional, local, camera, sky];
  const pick = (prefs, personal = []) => selectReads(pool, personal, [], { ...readPrefs, ...prefs });
  for (const period of ["morning", "afternoon", "evening", "night"]) {
    assert.equal(pick({ period })[0].title, regional.title);
    assert.equal(pick({ period, likes: "Photography" })[0].title, camera.title);
  }
  const around = pick({ city: "Pune, Maharashtra" });
  assert.equal(around[0].title, local.title);
  assert.equal(around.find(item => item.title === regional.title).context, "#4 most read in India · Dec 15");
  assert.equal(around.find(item => item.title === sky.title).context, "Featured article · Dec 16");
  assert.deepEqual(pick({ city: "Pun" }), pick({}));
  assert.equal(pick({ likes: "Street Photography" })[0].title, camera.title);
  assert.equal(pick({ topic: "street photography" })[0].title, camera.title);
  const linked = pick({}, [{ ...task, title: "Private observatory visit" }]);
  assert.equal(linked[0].title, sky.title);
  assert.ok(linked.find(item => item.title === sky.title).score > around.find(item => item.title === sky.title).score);
  assert.doesNotMatch(JSON.stringify(linked), /Private/);
});

test("public picks avoid personal duplicates, diversify and refill after hiding a read", () => {
  const pool = [article("PRINT ITINERARY!"), regional, { ...regional, kind: "popular" },
    article("Lunar eclipse", { kind: "anniversary", year: 1942 }),
    article("Solar eclipse", { kind: "popular", rank: 3 }),
    ...["Earth", "Moon", "Mercury", "Venus", "Jupiter"].map(name => article(name))];
  const first = selectReads(pool, [task], [], readPrefs);
  assert.deepEqual(first, selectReads(pool, [task], [], readPrefs));
  assert.equal(first.length, 6);
  assert.equal(new Set(first.map(row => row.id)).size, 6);
  assert.doesNotMatch(JSON.stringify(first), /PRINT ITINERARY/);
  assert.deepEqual(first.slice(0, 4).map(row => row.context).sort(),
    ["On Dec 16, 1942", "#4 most read in India · Dec 15", "#3 most read · Dec 16", "Featured article · Dec 16"].sort());
  const next = selectReads(pool, [task], [first[0].id], readPrefs);
  assert.equal(next.length, 6);
  assert.ok(next.every(row => row.url !== first[0].url));
});

test("Home admits only relevant reads, respecting personal priority, owner, settings and expiry", t => {
  const host = deskHost();
  const date = briefing(now).date;
  const batch = { key: JSON.stringify([host.owner, date]), retry: 0, expires: +now + 60000, items: [regional] };
  host.reads = { batch };
  const interest = { ...task, id: "local", kind: "interest", localOnly: true, title: "Private preference" };
  host.settings.prefs.tools.web = false;
  assert.doesNotMatch(desk(host, [interest]), /Sitar|Private preference/);
  host.settings.prefs.tools.web = true;
  assert.doesNotMatch(desk(host, [task, resume, { ...task, id: "c", title: "Check tickets" }]), /Sitar/);
  assert.doesNotMatch(desk(host, [task, interest]), /Sitar|Private preference/);
  assert.doesNotMatch(desk(host, []), /Sitar|Finding today’s reads/);
  host.settings.prefs.personalContext = { likes: "Sitar" };
  const mixed = desk(host, [task, interest]);
  assert.match(mixed, /<h1[^>]*>Print itinerary<\/h1>/);
  assert.match(mixed, /Sitar/);
  const key = "screenless:brief:v1:" + host.owner;
  storage.set(key, JSON.stringify({ date, ids: [task.id] }));
  t.after(() => storage.delete(key));
  const filled = desk(host, [task, interest]);
  assert.match(filled, /#4 most read in India · Dec 15/);
  assert.ok(filled.includes(regional.url));
  assert.match(filled, /Wikipedia/);
  assert.match(filled, /Read article/);
  assert.match(filled, /Explain/);
  assert.match(filled, /Undo hide/);
  assert.doesNotMatch(filled, /Print itinerary|Private preference|A quiet moment|<canvas|sl-print/);
  assert.doesNotMatch(desk({ ...host, owner: "other" }, []), /Sitar/);
  const failed = desk({ ...host, reads: { batch: { ...batch, items: [] } } }, []);
  assert.match(failed, /Wikipedia couldn’t refresh/);
  assert.match(failed, /Retry/);
  batch.expires = +now;
  assert.doesNotMatch(desk(host, []), /Sitar/);
});

test("Home makes confirmed overlaps interactive and never shows an invented interval", () => {
  const calendar = source("googlecalendar", 0);
  const time = mins => new Date(+now + mins * 60000).toISOString();
  calendar.glance.items.push({ label: "Showcase", at: time(10), endsAt: time(65) },
    { label: "Team sync", at: time(45), endsAt: time(90) });
  const html = desk(deskHost(calendar));
  assert.match(html, /20 min overlap/);
  assert.match(html, /Open calendar for Showcase/);
  delete calendar.glance.items[0].endsAt;
  const partial = desk(deskHost(calendar));
  assert.doesNotMatch(partial, /overlap|sl-period-tracks/);
  assert.match(partial, /sl-desk-clock/);
});

test("a nearby commitment appears on the shared timeline only while it remains visible", () => {
  const calendar = source("googlecalendar", 0);
  const time = mins => new Date(+now + mins * 60000).toISOString();
  calendar.glance.items.push({ label: "Showcase", at: time(10), endsAt: time(65) },
    { label: "Team sync", at: time(80), endsAt: time(120) });
  const host = deskHost(calendar);
  const html = desk(host);
  assert.match(html, /Then · Team sync/);
  assert.match(html, /15 min between events/);
  assert.doesNotMatch(html, /overlap/);
  assert.doesNotMatch(desk(host, attention(host, now, {}).slice(0, 1)), /Team sync/);
});

test("album artwork is linked and limited to authorized images on Spotify's own CDN", () => {
  const spotify = source("spotify", 0);
  spotify.name = "Spotify";
  const track = { label: "Overtone", artwork: "https://i.scdn.co/image/0123456789abcdef", url: "https://open.spotify.com/track/abc" };
  spotify.glance.items.push(track);
  const host = deskHost(spotify);
  assert.doesNotMatch(desk(host), /i\.scdn\.co/);
  host.settings.prefs.tools.images = true;
  const html = desk(host);
  assert.ok(html.includes(track.artwork));
  assert.match(html, /Listen to Overtone on Spotify/);
  track.artwork += "?track=abc";
  assert.doesNotMatch(desk(host), /i\.scdn\.co/);
});

test("a prepared lead has one topic title, licensed imagery, and a single hide disclosure", () => {
  const imageUrl = "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Guitar.jpg/300px-Guitar.jpg";
  const imageSource = "https://commons.wikimedia.org/wiki/File:Guitar.jpg";
  const host = deskHost();
  host.settings.prefs.tools.images = true;
  const candidate = article("Guitar", { kind: "discovery", topic: "Guitar", imageUrl, imageSource, presentation: "feature" });
  const items = selectReads(readPool([candidate], readTime, ["Guitar"]), [], [], readPrefs);
  const html = desk(host, items);
  assert.ok(html.includes(imageUrl) && html.includes(imageSource));
  assert.match(html, /Photo credits and license/);
  assert.match(html, /data-presentation="feature"/);
  assert.match(html, /aria-label="Hide options"/);
  assert.doesNotMatch(html, /sl-spot-context|Hide for 30 days|Hide for today/);
  host.settings.prefs.tools.images = false;
  const plain = desk(host, items);
  assert.doesNotMatch(plain, /wikimedia|Photo credits/);
  assert.match(plain, /Read article/);
});

function lead(patch = {}, weather, batch) {
  const host = home();
  host.configured = host.settings.ready = true;
  host.homeTopic = "Shared interest";
  host.homeCache = { store: { keyFor: () => "daily" }, batch: { key: "daily", ideas: [], index: 0, ...batch } };
  const brief = { ...briefing(now, undefined, undefined, "Local only"), ...patch };
  return renderToStaticMarkup(createElement(HostContext.Provider, { value: host },
    createElement(HomeBrief, { brief, now, alone: false, weather })));
}

test("the briefing pairs a matching work action with the original event", () => {
  const next = { label: "Tokyo photo walk", minutes: 30, time: +now + 1800000, url: "https://calendar.google.com/event" };
  const space = lead({ next, related: { kind: "continue", id: "a", title: "Tokyo photo walk notes" } });
  assert.match(space, /Related space · Tokyo photo walk notes/);
  assert.match(space, /Open space/);
  assert.match(space, /View event/);
  assert.doesNotMatch(space, /focus session|Start 25|Shared interest|Local only/);
  const saved = lead({ next, related: { kind: "saved", title: "Tokyo photo locations" } });
  assert.match(saved, /From Saved · Tokyo photo locations/);
  assert.match(saved, /Open Saved/);
  const email = lead({ next: { ...next, label: "Team sync" }, inbox: { count: 12, url: "https://mail.google.com/" } });
  assert.match(email, /12 unread in Gmail/);
  assert.match(email, /Open Gmail/);
  assert.match(email, /View event/);
});

test("an actionable weekend comparison leads, with an explicit option to see the generated idea", () => {
  const batch = { ideas: [{ title: "Try this", body: "Sketch a view.", minutes: 5 }] };
  const weekend = lead({}, {
    text: "Lower precipitation probability on Saturday.",
    day: { title: "Photography in Tokyo", label: "Saturday", date: "2026-12-19", peaks: [10, 65] },
  }, batch);
  assert.match(weekend, /Photography in Tokyo/);
  assert.match(weekend, /View Saturday/);
  assert.match(weekend, /Peak chance of precipitation/);
  assert.match(weekend, /65%/);
  assert.match(weekend, /Show idea/);
  assert.doesNotMatch(weekend, /Try this/);
  const idea = lead({}, undefined, batch);
  assert.match(idea, /Shared interest/);
  assert.match(idea, /Try this/);
  assert.doesNotMatch(idea, /Local only/);
});

test("a refused Home idea preserves the provider message and a working local alternative", () => {
  const html = lead({}, undefined, { error: "Plan limit reached. Try again at 3 PM.", retryAfter: Date.now() + 10000 });
  assert.match(html, /Plan limit reached\. Try again at 3 PM\./);
  assert.match(html, /Home ideas unavailable/);
  assert.match(html, /Start 25 min/);
  assert.doesNotMatch(html, /Preparing a Home idea/);
});

test("quiet Home is a discovery surface with no idle widgets or sample data", () => {
  const host = home();
  host.timers.items.push({ status: "missed" }, { status: "finished" });
  assert.equal(homeLayout(glances(host), { width: 900, height: 500, gap: 12 }), null);
  const html = render(host);
  assert.match(html, /Explore apps/);
  assert.doesNotMatch(html, /sl-tile|sl-pages|sl-audio|sl-clock|sl-lunar|sl-focus/);
  host.integrations = false;
  assert.match(render(host), /Explore tools/);
});

test("Home only offers current local activity and honors the owner's preferences", () => {
  const host = home();
  host.timers.items = [{ name: "Reading", status: "running", durationSeconds: 600, remainingSeconds: 470 }];
  host.sounds = { playing: true, volume: .6, name: "Rain" };
  host.settings.prefs.personalContext = { city: "Pune" };
  host.saved.items.push({ title: "Kamakura", kind: "Place" });
  assert.deepEqual(kinds(host), ["timer", "audio", "weather", "saved"]);
  const html = render(host);
  assert.match(html, /Pause Reading/);
  assert.match(html, /07:50/);
  assert.match(html, /Pause Rain/);
  assert.match(html, /Local weather/);
  assert.match(html, /Kamakura/);
  host.timers.items[0].status = "paused";
  assert.match(render(host), /Resume Reading/);
  host.settings.prefs.widgets = { timers: false, sounds: false };
  host.settings.prefs.tools.weather = false;
  assert.deepEqual(kinds(host), ["saved"]);
  host.saved.items = [];
  assert.deepEqual(kinds(host), []);
});

test("Home resumes only a verified space and never renders a stored voice prompt", () => {
  const host = home();
  host.spaces.entries = [{ id: "old", count: 2, heading: "Old heading" }];
  assert.deepEqual(kinds(host), []);
  host.workspace.recent = [{ id: "current", title: "Private speech", updatedAt: 1672240000000 }];
  assert.deepEqual(kinds(host), ["continue"]);
  assert.doesNotMatch(render(host), /Old heading|Private speech/);
  host.spaces.entries.push({ id: "current", heading: "Trail <route>", count: 3 });
  assert.match(render(host), /Trail &lt;route&gt;.*3 cards/);
  host.workspace.recent = [];
  assert.deepEqual(kinds(host), []);
});

test("live cards lead quiet apps and never reveal hidden providers", () => {
  const host = home([
    source("youtube", 0), source("spotify"),
    { ...source("googlecalendar"), connected: false },
    { ...source("gmail"), home: false }, { ...source("blank"), glance: undefined },
  ]);
  assert.deepEqual(glances(host).map(t => t.apps[0].id), ["spotify", "youtube"]);
  assert.match(render(host), /spotify0/);
  assert.doesNotMatch(render(host), /gmail0|googlecalendar0|blank0/);
  host.settings.prefs.tools.composio = false;
  assert.equal(glances(host).length, 0);
  host.settings.prefs.tools.composio = true;
  host.connections.enabled = false;
  assert.equal(glances(host).length, 0);
});

test("an empty calendar and a failed refresh remain actionable on a one-card display", () => {
  const calendar = source("googlecalendar", 0);
  calendar.glance.empty = "No upcoming events";
  const failed = { ...source("spotify"), glance: undefined, error: "Reconnect your account" };
  const host = home([calendar, failed]);
  host.saved.items = [{ title: "Saved place" }];
  const layout = homeLayout(glances(host), { width: 280, height: 235, gap: 8 });
  assert.deepEqual(layout.tiles, [{ kind: "apps", apps: [calendar, failed] }]);
  const html = render(host);
  assert.match(html, /No upcoming events/);
  assert.match(html, /Reconnect your account/);
  assert.match(html, /Manage apps/);
});

test("every selected source stays reachable on one bounded surface, including short phones", () => {
  for (const width of [272, 350, 589, 604, 760, 919, 960, 1360]) {
    for (const height of [144, 320, 420, 780]) {
      const gap = 12.5;
      for (let count = 1; count <= 4; count++) {
        const apps = ["googlecalendar", "spotify", "youtube", "gmail"].slice(0, count).map(id => source(id));
        const host = home(apps);
        host.settings.prefs.personalContext = { city: "Delhi" };
        host.saved.items = [{ title: "Current place" }];
        host.timers.items.push({ status: "running" });
        host.sounds.playing = true;
        host.workspace.recent.push({ id: "mine", updatedAt: 100 });
        const layout = homeLayout(glances(host), { width, height, gap });
        assert.ok(layout.height <= height);
        assert.ok(layout.rows.reduce((a, b) => a + b) + gap * (layout.rows.length - 1) <= layout.height);
        assert.deepEqual(layout.tiles.flatMap(t => t.apps ?? []), apps);
        assert.equal(layout.spans.length, layout.tiles.length);
        assert.ok(layout.tiles.length <= 6);
        assert.equal(layout.spans.reduce((sum, span) => sum + span), 12 * layout.rows.length);
        let used = 0;
        for (const span of layout.spans) {
          used += span;
          assert.ok(used <= 12);
          if (used === 12) used = 0;
        }
      }
    }
  }
});
