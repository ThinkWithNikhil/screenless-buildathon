import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const code = buildSync({ entryPoints: ["src/screen/attention.ts"], platform: "node", format: "cjs",
  bundle: true, packages: "external", write: false }).outputFiles[0].text;
const compiled = {};
compileFunction(code, ["module", "require"])(compiled, createRequire(import.meta.url));
const { attention } = compiled.exports;

const now = new Date(2026, 11, 16, 10, 0);
const later = minutes => new Date(+now + minutes * 60_000).toISOString();
const event = (label, start, end) => ({ label, at: later(start), endsAt: end == null ? undefined : later(end) });
const app = (toolkit, ...items) => ({
  toolkit, name: toolkit, connected: true, home: true, glance: { items },
});
const host = (...cards) => ({
  owner: "a", integrations: true, settings: { ready: true, prefs: { hour24: true, tools: { composio: true } } },
  connections: { owner: "a", updatedAt: later(-1), enabled: true, cards },
  memory: { owner: "a" }, saved: { owner: "a", items: [] }, workspace: { recent: [] }, spaces: { entries: [] },
});

test("empty Home invents no priorities, app errors and stale or hidden previews contribute nothing", () => {
  assert.deepEqual(attention(host(), now, {}), []);
  for (const patch of [{ enabled: false }, { owner: "b" }, { error: "No access" }, { updatedAt: null },
    { homeError: "Unavailable" }, { updatedAt: later(-11) }, { updatedAt: later(2) }, { disconnecting: "googlecalendar" }]) {
    const h = host(app("googlecalendar", event("Planning", 12, 25)));
    Object.assign(h.connections, patch);
    assert.deepEqual(attention(h, now, {}), []);
  }
  for (const patch of [{ connected: false }, { home: false }, { home: undefined }, { accountCount: 2 }, { error: "Denied" }]) {
    const h = host({ ...app("todoist", { label: "Draft", at: later(3) }), ...patch });
    assert.deepEqual(attention(h, now, {}), []);
  }
});

test("overlaps require verified timed ranges, never all-day dates, guesses, duplicates or adjacent events", () => {
  const a = event("Launch preparation", -12, 50);
  const b = event("Architecture review", 18, 42);
  const conflicts = host(app("googlecalendar", b, a, a));
  const [first, other] = attention(conflicts, now, {});
  assert.equal(first.kind, "conflict");
  assert.equal(first.title, a.label);
  assert.equal(first.at, Date.parse(b.at));
  assert.match(first.reason, /Architecture review.*10:18/);
  assert.equal(other, undefined);
  assert.equal(first.id, attention(conflicts, new Date(later(1)), {})[0].id);
  assert.doesNotMatch(first.id, /Launch|review|2026/);
  const adjacent = host(app("googlecalendar", event("Lunch", 0, 18), b, event("No end", 14),
    { label: "Offsite", at: "2026-12-16", endsAt: "2026-12-17" }, event("Done", -10, -1)));
  const result = attention(adjacent, now, {});
  assert.deepEqual(result.map(item => item.kind), ["meeting", "meeting", "meeting", "meeting"]);
  assert.equal(result[0].reason, "Starts now");
  assert.equal(result[3].title, "Offsite");
  assert.equal(result[3].at, undefined);
  assert.equal(result[3].reason, "Today · All day");
});

test("date-only events respect the exclusive end date and never create a midnight meeting", () => {
  const h = host(app("googlecalendar",
    { label: "Conference", at: "2026-12-14", endsAt: "2026-12-17" },
    { label: "Last day off", at: "2026-12-14", endsAt: "2026-12-16" },
    { label: "No end yesterday", at: "2026-12-15" },
    { label: "Future", at: "2026-12-21" },
    { label: "Bad date", at: "2026-12-19", endsAt: "2026-12-18" },
    { label: "Beyond preview", at: "2026-12-24" }));
  const items = attention(h, now, {});
  assert.deepEqual(items.map(i => [i.title, i.reason]), [["Conference", "Today · All day"], ["Future", "Dec 21 · All day"]]);
  assert.ok(items.every(i => i.kind === "meeting" && i.day && i.at === undefined));
});

test("previews later in the week use the right local date and stay behind today's work", () => {
  const days = 24 * 60;
  const h = host(app("googlecalendar", event("Dinner", days + 300, days + 340),
    event("Museum", 3 * days + 30, 3 * days + 90), event("Lunch", 3 * days + 75, 3 * days + 120),
    event("Family call", days * 4, days * 4 + 60), event("Too far", days * 8, days * 8 + 20)),
    app("googletasks", { label: "Pick up mail", at: "2026-12-16" }));
  const result = attention(h, now, {});
  assert.deepEqual(result.map(i => i.title), ["Pick up mail", "Dinner", "Museum", "Family call"]);
  assert.deepEqual(result.map(i => i.reason).slice(1),
    ["Tomorrow at 15:00", "Overlaps Lunch on Dec 19 at 11:15", "Dec 20 at 10:00"]);
});

test("a scheduled task before the next appointment includes its time and a related space, without claiming a deadline", () => {
  const h = host(app("googlecalendar", event("Design review", 40, 60)),
    app("todoist", { label: "Tokyo photo walk", at: "2026-12-16T10:15:00", detail: "Scheduled" }));
  h.workspace.recent.push({ id: "project", updatedAt: +now });
  h.spaces.entries.push({ id: "project", heading: "Tokyo photo walk notes" });
  const [first] = attention(h, now, {});
  assert.equal(first.kind, "task");
  assert.equal(first.reason, "Scheduled at 10:15 before Design review");
  assert.equal(first.at, +new Date(2026, 11, 16, 10, 15));
  assert.equal(first.related.id, "project");
  h.workspace.recent.length = 0;
  h.saved.items.push({ title: "Tokyo photo walk guide" });
  assert.equal(attention(h, now, {})[0].related.kind, "saved");
  h.saved.owner = "b";
  assert.equal(attention(h, now, {})[0].related, undefined);
});

test("date-only tasks follow the local calendar and older incomplete tasks remain eligible", () => {
  const h = host(app("googletasks", { label: "Plan", at: "2026-12-16" }, { label: "Later", at: "2026-12-18" },
    { label: "Malformed", at: "2026-02-31" }),
    app("todoist", { label: "Pay", detail: "Deadline", at: "2026-12-16" },
      { label: "Return book", at: "2026-12-08" }));
  const midnight = new Date(2026, 11, 16, 0, 2);
  h.connections.updatedAt = midnight.toISOString();
  const results = attention(h, midnight, {});
  assert.deepEqual(results.map(r => r.title), ["Pay", "Plan", "Return book", "Later"]);
  assert.equal(results[0].reason, "Due today");
  assert.equal(results[1].reason, "Scheduled today");
  assert.match(results[2].reason, /Still open.*Dec 8/);
  assert.equal(results[3].reason, "Scheduled on Dec 18");
  assert.ok(results.every(r => r.at === undefined));
});

test("the listener's tracks and playable playlists are useful without any profile or shared topic", () => {
  const song = (label, detail, id) => ({ label, detail, url: "https://open.spotify.com/track/" + id });
  const playlist = (label, detail, id) => ({ label, detail, url: "https://www.youtube.com/playlist?list=" + id });
  const h = host(app("spotify", song("Sun", "Aria", "1"), song("Sun", "Aria", "1"),
    song("Dusk", "The Assembly", "2"), song("Night", "Mint", "3")),
    app("youtube", playlist("Empty", "0 videos", "empty"), playlist("Design talks", "9 videos", "mix_4"),
      playlist("Untrusted link", "6 videos", "mix&other=yes")));
  const result = attention(h, now, {});
  assert.deepEqual(result.map(i => i.title), ["Sun", "Design talks", "Dusk"]);
  assert.equal(result[0].reason, "Recently played · Aria");
  assert.equal(result[1].reason, "Playlist · 9 videos");
  assert.equal(result[1].url, "https://www.youtube.com/playlist?list=mix_4");
  assert.equal(new Set(result.map(i => i.id)).size, result.length);
  h.localTopic = "Mint";
  const preferred = attention(h, now, {});
  assert.equal(preferred[0].title, "Night");
  assert.equal(result[0].id, preferred.find(i => i.title === "Sun").id);
  h.connections.cards[0].home = false;
  h.connections.cards[1].error = "Not available";
  assert.ok(!attention(h, now, {}).some(i => i.kind === "connection"));
});

test("media previews ignore unsafe, empty, or unrelated destinations", () => {
  for (const url of ["", "https://open.spotify.com/playlist/123", "https://open.spotify.com.invalid/track/123",
    "https://open.spotify.com@untrusted.org/track/123", "https://www.youtube.com/watch?v=123", "javascript:alert()"]) {
    const h = host(app("spotify", { label: "Track", url }), app("youtube", { label: "Playlist", url }));
    assert.deepEqual(attention(h, now, {}), []);
  }
});

test("time-sensitive work outranks inbox counts and local interest matches only break close ties", () => {
  const h = host(app("gmail", { label: "1200", url: "https://mail.google.com/" }),
    app("googletasks", { label: "Laundry", at: "2026-12-16" }, { label: "Photography walk", at: "2026-12-16" }),
    app("googlecalendar", event("Team check-in", 4, 20)),
    app("spotify", { label: "Photography", url: "https://open.spotify.com/track/123" }),
    app("youtube", { label: "Photography", url: "https://www.youtube.com.invalid/playlist?list=123" }));
  h.localTopic = "Photography";
  const result = attention(h, now, {});
  assert.deepEqual(result.map(r => r.kind), ["meeting", "task", "task", "connection", "inbox", "interest"]);
  assert.equal(result[1].title, "Photography walk");
  assert.equal(result[3].source, "spotify");
  assert.equal(result[4].title, "1,200 unread messages");
  assert.equal(result.at(-1).localOnly, true);
  h.memory.shareHome = true;
  h.homeTopic = "Photography";
  assert.equal(attention(h, now, {}).at(-1).localOnly, false);
  h.memory.owner = "b";
  assert.ok(!attention(h, now, {}).some(r => r.kind === "interest" || r.kind === "connection"));
});

test("local fallback requires a current heading or an owned save, never a prompt or a private detail", () => {
  const h = host();
  const item = { title: "Field guide", detail: "Private", url: "https://private.example/" };
  const resume = { id: "one", heading: "Kyoto maps", updatedAt: +now - 600_000 };
  const local = { saved: { items: [item], label: "Saved books" }, resume };
  assert.deepEqual(attention(h, now, local), []);
  h.saved.items = [item];
  h.workspace.recent = [{ ...resume, title: "Private transcript" }];
  h.spaces.entries = [resume];
  const results = attention(h, now, local);
  assert.deepEqual(results.map(r => r.kind), ["resume", "saved"]);
  assert.doesNotMatch(JSON.stringify(results), /private/i);
  h.saved.owner = "other";
  h.workspace.recent.length = 0;
  assert.deepEqual(attention(h, now, local), []);
});

test("more than one real space and save can survive dismissals, without duplicate titles or stale previews", () => {
  const h = host();
  const thread = (id, days) => ({ id, updatedAt: +now - days * 86400000, title: "Private command" });
  h.workspace.recent = [thread("new", 0), thread("a", 2), thread("b", 3), thread("old", 8)];
  h.spaces.entries = [{ id: "missing", heading: "Deleted" }, { id: "a", heading: "Map of Kyoto", count: 3 },
    { id: "b", heading: "Train routes", count: 1 }, { id: "old", heading: "Old work" }];
  h.saved.items = ["Kyoto station", "map of kyoto", "Temple visit"].map(title => ({ title, detail: "Private note" }));
  const local = { saved: { items: h.saved.items, label: "Saved places" } };
  const result = attention(h, now, local);
  assert.deepEqual(result.map(i => i.title), ["Kyoto station", "Map of Kyoto", "Train routes", "Temple visit"]);
  assert.equal(result[1].reason, "Dec 14 · 3 cards");
  assert.equal(result[2].reason, "Dec 13 · 1 card");
  assert.equal(result[2].related.id, "b");
  assert.doesNotMatch(JSON.stringify(result), /Private/);
  h.workspace.recent = [];
  h.saved.owner = "other";
  assert.deepEqual(attention(h, now, local), []);
});

test("show short transitions between observed calendar events, never infer an open slot", () => {
  const context = (a, b) => attention(host(app("googlecalendar", a, b)), now, {})[0].context;
  const a = event("Morning review", 10, 30);
  assert.equal(context(a, event("Call", 30, 55)), "Back-to-back events");
  assert.equal(context(a, event("Call", 40, 55)), "10 min between events");
  assert.equal(context(a, event("Call", 100, 115)), undefined);
  assert.equal(context(event("Missing end", 10), event("Call", 40, 55)), undefined);
});
