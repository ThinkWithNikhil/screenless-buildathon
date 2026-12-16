import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { createParser } from "@openuidev/lang-core";
import { buildSync } from "esbuild";
import spec from "../src/generated/spec.json" with { type: "json" };

const { outputFiles } = buildSync({
  entryPoints: ["src/workspace/card-state.ts"], bundle: true, write: false,
  platform: "node", format: "cjs", packages: "external",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { compatibleEdits } = compiled.exports;
const parser = createParser(spec.schema, spec.root);
function parse(card, title) {
  const result = parser.parse(`root = Col([Title("${title}"), ${card}])`);
  assert.deepEqual(result.meta.errors, []);
  return result;
}
const revise = (state, before, after = before) =>
  compatibleEdits(state, parse(before, "Old heading"), parse(after, "New heading"));

const comparison = 'Compare({name:"Metro"}, {name:"Cab"}, [' +
  '{label:"Time",left:20,right:15,unit:"min"}, {label:"Stops",left:0,right:0}])';
const baseline = { "Baseline · Metro vs Cab": { value: "Cab", componentType: undefined } };
const filter = { "Differences only · Metro vs Cab": { value: true } };

test("a named comparison baseline and mixed-row filter survive a heading edit and a corrected duration", () => {
  const edits = { ...baseline, ...filter };
  assert.deepEqual(revise(edits, comparison), edits);
  assert.deepEqual(revise(edits, comparison, comparison.replace("20", "18")), edits);
  const restored = JSON.parse(JSON.stringify(edits));
  assert.deepEqual(revise(restored, comparison), restored);
  assert.equal(revise(edits, comparison, comparison.replace("Metro", "Tram")), undefined);
  assert.equal(revise(edits, comparison, comparison + ", " + comparison), undefined);
});

test("discard invalid values and only carry filters or baselines that still make sense", () => {
  const edits = { ...baseline, ...filter };
  assert.deepEqual(revise(edits, comparison, comparison.replace("right:0", "right:1")), baseline);
  assert.deepEqual(revise(edits, comparison, comparison.replace("left:20", 'left:"20 min"')), filter);
  assert.equal(revise(edits, comparison, comparison.replace("right:15", "right:20")), undefined);
  assert.equal(revise({ "Baseline · Metro vs Cab": { value: "Bus" },
    "Differences only · Metro vs Cab": { value: "yes" } }, comparison), undefined);
});

test("photo selection survives caption changes, never a replaced source, changed image or reordered list", () => {
  const photos = [
    { imageUrl: "https://images.example.org/one.jpg", pageUrl: "https://example.org/one", alt: "Sunrise" },
    { imageUrl: "https://images.example.org/two.jpg", pageUrl: "https://example.org/two", alt: "Dusk", caption: "Evening" },
  ];
  const card = "PhotoStory(" + JSON.stringify(photos) + ")";
  const pick = { "Selected photo · Sunrise": { value: "2 · Dusk" } };
  assert.deepEqual(revise(pick, card, card.replace("Evening", "Sunset")), pick);
  for (const changed of [card.replace("two.jpg", "other.jpg"), card.replace("org/one\"", "org/three\""),
    card.replace("Dusk", "Noon"), "PhotoStory(" + JSON.stringify(photos.toReversed()) + ")"]) {
    assert.equal(revise(pick, card, changed), undefined);
  }
  assert.equal(revise({ "Selected photo · Sunrise": { value: "1 · Dusk" } }, card), undefined);
});

test("a travel choice survives a heading edit, never a different route, fare or alternative", () => {
  const card = 'TravelOptions("train","Delhi","Agra",[{label:"Morning",fare:"₹80"},{label:"Noon",detail:"Express",fare:"₹120"}])';
  const pick = { "Selected train from Delhi to Agra": { value: "2 · Noon · Express · ₹120" } };
  assert.deepEqual(revise(pick, card), pick);
  for (const changed of [card.replace("Delhi", "Mumbai"), card.replace("120", "200"), card.replace("Morning", "Night")])
    assert.equal(revise(pick, card, changed), undefined);
  assert.equal(revise({ "Selected train from Delhi to Agra": "2 · Noon" }, card), undefined);
});
