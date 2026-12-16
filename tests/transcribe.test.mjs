import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { POST } from "./src/app/api/voice/transcribe/route.ts";
    export { POST as SESSION } from "./src/app/api/voice/session/route.ts";
    export { browserOwner } from "./src/server/access.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "fetch"]);
const origin = "http://localhost:3000";
const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
const limit = 2 * 1024 * 1024;

async function fixture(fetcher) {
  // Voice capture must not depend on a chat key or on any client model settings.
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", OPENAI_API_KEY: crypto.randomUUID() };
  const handler = {};
  load(handler, createRequire(import.meta.url), { env }, fetcher);
  const owner = await handler.exports.browserOwner("local-development");
  const post = (body, extra = {}, signal) => handler.exports.POST(new Request(origin + "/api/voice/transcribe", {
    method: "POST", duplex: "half", signal, body,
    headers: { origin, host: "localhost:3000", "x-screenless-owner": owner, "content-type": "audio/webm", ...extra },
  }));
  const connect = (sdp, extra = {}) => handler.exports.SESSION(new Request(origin + "/api/voice/session", {
    method: "POST", body: sdp, headers: {
      origin, host: "localhost:3000", "x-screenless-owner": owner, "content-type": "application/sdp", ...extra,
    },
  }));
  return { env, post, connect, owner };
}

test("the transcription endpoint enforces declared and actual byte limits before contacting the provider", async () => {
  let uploads = 0;
  const { env, post } = await fixture(async () => {
    uploads++;
    return Response.json({ text: "Only this" });
  });
  assert.equal((await post(webm, { "content-length": String(limit + 1) })).status, 413);
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(webm);
      controller.enqueue(new Uint8Array(limit - webm.length));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; },
  });
  assert.equal((await post(stream)).status, 413);
  assert.equal(cancelled, true);
  const whole = new Uint8Array(limit);
  whole.set(webm);
  const result = await post(whole);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { text: "Only this" });
  delete env.OPENAI_API_KEY;
  assert.equal((await post(webm)).status, 503);
  assert.equal(uploads, 1);
});

test("cancellation propagates to the provider, and malformed replies cannot become commands", async () => {
  const controller = new AbortController();
  let signal;
  const { post } = await fixture(async (_, options) => {
    if (signal) return Response.json({ text: ["private"] });
    signal = options.signal;
    controller.abort();
    signal.throwIfAborted();
  });
  const stopped = await post(webm, {}, controller.signal);
  assert.ok(signal.aborted);
  assert.equal(stopped.status, 502);
  const malformed = await post(webm);
  assert.equal(malformed.status, 502);
  assert.doesNotMatch(await malformed.text(), /private/);
});

const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";

test("voice exchange returns only SDP and never exposes a credential to the browser", async () => {
  const calls = [];
  const { owner, connect } = await fixture(async (url, options) => {
    calls.push(url);
    const headers = new Headers(options.headers);
    assert.equal(headers.has("cookie"), false);
    assert.equal(options.redirect, "error");
    if (url.endsWith("/client_secrets")) {
      assert.equal(headers.get("openai-safety-identifier"), owner);
      const { session } = JSON.parse(options.body);
      assert.equal(session.type, "transcription");
      assert.equal(session.audio.input.transcription.model, "gpt-live-transcribe");
      assert.deepEqual(session.audio.input.transcription.languages, ["te"]);
      assert.equal(session.audio.input.turn_detection, null);
      assert.equal(session.tools, undefined);
      return Response.json({ session, value: "temporary", expires_at: Math.floor(Date.now() / 1000) + 30 });
    }
    assert.equal(headers.get("authorization"), "Bearer temporary");
    assert.equal(options.body, offer);
    return new Response("v=0\r\ns=answer\r\n");
  });
  assert.equal((await connect(offer, { "x-screenless-owner": "other" })).status, 403);
  assert.equal((await connect(offer + "m=video 9\r\n")).status, 400);
  const result = await connect(offer, { cookie: "private", "x-screenless-language": "te" });
  assert.equal(result.status, 200);
  assert.equal(await result.text(), "v=0\r\ns=answer\r\n");
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.deepEqual(calls, [
    "https://api.openai.com/v1/realtime/client_secrets",
    "https://api.openai.com/v1/realtime/calls",
  ]);
});

test("invalid sessions and quota failures never advance to SDP exchange", async () => {
  let calls = 0;
  const { env, post, connect } = await fixture(async () => {
    calls++;
    return Response.json({ value: "private", session: { type: "realtime" }, expires_at: Date.now() + 60000 });
  });
  const result = await connect(offer);
  assert.equal(result.status, 502);
  assert.doesNotMatch(await result.text(), /private/);
  env.OPENAI_MONTHLY_BUDGET_USD = "0";
  assert.equal((await post(webm)).status, 429);
  assert.equal((await connect(offer)).status, 429);
  assert.equal(calls, 1);
});

test("transcription settles only the provider's measured duration, and a split header is valid", async () => {
  const { env, post } = await fixture(async (_, { body }) => {
    assert.equal(body.get("model"), "gpt-transcribe");
    assert.equal(body.get("keywords[]"), "Screenless");
    assert.deepEqual(new Uint8Array(await body.get("file").arrayBuffer()), webm);
    return Response.json({ text: "Keep this", usage: { type: "duration", seconds: 2 } });
  });
  env.OPENAI_MONTHLY_BUDGET_USD = "0.005"; // Room for one 60s reservation plus a 2s call.
  const split = new ReadableStream({
    start(controller) {
      controller.enqueue(webm.slice(0, 3));
      controller.enqueue(webm.slice(3));
      controller.close();
    },
  });
  assert.equal((await post(split)).status, 200);
  assert.equal((await post(webm)).status, 200);
});
