import { strict as assert } from "node:assert";
import test from "node:test";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { createSavedStore } from "./src/saved/store";
      export { previewImport } from "./src/saved/import";
      export { SavedPanel } from "./src/saved";
      export { HostContext } from "./src/screen/context";
    `,
  },
  platform: "node", format: "cjs", packages: "external", jsx: "automatic",
  bundle: true, write: false, outfile: "saved-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { createSavedStore, previewImport, SavedPanel, HostContext } = compiled.exports;

function browser(t) {
  const data = new Map();
  const closers = [];
  t.after(() => closers.forEach(close => close()));
  const globals = {
    window: new EventTarget(),
    localStorage: {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, value),
      removeItem: key => data.delete(key),
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const open = (owner = "me") => {
    const store = createSavedStore(owner);
    assert.equal(store.getServerSnapshot().items.length, 0);
    const close = store.subscribe(() => {});
    closers.push(close);
    return { ...store.actions, read: store.getSnapshot, close };
  };
  return { open, data };
}
const saved = { kind: "place", title: "Café", detail: "Goa", url: "https://example.com/?private=1" };

test("owner-scoped saved entries survive reload and support explicit matching, removing and clearing", t => {
  const { open, data } = browser(t);
  const first = open();
  assert.ok(first.save(saved));
  assert.ok(first.save(saved));
  assert.equal(first.read().items.length, 1);
  assert.deepEqual(first.find("Show saved places in Goa"), []);
  assert.ok(first.setSharing(true));
  first.close();
  assert.deepEqual(open("other").read().items, []);
  const second = open();
  assert.deepEqual(second.read().items, [saved]);
  assert.deepEqual(second.find("Goa"), []);
  assert.deepEqual(second.find("Open my library"), []);
  assert.deepEqual(second.find("Show saved places in Pune"), []);
  assert.deepEqual(second.find("Show saved places in Goa"), [{ title: "Café", kind: "place", detail: "Goa" }]);
  assert.equal(second.find("Find my saved cafe")[0].title, "Café");
  const otherTab = open();
  assert.ok(otherTab.setSharing(false));
  assert.deepEqual(second.find("Show saved places in Goa"), []);
  assert.ok(otherTab.setSharing(true));
  assert.ok(second.remove(saved));
  assert.equal(open().read().sharing, false);
  assert.deepEqual(open().read().items, []);
  assert.ok(second.save(saved));
  assert.ok(second.clear());
  assert.equal(data.size, 0);
});

test("saved food and groceries keep their links on reload and share only the requested category", t => {
  const { open } = browser(t);
  const store = open();
  const food = { kind: "food", title: "Dosa", detail: "With chutney" };
  const grocery = { kind: "grocery", title: "Oats", detail: "Breakfast staples" };
  const entries = [
    { ...food, url: "https://www.swiggy.com/search?query=Dosa" },
    { ...grocery, url: "https://www.swiggy.com/instamart" },
  ];
  assert.ok(store.add(entries));
  assert.deepEqual(store.find("my saved food"), []);
  assert.ok(store.setSharing(true));
  store.close();
  const reloaded = open();
  assert.deepEqual(reloaded.read().items, entries);
  assert.deepEqual(reloaded.find("my saved food"), [food]);
  assert.deepEqual(reloaded.find("my saved groceries"), [grocery]);
  assert.deepEqual(reloaded.find("order groceries"), []);
});

test("limited, relevant matches stay separate from unrelated history and never include URLs", t => {
  const { open } = browser(t);
  const store = open();
  assert.ok(store.add([saved, ...Array.from({ length: 10 }, (_, i) => ({ title: "Film " + i, kind: "film" }))]));
  assert.ok(store.setSharing(true));
  assert.equal(store.find("What have I watched on Netflix?", 20).length, 5);
  assert.equal(store.find("Show my saved movies").length, 4);
  assert.equal(store.find("Show my saved places").length, 1);
  assert.equal(store.find("Which places did I save?").length, 1);
  assert.deepEqual(store.find("Don’t use my saved places"), []);
  assert.equal(store.find("Show my saved places")[0].url, undefined);
  assert.deepEqual(store.find("Suggest films"), []);
  assert.deepEqual(store.find("What are the latest Netflix films?"), []);
});

test("invalid storage, invalid links and failed writes cannot silently enable sharing or erase older data", t => {
  const { open, data } = browser(t);
  const store = open();
  for (const url of ["javascript:alert(1)", "http://example.com", "https://user:pass@host/"]) {
    assert.equal(store.save({ ...saved, url }), false);
  }
  assert.equal(store.save({ title: "x".repeat(161) }), false);
  assert.ok(store.save(saved));
  const [key] = data.keys();
  localStorage.setItem = () => { throw new Error("Quota exceeded"); };
  assert.equal(store.setSharing(true), false);
  assert.equal(store.read().sharing, false);
  assert.match(store.read().error, /save changes/);
  data.set(key, "broken");
  const corrupted = open();
  assert.deepEqual(corrupted.read().items, []);
  assert.match(corrupted.read().error, /read/);
  assert.equal(corrupted.save(saved), false);
  assert.equal(data.get(key), "broken");
  assert.ok(corrupted.clear());
  assert.ok(!data.has(key));
});

const csv = (body, existing = []) => previewImport(new File([body], "test.csv"), existing);
const json = data => previewImport(new File([JSON.stringify(data)], "test.json"), []);

test("CSV preview supports quoted, multiline, UTF-8 and custom entries while avoiding duplicates and unselected data", async () => {
  const preview = await csv('\uFEFFTitle,Note,URL,Tags,Comment\r\n"Near, ""Park""","First\nSecond",https://www.google.com/maps/,Goa,\r\n' +
    'More,,javascript:bad,,\r\n"Near, ""Park""","First\nSecond",https://www.google.com/maps/,Goa,');
  assert.equal(preview.skipped, 2);
  assert.deepEqual(preview.items[0], { kind: "place", title: 'Near, "Park"', detail: "First Second · Goa", url: "https://www.google.com/maps/" });
  const manual = await csv("Title,Detail,Kind,URL,Private\nDance,Today,idea,https://example.com,other");
  assert.equal(manual.items[0].detail, "Today");
  assert.ok(!JSON.stringify(manual).includes("other"));
  await assert.rejects(csv("Title,Detail,Kind,URL\nDance,Today,idea,https://example.com", manual.items), /No new/);
});

test("library imports select only supported viewing, book, activity, and trip fields", async () => {
  for (const [body, kind, detail] of [
    ["Title,Date\nFilm,15/12/2026", "film", "15/12/2026"],
    ["Title,Start Time,Profile Name\nFilm,2026-12-15 10:00,secret", "film", "2026-12-15 10:00"],
    ["Title,Author,Exclusive Shelf,My Review\nBook,Name,read,secret", "book", "Name · read"],
    ["Activity Date,Activity Name,Activity Type,Filename\n12-15,Evening run,Run,secret", "activity", "Run · 12-15"],
    ["City,Begin Trip Time,Pickup Address\nGoa,2026-12-01,secret", "trip", "2026-12-01"],
  ]) {
    const result = await csv(body);
    assert.equal(result.items[0].kind, kind);
    assert.equal(result.items[0].detail, detail);
    assert.ok(!JSON.stringify(result).includes("secret"));
  }
});

test("JSON imports accept Maps, Instagram and Spotify without raw coordinates, profile details or playback history metadata", async () => {
  for (const [source, kind] of [
    [{ type: "FeatureCollection", features: [{ properties: { location: { name: "Beach", address: "secret" } }, geometry: { coordinates: ["secret"] } }] }, "place"],
    [{ title: "Photo.jpg", photoTakenTime: { formatted: "Dec 15, 2026" }, geoData: { latitude: "secret" } }, "photo"],
    [{ saved_saved_media: [{ title: "Baker", string_map_data: { "Saved on": { href: "https://www.instagram.com/p/123/" }, author: "secret" } }] }, "post"],
    [[{ artistName: "Art", trackName: "Music", username: "secret" }], "music"],
    [[{ master_metadata_album_artist_name: "Art", master_metadata_track_name: "Music", ip_addr: "secret" }], "music"],
  ]) {
    const result = await json(source);
    assert.equal(result.items[0].kind, kind);
    assert.ok(!JSON.stringify(result).includes("secret"));
  }
});

test("imports reject invalid files and communicate bounded previews", async () => {
  await assert.rejects(csv("Title,URL\n\"Book,https://example.com"), /quotes/);
  await assert.rejects(csv("A,B\n1,2"), /Title/);
  await assert.rejects(json({ some: "other export" }), /Choose saved places/);
  await assert.rejects(previewImport({ name: "x.csv", size: 6 * 1024 * 1024 }, []), /5 MB/);
  await assert.rejects(previewImport(new File(["data"], "archive.zip"), []), /Unzip/);
  const result = await csv("Title\n" + Array.from({ length: 2002 }, (_, i) => "Item " + i).join("\n"));
  assert.equal(result.items.length, 2000);
  assert.equal(result.skipped, 2);
});

test("saved panel escapes imported labels, exposes the destination and keeps sharing opt-in", () => {
  const html = renderToStaticMarkup(createElement(HostContext.Provider, {
    value: { saved: { items: [{ ...saved, title: "<script>Goa</script>" }], sharing: false } },
  }, createElement(SavedPanel)));
  assert.match(html, /&lt;script&gt;Goa&lt;\/script&gt;/);
  assert.match(html, /aria-checked="false"/);
  assert.match(html, /example.com/);
  assert.match(html, /rel="noreferrer noopener"/);
  assert.match(html, /Clear library/);
});
