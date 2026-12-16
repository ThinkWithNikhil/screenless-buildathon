import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: [
      'export * from "./src/screen/space-index";',
      'export { RecentSpaces } from "./src/screen/spaces";',
      'export { HostContext } from "./src/screen/context";',
    ].join("\n"),
  },
  platform: "node", format: "cjs", jsx: "automatic", packages: "external",
  bundle: true, write: false, outfile: "spaces-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { cardHeading, cardPreview, cardShape, createSpaceIndex, groupSpaces, RecentSpaces, HostContext } = compiled.exports;

function card(threadId, program, index = 0) {
  return { id: threadId + ":" + index, threadId, program, index, question: "Private question?", state: { $name: "Value" } };
}

test("space labels use only reachable static headings and suppress echoed requests", () => {
  const read = program => cardHeading(card("sample", program));
  assert.equal(read('root = Col([Scene("append"), Row([Title("  New    routes   ")])])'), "New routes");
  assert.equal(read('root = Col([Mosaic([Col([Title("First")]), Col([Title("Second")])])])'), "First");
  for (const program of [
    'root = Col([Text("No title")])\norphan = Title("Unused")',
    'root = Col([Popover("Open", [Title("Hidden")])])',
    'root = Col([Input($name), Title($name)])\n$name = "Private"',
    'root = Col([Title("PRIVATE question")])',
    'root = Col([Title("unfinished',
    'invalid',
  ]) assert.equal(read(program), undefined, program);
  assert.equal(read('root = Col([Title("' + "q".repeat(90) + '")])').length, 72);
});

test("visible carousel slides and panels earn room independently of the screen size", () => {
  const shape = program => cardShape(card("sample", program));
  assert.equal(shape('root = Col([Scene("append", null, "small"), Text("Example Mosaic([])")])'), "small");
  assert.equal(shape('root = Col([Text("Quick view")])\norphan = Carousel([Text("Unused")])'), "small");
  assert.equal(shape('root = Col([Card([Carousel([Text("A"), Text("B")])])])'), "medium");
  assert.equal(shape('root = Col([Scene("append", null, "full"), Carousel([Text("A")])])'), "medium");
  assert.equal(shape('root = Col([Mosaic([Col([Title("First")]), Col([Title("Second")])])])'), "wide");
  assert.equal(shape('root = Col([Mosaic([Col([ControlPanel("timers")]), Col([ControlPanel("sounds")])])])'), "full");
});

test("compact hints are respected, larger ones must fit the visible content", () => {
  const shape = body => cardShape(card("sample", "root = Col([" + body + "])"));
  for (const size of ["small", "medium", "wide", "full"]) {
    assert.equal(shape('Scene("append", null, "' + size + '"), Text("Brief")'), "small");
    const media = size === "full" ? "wide" : size;
    assert.equal(shape('Scene("append", null, "' + size + '"), Video("M7lc1UVf-VE")'), media);
    assert.equal(shape('Scene("append", null, "' + size + '"), Link("Watch","https://youtu.be/M7lc1UVf-VE")'), media);
  }
  assert.equal(shape('Title("Tea"), TimerProposal("Tea", 120)'), "small");
  assert.equal(shape('Markdown("' + "hello ".repeat(45) + '")'), "medium");
  assert.equal(shape('Table(["A","B"], [["one","two"]])'), "medium");
  assert.equal(shape('Scene("append", null, "wide"), Carousel([Text("A"), Text("B"), Text("C")])'), "gallery");
  assert.equal(shape('Scene("append", null, "medium"), Carousel([Text("A"), Text("B"), Text("C")])'), "medium");
});

test("explicit requests can enlarge even sparse content, without trusting form answers or negative requests", () => {
  const answer = card("sample", 'root = Col([Scene("update", 1, "full"), Readout(42)])');
  const shape = question => cardShape({ ...answer, question });
  assert.equal(shape("Show this full width"), "full");
  assert.equal(shape("Make this card wider"), "full");
  assert.equal(shape("Don't make this card wider"), "small");
  assert.equal(shape("Update this card using the submitted form\nOption: wide card"), "small");
  assert.equal(shape("Give me a wide range of numbers"), "small");
});

test("the same component can earn different widths based on its data", () => {
  const shape = body => cardShape(card("sample", 'root = Col([Scene("append", null, "full"), ' + body + '])'));
  assert.equal(shape('Readout("4 km")'), "small");
  assert.equal(shape('Readout("Three hours and twenty minutes")'), "medium");
  assert.equal(shape('Video("broken")'), "medium");
  assert.equal(shape('WebPage("https://example.com")'), "medium");
  assert.equal(shape('WebPage("https://en.wikipedia.org/wiki/Tokyo")'), "medium");
  assert.equal(shape('WebPage("https://www.openstreetmap.org/#map=14/35.682/139.768")'), "wide");
  assert.equal(shape('WebPage("https://docs.python.org/3/library/asyncio.html")'), "wide");
  assert.equal(shape('Table(["A","B","C","D"], [["one","two","three","four"]])'), "medium");
  assert.equal(shape('Table(["A","B","C","D","E","F"], [[1,2,3,4,5,6]])'), "wide");
  assert.equal(shape('Table(["Station","Destination"], [["London St Pancras International","Brussels South Railway Station"]])'), "wide");
  assert.equal(shape('Chart("bar", [{day:"Sat",fare:5600},{day:"Sun",fare:5960}], "day", ["fare"])'), "medium");
  assert.equal(shape('Chart("line", [{day:"Sat",low:3,high:10},{day:"Sun",low:6,high:12}], "day", ["low","high"])'), "wide");
  assert.equal(shape('Compare({name:"Train"},{name:"Taxi"},[{label:"Time",left:18,right:29}])'), "medium");
  const photo = 'imageUrl:"https://example.com/image.jpg",pageUrl:"https://example.com",alt:"Photo"';
  assert.equal(shape('Compare({name:"Train",' + photo + '},{name:"Taxi"},[{label:"Time",left:18,right:29}])'), "medium");
  assert.equal(shape('Compare({name:"Train",' + photo + '},{name:"Taxi",' + photo + '},[{label:"Time",left:18,right:29}])'), "wide");
  assert.equal(shape('TravelOptions("flight","BLR","BOM",[{label:"Saturday",fare:"₹5,840"}])'), "medium");
  assert.equal(shape('Recipe("5 min","1 cup",["Mint"],["Steep the mint."])'), "medium");
});

test("the heading index survives reloads, isolates owners, evicts old entries and forgets deletions", () => {
  const disk = new Map();
  const storage = { getItem: key => disk.get(key), setItem: (key, value) => disk.set(key, value) };
  const index = createSpaceIndex("a", storage);
  for (let i = 0; i < 41; i++) index.remember([card(String(i), 'root = Col([Title("Topics")])')]);
  const initial = card("40", 'root = Col([Text("Sensitive content")])');
  index.remember([initial, card("40", 'root = Col([Title("Next week")])', 1)]);
  assert.doesNotMatch(disk.get(index.key), /Private|Value|Sensitive|\$name|program|question|state/);
  const restored = createSpaceIndex("a", storage);
  restored.load();
  assert.equal(restored.store.getState().entries.length, 40);
  assert.equal(restored.store.getState().entries.some(e => e.id === "0"), false);
  assert.deepEqual(restored.store.getState().entries[0], { id: "40", heading: "Next week", count: 2 });
  const other = createSpaceIndex("b", storage);
  other.load();
  assert.deepEqual(other.store.getState().entries, []);
  restored.forget("40");
  index.load();
  assert.equal(index.store.getState().entries.some(e => e.id === "40"), false);
});

test("damaged or unavailable local storage leaves the cloud timeline usable", () => {
  const index = createSpaceIndex("blocked", {
    getItem: () => "invalid",
    setItem() { throw Error("blocked"); },
  });
  index.load();
  assert.equal(index.store.getState().issue, true);
  index.remember([card("abc", 'root = Col([Title("Meetings")])')]);
  assert.equal(index.store.getState().entries[0].heading, "Meetings");
  assert.equal(index.store.getState().issue, true);
  index.forget("abc");
  assert.deepEqual(index.store.getState().entries, []);
});

test("spaces group by local day, preserve cloud order on ties and place invalid dates last", () => {
  const now = new Date(2027, 0, 1, 14, 0);
  const threads = [
    { id: "old", updatedAt: new Date(2026, 11, 31, 23, 59).getTime() },
    { id: "bad", updatedAt: NaN },
    { id: "morning", updatedAt: new Date(2027, 0, 1, 9).getTime() },
    { id: "late", updatedAt: now.getTime() },
    { id: "same", updatedAt: now.getTime() },
  ];
  const groups = groupSpaces(threads, true, now);
  assert.deepEqual(groups.map(([day]) => day), ["Today", "Yesterday", "Undated"]);
  assert.deepEqual(groups[0][1].map(slot => slot.id), ["late", "same", "morning"]);
  assert.equal(groups[0][1][0].minutes, 14 * 60);
  assert.equal(groups[1][1][0].minutes, 23 * 60 + 59);
  assert.equal(threads[0].id, "old");
  assert.deepEqual(groups[2][1], [{ id: "bad" }]);
  assert.notEqual(groups[0][1][0].time, groupSpaces(threads, false, now)[0][1][0].time);
});

test("only cloud-listed spaces appear, with safe labels or time alone on a fresh device", () => {
  const host = {
    settings: { prefs: { hour24: true } },
    workspace: { threadId: "present", threads: [
      { id: "present", title: "Sensitive", updatedAt: 1000 },
      { id: "other", title: "Sensitive", updatedAt: 2000 },
    ] },
    spaces: { entries: [
      { id: "present", heading: "Tea & books", count: 3 },
      { id: "deleted", heading: "Removed", count: 1 },
    ] },
  };
  const html = renderToStaticMarkup(createElement(HostContext.Provider, { value: host }, createElement(RecentSpaces)));
  assert.match(html, /Tea &amp; books/);
  assert.match(html, /3 cards/);
  assert.equal((html.match(/transform="rotate\(/g) ?? []).length, 2);
  assert.match(html, /aria-current="true"/);
  assert.equal((html.match(/aria-label="Delete space,/g) ?? []).length, 2);
  assert.doesNotMatch(html, /Sensitive|Removed/);
});

test("folded answers only preview the visible result, without bindings or the question", () => {
  const view = value => cardPreview(card("trip", 'root = Col([Title("Day trip"), ' + value + '])'));
  const plan = view('Sequence([{label:"9 am",title:"Walk"},{label:"Noon",title:"Lunch"}])');
  assert.equal(plan.kind, "timeline");
  assert.equal(plan.excerpt, "9 am – Noon");
  assert.equal(view('Spotlight("A short walk", [])').excerpt, "A short walk");
  assert.equal(view('Text("A  sunny   day")').excerpt, "A sunny day");
  for (const value of ['Popover("More",[Text("Hidden")])', 'Text("Private QUESTION")', 'Text($name)', 'Input($name)']) {
    assert.equal(view(value).excerpt, undefined);
  }
  assert.equal(cardPreview(card("trip", 'root = Col([Title("Private question"), Text("Secret")])')).excerpt, undefined);
});
