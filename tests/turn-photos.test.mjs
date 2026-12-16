import assert from "node:assert/strict";
import test from "node:test";
import { TurnPhotos } from "../src/server/turn-photos.ts";
import { visualImageSearch, visualWebSearch } from "../src/lib/tools/visual-search.ts";

const base = {
  name: "image_search", inputSchema: { query: "string" }, description: "Search.",
  execute: async () => { throw Error("query is required"); },
};
const mint = {
  title: "Fresh mint tea (recipe)",
  imageUrl: "https://photo.example.org/drink(1).jpg?x=20&size=2",
  pageUrl: "https://example.org/mint",
};
const rose = {
  title: "Rose tea", imageUrl: "https://photo.example.org/rose.jpg", pageUrl: "https://example.org/rose",
};
const tea = 'root = Col([Title("Mint tea"), Recipe("5 min","2",["Fresh mint"],["Steep (briefly)"])])';

test("the image tool emits only paired public references and makes one cancellable request per turn", async () => {
  const requests = [];
  const { signal } = new AbortController();
  const photos = new TurnPhotos();
  const tool = visualImageSearch({ images: async (...args) => {
    requests.push(args);
    return { results: [
      { ...mint, imageUrl: "http://example.org/insecure", thumbnailUrl: mint.imageUrl },
      { ...mint, imageUrl: "https://localhost/a" },
      { ...rose, pageUrl: "https://host.local/x" },
      { ...rose, pageUrl: "https://user@example.org/rose" },
      rose,
    ] };
  } }, base, photos.reference);
  await assert.rejects(tool.execute({ query: " " }), /query is required/);
  const [one, two] = await Promise.all([
    tool.execute({ query: " mint tea ", location: "Private" }, { abortSignal: signal }),
    tool.execute({ query: "tea" }),
  ]);
  assert.deepEqual(requests.map(([input]) => input), [{ query: "mint tea" }]);
  assert.ok(requests[0][1].signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(one), [
    { title: mint.title, imageUrl: "photo:1", pageUrl: "source:1" },
    { title: rose.title, imageUrl: "photo:2", pageUrl: "source:2" },
  ]);
  assert.equal(two, "[]");
  assert.match(photos.resolve(tea), /drink\(1\)\.jpg/);
});

test("a web result can illustrate an exact subject without a second lookup, aliases or a copied URL", async () => {
  const photos = new TurnPhotos();
  const web = async () => ({ results: [{ title: mint.title, url: mint.pageUrl, image: mint.imageUrl }] });
  const data = await visualWebSearch({ web }, base, photos.reference).execute({ query: "mint tea" });
  assert.ok(!data.includes(mint.imageUrl));
  assert.ok(data.includes(mint.pageUrl));
  const result = photos.resolve(tea);
  assert.ok(result.includes(mint.imageUrl) && result.includes(mint.pageUrl));
  assert.match(result, /"alt":"Mint tea"/);
  assert.equal(new TurnPhotos().resolve(tea), tea);
  for (const title of ["Green tea", "Mint", "Tea", "Mint teas"]) {
    const other = tea.replace("Mint tea", title);
    assert.equal(photos.resolve(other), other);
  }
});

test("only source fields change, never quoted code, active bindings or unrelated private records", () => {
  const photos = new TurnPhotos();
  photos.reference(mint);
  photos.reference(rose);
  for (const source of [
    'root = Col([Text("Spotlight(\\"Name\\", [], \\"photo:1\\")")])',
    'root = Col([Title("Mint tea"), Spotlight($summary,[])])',
    'root = Col([Title("Mint tea"), Spotlight("ok",[],null)])',
    'root = Col([PersonalPick("idea","Mint tea","private note")])',
    'root = Col([Image("photo:4","No result")])',
    'root = Col([Title("Mint tea"), Compare({name:"Mint tea"}, {name:"Lemon tea"}, [])])',
  ]) assert.equal(photos.resolve(source), source);
  const code = 'root = Col([Scene("update",3,"medium"), Title("థాయ్ టీ"), Spotlight("Tea",[],"photo:2",null,"టీ"), Button("Go",@ToAssistant("photo:2"))])';
  const result = photos.resolve(code);
  assert.ok(result.includes('Spotlight("Tea",[],"' + rose.imageUrl + '","' + rose.pageUrl + '","టీ")'));
  assert.ok(result.endsWith(', Button("Go",@ToAssistant("photo:2"))])'));
  assert.doesNotMatch(result, /mint/);
});

test("recipes, picks, comparisons, stops and gallery references resolve to their own pairs", () => {
  const photos = new TurnPhotos();
  photos.reference(mint);
  photos.reference(rose);
  for (const component of [
    'PersonalPick("food","Rose tea","Warm drink")',
    'Recipe("5 min","2",["Petals"],["Steep"], {imageUrl:"photo:2",alt:"Tea"},"Ingredients")',
    'Sequence([{title:"Tea",label:"9",imageUrl:"photo:2"}])',
    'Compare({name:"Mint tea"}, {name:"Rose tea"}, [{label:"Cups", left:1, right:2}])',
    'Image("photo:2", "Tea"), Link("Source","source:2")',
  ]) {
    const result = photos.resolve("root = Col([" + component + "])");
    assert.ok(result.includes(rose.imageUrl) && result.includes(rose.pageUrl), result);
    assert.doesNotMatch(result, /photo:|source:/);
    assert.equal(result.includes(mint.imageUrl), component.startsWith("Compare"));
    assert.equal(photos.resolve(result), result);
  }
});

test("an optional lookup may expire, but the parent cancellation and a gateway failure still propagate", async t => {
  const deadline = new AbortController();
  const parent = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const tool = () => visualImageSearch({ images: async (_, { signal }) => {
    signal.throwIfAborted();
    throw new Error("Gateway refusal");
  } }, base, new TurnPhotos().reference);
  const call = () => tool().execute({ query: "mint tea" }, { signal: parent.signal });
  await assert.rejects(call(), /Gateway refusal/);
  deadline.abort();
  assert.equal(await call(), "[]");
  parent.abort(new Error("Stopped"));
  await assert.rejects(call(), /Stopped/);
});

test("a verified web lead shortens the image deadline and an empty lookup cannot trigger prose repair", async t => {
  const timeouts = [];
  t.mock.method(AbortSignal, "timeout", ms => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  const prose = 'root = Col([Scene("append",null,"medium"), Title("Mint tea"), Text("Steep fresh leaves.")])';
  for (const image of [undefined, "http://localhost/image", mint.imageUrl]) {
    const photos = new TurnPhotos();
    const web = async () => ({ results: [{ title: mint.title, url: mint.pageUrl, image }] });
    await visualWebSearch({ web }, base, photos.reference, photos.record).execute({ query: "mint tea" });
    const search = visualImageSearch({ images: async () => ({ results: [] }) }, base, photos.reference, photos.record);
    assert.equal(await search.execute({ query: "mint tea" }), "[]");
    assert.equal(photos.finish(prose), prose);
  }
  assert.deepEqual(timeouts, [12000, 12000, 3500]);
});

test("a backup comes only from the same public search hit and stays out of inference", async () => {
  for (const thumbnailUrl of [mint.imageUrl, "https://localhost/private", "https://images.example.org/preview.jpg"]) {
    const photos = new TurnPhotos();
    const search = { images: async () => ({ results: [{ ...mint, thumbnailUrl }] }) };
    const reply = await visualImageSearch(search, base, photos.reference).execute({ query: "mint tea" });
    assert.ok(!reply.includes(thumbnailUrl));
    const ok = thumbnailUrl.endsWith("preview.jpg");
    for (const program of [tea, 'root = Col([Title("Mint tea"), Spotlight("Mint", [], "photo:1")])']) {
      const resolved = photos.resolve(program);
      assert.ok(resolved.includes(mint.imageUrl) && resolved.includes(mint.pageUrl));
      assert.equal(resolved.split(thumbnailUrl).length - 1, Number(ok || thumbnailUrl === mint.imageUrl));
      assert.equal(photos.resolve(resolved), resolved);
    }
  }
});

test("one photo story keeps only distinct real source pairs and rewrites thumbnail and source for each", () => {
  const photos = new TurnPhotos();
  photos.reference({ ...mint, thumbnailUrl: "https://images.example.org/thumb.jpg" });
  photos.reference(rose);
  const story = 'root = Col([Title("Tea"), PhotoStory([' +
    '{imageUrl:"photo:1", pageUrl:"https://bad.example.org", thumbnailUrl:"https://bad.example.org/b",alt:"Mint",caption:"Green leaves"},' +
    '{imageUrl:"photo:2",alt:"Petals"}, {imageUrl:"photo:1",alt:"Duplicate"}, {imageUrl:"photo:9",alt:"Missing"}])])';
  const saved = photos.finish(story);
  for (const expected of ["Green leaves", mint.pageUrl, mint.imageUrl, rose.pageUrl, rose.imageUrl, "thumb.jpg"]) {
    assert.ok(saved.includes(expected));
  }
  assert.doesNotMatch(saved, /bad\.example|photo:|source:|Missing|Duplicate/);
  assert.equal(photos.resolve(saved), saved);
});

test("prose repair requires an image call, a literal heading and an exact subject, with no action changes", async () => {
  const photos = new TurnPhotos();
  const text = 'root = Col([Scene("append",null,"medium"), Title("Mint tea"), Text("Steep fresh leaves.")])';
  photos.reference(mint);
  assert.equal(photos.finish(text), text);
  const search = visualImageSearch({ images: async () => ({results: [mint]}) }, base, photos.reference, photos.record);
  await search.execute({ query: "mint tea" });
  assert.match(photos.finish(text), /Title\("Mint tea"\), PhotoStory\(.*"alt":"Mint tea".*Text\("Steep fresh leaves\."/);
  for (const code of [text.replace("Mint tea", "Tea"), text.replace("Mint tea", "Mint julep"), text.replace("append", "update"),
    text.replace('"Steep fresh leaves."', "$tea"), text.replace("Text(", "Button(")]) {
    assert.equal(photos.finish(code), code);
  }
  assert.throws(() => photos.finish(text, AbortSignal.abort()));
});

test("duplicate image calls share a result, discard tiny tracking images and ignore contact queries", async () => {
  const photos = new TurnPhotos();
  let calls = 0;
  const gateway = { images: async () => {
    calls++;
    return { results: [
      { ...rose, width: 1, height: 1 }, { ...rose, mimeType: "text/html" },
      { ...rose, imageUrl: "https://photo.example.org/file.exe" },
      { ...rose, width: 4000, height: 130 }, mint, mint,
    ] };
  } };
  const search = visualImageSearch(gateway, base, photos.reference, photos.record);
  for (const query of ["a@example.com", "https://private.example.org/abc", "555 111 2222", "token\nsecret", "x".repeat(181)]) {
    assert.equal(await search.execute({ query }), "[]");
  }
  assert.equal(calls, 0);
  const hits = await Promise.all(["Mint tea", "mint  Tea", "mint tea"].map(query => search.execute({query})));
  assert.equal(calls, 1);
  assert.equal(new Set(hits).size, 1);
  assert.deepEqual(JSON.parse(hits[0]).map(hit => hit.title), [mint.title]);
});

test("aggregate diagnostics distinguish missing searches, empty results, rejection, disuse and success", async t => {
  const logs = [];
  const previous = process.env.SCREENLESS_VISUAL_METRICS;
  process.env.SCREENLESS_VISUAL_METRICS = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.SCREENLESS_VISUAL_METRICS;
    else process.env.SCREENLESS_VISUAL_METRICS = previous;
  });
  t.mock.method(console, "debug", data => logs.push(JSON.parse(data)));
  for (const [results, card, stage] of [[null, tea, "no-search"], [[], tea, "no-results"],
    [[{...mint, imageUrl:"https://localhost/private"}], tea, "rejected"],
    [[rose], tea, "unused"], [[mint], tea, "paired"]]) {
    const photos = new TurnPhotos();
    if (results) await visualImageSearch({images: async () => ({ results })}, base, photos.reference, photos.record)
      .execute({ query: "private phrase" });
    photos.finish(card);
    assert.equal(logs.at(-1).stage, stage);
    assert.deepEqual(logs.at(-1).selected, ["Recipe"]);
  }
  assert.doesNotMatch(JSON.stringify(logs), /Mint tea|private|example|https|Steep/i);
});
