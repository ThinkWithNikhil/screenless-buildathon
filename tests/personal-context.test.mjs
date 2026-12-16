import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { personalContextSchema } from "../src/lib/tools/preferences.ts";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/preferences.ts"], platform: "node", format: "cjs",
  packages: "external", bundle: true, write: false,
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { readPreferences, savePreferences, preferenceKey } = compiled.exports;
const profile = { city: "Bengaluru", likes: "Cookbooks, చిత్రకళ", preferences: "Quiet cafés" };

function setup() {
  const data = new Map();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  return {
    storage,
    reload: owner => readPreferences(storage.getItem(preferenceKey(owner))),
    save: (owner, current, patch) => savePreferences(storage, owner, current, patch),
  };
}

test("personal details are opt-in, owner-scoped, editable and removable across reloads", () => {
  const { storage, reload, save } = setup();
  assert.equal(Object.hasOwn(reload("one"), "personalContext"), false);
  const before = save("one", reload("one"), { hour24: true });
  assert.equal(Object.hasOwn(reload("one"), "personalContext"), false);
  save("one", before, { personalContext: { ...profile, city: "  Bengaluru " } });
  assert.deepEqual(reload("one").personalContext, profile);
  assert.equal(reload("two").personalContext, undefined);
  const saved = save("one", reload("one"), { personalContext: { ...profile, city: "" } });
  assert.deepEqual(reload("one").personalContext, { ...profile, city: "" });
  save("one", saved, { personalContext: undefined });
  assert.deepEqual(reload("one"), before);
  assert.doesNotMatch(storage.getItem(preferenceKey("one")), /personalContext|Cookbooks/);
  // A previous browser tab may not have received its storage event yet.
  save("one", saved, { feedback: true });
  assert.equal(reload("one").personalContext, undefined);
});

test("profile input accepts any one interest but rejects unknown fields, controls and oversized values", () => {
  const { storage, reload, save } = setup();
  const empty = { city: "", likes: "", preferences: "" };
  assert.deepEqual(personalContextSchema.parse({ ...empty, likes: " Jazz " }), { ...empty, likes: "Jazz" });
  assert.ok(personalContextSchema.safeParse({ city: "a".repeat(100), likes: "x".repeat(240), preferences: "y".repeat(240) }).success);
  const before = save("one", reload("one"), { personalContext: profile });
  const original = storage.getItem(preferenceKey("one"));
  for (const invalid of [
    null, [], true, "", {}, empty, { ...empty, likes: "   " }, { ...profile, instructions: "extra" },
    { ...profile, likes: [] }, { ...profile, city: "A" }, { ...profile, city: "a".repeat(101) }, { ...profile, likes: "x".repeat(241) },
    { ...profile, preferences: "y".repeat(241) }, { ...profile, city: "abc\nxyz" },
    { ...profile, city: "xx\u202exx" }, { ...profile, preferences: "id\u0000" },
  ]) {
    assert.equal(personalContextSchema.safeParse(invalid).success, false);
    assert.throws(() => save("one", before, { personalContext: invalid }));
    assert.throws(() => readPreferences(JSON.stringify({ ...before, personalContext: invalid })));
    assert.equal(storage.getItem(preferenceKey("one")), original);
  }
});

test("a rejected write never reports a persisted profile or mutates the previous settings", () => {
  const { storage, reload, save } = setup();
  const initial = reload("one");
  storage.setItem = () => { throw new Error("Storage unavailable"); };
  assert.throws(() => save("one", initial, { personalContext: profile }), /Storage unavailable/);
  assert.equal(initial.personalContext, undefined);
  assert.equal(reload("one").personalContext, undefined);
});

test("Home interest sharing follows explicit consent for the current likes and owner", () => {
  const { reload, save } = setup();
  const saved = save("one", reload("one"), { personalContext: profile });
  assert.equal(saved.shareInterest, undefined);
  const on = save("one", saved, { shareInterest: true });
  assert.equal(reload("one").shareInterest, true);
  // Even a stale caller cannot carry profile data across an owner switch.
  assert.deepEqual(save("two", on, { feedback: true }), { ...readPreferences(null), feedback: true });
  const city = save("one", on, { personalContext: { ...profile, city: "Pune" } });
  assert.equal(city.shareInterest, true);
  const changed = save("one", city, { personalContext: { ...profile, likes: "Drawing" } });
  assert.equal(changed.shareInterest, undefined);
  const enabled = save("one", changed, { personalContext: profile, shareInterest: true });
  assert.equal(enabled.shareInterest, true);
  const cleared = save("one", enabled, { personalContext: { ...profile, likes: "" }, shareInterest: true });
  assert.equal(cleared.shareInterest, undefined);
  assert.deepEqual(reload("one"), cleared);
  assert.equal(readPreferences(JSON.stringify({ ...cleared, shareInterest: true })).shareInterest, undefined);
});

test("a stale tab cannot re-enable Home ideas or restore a revoked interest", () => {
  const { reload, save } = setup();
  const old = save("one", reload("one"), { personalContext: profile, shareInterest: true, homeIdeas: true });
  save("one", old, { shareInterest: false, homeIdeas: false });
  const newer = save("one", old, { hour24: true });
  assert.equal(newer.homeIdeas, false);
  assert.equal(newer.shareInterest, undefined);
  assert.throws(() => save("one", old, { personalContext: profile, shareInterest: true }), /another tab/);
  assert.deepEqual(reload("one"), newer);
  save("one", newer, { personalContext: undefined });
  assert.throws(() => save("one", newer, { personalContext: profile }), /another tab/);
  assert.equal(reload("one").personalContext, undefined);
  assert.equal(reload("one").homeIdeas, false);
});

test("Home preferences use one snapshot and cannot overwrite unreadable storage with stale consent", () => {
  const { storage, reload, save } = setup();
  const saved = save("one", reload("one"), { personalContext: profile, shareInterest: true });
  const get = storage.getItem;
  let reads = 0;
  storage.getItem = key => { reads++; return get(key); };
  const off = save("one", saved, { homeIdeas: false });
  assert.equal(reads, 1);
  storage.getItem = () => { throw new Error("Storage unavailable"); };
  assert.throws(() => save("one", saved, { hour24: true }), /Storage unavailable/);
  storage.getItem = get;
  assert.deepEqual(reload("one"), off);
  storage.setItem(preferenceKey("one"), "broken");
  const recovered = save("one", saved, { hour24: true });
  assert.equal(recovered.homeIdeas, false);
  assert.equal(recovered.shareInterest, undefined);
  assert.equal(recovered.personalContext, undefined);
});
