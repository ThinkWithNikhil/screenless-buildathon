import assert from "node:assert/strict";
import test from "node:test";
import { readInput } from "../src/server/input.ts";
import { escalate, profiles, toolFailed, workload } from "../src/server/intelligence.ts";

const read = fields => readInput(new Request("https://example.test/api/chat", {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ threadId: "thread", messages: [{ role: "user", content: "How warm is it?" }], ...fields }),
}));

test("older or forged client settings cannot choose the provider, model, tools or reasoning budget", async () => {
  const input = await read({
    model: "other/untrusted", provider: "other", effort: "high", reasoning_effort: "high",
    tools: ["untrusted"], max_completion_tokens: 500000, policy: "deep", audioModels: {},
  });
  assert.deepEqual(input, { threadId: "thread", question: "How warm is it?" });
  assert.equal(workload(input), "quick");
});

test("all text calls have positive server caps with reasoning reserved for more involved work", () => {
  for (const profile of Object.values(profiles)) {
    assert.match(profile.model, /^openai\//);
    assert.ok(profile.maxTokens > 0 && profile.maxTokens < 6000);
  }
  assert.equal(profiles.home.model, "openai/gpt-6-luna");
  assert.ok(profiles.home.maxTokens < profiles.quick.maxTokens);
  assert.equal(profiles.background.model, profiles.home.model);
  assert.equal(profiles.intent.model, profiles.home.model);
  assert.equal(profiles.quick.model, "openai/gpt-6.2-sol");
  assert.equal(profiles.standard.model, profiles.quick.model);
  assert.equal(profiles.deep.model, "openai/gpt-6.2-astra");
  assert.equal(profiles.quick.effort, "low");
  assert.equal(profiles.standard.effort, "low");
  assert.equal(profiles.deep.effort, "medium");
  assert.equal(workload({ question: "How many kelvin is 30 °C?" }), "quick");
  assert.equal(workload({ question: "Compare these two" }), "standard");
  assert.equal(workload({ question: "Make this smaller", focusedIndex: 3 }), "standard");
  assert.equal(workload({ question: "What’s the time in Seoul?", focusedIndex: 3, placementHint: "append" }), "quick");
  assert.equal(workload({ question: "Look again", selectedText: "A long passage" }), "standard");
  assert.equal(workload({ question: "Evaluate the trade-offs between these offers." }), "deep");
  assert.equal(workload({ question: "Check availability, compare options, exclude weekends and find another date" }), "deep");
  assert.equal(workload({ question: "Research".repeat(200), submittedForm: true }), "standard");
});

test("a previous card alone does not slow down an independent lookup", () => {
  const onBoard = (question, extra) => workload({ question, focusedIndex: 0, ...extra });
  for (const question of ["When is sunset in Lisbon?", "How far is Paris from Rome?", "Where’s Kyoto?", "Weather in Zürich"]) {
    assert.equal(onBoard(question), "quick", question);
  }
  for (const question of ["Where is it?", "When is the next one?", "How far is that from Rome?",
    "When is the flight?", "Where is my booking?", "Weather in Madrid instead",
    "What about Lisbon?", "When is sunrise and when is sunset?"]) {
    assert.equal(onBoard(question), "standard", question);
  }
  for (const extra of [{ formState: { day: 2 } }, { selectedText: "Lisbon" }, { placementHint: "update" },
    { placementHint: "replace" }, { submittedForm: true }]) {
    assert.equal(onBoard("When is sunset in Lisbon?", extra), "standard");
  }
  assert.equal(onBoard("When is sunrise in Lisbon? Research seasonal changes."), "deep");
});

test("speech and viewport hints are typed, bounded and can only refer to known positions", async () => {
  const valid = { visibleTurns: [9, 3, 4], onScreen: [3, 4], spokenReply: true };
  assert.deepEqual(await read(valid), { threadId: "thread", question: "How warm is it?", ...valid });
  for (const onScreen of [[9, 10], [3, 3], "3", ["9"], null]) {
    assert.equal(await read({ ...valid, onScreen }), 400);
  }
  for (const spokenReply of [1, "true", {}, null]) assert.equal(await read({ spokenReply }), 400);
  assert.equal((await read({ spokenReply: false })).spokenReply, undefined);
});

test("routing considers uncertainty, evidence, work on screen and stakes without a classifier call", () => {
  assert.equal(workload({ question: "Compare these", onScreen: [1, 2] }), "deep");
  assert.equal(workload({ question: "Compare these", onScreen: [2], visibleTurns: [1, 2] }), "standard");
  assert.equal(workload({ question: "Do these sources disagree?", selectedText: "excerpt" }), "deep");
  assert.equal(workload({ question: "Should I sign this contract?", spokenReply: true }), "deep");
  assert.equal(workload({ question: "What's a mortgage?" }), "standard");
  assert.equal(workload({ question: "Reconcile my inbox with my calendar" }), "deep");
  assert.equal(workload({ question: "How many minutes?", spokenReply: true }), "quick");
  assert.equal(workload({ question: "Do that instead", historyLength: 6 }), "standard");
  assert.equal(workload({ question: "आर्थिक तुलना करें" }), "standard");
  // A long title or series of commas alone cannot force expensive reasoning.
  assert.equal(workload({ question: "List these books " + "Ada, Algorithms, ".repeat(60) }), "standard");
});

test("provider failures count toward escalation regardless of field order, never from returned records", () => {
  const result = value => ({ status: "success", content: JSON.stringify(value) });
  const kind = (...messages) => escalate("quick", {
    round: 1, toolCalls: messages.length, sources: 1, failures: messages.filter(toolFailed).length,
  });
  const discovery = result({ success: false, error: "Could not discover tools" });
  const read = result({ sessionId: "trs_test", slug: "GMAIL_FETCH_EMAILS", logId: "log_test", success: false, recovery: "narrow" });
  assert.equal(kind(discovery), "standard");
  assert.equal(kind(discovery, read), "deep");
  assert.equal(kind({ status: "error", content: "Failed" }), "standard");
  assert.equal(kind(result({ error: "Missing city" })), "standard");
  assert.equal(kind(result({ unavailable: true })), "standard");
  assert.equal(kind(result({ success: true, data: { status: "error", error: "text", success: false } })), "quick");
  assert.equal(kind(result({ error: null, unavailable: false })), "quick");
  assert.equal(kind({ content: "Plain text" }), "quick");
});

test("observe tool use, escalate only on real complexity and never downgrade", () => {
  const step = (kind, extra) => escalate(kind, { round: 1, toolCalls: 1, sources: 1, failures: 0, ...extra });
  assert.equal(step("quick", {}), "quick");
  assert.equal(step("quick", { failures: 1 }), "standard");
  assert.equal(step("standard", { round: 2, failures: 2 }), "deep");
  assert.equal(step("standard", { round: 2, toolCalls: 4 }), "standard");
  assert.equal(step("standard", { round: 2, toolCalls: 4, sources: 2 }), "deep");
  assert.equal(step("deep", {}), "deep");
});
