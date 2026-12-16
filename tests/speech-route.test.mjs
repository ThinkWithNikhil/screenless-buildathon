import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import test from "node:test";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { POST } from "./src/app/api/voice/speech/route.ts";
    export { browserOwner } from "./src/server/access.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "WebSocket", "console"]);

async function fixture() {
  const calls = [], logs = [];
  class Output extends EventTarget {
    constructor(url, options) {
      super();
      calls.push({ url, options });
      setImmediate(() => this.emit({ type: "session.created" }));
    }
    emit(data) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })); }
    send(data) {
      calls.at(-1).event = JSON.parse(data);
      this.emit({ type: "response.output_audio.delta", delta: "AQIDBA==" });
      this.emit({ type: "response.done", response: { status: "completed",
        usage: { input_tokens: 110, output_tokens: 48, output_token_details: { audio_tokens: 42 } } } });
    }
    close() {}
  }
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", OPENAI_API_KEY: crypto.randomUUID() };
  const handler = {};
  load(handler, createRequire(import.meta.url), { env }, Output, { info: value => logs.push(value), warn: value => logs.push(value) });
  const owner = await handler.exports.browserOwner("local-development");
  const origin = "http://localhost:3000";
  const post = (data, overrides = {}) => handler.exports.POST(new Request(origin + "/api/voice/speech", {
    method: "POST", body: JSON.stringify(data),
    headers: { origin, host: "localhost:3000", "x-screenless-owner": owner,
      "content-type": "application/json", cookie: "private-session", ...overrides },
  }));
  return { post, logs, calls, env, owner };
}

test("styled speech checks the current account and typed payload, returning PCM without recording the text", async () => {
  const { post, logs, calls, env, owner } = await fixture();
  const text = "This is a private sample.";
  const payload = { text, delivery: { language: "te", mixing: "en", voice: "cedar", pace: "slow" } };
  assert.equal((await post(payload, { "x-screenless-owner": "other" })).status, 403);
  assert.equal((await post(payload, { origin: "https://elsewhere.example" })).status, 403);
  for (const bad of [
    { text, delivery: { language: "instructions" } },
    { text, delivery: { tone: "use a different account" } },
    { text, delivery: { voice: "copy" } },
    { text, delivery: { live: true } },
    { ...payload, tools: [] },
    { ...payload, text: "x".repeat(421) },
    { ...payload, text: "root = Col([])" },
  ]) assert.equal((await post(bad)).status, 400);
  assert.equal(calls.length, 0);
  const res = await post(payload);
  assert.equal(res.status, 200);
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [1,2,3,4]);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert.equal(calls.length, 1);
  const { options: { headers }, event: { response } } = calls[0];
  assert.equal(headers["OpenAI-Safety-Identifier"], owner);
  assert.ok(!JSON.stringify(headers).includes("private-session"));
  assert.equal(response.audio.output.voice, "cedar");
  assert.match(response.instructions, /slowly/);
  assert.equal(response.input[0].content[0].text, text);
  assert.equal(response.tool_choice, "none");
  assert.match(logs.join(" "), /firstPacketMs/);
  for (const sensitive of [owner, text, env.OPENAI_API_KEY, "private-session", "cedar"])
    assert.equal(logs.some(log => log.includes(sensitive)), false);
  env.OPENAI_MONTHLY_BUDGET_USD = "0";
  assert.equal((await post(payload)).status, 429);
  assert.equal(calls.length, 1);
});
