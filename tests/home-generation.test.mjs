import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { POST } from "./src/app/api/home/route.ts";
    export { browserOwner } from "./src/server/access.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "fetch", "console"]);
const origin = "http://localhost:3000";
const input = { date: "2026-12-16", period: "afternoon", minutes: 10 };
const idea = { title: "A paper city", body: "Fold a scrap into a skyline.", minutes: 5, motif: "peaks" };
const completion = content => Response.json({ choices: [{ message: { content } }] });
const reply = (...ideas) => completion(JSON.stringify({ ideas }));

async function fixture(fetcher) {
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", THESYS_API_KEY: crypto.randomUUID() };
  const handler = {};
  const logs = [];
  load(handler, createRequire(import.meta.url), { env }, fetcher, { ...console, info: line => logs.push(line) });
  const owner = await handler.exports.browserOwner("local-development");
  const post = (data = input, extra = {}, signal) => {
    const headers = new Headers({ origin, host: "localhost:3000", "x-screenless-owner": owner, "content-type": "application/json" });
    for (const [key, value] of Object.entries(extra)) {
      if (value === null) headers.delete(key);
      else headers.set(key, value);
    }
    return handler.exports.POST(new Request(origin + "/api/home", {
      method: "POST", headers, signal, body: typeof data === "string" ? data : JSON.stringify(data),
    }));
  };
  return { env, post, logs };
}

test("Home checks session, owner, origin, configuration and rate before generating", async () => {
  let calls = 0;
  const { env, post } = await fixture(async () => { calls++; return reply(idea); });
  assert.equal((await post(input, { host: "somewhere.example" })).status, 401);
  for (const extra of [{ "x-screenless-owner": null }, { "x-screenless-owner": "someone" },
    { origin: "https://example.org" }, { origin: null }]) {
    assert.equal((await post(input, extra)).status, 403);
  }
  for (let n = 0; n < 3; n++) assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 429);
  delete env.THESYS_API_KEY;
  assert.equal((await post()).status, 503);
  assert.equal(calls, 3);
});

test("Home rejects unsupported inputs without calling Gateway", async () => {
  let calls = 0;
  for (const [data, code, headers] of [
    [{ ...input, date: "2026-02-29" }, 400], [{ ...input, minutes: 12 }, 400],
    [{ ...input, period: "noon" }, 400], [{ ...input, interest: "x".repeat(53) }, 400],
    [{ ...input, interest: "a\nb" }, 400], [{ ...input, city: "Pune" }, 400],
    [{ ...input, model: "paid" }, 400], [{ ...input, saved: [] }, 400],
    ["{", 400], ["a".repeat(1025), 413], [input, 415, { "content-type": "text/plain" }],
  ]) {
    const { post } = await fixture(async () => { calls++; return reply(idea); });
    assert.equal((await post(data, headers)).status, code);
  }
  assert.equal(calls, 0);
});

test("Home uses its server-selected OpenAI model once, sends no chat context and returns only validated ideas", async () => {
  const requests = [];
  const { post } = await fixture(async (url, options) => {
    requests.push({ url, payload: JSON.parse(options.body), redirect: options.redirect });
    return reply(idea, { ...idea, title: "Long project", motif: "sea", minutes: 15 },
      { ...idea, title: "An unrelated duplicate" });
  });
  const data = { ...input, interest: "paper craft" };
  const result = await post(data);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await result.json(), { ideas: [idea] });
  assert.equal(requests.length, 1);
  const [{ url, payload, redirect }] = requests;
  assert.equal(url, "https://api.thesys.dev/v1/chat/completions");
  assert.equal(redirect, "error");
  assert.equal(payload.model, "openai/gpt-6-luna");
  assert.equal(payload.max_completion_tokens, 800);
  assert.equal(payload.reasoning_effort, "low");
  assert.equal(payload.stream_options, undefined);
  assert.deepEqual(payload.messages.map(message => message.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(payload.messages[1].content), data);
  assert.doesNotMatch(JSON.stringify(payload), /local-development|workspace/);
  for (const key of ["tools", "threadId", "conversation", "user"]) assert.equal(payload[key], undefined);
});

test("Home drops malformed, duplicate and unsafe ideas, even on a successful completion", async () => {
  for (const make of [
    () => new Response("error"), () => completion("not JSON"), () => reply(), () => reply(idea, idea, idea, idea),
    () => reply({ ...idea, body: "https://example.org/" }), () => reply({ ...idea, body: "<a>Go</a>" }),
    () => reply({ ...idea, title: "x".repeat(47) }), () => reply({ ...idea, body: "x".repeat(127) }),
    () => reply({ ...idea, motif: "nope" }), () => reply({ ...idea, minutes: 0 }), () => reply({ ...idea, command: "delete" }),
    () => completion(JSON.stringify({ ideas: [idea] }) + " ".repeat(24576)),
  ]) {
    const { post } = await fixture(async () => make());
    assert.equal((await post()).status, 502);
  }
});

test("Home forwards typed refusal messages, suppresses raw diagnostics and propagates cancellation", async () => {
  const controller = new AbortController();
  let calls = 0;
  let signal;
  const { post } = await fixture(async (_, options) => {
    calls++;
    if (calls === 1) return Response.json({ error: { type: "promotion_blocked", message: "Allowance resets tomorrow" } }, { status: 429 });
    if (calls === 2) return Response.json({ error: "private diagnostics" }, { status: 502 });
    signal = options.signal;
    controller.abort();
    signal.throwIfAborted();
  });
  const refused = await post();
  assert.equal(refused.status, 429);
  assert.deepEqual(await refused.json(), { error: "Allowance resets tomorrow" });
  assert.doesNotMatch(await (await post()).text(), /private/);
  assert.equal((await post(input, {}, controller.signal)).status, 502);
  assert.ok(signal.aborted);
  assert.equal(calls, 3);
});

test("Home admits a self-contained question and validates the reveal separately", async () => {
  const question = { ...idea, body: "Which paper shape stands upright?", reveal: "A cylinder supports its weight around the rim." };
  const { post } = await fixture(async () => reply(
    { ...question, reveal: "<script>1</script>" }, { ...question, reveal: "y".repeat(127) }, question));
  const result = await post();
  assert.deepEqual(await result.json(), { ideas: [question] });
});

const streamHeaders = { accept: "application/x-ndjson" };
const encode = text => new TextEncoder().encode(text);
test("Home allowance is checked before any network request", async () => {
  let calls = 0;
  const { post, env } = await fixture(async () => { calls++; return reply(idea); });
  env.OPENAI_MONTHLY_BUDGET_USD = "0";
  assert.equal((await post()).status, 429);
  assert.equal(calls, 0);
});

const chunk = delta => "data: " + JSON.stringify({ choices: [{ delta }] }) + "\r\n\r\n";
const sse = body => new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });

test("Home reconciles final stream usage once without logging content or identifiers", async () => {
  const data = chunk({ content: JSON.stringify({ ideas: [idea] }) }) +
    'data: {"choices":[],"usage":{"prompt_tokens":132,"completion_tokens":96,"other":"secret"}}\n\ndata: [DONE]\n\n';
  const { post, logs } = await fixture(async () => sse(data));
  const response = await post({ ...input, interest: "Origami" }, streamHeaders);
  assert.deepEqual(JSON.parse(await response.text()), { idea });
  const measured = logs.map(line => JSON.parse(line)).filter(entry => entry.usage === "home");
  assert.equal(measured.length, 1);
  assert.equal(measured[0].inputTokens, 132);
  assert.equal(measured[0].outputTokens, 96);
  assert.equal(measured[0].measured, true);
  assert.doesNotMatch(logs.join(" "), /Origami|paper city|secret|local-development/);
});

test("Home delivers the first complete, validated idea before Gateway finishes, even across split UTF-8", async () => {
  let source;
  const { post } = await fixture(async (_, options) => {
    const payload = JSON.parse(options.body);
    assert.equal(payload.stream, true);
    assert.equal(payload.stream_options.include_usage, true);
    return sse(new ReadableStream({ start(controller) { source = controller; } }));
  });
  const response = await post(input, streamHeaders);
  assert.match(response.headers.get("content-type"), /^application\/x-ndjson/);
  assert.match(response.headers.get("cache-control"), /private, no-store, no-transform/);
  const reader = response.body.getReader();
  const first = { ...idea, title: 'A tiny “city”', body: 'Fold a "}\\" and a { with paper.' };
  const open = '{"ideas":[' + JSON.stringify(first);
  const bytes = encode(chunk({ reasoning_content: "private" }) + chunk({ content: open.slice(0, 23) }) +
    chunk({ content: open.slice(23) }));
  for (let i = 0; i < bytes.length; i += 3) source.enqueue(bytes.slice(i, i + 3));
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await reader.read()).value)), { idea: first });
  const last = { ...idea, title: "A second city", motif: "sea" };
  source.enqueue(encode(chunk({ content: "," + JSON.stringify({ ...idea, motif: "orbit", body: "<a>" }) +
    "," + JSON.stringify(last) + "]}" }) + "data: [DONE]\n\n"));
  source.close();
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await reader.read()).value)), { idea: last });
  assert.equal((await reader.read()).done, true);
});

test("Home stream never exposes raw diagnostics, tool calls, excessive input or incomplete ideas", async () => {
  for (const text of [
    chunk({ content: '{"ideas":[' + JSON.stringify(idea).slice(0, -1) }),
    chunk({ content: '{"ideas":[' + " ".repeat(8400) + JSON.stringify(idea) + "]}" }),
    chunk({ content: JSON.stringify({ ideas: [{ ...idea, minutes: 25 }] }) }),
    chunk({ content: JSON.stringify({ ideas: [idea] }), tool_calls: [{}] }),
    chunk({ content: JSON.stringify({ ideas: [idea] }), refusal: "private" }),
    "data: " + JSON.stringify({ error: "private" }) + "\n\n",
    ": " + "x".repeat(513 * 1024) + "\n\n" + chunk({ content: JSON.stringify({ ideas: [idea] }) }),
  ]) {
    const { post } = await fixture(async () => sse(text));
    assert.equal(await (await post(input, streamHeaders)).text(), "");
  }
});

test("Home stream preserves typed refusals, suppresses extra fields, and respects cancellation", async () => {
  let signal;
  const { post } = await fixture(async (_, options) => {
    if (!signal) {
      signal = options.signal;
      return sse('data: {"error":{"type":"limit_exceeded","message":"No quota","debug":"private"}}\n\n');
    }
    signal = options.signal;
    return sse(new ReadableStream({ start() {} }));
  });
  assert.deepEqual(JSON.parse(await (await post(input, streamHeaders)).text()), { error: "No quota" });
  const request = await post(input, streamHeaders);
  await request.body.cancel();
  assert.equal(signal.aborted, true);
});
