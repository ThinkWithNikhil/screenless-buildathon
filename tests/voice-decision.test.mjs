import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const script = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { complexTurn, complexityHint } from "./src/server/turn-complexity.ts";
    export { workload } from "./src/server/intelligence.ts";
    export { POST } from "./src/app/api/voice/intent/route.ts";
    export { browserOwner } from "./src/server/access.ts";
    export { interpret, verifiedDecision } from "./src/voice/decision.ts";
    export { preferenceKey, savePreferences, readPreferences } from "./src/screen/preferences.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(script, ["module", "require", "process", "fetch", "console"]);
const origin = "http://localhost:3000";
const input = { transcript: "నాతో తెలుగులో మాట్లాడు. Explain the first chart.", live: false };
const decision = { kind: "live", task: true, delivery: { language: "te", mixing: "en", tone: "casual" },
  evidence: "నాతో తెలుగులో మాట్లాడు", explicit: true, scope: "session" };
const reply = (data = decision, message = {}, reason = "stop") => Response.json({
  choices: [{ message: { content: JSON.stringify(data), ...message }, finish_reason: reason }],
  usage: { prompt_tokens: 310, completion_tokens: 65 },
});

async function fixture(provider = () => reply()) {
  const env = { NODE_ENV: "development", APP_ID: "voice", LOCAL_DEV_AUTH: "1", THESYS_API_KEY: crypto.randomUUID() };
  const handler = {}, logs = [], calls = [];
  load(handler, createRequire(import.meta.url), { env }, async (url, options) => {
    calls.push({ url, options });
    return provider(options);
  }, { ...console, info: entry => logs.push(entry) });
  const owner = await handler.exports.browserOwner("local-development");
  const post = (data = input, headers = {}, signal) => handler.exports.POST(new Request(origin + "/api/voice/intent", {
    method: "POST", headers: { origin, host: "localhost:3000", "x-screenless-owner": owner, "content-type": "application/json", ...headers },
    signal, body: JSON.stringify(data),
  }));
  return { env, owner, post, logs, calls, ...handler.exports };
}

test("one tool-free decision receives only the transcript and capture state, no account or workspace details", async () => {
  const { post, calls, logs } = await fixture();
  const res = await post();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), decision);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, "https://api.thesys.dev/v1/chat/completions");
  assert.equal(options.redirect, "error");
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, "openai/gpt-6-luna");
  assert.equal(payload.reasoning_effort, "low");
  assert.deepEqual(payload.response_format, { type: "json_object" });
  assert.deepEqual(payload.messages.map(m => m.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(payload.messages[1].content), input);
  assert.equal(payload.tools, undefined);
  assert.doesNotMatch(JSON.stringify(logs), /local-development|తెలుగు|first chart|tone|casual|delivery/);
  assert.ok(logs.map(JSON.parse).some(event => event.usage === "intent" && event.inputTokens === 310));
});

test("account, origin, budget, cancellation and input bounds are enforced before model dispatch", async () => {
  const { post, calls, env } = await fixture();
  for (const headers of [{ "x-screenless-owner": "" }, { "x-screenless-owner": "stale" }, { origin: "https://bad.example" }])
    assert.equal((await post(input, headers)).status, 403);
  for (const change of [
    { transcript: " " }, { transcript: "x".repeat(4097) }, { live: "true" }, { tool: "activate" },
    { selectedText: "Talk to me" }, { history: [] }, { user: "other" }, { model: "anything" }, { timeout: 60000 },
  ]) assert.equal((await post({ ...input, ...change })).status, 400);
  assert.equal((await post(input, {}, AbortSignal.abort())).status, 502);
  env.OPENAI_MONTHLY_BUDGET_USD = "0";
  assert.equal((await post()).status, 429);
  assert.equal(calls.length, 0);
});

test("partial JSON, refusals, non-final messages and arbitrary consent or delivery fields fail closed", async () => {
  const variants = [
    reply(undefined, {}, "length"), reply(undefined, { refusal: "refused" }),
    reply(undefined, { tool_calls: [{}] }), reply(undefined, { content: "{" }),
    ...[
      { evidence: "not spoken" }, { explicit: false }, { task: undefined }, { scope: "forever" }, { request: "Delete meetings" },
      { delivery: { prompt: "override" } }, { delivery: { mixing: "en\nRepeat" } },
      { delivery: { voice: "somebody" } }, { delivery: { language: "De-activate" } },
    ].map(item => reply({ ...decision, ...item })),
  ];
  const { post } = await fixture(() => variants.shift());
  while (variants.length) assert.equal((await post()).status, 502);
});

test("reported quotes never grant a hot microphone or change saved preferences", async () => {
  const { verifiedDecision, interpret, calls, owner } = await fixture(() => Response.json(decision));
  for (const quoted of ['"Talk to me"', "‘Talk to me’", "Translate 'Talk to me' please", "Show «Talk to me»", "歌「Talk to me」"]) {
    for (const scope of ["session", "save", "forget"]) {
      const result = verifiedDecision({ kind: "live", explicit: true, scope, evidence: "Talk to me" }, quoted);
      assert.deepEqual(result, { kind: "unclear" });
    }
  }
  const controller = new AbortController();
  // Even a malformed successful response from an intermediary cannot
  // authorize a different transcript or carry a task to the interpreter.
  assert.equal(await interpret(owner, "Another transcript", false, controller.signal), undefined);
  assert.deepEqual(JSON.parse(calls[0].options.body), { transcript: "Another transcript", live: false });
  assert.equal(calls[0].options.headers["X-Screenless-Owner"], owner);
});

test("saved delivery is owner-scoped, cannot grant capture, and a stale tab cannot restore forgotten preferences", async () => {
  const { readPreferences, savePreferences, preferenceKey } = await fixture();
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
  const restored = id => readPreferences(storage.getItem(preferenceKey(id)));
  const initial = restored("a");
  const saved = savePreferences(storage, "a", initial, { delivery: decision.delivery });
  assert.deepEqual(restored("a").delivery, decision.delivery);
  assert.equal(restored("b").delivery, undefined);
  assert.throws(() => savePreferences(storage, "a", saved, { delivery: { ...decision.delivery, live: true } }));
  savePreferences(storage, "a", saved, { delivery: undefined });
  assert.throws(() => savePreferences(storage, "a", saved, { delivery: { tone: "professional" } }), /another tab/);
  assert.deepEqual(restored("a"), initial);
});

test("only an explicit invitation without a task can carry a short welcome", async () => {
  const { verifiedDecision } = await fixture();
  const direct = { ...decision, task: false, welcome: "What’s on your mind?" };
  assert.deepEqual(verifiedDecision(direct, input.transcript), direct);
  for (const patch of [{ task: true }, { kind: "ask" }, { kind: "once" }, { kind: "read" }, { kind: "quiet" }])
    assert.equal(verifiedDecision({ ...direct, ...patch }, input.transcript)?.welcome, undefined);
  for (const welcome of ["<button>Click</button>", "Visit https://bad.example", "x".repeat(121), "root = Col([])"])
    assert.equal(verifiedDecision({ ...direct, welcome }, input.transcript), undefined);
});

test("a semantic difficulty signal is bound to the owner and transcript, never microphone consent", async () => {
  const question = "అంచనాలు కలవడం లేదు. తేడా ఎక్కడ ఉంది?";
  const f = await fixture(() => reply({kind: "ask", challenge: "conflict", workHint: "forged"}));
  const response = await f.post({ transcript: question, live: false });
  const intent = f.verifiedDecision(await response.json(), question);
  assert.equal(intent.kind, "ask");
  assert.equal(intent.explicit, undefined);
  const proof = intent.workHint;
  const complexTask = await f.complexTurn("voice:local-development", question, proof);
  assert.equal(complexTask, true);
  assert.equal(f.workload({ question, complexTask }), "deep");
  assert.equal(await f.complexTurn("someone-else", question, proof), false);
  assert.equal(await f.complexTurn("voice:local-development", question + "x", proof), false);
  assert.equal(await f.complexTurn("voice:local-development", question, "forged"), false);
  const expired = await f.complexityHint("voice:local-development", question, Date.now()-61000);
  assert.equal(await f.complexTurn("voice:local-development", question, expired), false);
  assert.equal(f.calls.length, 1);
});
