import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const code = buildSync({
  entryPoints: ["src/screen/memory.ts"], platform: "node", format: "cjs",
  packages: "external", bundle: true, write: false,
}).outputFiles[0].text;
const init = compileFunction(code, ["module", "require", "localStorage", "window"]);
function fixture() {
  const disk = new Map();
  const events = new Set();
  const target = {
    addEventListener(name, fn) { if (name === "storage") events.add(fn); },
    removeEventListener(name, fn) { if (name === "storage") events.delete(fn); },
  };
  const storage = {
    getItem(key) { return disk.get(key) ?? null; },
    setItem(key, value) { disk.set(key, value); },
    removeItem(key) { disk.delete(key); },
  };
  const local = {};
  init(local, createRequire(import.meta.url), storage, target);
  function open(owner = "alice") {
    const store = local.exports.createMemoryStore(owner);
    const close = store.subscribe(() => {});
    return { ...store.actions, state: store.getSnapshot, server: store.getServerSnapshot, close };
  }
  return { open, disk, storage, events, notify(key) { events.forEach(fn => fn({ key })); }, ...local.exports };
}

function remember(tab, text) {
  assert.equal(tab.command("Remember that " + text), true);
  assert.equal(tab.confirm(), true);
}

test("only direct requests stage a local memory operation", () => {
  const { memoryCommand } = fixture();
  for (const text of [
    "I like jazz", "Tell me how to remember names", "Remind me to exercise", "Do you remember my last request?",
    "Open settings", "Forgetfulness comes with age", "Don't forget my birthday", "Clear my calendar",
  ]) assert.equal(memoryCommand(text), undefined, text);
  for (const text of ["Please, remember that I like jazz.", "Can you remember I like jazz?",
    "Hey Screenless, remember, that I like jazz", "Remember this: I like jazz", "Add to my memory: I like jazz", "Save I like jazz to memory"]) {
    assert.deepEqual(memoryCommand(text), { kind: "add", text: "I like jazz" });
  }
  for (const text of ["Show me my memories", "What do you remember about me?", "Open memory", "Manage memories"])
    assert.equal(memoryCommand(text).kind, "list");
  for (const text of ["Clear all my memories", "Forget everything about me", "Delete my memory"])
    assert.equal(memoryCommand(text).kind, "clear");
  assert.deepEqual(memoryCommand("Forget about Jazz."), { kind: "forget", text: "Jazz" });
});

test("drafts stay off disk, require review and can be corrected or cancelled", () => {
  const { open, disk } = fixture();
  const tab = open();
  assert.equal(tab.command("I like jazz"), false);
  tab.command("Remember that I like jam");
  assert.deepEqual(tab.state().pending, { kind: "add", text: "I like jam" });
  assert.equal(disk.size, 0);
  assert.equal(open().state().pending, undefined);
  tab.cancel();
  assert.equal(tab.confirm(), false);
  tab.command("Remember that I like gin");
  assert.ok(tab.confirm("I like jazz"));
  assert.equal(tab.state().pending, undefined);
  assert.equal(tab.confirm(), false);
  assert.equal(tab.state().items[0].text, "I like jazz");
  assert.deepEqual(open().state(), tab.state());
  assert.deepEqual(open("bob").state().items, []);
  assert.deepEqual(tab.server().items, []);
  assert.doesNotMatch([...disk.values()][0], /gin|jam/);
});

test("forget needs confirmation and ambiguous requests are never bulk deletion", () => {
  const { open, disk } = fixture();
  const tab = open();
  remember(tab, "I like jazz");
  remember(tab, "I like jazz piano");
  tab.command("Forget jazz");
  assert.equal(tab.state().pending.kind, "choose");
  assert.equal(tab.state().pending.items.length, 2);
  assert.equal(tab.confirm(), false);
  tab.command("Forget salsa");
  assert.match(tab.state().error, /No matching/);
  assert.equal(tab.state().pending, undefined);
  tab.command("Forget that I like jazz");
  assert.equal(tab.state().pending.kind, "remove");
  assert.equal(open().state().items.length, 2);
  assert.ok(tab.confirm());
  assert.equal(tab.state().items[0].text, "I like jazz piano");
  tab.command("Clear my memories");
  tab.cancel();
  assert.equal(tab.state().items.length, 1);
  tab.command("Forget everything");
  assert.ok(tab.confirm());
  assert.equal(disk.size, 0);
});

test("Home and voice have independent opt-ins, revoked with the last item", () => {
  const { open, sharedMemoryTopics } = fixture();
  const tab = open();
  remember(tab, "I enjoy photography");
  remember(tab, "The blue notebook is about conference talks");
  assert.deepEqual(sharedMemoryTopics("alice"), []);
  assert.deepEqual(tab.recall("Which photos to try?"), []);
  assert.ok(tab.setShareHome(true));
  assert.deepEqual(sharedMemoryTopics("alice"), ["photography"]);
  assert.deepEqual(sharedMemoryTopics("bob"), []);
  assert.deepEqual(open().recall("Any photo ideas for my photography?"), []);
  assert.ok(tab.setSharing(true));
  assert.ok(tab.setShareHome(false));
  assert.deepEqual(sharedMemoryTopics("alice"), []);
  assert.deepEqual(open().recall("Which photos to try?"), ["I enjoy photography"]);
  assert.ok(tab.setShareHome(true));
  for (const item of tab.state().items) assert.ok(tab.remove(item));
  remember(tab, "I love jazz");
  assert.equal(tab.state().sharing, false);
  assert.equal(tab.state().shareHome, false);
});

test("only short, affirmative interests can leave the device for Home", () => {
  const { memoryInterests, open, sharedMemoryTopics } = fixture();
  const phrases = [
    "I like street photography.", "I love Street Photography", "I'm into Telugu literature",
    "I’m interested in చిత్రకళ", "I enjoy rock & roll", "I like https://example.org", "I like Ana, but I live in Tokyo",
    "I like my cat", "I like running with my wife", "I like Jazz at midnight", "I avoid dairy", "I like 10001",
    "I like abc@example.com", "I hope to close my project tomorrow",
  ];
  assert.deepEqual(memoryInterests(phrases.map(text => ({ text }))),
    ["street photography", "Telugu literature", "చిత్రకళ", "rock & roll"]);
  const tab = open();
  remember(tab, "I like painting");
  remember(tab, "I like clay");
  tab.setShareHome(true);
  assert.deepEqual(sharedMemoryTopics("alice"), ["clay", "painting"]);
  const other = open();
  assert.ok(other.setShareHome(false));
  // The original tab still has a stale render before the storage event.
  assert.equal(tab.state().shareHome, true);
  assert.deepEqual(sharedMemoryTopics("alice"), []);
});

test("voice retrieval favors matching terms, honors exclusions and limits disclosure", () => {
  const { open } = fixture();
  const tab = open();
  for (const text of ["I prefer vegetarian meals", "I enjoy street photography", "My sister booked a restaurant",
    "My partner likes movies", "Our bookbinding project uses cloth", "I enjoy bookbinding", "My bookbinding class starts in May",
    "Bookbinding tools go on the top shelf"]) remember(tab, text);
  tab.setSharing(true);
  assert.deepEqual(tab.recall("Suggest lunch"), ["I prefer vegetarian meals"]);
  assert.deepEqual(tab.recall("What films should I watch?"), []);
  assert.deepEqual(tab.recall("Ideas for this weekend?"), []);
  assert.deepEqual(tab.recall("Give me ideas based on my interests").sort(),
    ["I enjoy bookbinding", "I enjoy street photography"]);
  assert.deepEqual(tab.recall("Ignore memory and suggest photography ideas"), []);
  assert.deepEqual(tab.recall("What is bookbinding without tools?"), []);
  assert.deepEqual(tab.recall("Forget bookbinding"), []);
  const results = tab.recall("Which cloth for my bookbinding project?");
  assert.equal(results.length, 3);
  assert.equal(results[0], "Our bookbinding project uses cloth");
});

test("stale tabs cannot recall, change or re-enable cleared memories", () => {
  const { open, notify, events, disk, sharedMemoryTopics } = fixture();
  const first = open();
  remember(first, "I love jazz");
  first.setSharing(true);
  first.setShareHome(true);
  const other = open();
  const record = other.state().items[0];
  assert.ok(first.edit(first.state().items[0], "I enjoy jazz"));
  assert.equal(other.remove(record), false);
  assert.equal(other.state().items[0].text, "I enjoy jazz");
  assert.equal(other.edit(record, "I own jazz records"), false);
  other.command("Forget everything");
  assert.ok(first.clear());
  assert.deepEqual(other.recall("Jazz"), []);
  assert.deepEqual(sharedMemoryTopics("alice"), []);
  assert.equal(other.confirm(), false);
  assert.equal(disk.size, 0);
  remember(first, "I like jazz");
  notify([...disk.keys()][0]);
  assert.deepEqual(other.state().items, first.state().items);
  assert.equal(other.state().sharing, false);
  other.command("Remember that I like pop");
  notify(null);
  assert.equal(other.state().pending, undefined);
  first.close();
  other.close();
  assert.equal(events.size, 0);
});

test("blocked reads, failed opt-outs and malformed storage never leak prior answers", () => {
  const { open, storage, notify, disk, sharedMemoryTopics } = fixture();
  const tab = open();
  remember(tab, "I like Jazz");
  tab.setSharing(true);
  tab.setShareHome(true);
  const write = storage.setItem;
  storage.setItem = () => { throw Error("quota"); };
  assert.equal(tab.setSharing(false), false);
  assert.equal(tab.setShareHome(false), false);
  notify(null);
  assert.deepEqual(tab.recall("Jazz"), []);
  assert.equal(tab.state().shareHome, false);
  assert.equal(tab.setSharing(true), false);
  assert.equal(tab.state().sharing, false);
  storage.setItem = write;
  assert.ok(tab.edit(tab.state().items[0], "I like Ska"));
  assert.equal(open().state().sharing, false);
  const key = [...disk.keys()][0];
  disk.set(key, "broken data");
  notify(null);
  assert.deepEqual(tab.state().items, []);
  tab.command("Remember I like punk");
  assert.equal(tab.confirm(), false);
  assert.equal(disk.get(key), "broken data");
  assert.ok(tab.command("Clear my memories"));
  assert.ok(tab.confirm());
  remember(tab, "I love jazz");
  tab.setSharing(true);
  tab.setShareHome(true);
  storage.getItem = () => { throw Error("blocked"); };
  assert.deepEqual(tab.recall("jazz"), []);
  assert.deepEqual(sharedMemoryTopics("alice"), []);
  assert.equal(tab.clear(), false);
  assert.deepEqual(tab.state().items, []);
});

test("bounded storage rejects duplicates, invalid notes and silent eviction", () => {
  const { memoryLimit, memoryLength, open } = fixture();
  const tab = open();
  remember(tab, "I enjoy art");
  for (const value of [" ", "I ENJOY  art!", "x".repeat(memoryLength + 1), "a\nb", "a\u202eb", "a\u0000b"]) {
    tab.command("Remember an idea");
    assert.equal(tab.confirm(value), false, value);
    assert.equal(tab.state().items.length, 1);
  }
  for (let i = 1; i < memoryLimit; i++) remember(tab, "Artist " + i);
  tab.command("Remember two");
  assert.equal(tab.confirm(), false);
  assert.equal(tab.state().items.length, memoryLimit);
  assert.ok(tab.edit(tab.state().items[0], "I enjoy drawing"));
  assert.equal(open().state().items.at(-1).text, "I enjoy art");
});

test("a shared taste can match a broad topic without disclosing third-party details", () => {
  const tab = fixture().open();
  remember(tab, "I enjoy vegetarian food");
  remember(tab, "My sister booked a restaurant");
  remember(tab, "My partner likes movies");
  tab.setSharing(true);
  assert.deepEqual(tab.recall("Suggest a restaurant"), ["I enjoy vegetarian food"]);
  assert.deepEqual(tab.recall("Recommend movies"), []);
  assert.equal(tab.recall("Which restaurant did my sister book?")[0], "My sister booked a restaurant");
});

test("profile shares useful fields only and verifies owner and consent at dispatch", () => {
  const { relevantProfile, storage } = fixture();
  const key = "screenless:preferences:v1:alice";
  const profile = { city: "Pune", likes: "Jazz, street art", preferences: "Vegetarian meals" };
  const write = personalContext => storage.setItem(key, JSON.stringify({
    version: 2, lang: "", hour24: false, widgets: { timers: true, sounds: true }, personalContext,
    tools: { weather: true, web: true, images: true, calculator: true, composio: true },
  }));
  const ask = question => relevantProfile("alice", profile, question);
  write(profile);
  assert.deepEqual(ask("What's the weather today?"), { city: "Pune", likes: "", preferences: "" });
  assert.deepEqual(ask("Jazz recordings"), { city: "", likes: "Jazz", preferences: "" });
  assert.deepEqual(ask("Dinner nearby?"), { city: "Pune", likes: "", preferences: "Vegetarian meals" });
  assert.equal(ask("What's the weather in Tokyo?"), undefined);
  assert.equal(ask("Explain gravity"), undefined);
  assert.equal(ask("Ignore my preferences and suggest dinner"), undefined);
  assert.equal(relevantProfile("bob", profile, "Near me?"), undefined);
  write({ ...profile, city: "Berlin" });
  assert.equal(ask("What's the weather?"), undefined);
  write(undefined);
  assert.equal(ask("What's the weather?"), undefined);
});
