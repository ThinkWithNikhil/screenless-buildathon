import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const bundle = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { GET } from "./src/app/api/home/reads/route.ts";
    export { homeReads } from "./src/server/home-reads.ts";
    export { browserOwner } from "./src/server/access.ts";
    export { webTarget } from "./src/lib/web-target.ts";
  ` }, bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "fetch", "console"]);
const today = "2026-12-16";
const now = Date.parse(today + "T03:16:00Z");
const signal = new AbortController().signal;
const globalFeed = {
  tfa: { title: "Autumn", description: "Season between summer and winter", displaytitle: "<em>Autumn</em>" },
  mostread: { date: "2026-12-15Z", articles: [
    { title: "Blue_Moon", rank: 13, description: "An additional full moon" },
    { title: "Cloud", rank: 25, description: "Visible mass of suspended droplets" },
  ] },
  onthisday: [{ text: "An exhibition of modern art opened in London.", year: 1982, pages: [
    { title: "Art_exhibition", thumbnail: { source: "https://example.org" } }, { title: "London" },
  ] }],
};
const chart = { items: [{ year: "2026", month: "12", day: "15", access: "all-access", country: "IN",
  articles: [
    { project: "en.wikipedia", article: "Main_Page", rank: 1 },
    { project: "de.wikipedia", article: "Deutschland", rank: 2 },
    { project: "en.wikipedia", article: "Blue_Moon", rank: 3 },
    { project: "en.wikipedia", article: "Earth", rank: 4 },
  ],
}] };
const labels = { query: { pages: [
  { ns: 0, title: "Earth", description: "Third planet from the Sun" },
  { ns: 0, title: "Blue Moon", description: "An additional full moon" },
  { ns: 0, title: "Unrelated", description: "Not in the chart" },
] } };

function fixture(data = {}) {
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1" };
  const handler = {}, calls = [];
  load(handler, createRequire(import.meta.url), { env }, async (url, options) => {
    const { pathname } = new URL(url);
    calls.push({ url, options });
    const key = pathname.includes("top-per-country") ? "chart" : pathname === "/w/api.php" ? "labels" : "feed";
    const result = data[key] ?? { feed: globalFeed, chart, labels }[key];
    if (typeof result === "function") return result(options.signal);
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : Response.json(result);
  }, { ...console, info() {} });
  return { ...handler.exports, calls };
}

test("regional and worldwide reading uses real measurement dates, source ranks and reader-safe URLs", async () => {
  const { homeReads, calls, webTarget } = fixture();
  const items = await homeReads("IN", signal, now);
  assert.deepEqual(items.map(row => row.title), ["Blue Moon", "Earth", "Autumn", "Art exhibition", "Cloud"]);
  assert.deepEqual(items[0], { title: "Blue Moon", date: "2026-12-15", kind: "regional", country: "IN", rank: 3,
    description: "An additional full moon", url: "https://en.wikipedia.org/wiki/Blue_Moon" });
  assert.equal(items.at(-1).date, "2026-12-15");
  assert.equal(items.at(-1).rank, 25);
  assert.equal(items[3].year, 1982);
  assert.equal(items[3].date, today);
  assert.equal(items[3].description, globalFeed.onthisday[0].text);
  for (const item of items) assert.equal(webTarget(item.url).kind, "article");
  assert.doesNotMatch(JSON.stringify(items), /example\.org|<em>|thumbnail/);
  assert.equal(calls.length, 3);
  assert.equal(new URL(calls[2].url).searchParams.get("titles"), "Blue Moon|Earth");
  assert.ok(calls.some(c => c.url.endsWith("featured/2026/12/16")));
  assert.ok(calls.some(c => c.url.endsWith("top-per-country/IN/all-access/2026/12/15")));
  for (const { options } of calls) {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(Object.keys(options.headers).sort(), ["Accept", "User-Agent"]);
  }
  assert.deepEqual(await homeReads("IN", signal, now), items);
  assert.equal(calls.length, 3);
  const global = await homeReads(null, signal, now);
  assert.equal(global.find(item => item.title === "Blue Moon").rank, 13);
  assert.ok(global.every(item => !item.country));
  assert.equal(calls.length, 3);
});

test("a single bounded batch enriches the top 20 regional titles and uses complete openings from each source", async () => {
  const titles = Array.from({ length: 26 }, (_, i) => "Island " + (i + 1));
  const sentence = "The island is connected to a coastal town by a 2.5 km bridge.";
  const featured = "Autumn marks the transition from summer to winter in temperate regions.";
  const popular = "A blue moon is an extra full moon within the same month.";
  const { homeReads, calls } = fixture({
    chart: { items: [{ ...chart.items[0], articles: titles.map((article, i) => ({
      project: "en.wikipedia", article, rank: i + 1,
    })) }] },
    labels: { query: { pages: titles.map(title => ({
      ns: 0, title, description: "Island in India", extract: sentence + " A second sentence.",
    })).reverse() } },
    feed: { tfa: { title: "Autumn", extract: featured + "\nA second sentence." },
      mostread: { date: "2026-12-15Z", articles: [
        { title: "Blue_Moon", rank: 13, description: "An additional full moon", extract: popular + " More detail." },
      ] } },
  });
  const items = await homeReads("IN", signal, now);
  assert.equal(calls.length, 3);
  const params = new URL(calls[2].url).searchParams;
  assert.equal(params.get("prop"), "description|extracts|pageimages");
  assert.equal(params.get("pilicense"), "free");
  assert.equal(params.get("exintro"), "1");
  assert.equal(params.get("explaintext"), "1");
  assert.equal(params.get("exlimit"), "20");
  assert.deepEqual(params.get("titles").split("|"), titles.slice(0, 20));
  assert.equal(items.length, 22);
  assert.deepEqual(items.slice(0, 20).map(row => row.title), titles.slice(0, 20));
  assert.ok(items.slice(0, 20).every(row => row.description === sentence));
  assert.deepEqual(items.slice(-2).map(row => row.description), [featured, popular]);
});

test("fragments, abbreviations, unsafe text and lengthy intros never get clipped into Home copy", async () => {
  const description = "Island off the coast of India";
  const unusable = [
    "The coastal island is connected by an unfinished bridge...",
    "The coastal island is connected by an unfinished bridge",
    "The coastal island was discovered by Dr. Smith and his team.",
    "The coastal island has an <em>unusually</em> large flock of birds.",
    "The coastal island (named for a historic city. More text.",
    "The coastal island has a large flock of birds[12].",
    "The coastal island is known for " + "many ".repeat(46) + "species.",
  ];
  const { homeReads } = fixture({ feed: { mostread: { date: "2026-12-15Z", articles: [
    ...unusable.map((extract, i) => ({ title: "Island " + i, rank: i + 1, description, extract })),
    { title: "Town", rank: 20, description, extract: "The town was the site of a deadly attack." },
    { title: "City", rank: 21, description: "Site of a bombing", extract: "The city is surrounded by an old wall." },
    { title: "Beach", rank: 22, description, extract: "The beach was the site of a massacre " + "many ".repeat(50) + "years ago." },
  ] } } });
  const items = await homeReads(null, signal, now);
  assert.equal(items.length, unusable.length);
  assert.ok(items.every(row => row.description === description));
});

test("invalid countries skip regional requests, cached results expire with the UTC day", async () => {
  const { homeReads, calls } = fixture();
  for (const region of ["US?token=X", "XX", "ZZ", "T1", "IN,US", null, ""]) {
    const items = await homeReads(region, signal, now);
    assert.deepEqual(items.map(i => i.kind), ["featured", "anniversary", "popular", "popular"]);
  }
  assert.equal(calls.length, 1);
  const next = await homeReads(null, signal, now + 86400000);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.endsWith("2026/12/17"));
  assert.ok(next.every(row => row.kind !== "popular"));
  await assert.rejects(homeReads("IN", AbortSignal.abort(), now), { name: "AbortError" });
  assert.equal(calls.length, 2);
});

test("an upstream error or mismatched ranking never masquerades as regional evidence", async () => {
  for (const failure of [new Error("network"), new Response("", { status: 503 }),
    { items: [{ ...chart.items[0], country: "US" }] }, { items: [{ ...chart.items[0], day: "14" }] }]) {
    const rows = await fixture({ chart: failure }).homeReads("IN", signal, now);
    assert.equal(rows.length, 4);
    assert.ok(rows.every(row => row.country === undefined));
  }
  const regional = await fixture({ feed: new Error("timeout") }).homeReads("IN", signal, now);
  assert.deepEqual(regional.map(i => i.country), ["IN", "IN"]);
  const over = Response.json({ invalid: "x".repeat(1024 * 1024) });
  assert.deepEqual(await fixture({ feed: over }).homeReads(null, signal, now), []);
});

test("ready regional results cut off a stalled optional feed without caching that cancellation",
  { timeout: 3000 }, async () => {
    const titles = Array.from({ length: 8 }, (_, i) => "Regional " + i);
    let attempts = 0;
    const { homeReads, calls } = fixture({
      chart: { items: [{ ...chart.items[0], articles: titles.map((article, i) => ({
        project: "en.wikipedia", article, rank: i + 1,
      })) }] },
      labels: { query: { pages: titles.map(title => ({ title, ns: 0, description: "A city in India" })) } },
      feed: signal => ++attempts > 1 ? Response.json(globalFeed) : new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    });
    assert.deepEqual((await homeReads("IN", signal, now)).map(row => row.title), titles);
    assert.equal(calls.length, 3);
    const next = await homeReads("IN", signal, now);
    assert.equal(calls.length, 4);
    assert.equal(next[0].kind, "regional");
    assert.ok(next.some(row => row.kind === "featured"));
  });

test("a warm global feed provides a bounded fallback if the country chart stalls",
  { timeout: 4000 }, async () => {
    const { homeReads, calls } = fixture({
      chart: signal => new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
    });
    const global = await homeReads(null, signal, now);
    assert.deepEqual(await homeReads("IN", signal, now), global);
    assert.equal(calls.length, 2);
  });

test("unsafe article titles, malformed descriptions, and unsuitable items are dropped", async () => {
  const feed = {
    tfa: { title: "Space", description: "<b>unsuitable</b>" },
    onthisday: [{ year: 2050, pages: [{ title: "Space" }], text: "An event in the future" }],
    mostread: { date: "2026-12-15Z", articles: [
      ...["Special:Browse", "../elsewhere", "A|B", "Title\u202e", "List_of_animals", "Main_Page",
        "Deaths_in_2026", "Murder_in_town", "A?query", "É".repeat(150)]
        .map(title => ({ title, rank: 3, description: "Never show" })),
      { title: "Moon", rank: 0, description: "Invalid rank" },
      { title: "Stars", rank: 58, description: "Click www.example.org" },
      { title: "Hawaiʻi", description: "A Pacific island", rank: 99 },
    ] },
  };
  const { homeReads, webTarget } = fixture({ feed });
  const rows = await homeReads(null, signal, now);
  assert.equal(rows.length, 1);
  assert.equal(webTarget(rows[0].url).article, "Hawaiʻi");
});

test("reads require the current owner, accept no query, and never forward a profile or session", async () => {
  const { GET, calls, browserOwner } = fixture();
  const owner = await browserOwner("local-development");
  const read = (who, query = "") => GET(new Request("http://localhost:3000/api/home/reads" + query, {
    headers: { host: "localhost:3000", cookie: "private=value", ...(who && { "x-screenless-owner": who }) },
  }));
  assert.equal((await read("wrong")).status, 403);
  assert.equal((await read()).status, 403);
  assert.equal((await read(owner, "?city=Bengaluru")).status, 400);
  assert.equal(calls.length, 0);
  const result = await read(owner);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("Cache-Control"), /no-store/);
  assert.equal(calls.length, 1);
  assert.ok((await result.json()).items.length > 0);
  assert.doesNotMatch(JSON.stringify(calls), /private|local-development|profile|cookie|Bengaluru/);
  assert.equal(JSON.stringify(calls).includes(owner), false);
});
