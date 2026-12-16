import assert from "node:assert/strict";
import test from "node:test";
import { visualWebSearch } from "../src/lib/tools/visual-search.ts";

const base = Object.freeze({
  name: "web_search",
  inputSchema: { query: "string" },
  description: "Cite the URLs you use.",
  execute: async () => { throw new Error("query is required."); },
});
const url = "https://example.org/venue";
const image = "https://photos.example.org/courtyard.jpg?width=640";

test("the visual web tool reuses the existing query and source without an extra search", async () => {
  const requests = [];
  const results = [
    { title: "Venue", text: "North entrance", url, image, favicon: "favicon.ico" },
    { title: "Transit", url: "https://example.org/train", text: "Exit 4" },
  ];
  const web = async (...args) => { requests.push(args); return { results }; };
  const tool = visualWebSearch({ web }, base);
  assert.equal(tool.name, base.name);
  assert.equal(tool.inputSchema, base.inputSchema);
  assert.match(tool.description, /Cite the URLs/);
  const { signal } = new AbortController();
  const response = await tool.execute({ query: "  venue hours  ", location: "Private" }, { signal });
  assert.deepEqual(requests, [[{ query: "venue hours" }, { signal }]]);
  assert.deepEqual(JSON.parse(response), [
    { title: "Venue", text: "North entrance", url, imageUrl: image, pageUrl: url },
    results[1],
  ]);
  assert.equal(results[0].pageUrl, undefined);
});

test("only complete public HTTPS pairs are offered to the model alongside the source text", async () => {
  const invalid = ["http://example.org", "https://host.local", "https://127.0.0.1",
    "https://user@example.org", "/relative", "data:image/png,foo", undefined];
  const results = invalid.flatMap(value => [{ url, image: value }, { url: value, image }])
    .map(item => ({ ...item, title: "Page", text: "A fact" }));
  const tool = visualWebSearch({ web: async () => ({ results }) }, base);
  const records = JSON.parse(await tool.execute({ query: "fact" }));
  assert.equal(records.length, results.length);
  for (const record of records) {
    assert.equal(record.text, "A fact");
    assert.ok(!("imageUrl" in record || "pageUrl" in record || "image" in record));
  }
});

test("query validation, framework cancellation and gateway errors are preserved", async () => {
  const { signal } = new AbortController();
  const failure = new Error("Search unavailable");
  let calls = 0;
  const tool = visualWebSearch({ web: async (_, options) => {
    calls++;
    assert.equal(options.signal, signal);
    throw failure;
  } }, base);
  await assert.rejects(tool.execute({ query: " " }), /query is required/);
  await assert.rejects(tool.execute({ query: "bridge" }, { abortSignal: signal }), error => error === failure);
  assert.equal(calls, 1);
});
