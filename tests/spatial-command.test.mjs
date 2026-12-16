import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/spatial-command.ts"], bundle: true, write: false,
  platform: "node", format: "cjs", packages: "external", outfile: "speech-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { spatialCommand, spatialSnapshot } = compiled.exports;

const card = (index, heading, body = 'Text("Notes")') => ({
  id: "trip:" + index, threadId: "trip", index, question: "Private question",
  program: 'root = Col([Title(' + JSON.stringify(heading) + '), ' + body + '])',
});
const board = [
  card(4, "Kyoto weather"), card(1, "Island trails", 'Sequence([{label:"9 am",title:"Walk"},{label:"Noon",title:"Lunch"}])'),
  card(6, "Café prices", 'Trend("km", [{label:"Mon",value:3.8},{label:"Tue",value:5.2}])'),
  card(3, "Tokyo weather"),
];
const ids = board.map(c => c.id);
const slot = (index, left, top, width = 100, height = 80) =>
  ({ id: ids[index], left, top, right: left + width, bottom: top + height });
const pair = { slots: [slot(1, 0, 0), slot(2, 108, 0)], front: ids[1], before: ids[0], after: ids[3] };
const grid = { slots: [slot(0, 108, 0), slot(1, 0, 0), slot(2, 0, 90), slot(3, 108, 90)] };
const run = (text, view = pair, active, zoomed) => spatialCommand(text, board, active, view, zoomed);

test("voice resolves board indices independently of cloud turn numbers, titles and visual types", () => {
  for (const [utterance, slot] of [
    ["Please, focus on the second card!", 1], ["Open the 2nd one.", 1], ["Zoom in on card three", 2],
    ["Zoom into the Café prices card", 2], ["Focus the chart", 2], ["Expand the timeline", 1],
    ["Focus on Kyoto weather", 0], ["Open the Tokyo card", 3], ["focus this card", 1],
    ["Show me card #2", 1], ["Open card number 4", 3], ["Zoom in on the last card", 3],
    ["Next card", 2], ["Previous card", 0], ["Zoom in", 1], ["Open the chart", 2],
  ]) assert.deepEqual(run(utterance), { kind: "focus", id: ids[slot] }, utterance);
  assert.deepEqual(run("Expand that one", pair, ids[2]), { kind: "focus", id: ids[2] });
  assert.deepEqual(run("Close this card", pair, ids[2]), { kind: "dismiss", id: ids[2] });
  assert.deepEqual(run("dismiss the first card"), { kind: "dismiss", id: ids[0] });
  assert.deepEqual(run("Go back", pair, ids[2], ids[2]), { kind: "board" });
  assert.deepEqual(run("Zoom out"), { kind: "board" });
  assert.deepEqual(run("Undo the move"), { kind: "undo" });
  assert.deepEqual(run("Dismiss this one", pair, ids[0], ids[3]), { kind: "dismiss", id: ids[3] });
  assert.equal(run("Next card", pair, ids[3]).kind, "clarify");
  assert.equal(run("Dismiss this card", pair, "stale:0").kind, "clarify");
  assert.equal(run("Focus card 10").kind, "clarify");
  assert.equal(run("Focus card seven").kind, "clarify");
});

test("spoken locations follow actual edges, corners and folded previews, never a guessed turn", () => {
  assert.deepEqual(run("focus the left one"), { kind: "focus", id: ids[1] });
  assert.deepEqual(run("open the card on the right"), { kind: "focus", id: ids[2] });
  assert.deepEqual(run("zoom in on the top left card", grid), { kind: "focus", id: ids[1] });
  assert.deepEqual(run("dismiss the bottom-right card", grid), { kind: "dismiss", id: ids[3] });
  assert.equal(run("close the right card", grid).kind, "clarify");
  assert.equal(run("open the top card", pair).kind, "clarify");
  const focused = { slots: [slot(2, 0, 0)], before: ids[1], after: ids[3] };
  assert.deepEqual(run("focus the left card", focused), { kind: "focus", id: ids[1] });
  assert.equal(run("dismiss the left card", { ...focused, before: "old:4" }).kind, "clarify");
  const stacked = { slots: [slot(2, 0, 0, 240, 190), slot(1, 258, 0), slot(0, 258, 110)] };
  assert.deepEqual(run("expand the bottom left card", stacked), { kind: "focus", id: ids[2] });
  assert.equal(run("hide the right one", stacked).kind, "clarify");
  assert.equal(run("hide the middle one", stacked).kind, "clarify");
  const row = { slots: [slot(1, 110, 0, 100, 200), slot(2, 0, 40), slot(3, 220, 35)] };
  assert.equal(run("dismiss the top one", row).kind, "clarify");
  assert.deepEqual(run("open the middle card", row), { kind: "focus", id: ids[1] });
  assert.deepEqual(spatialSnapshot(null), { slots: [] });
});

test("the release snapshot captures a settled layout before a preview displaces it", () => {
  const articles = [
    { dataset: { card: ids[1], plane: "front" }, offsetWidth: 100, offsetHeight: 80, offsetLeft: 0, offsetTop: 0 },
    { dataset: { card: ids[2] }, offsetWidth: 100, offsetHeight: 80, offsetLeft: 108, offsetTop: 0 },
    { dataset: { card: ids[3] }, offsetWidth: 0, offsetHeight: 0 },
  ];
  const frame = { querySelector: selector => ({ dataset: { origin: selector.includes("before") ? ids[0] : ids[3] } }) };
  const stage = { querySelector: () => ({
    closest: selector => selector === ".sl-fit" ? frame : null,
    querySelectorAll: () => articles,
  }) };
  const snapshot = spatialSnapshot(stage);
  articles[0].offsetLeft = 320;
  assert.deepEqual(snapshot, pair);
  assert.deepEqual(run("Open the left-hand one", snapshot), { kind: "focus", id: ids[1] });
  assert.deepEqual(spatialSnapshot({ querySelector: () => ({ closest: () => true }) }), { slots: [] });
});

test("only the explicit addressed card anchors conversational edits", () => {
  for (const [utterance, slot] of [
    ["Tell me more about the one on the left", 1], ["What's the source for the chart?", 2],
    ["Edit the second card", 1], ["Make card three a table", 2], ["Make the Tokyo weather card shorter", 3],
    ["Add one more stop to the timeline", 1], ["Can you explain this one?", 1],
  ]) assert.deepEqual(run(utterance), { kind: "target", id: ids[slot] }, utterance);
  assert.equal(run("Improve the weather card").kind, "clarify");
  assert.equal(run("Show the fifth card").kind, "clarify");
  assert.equal(run("Tell me more about card 2 and card 3"), undefined);
  assert.equal(run("Compare the first and second cards"), undefined);
  assert.equal(run("show the private question card"), undefined);
});

test("moves and swaps are exact permutations that keep the addressed card selected", () => {
  for (const [utterance, order, slot] of [
    ["Swap the two cards", [0,2,1,3], 1],
    ["Swap the left and right cards", [0,2,1,3], 1],
    ["Swap the first card with the third card", [2,1,0,3], 0],
    ["Move the first card to the right", [1,2,3,0], 0],
    ["Move the chart to the left", [0,2,1,3], 2],
    ["Put the left card to the right", [0,2,1,3], 1],
    ["Move this one left", [1,0,2,3], 1],
    ["Put the chart before the timeline", [0,2,1,3], 2],
    ["Move the last card to position two", [0,3,1,2], 3],
    ["Place the Kyoto card after the Tokyo card", [1,2,3,0], 0],
  ]) assert.deepEqual(run(utterance), { kind: "arrange", id: ids[slot], ids: order.map(i => ids[i]) }, utterance);
  assert.equal(run("Move the first card left").kind, "clarify");
  assert.equal(run("Swap the cards", grid).kind, "clarify");
  assert.equal(run("Swap the weather card and the chart").kind, "clarify");
  assert.equal(run("Move the second card to position 8").kind, "clarify");
});

test("tool requests, compound commands and unknown references never produce a visual edit", () => {
  for (const utterance of [
    "Move my meeting to the right time", "Dismiss my credit card", "Open the calendar", "Edit my business card",
    "Move my appointment to 3", "Open the first card and send a message", "Delete this card",
    "Open my cards", "What is the weather?", "Show my last order", "Hide the forecast and open my calendar",
    "Swap the first card and the second and email it", "Show me a photo of a playing card",
    "Move the Kyoto weather to 2", "Swap Kyoto weather with Tokyo weather", "Show me one",
    "Move the first appointment to 3", "Move the chart to the right and send it to my team",
  ]) assert.ok(!["dismiss", "focus", "arrange", "undo"].includes(run(utterance)?.kind), utterance);
  assert.equal(spatialCommand("Open the first card", [], undefined), undefined);
});

test("folded travel options and recipes can be addressed by their own type", () => {
  const cards = [
    card(0, "Breakfast", 'Recipe("5 min", "1 cup", ["Mint"], ["Steep."])'),
    card(1, "To Porto", 'TravelOptions("train", "Lisbon", "Porto", [{label:"Noon"}])'),
    card(2, "To Paris", 'TravelOptions("flight", "MAD", "CDG", [{label:"Evening"}])'),
  ];
  assert.deepEqual(spatialCommand("Focus the trains", cards), { kind: "focus", id: "trip:1" });
  assert.deepEqual(spatialCommand("Show the flights", cards), { kind: "focus", id: "trip:2" });
  assert.deepEqual(spatialCommand("Change the recipe to serve three", cards), { kind: "target", id: "trip:0" });
  assert.equal(spatialCommand("Show flights", cards.slice(0, 2)), undefined);
});
