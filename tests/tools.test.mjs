import assert from "node:assert/strict";
import test from "node:test";
import { calculate } from "../src/lib/tools/calculate.ts";
import { DEFAULT_TOOLS, enabledTools, resolveToolPreferences } from "../src/lib/tools/preferences.ts";
import { readInput } from "../src/server/input.ts";

test("each preference independently controls the callable handler list", () => {
  const keys = Object.keys(DEFAULT_TOOLS);
  const registry = { ...Object.fromEntries(keys.map(key => [key, key])), unregistered: "never" };
  assert.deepEqual(resolveToolPreferences(), DEFAULT_TOOLS);
  assert.deepEqual(resolveToolPreferences({ web: false }), { ...DEFAULT_TOOLS, web: false });
  for (let mask = 0; mask < 2 ** keys.length; mask++) {
    const selected = keys.filter((_, index) => mask & (1 << index));
    const input = Object.fromEntries(keys.map(key => [key, selected.includes(key)]));
    assert.deepEqual(enabledTools(registry, resolveToolPreferences(input)), selected);
  }
  for (const invalid of [null, [], true, { web: "false" }, { weather: 1 }, { unknown: true }, { constructor: false }]) {
    assert.equal(resolveToolPreferences(invalid), null);
  }
});

test("chat accepts bounded form data and numeric focus, discarding client-provided questions", async () => {
  const read = fields => readInput(new Request("https://example.test", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ threadId: "owned", messages: [{ role: "user", content: "again" }], ...fields }),
  }));
  const context = { focusedIndex: 0, formState: { budget: 340, selected: [1, 4] }, toolPreferences: { images: false } };
  assert.deepEqual(await read({ ...context, focusedQuestion: "ignored" }), {
    threadId: "owned", question: "again", ...context,
  });
  for (const focusedIndex of [-1, 0.5, "0", null, 1e18]) assert.equal(await read({ focusedIndex }), 400);
  for (const formState of ["data", 5, [], null, { text: "💡".repeat(2048) }]) assert.equal(await read({ formState }), 400);
  const card = { focusedIndex: 1, visibleTurns: [2, 3] };
  for (const selectedText of [false, 1, [], {}, null, "", "   ", "x".repeat(1201)]) {
    assert.equal(await read({ ...card, selectedText }), 400);
  }
  for (const fields of [{}, { visibleTurns: [2] }, { focusedIndex: 1 }, { ...card, visibleTurns: [1] }]) {
    assert.equal(await read({ ...fields, selectedText: "highlight" }), 400);
  }
  assert.equal((await read({ ...card, selectedText: "x".repeat(1200) })).selectedText.length, 1200);
  assert.equal((await read({ ...card, selectedText: "  highlighted text\n" })).selectedText, "highlighted text");
});

test("calculator handles grouping, signs, decimals, percentages and powers", () => {
  for (const [expression, result] of [
    ["200 * (1 + 15%) / 4", 57.5], ["3 * (4 + 5) - 1", 26], ["0.1 + .2 - 0.3", 0],
    ["2^3^2", 512], ["-2^2", -4], ["(-2)^2", 4], ["1e3 / 4 + 2^-2", 250.25],
    ["1/3 + 1/3 + 1/3", 1], ["1/3 * 3", 1], ["8.4 - 8.2 - .2", 0], ["0.3 * 3 - .9", 0],
    ["(-2)^3", -8], ["(1/4)^.5", .5], ["10/-3 * -3", 10],
  ]) assert.deepEqual(calculate(expression), { result });
});

test("calculator rejects unsupported syntax, unsafe values and incomplete input", () => {
  for (const expression of [
    "", "   ", "3/0", "(0 / 0)", "2^1024", "9999999999999999", "1e999", "1e-500", "1e-300 * 1e-300",
    "Math.pow(3,4)", "2(3)", "1 2", "3%4", "4 +", "(1 + 2", "4)", "1".repeat(513),
  ]) {
    const answer = calculate(expression);
    assert.ok(answer.error, expression);
    assert.equal(answer.result, undefined);
  }
});
