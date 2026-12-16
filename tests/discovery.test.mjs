import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const code = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { discover } from "./src/server/discovery";
    export { commonsImage } from "./src/server/home-reads";
  ` },
  format: "cjs", platform: "node", packages: "external", bundle: true, write: false,
}).outputFiles[0].text;
const load = compileFunction(code, ["module", "require", "process", "Date", "fetch", "console"]);
const topic = "Architecture";
const start = Date.UTC(2026, 11, 16, 11);
const day = 86400000;
const asset = "/wikipedia/commons/thumb/1/1a/Modern_Building.jpg/640px-Modern_Building.jpg";
const thumb = { source: "https://thumb.wikimedia.org" + asset + "?utm_campaign=featured&utm_source=reader",
  width: 640, height: 480 };
const page = { title: "Modern architecture", index: 1, ns: 0, description: "A style of building design",
  thumbnail: thumb, pageid: 1000, canonicalurl: "https://untrusted.example" };
const paper = { DOI: "10.1010/AB-29", type: "journal-article", title: ["Architecture in urban spaces"],
  "container-title": ["Journal of Design"], published: { "date-parts": [[2026,12,15]] },
  author: [{ name: "unused author" }], abstract: "unused private field" };
const ranking = [{ index: 1, presentation: "feature" }, { index: 0, presentation: "feature" }];
const model = picks => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ picks }) } }],
  usage: { prompt_tokens: 450, completion_tokens: 80 } });

function fixture(t) {
  const calls = [], logs = [], capture = data => logs.push(JSON.parse(data));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync("migrations/0001_auth.sql", "utf8"));
  const state = { wiki: [page], papers: [paper], reply: model(ranking), time: start, allowed: true };
  const env = { SCREENLESS_AUTH: "customer", THESYS_API_KEY: "test-key" };
  const ctx = {
    userId: "private-subject", current: async () => state.allowed,
    db: { prepare: query => ({ bind: (...values) => ({
      first: async column => db.prepare(query).get(...values)?.[column] ?? null,
      run: async () => db.prepare(query).run(...values),
    }) }) },
    memories: ["private-memory"], accounts: ["private-calendar"],
  };
  const spend = () => db.prepare("SELECT count FROM usage_window WHERE key='openai:2026-12:background'").get()?.count ?? 0;
  const fetcher = async (raw, options) => {
    const url = new URL(raw);
    calls.push({ url, options });
    if (url.origin === "https://en.wikipedia.org") {
      if (state.wait) await state.wait;
      if (!state.wiki) throw Error("Unavailable");
      return Response.json({ query: { pages: state.wiki } });
    }
    if (url.origin === "https://api.crossref.org") {
      if (!state.papers) return new Response(null, { status: 503 });
      return Response.json({ message: { items: state.papers } });
    }
    if (url.origin === "https://api.thesys.dev") return Response.json(state.reply);
    throw Error("Unrecognized request");
  };
  const compiled = {};
  load(compiled, createRequire(import.meta.url), { env }, class extends Date { static now() { return state.time; } },
    fetcher, { info: capture, warn: capture });
  return { state, ctx, calls, logs, spend, env, commonsImage: compiled.exports.commonsImage,
    run: (query = topic) => compiled.exports.discover(query, new AbortController().signal, ctx),
    curation: () => calls.filter(call => call.url.hostname === "api.thesys.dev") };
}

test("only a verified Commons thumbnail and its own credit survive, tracking never reaches the renderer", t => {
  const { commonsImage } = fixture(t);
  const canonical = "https://upload.wikimedia.org" + asset;
  for (const source of [canonical, thumb.source, canonical + "?utm_content=unused"])
    assert.deepEqual(commonsImage({ ...thumb, source }), {
      imageUrl: canonical, imageSource: "https://commons.wikimedia.org/wiki/File:Modern_Building.jpg",
    });
  for (const source of [
    canonical + "?tracking=1", thumb.source + "&private=details", canonical + "#fragment",
    "https://thumb.wikimedia.org.invalid" + asset, "https://user@thumb.wikimedia.org" + asset,
    canonical.replace("commons", "en"), canonical.replace("1a/", "2a/"),
    canonical.replace("640px-Modern", "640px-Other"), canonical.replaceAll("jpg","svg"),
    canonical.replaceAll("Modern", "image%2FModern"), canonical.replaceAll("Modern", "image%252FModern"),
    canonical.replaceAll("Modern", "Nudity"),
  ]) assert.deepEqual(commonsImage({ ...thumb, source }), {});
  for (const dimensions of [{ width: 0 }, { width: 1800 }, { height: 1 }, { height: 2500 }, { width: "640" }])
    assert.deepEqual(commonsImage({ ...thumb, ...dimensions }), {});
});

test("topic research sends only public query fields, curates evidence by index and logs anonymous counts", async t => {
  const f = fixture(t);
  f.ctx.previous = [{ topic: "Other", title: "private-history" }];
  const result = await f.run();
  assert.equal(f.calls.length, 3);
  assert.deepEqual(result.map(r => [r.title, r.presentation]), [
    [page.title, "feature"], [paper.title[0], "regular"],
  ]);
  assert.equal(result[0].imageUrl, "https://upload.wikimedia.org" + asset);
  assert.equal(result[1].url, "https://doi.org/10.1010/ab-29");
  assert.equal(result[1].description, paper["container-title"][0]);
  assert.ok(result.every(r => r.kind === "discovery" && r.topic === topic && r.date === "2026-12-16"));
  assert.ok(f.spend() > 0);
  for (const { url, options } of f.calls) {
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.doesNotMatch(JSON.stringify([url.href, options]), /private-|unused author|unused private field|untrusted\.example/);
    if (url.hostname === "api.thesys.dev") {
      const request = JSON.parse(options.body);
      assert.equal(request.tools, undefined);
      const data = JSON.parse(request.messages[1].content);
      assert.deepEqual(Object.keys(data).sort(), ["candidates","topic"]);
      assert.equal(data.topic, topic);
      assert.deepEqual(data.candidates[1], { title: page.title, source: page.description, format: "reference", picture: true });
      assert.doesNotMatch(request.messages[1].content, /https|10\.1010|utm_|wikimedia/);
    } else {
      assert.equal(options.credentials, "omit");
      assert.deepEqual(Object.keys(options.headers).sort(), ["Accept", "User-Agent"]);
      assert.equal(url.searchParams.get(url.hostname === "api.crossref.org" ? "query.title" : "gsrsearch"), topic);
      if (url.hostname === "en.wikipedia.org") assert.equal(url.searchParams.get("pilicense"), "free");
    }
  }
  assert.doesNotMatch(JSON.stringify(f.logs), /private|Architecture|wiki|Design|utm_|test-key/i);
});

test("a pause before or during the source fetch prevents any subsequent model request", async t => {
  const f = fixture(t);
  for (const input of ["x@example.test","http://example.test", "x".repeat(53), "123", "new\nline"]) assert.deepEqual(await f.run(input), []);
  f.state.allowed = false;
  assert.deepEqual(await f.run(), []);
  assert.equal(f.calls.length,0);
  f.state.allowed = true;
  const wait = Promise.withResolvers();
  f.state.wait = wait.promise;
  const pending = f.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length,2);
  f.state.allowed = false;
  wait.resolve();
  assert.deepEqual(await pending,[]);
  assert.equal(f.curation().length,0);
  assert.equal(f.spend(),0);
});

test("a pause after reserving spend releases the unused allowance before curation",async t => {
  const f = fixture(t);
  f.ctx.current = async () => !f.spend();
  assert.deepEqual(await f.run(),[]);
  assert.equal(f.curation().length,0);
  assert.equal(f.spend(),0);
});

test("matching evidence reuses the previously approved selection and a new source changes the batch",async t => {
  const f = fixture(t);
  f.ctx.previous = await f.run();
  const paid = f.spend();
  f.state.time += day;
  const next = await f.run();
  assert.equal(f.curation().length,1);
  assert.equal(f.spend(),paid);
  assert.equal(next[0].date,"2026-12-17");
  assert.equal(next[0].batch,f.ctx.previous[0].batch);
  assert.equal(f.logs.at(-1).reused,true);
  f.state.wiki = [{ ...page, description: "A new public source description" }];
  const changed = await f.run();
  assert.equal(f.curation().length,2);
  assert.notEqual(changed[0].batch,next[0].batch);
  assert.ok(f.spend() > paid);
});

test("an exhausted research budget still permits source-backed results without a model call",async t => {
  const f = fixture(t);
  f.env.OPENAI_BACKGROUND_BUDGET_USD = "0";
  const rows = await f.run();
  assert.equal(f.curation().length,0);
  assert.equal(f.spend(),0);
  assert.equal(rows[0].imageUrl,"https://upload.wikimedia.org" + asset);
  assert.equal(rows[1].url,"https://doi.org/10.1010/ab-29");
  assert.ok(rows.every(r => !r.presentation));
});

test("invalid ranking, injected output, refusal and truncated completions cannot overwrite a source",async t => {
  const f = fixture(t);
  const first = ranking[0];
  for (const response of [
    model([first, first]), model([{ ...first, index: 11 }]), model([{ ...first, title:"injected", url: "https://unknown.invalid/" }]),
    model([{ ...first, presentation: "execute" }]),
    { choices: [{ ...model(ranking).choices[0], finish_reason: "length" }] },
    { choices: [{ finish_reason: "stop", message: { refusal: "no", content: "not JSON" } }] },
  ]) {
    f.state.reply = response;
    const results = await f.run();
    assert.deepEqual(results.map(r => r.title), [page.title, paper.title[0]]);
    assert.ok(results.every(r => !r.presentation));
    assert.doesNotMatch(JSON.stringify(results), /injected|unknown\.invalid/);
  }
  f.state.reply = model([]);
  assert.deepEqual(await f.run(),[]);
});

test("dates, DOI, publication types and topical match are checked before curation",async t => {
  const f = fixture(t);
  f.state.wiki = [];
  f.state.papers = [
    ...[[2026,10,16], [2026,12,17], [2026,11,31], [2026,10]].map(parts => ({ ...paper, published: { "date-parts": [parts] } })),
    { ...paper, type: "book" }, { ...paper, DOI: "javascript:wrong" }, { ...paper, title: ["Completely unrelated"] },
    { ...paper, title: ["Architecture <a href>"] }, paper, paper,
  ];
  const results = await f.run();
  assert.equal(results.length,1);
  assert.equal(results[0].publishedAt,"2026-12-15");
  assert.equal(f.curation().length,0);
  f.ctx.previous = results;
  f.state.time += 61*day;
  f.state.papers = [paper];
  assert.deepEqual(await f.run(),[]);
  f.state.wiki = null;
  f.state.papers = null;
  await assert.rejects(f.run(), /Research unavailable/);
  f.state.wiki = [page];
  const partial = await f.run();
  assert.deepEqual(partial.map(r => r.title),[page.title]);
  assert.equal(f.logs.at(-1).partial,true);
});
