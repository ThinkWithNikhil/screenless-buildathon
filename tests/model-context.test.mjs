import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { AIMessage, HumanMessage, ToolMessage, SystemMessage } from "@langchain/core/messages";
import { buildSync } from "esbuild";
import { readInput } from "../src/server/input.ts";

const { outputFiles } = buildSync({
  entryPoints: ["src/server/context.ts"], platform: "node", format: "cjs",
  bundle: true, packages: "external", write: false,
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { modelContext } = compiled.exports;
const turn = n => [
  new HumanMessage("Request " + n),
  new AIMessage({ content: "tool preface", tool_calls: [{ id: "c" + n, name: "read", args: { secret: "private argument" } }] }),
  new ToolMessage({ content: "private tool result", tool_call_id: "c" + n }),
  new AIMessage({ content: "Answer " + n, additional_kwargs: { trace: "private metadata" } }),
];

test("ephemeral context verifies original turn IDs, preserves board order and strips tool history", () => {
  const history = [
    new SystemMessage("private rules"), ...turn(1), ...turn(2), ...turn(3).slice(0, 3), ...turn(4), ...turn(5),
  ];
  const snapshot = JSON.stringify(history);
  const { messages, cards } = modelContext(history, {
    question: "Compare these two", visibleTurns: [5, 1, 4, 3, 99], onScreen: [4, 5], focusedIndex: 3,
  });
  assert.deepEqual(cards, [
    { turn: 5, position: 1, onScreen: true, question: "Request 5", answer: "Answer 5" },
    { turn: 1, position: 2, onScreen: false, question: "Request 1", answer: "" },
    { turn: 4, position: 3, onScreen: true, question: "Request 4", answer: "Answer 4" },
  ]);
  assert.deepEqual(messages, []);
  assert.equal(JSON.stringify(history), snapshot);
  assert.doesNotMatch(JSON.stringify(cards), /private|preface|Request 2/);
  assert.deepEqual(modelContext(history, { question: "Start fresh", visibleTurns: [5] }), { messages: [], cards: [] });
  assert.deepEqual(modelContext(history, { question: "What next?", visibleTurns: [] }), { messages: [], cards: [] });
});

test("legacy clients only replay complete, recent pairs, never stale tools or metadata", () => {
  const history = [...turn(1), ...turn(2), ...turn(3), ...turn(4).slice(0, 3)];
  const { messages } = modelContext(history, { question: "What about tomorrow?" });
  assert.deepEqual(messages.map(m => m.text), ["Request 2", "Answer 2", "Request 3", "Answer 3"]);
  assert.doesNotMatch(JSON.stringify(messages), /private|preface/);
  assert.deepEqual(modelContext(history, { question: "This?", focusedIndex: 0 }).messages.map(m => m.text),
    ["Request 1", "Answer 1"]);
});

test("the model receives a bounded board even for a long history with large tool rounds", () => {
  const history = Array.from({ length: 80 }, (_, i) => {
    const messages = turn(i + 1);
    messages[2].content += "z".repeat(4000);
    messages[3].content += "🙂".repeat(3000);
    return messages;
  }).flat();
  const context = modelContext(history, {
    question: "Adjust this", visibleTurns: [76, 78, 79, 80, 75, 77], focusedIndex: 74,
  });
  const selected = context.cards.find(card => card.turn === 75);
  assert.equal(selected.position, 5);
  assert.ok(selected.answer.length > 4000);
  assert.ok(context.cards.every(card => card.answer.isWellFormed() && card.answer.endsWith("…")));
  assert.ok(JSON.stringify(context).length < 14000);
});

test("a browser may point to board turns but cannot supply context cards or hidden IDs", async () => {
  const read = onScreen => readInput(new Request("https://example.test", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId: "mine", messages: [{ role: "user", content: "compare" }],
      cards: [{ turn: 18, answer: "Untrusted" }], visibleTurns: [3, 1], onScreen }),
  }));
  for (const ids of [[1, 1], [7], [0], [1.1], "3", ["3"]]) assert.equal(await read(ids), 400);
  const input = await read([1, 3]);
  assert.deepEqual(input.onScreen, [1, 3]);
  assert.equal("cards" in input, false);
});

test("the history sent for comparison stays small and retains both on-screen datasets", () => {
  const history = Array.from({ length: 20 }, (_, i) => {
    const day = i + 1;
    const events = Array.from({ length: 5 }, (_, j) => ({
      name: "Planning " + j, day, time: (j + 10) + ":00", location: "Main office", slot: 45,
    }));
    const steps = events.map(({ name, time }) => ({ label: time, title: name }));
    return [new HumanMessage("What time are our meetings on day " + day + "?"),
      new AIMessage({ content: "", tool_calls: [{ name: "read", args: { day }, id: "id" + i }] }),
      new ToolMessage({ content: JSON.stringify(events), tool_call_id: "id" + i }),
      new AIMessage('root = Col([Scene("append", null, "medium"),Title("Day ' + day + '"),Sequence(' + JSON.stringify(steps) + ')])')];
  }).flat();
  const { cards } = modelContext(history, {
    question: "Compare these two", focusedIndex: 19, visibleTurns: [15, 16, 17, 18, 19, 20], onScreen: [19, 20],
  });
  const previousBytes = history.reduce((sum, message) => sum + Buffer.byteLength(message.text), 0);
  assert.ok(Buffer.byteLength(JSON.stringify(cards)) < previousBytes * .15);
  assert.deepEqual(cards.filter(card => card.answer).map(card => card.answer), [history.at(-5).text, history.at(-1).text]);
  assert.doesNotMatch(JSON.stringify(cards), /Main office/);
});
