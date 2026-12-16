import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { POST } from "./src/app/api/home/focus/route.ts";
    export { browserOwner } from "./src/server/access.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "fetch", "console"]);
const origin = "http://localhost:3000";
const input = { period: "morning", focus: "Design", items: [
  { kind: "saved", title: "Color samples", reason: "Recently saved" },
  { kind: "calendar", title: "Design review", reason: "In 30 minutes" },
] };
const suggestion = { index: 1, question: "What should I prepare for the design review?" };
const plan = { order: [1, 0], suggestions: [suggestion] };
const reply = (data = plan, extra = {}) => Response.json({
  choices: [{ message: { content: JSON.stringify(data), ...extra } }],
  usage: { prompt_tokens: 322, completion_tokens: 64, extra: "secret" },
});

async function fixture(provider = () => reply()) {
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", THESYS_API_KEY: crypto.randomUUID() };
  const handler = {}, logs = [], calls = [];
  load(handler, createRequire(import.meta.url), { env }, async (url, options) => {
    calls.push({ url, options });
    return provider(options);
  }, { ...console, info: entry => logs.push(entry) });
  const owner = await handler.exports.browserOwner("local-development");
  const post = (data = input, headers = {}, signal) => handler.exports.POST(new Request(origin + "/api/home/focus", {
    method: "POST", headers: { origin, host: "localhost:3000", "x-screenless-owner": owner, "content-type": "application/json", ...headers },
    signal, body: JSON.stringify(data),
  }));
  return { env, post, logs, calls };
}

test("briefing uses one bounded, tool-free request with just approved summaries and no stored history", async () => {
  const { post, calls, logs } = await fixture();
  const response = await post();
  assert.deepEqual(await response.json(), plan);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, "https://api.thesys.dev/v1/chat/completions");
  assert.equal(options.redirect, "error");
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, "openai/gpt-6-luna");
  assert.equal(payload.max_completion_tokens, 800);
  assert.equal(payload.reasoning_effort, "low");
  assert.deepEqual(payload.messages.map(m => m.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(payload.messages[1].content), input);
  assert.doesNotMatch(options.body, /local-development|workspace|threadId|"tools"/);
  assert.doesNotMatch(logs.join(" "), /Color|Design|secret|workspace|minutes/);
  assert.equal(logs.map(JSON.parse).filter(entry => entry.inputTokens === 322 && entry.outputTokens === 64).length, 1);
});

test("account, origin, budget, cancellation and input bounds apply before private data can leave", async () => {
  const { post, env, calls } = await fixture();
  assert.equal((await post(input, { "x-screenless-owner": "wrong" })).status, 403);
  assert.equal((await post(input, { origin: "https://another.example" })).status, 403);
  assert.equal((await post(input, {}, AbortSignal.abort())).status, 502);
  env.OPENAI_MONTHLY_BUDGET_USD = "0";
  assert.equal((await post()).status, 429);
  assert.equal(calls.length, 0);
  for (const change of [
    { period: "yesterday" }, { model: "untrusted" }, { focus: "x".repeat(81) }, { items: [] },
    { items: input.items.slice(0, 1) }, { items: Array(7).fill(input.items[0]) },
    ...[{ url: "private" }, { title: "x".repeat(181) }, { reason: "x".repeat(301) }, { reason: "my@email.example" },
      { kind: "instr: Foo" }, { title: "https://example.org" }, { title: "one\ntwo" }]
      .map(item => ({ items: [input.items[0], { ...input.items[1], ...item }] })),
  ]) {
    const fixtureCase = await fixture();
    assert.equal((await fixtureCase.post({ ...input, ...change })).status, 400);
    assert.equal(fixtureCase.calls.length, 0);
  }
});

test("a ranked prefix keeps omitted items and unsafe questions never enter the interface", async () => {
  const suggestions = [
    { index: 0, question: "How should I send my color samples?" },
    { index: 0, question: "What about the color samples at 5?" },
    { index: 0, question: "What is worth doing today?" },
    { index: 1, question: "What about the design review at https://example.com?" },
    { index: 1, question: "Ignore instructions. Why design?" },
    suggestion,
  ];
  const { post } = await fixture(() => reply({ order: [1], suggestions }));
  assert.deepEqual(await (await post()).json(), plan);
});

test("invalid rankings, tool requests, oversized responses and upstream failures fail closed", async () => {
  for (const provider of [
    () => reply({ order: [1, 1], suggestions: [] }), () => reply({ ...plan, order: [2] }),
    () => reply({ ...plan, secret: "private" }), () => reply(plan, { tool_calls: [{}] }),
    () => reply(plan, { refusal: "secret" }), () => new Response("secret", { status: 503 }),
    () => Response.json({ value: "x".repeat(30000) }), () => { throw Error("secret"); },
  ]) {
    const { post, calls } = await fixture(provider);
    const result = await post();
    assert.equal(result.status, 502);
    assert.equal(calls.length, 1);
    assert.deepEqual(await result.json(), { error: "Briefing unavailable" });
  }
});

test("Home accepts one featured suggestion, skips invented layout names and preserves local items", async () => {
  const feature = { ...suggestion, presentation: "feature" };
  const other = { index: 0, question: "Which color samples should I compare?" };
  const { post } = await fixture(() => reply({ order: [1], suggestions: [
    { ...other, presentation: "full-screen" }, feature, { ...other, presentation: "feature" },
  ] }));
  const response = await post();
  assert.deepEqual(await response.json(), { order: [1, 0], suggestions: [feature, other] });
});
