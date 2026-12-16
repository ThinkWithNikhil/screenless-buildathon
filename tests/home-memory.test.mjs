import assert from "node:assert/strict";
import test from "node:test";
import { dailyTopic, homeMemory, relatedWork } from "../src/screen/home-memory.ts";

function home(items = [], likes = "") {
  return {
    owner: "owner",
    settings: { prefs: { personalContext: { likes, preferences: "Private constraints", city: "Private city" } } },
    saved: { owner: "owner", items, sharing: false },
    workspace: { recent: [] },
    spaces: { entries: [] },
  };
}
const lunch = new Date(2026, 11, 16, 12);
const titles = memory => memory.saved.items.map(item => item.title);

test("empty Home cannot derive topics from preferences, city, orphaned spaces or other accounts", () => {
  const host = home([{ kind: "film", title: "Someone else's film" }]);
  host.saved.owner = "other";
  host.spaces.entries = [{ id: "gone", heading: "Past space", count: 4 }];
  assert.deepEqual(homeMemory(host, lunch), {});
});

test("resumption uses a current id and local heading and never a transcript or deleted space", () => {
  const host = home();
  host.workspace.recent = [{ id: "one", title: "Private voice query", updatedAt: 45 }];
  host.spaces.entries = [{ id: "old", heading: "Gone", count: 2 }];
  const { resume } = homeMemory(host, lunch);
  assert.equal(resume.id, "one");
  assert.equal(resume.heading, undefined);
  assert.doesNotMatch(JSON.stringify(resume), /Private|Gone/);
  host.spaces.entries.push({ id: "one", heading: "Day trip", count: 3 });
  assert.deepEqual(homeMemory(host, lunch).resume, { id: "one", updatedAt: 45, heading: "Day trip", count: 3 });
  host.workspace.recent = [];
  assert.deepEqual(homeMemory(host, lunch), {});
});

test("the local hour changes what leads without asserting an activity or fetching saved links", () => {
  const coffee = { title: "Café", kind: "Place", detail: "Courtyard", url: "https://example.org/cafe" };
  const host = home([coffee, { title: "Novel", kind: "book" }, { title: "Morning jog", kind: "activity" }]);
  assert.deepEqual(homeMemory(host, lunch).saved.items[0], coffee);
  assert.equal(titles(homeMemory(host, new Date(2026, 11, 16, 8)))[0], "Morning jog");
  assert.equal(titles(homeMemory(host, new Date(2026, 11, 16, 22)))[0], "Novel");
  assert.equal(host.saved.sharing, false);
  assert.deepEqual(host.saved.items[0], coffee);
});

test("a listed interest beats a time-based hint with whole-word matching in multiple scripts", () => {
  const host = home([
    { title: "Party", kind: "place" },
    { title: "Colour theory", detail: "Art book", kind: "book" },
    { title: "చిత్రకళ", kind: "idea" },
  ], "art");
  assert.equal(titles(homeMemory(host, lunch))[0], "Colour theory");
  host.settings.prefs.personalContext.likes = "చిత్రకళ";
  assert.equal(titles(homeMemory(host, lunch))[0], "చిత్రకళ");
  host.settings.prefs.personalContext.likes = "books";
  assert.equal(titles(homeMemory(host, lunch))[0], "Colour theory");
  host.saved.items = [];
  assert.deepEqual(homeMemory(host, lunch), { interest: "books" });
  host.settings.prefs.personalContext = undefined;
  assert.deepEqual(homeMemory(host, lunch), {});
});

test("short explicit interests rotate by local date, excluding contact strings, links and long text", () => {
  const host = home([], ["Jazz", "Cycling", "me@example.com", "https://example.org", "x".repeat(53)].join(", "));
  const day = n => homeMemory(host, new Date(2026, 11, n)).interest;
  assert.deepEqual(new Set([day(16), day(17), day(18), day(19)]), new Set(["Jazz", "Cycling"]));
  assert.equal(day(16), homeMemory(host, lunch).interest);
  assert.equal(day(16), dailyTopic(host.settings.prefs.personalContext.likes, lunch));
  assert.notEqual(day(16), day(17));
});

test("meeting prep matches whole, distinctive terms across existing headings and Saved titles", () => {
  const host = home([{ title: "Tokyo photo walk", detail: "Private note", url: "https://example.org/" }]);
  host.workspace.recent = [{ id: "a" }, { id: "b" }];
  host.spaces.entries = [{ id: "b", heading: "Tokyo photo walk" }, { id: "a", heading: "Tokyo Photo Walk notes" }];
  assert.deepEqual(relatedWork("TOKYO / photo walk · weekly review", host),
    { kind: "continue", id: "a", title: "Tokyo Photo Walk notes" });
  host.workspace.recent = [];
  assert.deepEqual(relatedWork("Tokyo photo walk", host), { kind: "saved", title: "Tokyo photo walk" });
  host.saved.owner = "someone else";
  assert.equal(relatedWork("Tokyo photo walk", host), undefined);
  host.saved.owner = undefined;
  assert.equal(relatedWork("Tokyo photo walk", host), undefined);
});

test("private prompts, note bodies and weak or partial matches cannot suggest unrelated work", () => {
  const host = home([{ title: "Project update for Tokyo", detail: "Tokyo design review" },
    { title: "Designs from Tokyo" }, { title: "Friday team meeting" }]);
  host.workspace.recent = [{ id: "a", title: "Tokyo design review" }];
  host.spaces.entries = [{ id: "missing", heading: "Tokyo design review" }];
  for (const subject of ["Tokyo design review", "Tokyo", "Team meeting Friday", "Tokyo project update"]) {
    assert.equal(relatedWork(subject, host), undefined);
  }
});

test("large imports rotate distinct titles each day and keep the original library intact", () => {
  const library = Object.freeze(Array.from({ length: 2000 }, (_, i) =>
    Object.freeze({ title: "Track " + (i % 11), kind: "music", detail: "Played " + i })));
  const host = home(library);
  const today = homeMemory(host, lunch);
  assert.equal(today.saved.total, 2000);
  assert.equal(today.saved.label, "Saved tracks");
  assert.equal(today.saved.items.length, 3);
  assert.equal(new Set(titles(today)).size, 3);
  assert.deepEqual(today, homeMemory(host, new Date(2026, 11, 16, 12, 30)));
  assert.notDeepEqual(titles(today), titles(homeMemory(host, new Date(2026, 11, 17, 12))));
});
