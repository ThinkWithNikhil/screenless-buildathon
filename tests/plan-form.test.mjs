import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { createParser } from "@openuidev/lang-core";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const { Renderer } = require("@openuidev/react-lang");
const { outputFiles } = buildSync({
  stdin: { contents: `
    export { library } from "./src/lib/library";
    export * from "./src/lib/plan-state";
    export { AnswerContext, HostContext } from "./src/screen/context";
  `, resolveDir: process.cwd() },
  platform: "node", format: "cjs", jsx: "automatic", packages: "external", bundle: true, write: false,
});
const compiled = {};
// Capture handlers as React creates them, leaving the real renderer, state
// field, persistence callback, and source context in place for the round trip.
const runtime = require("react/jsx-runtime");
const radios = [], buttons = [];
const observe = create => (type, props, key) => {
  if (type === "input" && props.type === "radio") radios.push(props.onChange);
  if (type === "button") buttons.push(props.onClick);
  return create(type, props, key);
};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, id => id === "react/jsx-runtime"
  ? { ...runtime, jsx: observe(runtime.jsx), jsxs: observe(runtime.jsxs) } : require(id));
const { library, AnswerContext, HostContext, planField, planSchema, planMessage, restoreDraft, submittedPlan } = compiled.exports;
const parser = createParser(library.toJSONSchema(), library.root);
const plan = {
  title: "Weekend in Goa",
  questions: [
    { label: "Pace", options: ["Easy", "Active"] },
    { label: "Stay", options: ["Beach", "Town", "Hills"] },
  ],
};
const field = planField(plan);
const review = { step: 2, picks: [0, 2] };
function render({ draft, streaming = false, busy = false, detached = false, questions = plan.questions,
  send = assert.fail, onStateUpdate } = {}) {
  radios.length = buttons.length = 0;
  const response = 'root = Col([PlanForm("Weekend in Goa", ' + JSON.stringify(questions) + ')])';
  assert.deepEqual(parser.parse(response).meta.errors, []);
  const state = draft && JSON.parse(JSON.stringify({ [field]: { value: draft } }));
  const source = { id: "mine:4", program: response, state };
  const workspace = { busy, board: detached ? [] : [source] };
  return renderToStaticMarkup(createElement(HostContext.Provider, { value: { workspace, send } },
    createElement(AnswerContext.Provider, { value: source }, createElement(Renderer, {
      library, response, isStreaming: streaming, initialState: state, onStateUpdate, publishObservability: false,
    }))));
}

test("a generated form begins unselected, with no interactive field during streaming", () => {
  const preview = render({ streaming: true });
  assert.doesNotMatch(preview, /<input|<button|<a /);
  const html = render();
  assert.match(html, /Weekend in Goa/);
  assert.match(html, /Pace/);
  assert.equal(html.match(/type="radio"/g).length, 2);
  assert.match(html, /disabled="">Next/);
  assert.doesNotMatch(html, /checked=|Update card|<form|<a |<textarea/);
});

test("real OpenUI edits survive remount and only the final gesture updates the originating answer", () => {
  const sent = [];
  let draft;
  function mount() {
    return render({ draft, onStateUpdate: state => {
      assert.deepEqual(Object.keys(state), [field]);
      draft = JSON.parse(JSON.stringify(state))[field].value;
    }, send: (text, source) => sent.push({ text, source }) });
  }
  mount();
  radios[0]();
  assert.deepEqual(draft, { step: 0, picks: [0, null] });
  mount();
  buttons.at(-1)();
  assert.match(mount(), /Stay/);
  radios[2]();
  mount();
  buttons.at(-1)();
  assert.deepEqual(draft, review);
  assert.match(mount(), /Check your choices/);
  buttons[0]();
  assert.match(mount(), /Pace/);
  radios[1]();
  mount();
  buttons.at(-1)();
  assert.match(mount(), /Active.*Hills/);
  assert.equal(sent.length, 0);
  buttons.at(-1)({ detail: 1 });
  buttons.at(-1)({ detail: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].source.id, "mine:4");
  assert.equal(sent[0].text, planMessage(plan, { step: 2, picks: [1, 2] }));
});

test("reopening restores the exact question, selection and editable review without sending", () => {
  const draft = { step: 1, picks: [0, 2] };
  const html = render({ draft });
  assert.match(html, /Stay/);
  assert.match(html, /checked=""/);
  assert.match(html, /Back/);
  assert.doesNotMatch(html, /Update card/);
  assert.equal(planMessage(plan, draft), undefined);
  const summary = render({ draft: review });
  assert.match(summary, /Check your choices/);
  assert.match(summary, /Pace.*Easy.*Stay.*Hills/);
  assert.equal(summary.match(/Edit /g).length, 2);
  assert.match(summary, /Update card/);
  assert.doesNotMatch(summary, /type="radio"|Active|Beach|Town/);
  for (const state of [{ busy: true }, { detached: true }])
    assert.match(render({ ...state, draft: review }), /disabled="">Update card/);
});

test("only reviewed choices can become a bounded continuation, without extra generated fields", () => {
  const message = planMessage(plan, review);
  const [prefix, data] = message.split("\n");
  assert.equal(prefix, "Update this card using the submitted form");
  const payload = JSON.parse(data);
  assert.deepEqual(submittedPlan.parse(payload), { title: plan.title,
    choices: [{ label: "Pace", choice: "Easy" }, { label: "Stay", choice: "Hills" }] });
  assert.equal(submittedPlan.safeParse({ ...payload, url: "https://example.org/" }).success, false);
  assert.equal(submittedPlan.safeParse({ ...payload, choices: [...payload.choices, payload.choices[0]] }).success, false);
  assert.equal(planMessage(plan, { ...review, picks: [1, 1] }).includes("Active"), true);
  for (const stale of [null, { step: -1, picks: [0, 0] }, { step: 2, picks: [0] },
    { step: 2, picks: [0, null] }, { ...review, picks: [2, 1] }, { ...review, picks: [0, "Hills"] },
    { ...review, step: 3 }, { ...review, submit: "Send" }]) {
    assert.deepEqual(restoreDraft(plan, stale), { step: 0, picks: [null, null] });
    assert.equal(planMessage(plan, stale), undefined);
  }
  assert.notEqual(field, planField({ ...plan, questions: [...plan.questions].reverse() }));
});

test("reject malformed or sensitive prompts, link-like data and ambiguous or excessive choices", () => {
  const [first, last] = plan.questions;
  assert.equal(planSchema.safeParse(plan).success, true);
  for (const questions of [
    [first], [first, first], [first, { ...last, options: ["Town", " town "] }],
    [first, { ...last, options: ["A", "B", "C", "D", "E"] }],
    [first, { ...last, options: ["Fine", "x".repeat(41)] }],
    [first, { ...last, options: ["Call", "982 000 0000"] }],
    [first, { ...last, options: ["Open", "example.org"] }],
    [first, { ...last, options: ["Open", "https://example.org"] }],
    [first, { ...last, action: "reply" }],
    ...["OTP", "Your password", "Email address", "Credit card", "API key", "PIN", "Password\n123"].map(label =>
      [first, { ...last, label }]),
  ]) assert.equal(planSchema.safeParse({ ...plan, questions }).success, false, JSON.stringify(questions));
  const blocked = render({ questions: [first, { ...last, label: "Password" }] });
  assert.match(blocked, /simpler plan/);
  assert.doesNotMatch(blocked, /Password|<input|<button/);
});
