import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { buildMessage, createParser } from "@openuidev/lang-core";
import spec from "../src/generated/spec.json" with { type: "json" };
import { cardIntent } from "../src/lib/card-intent.ts";
import { planField } from "../src/lib/plan-state.ts";
import { readInput } from "../src/server/input.ts";

const { outputFiles } = buildSync({
  entryPoints: ["src/workspace/workspace.ts"], bundle: true, write: false,
  platform: "node", format: "cjs", packages: "external", outfile: "workspace-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { asProgram, createWorkspace, parseScene, readHistory } = compiled.exports;

const parser = createParser(spec.schema, spec.root);
const one = 'root = Col([Title("A"), Text("One")])';
const two = 'root = Col([Title("B"), Text("Two")])';
const options = { toolPreferences: { web: false } };
const stream = (content, extraHeaders = {}) => new Response(content, {
  headers: { "content-type": "text/event-stream", "x-screenless-thread": "mine", ...extraHeaders },
});
const event = data => "event: messages\ndata: " + JSON.stringify([data, {}]) + "\n\n";
const ai = content => event({ type: "AIMessageChunk", id: "a", content });
const reply = (content, extraHeaders) =>
  stream(ai(content.slice(0, 5)) + ai(content.slice(5)) + "event: end\ndata: {}\n\n", extraHeaders);
const turn = (question, content) => [{ role: "user", content: question }, { role: "assistant", content }];

function setup() {
  const disk = new Map();
  const storage = { setItem: (key, data) => disk.set(key, data), getItem: key => disk.get(key) ?? null };
  const thread = {
    async createThread() { assert.fail("First turn must not wait for a browser-side conversation POST"); },
    async getMessages() { return [...turn("First", one), ...turn("Second", two)]; },
    async listThreads() { return { threads: [] }; },
    async deleteThread() {},
  };
  const requests = [];
  const makeStore = (send, owner = "owner", reader = parser) => createWorkspace({
    owner, thread, parser: reader, storage,
    send: async (url, init) => {
      requests.push(new Request("https://screenless.test" + url, init));
      return send();
    },
  });
  const make = (send, owner) => makeStore(send, owner).getState;
  return { disk, thread, requests, make, makeStore };
}

test("generated answers can target the Screenless controls in the actual model library", () => {
  for (const component of ['ControlPanel("settings")', 'ControlPanel("tools")', 'TimerProposal("Tea", 60)']) {
    const program = "root = Col([" + component + "])";
    assert.equal(asProgram(program, parser), program);
  }
  assert.equal(asProgram('root = Col([ControlPanel("unknown")])', parser), null);
});

test("local planning distinguishes a correction from a new subject without deciding ambiguous follow-ups", () => {
  for (const text of [
    "Can we make it Friday?", "Don’t create a new card, change the day", "No, I meant Saturday.", "No, Saturday", "Actually make it for two", "Change the date to Friday", "Shorten this",
    "Make that narrower", "Make this card wider", "Make the first card shorter", "Add another stop to the itinerary", "Please edit the second one",
    'Update this card using the submitted form\n{"name":"New card","title":"Card 4"}',
  ]) assert.equal(cardIntent(text), "update", text);
  for (const text of ["What is climate change?", "Show another card for the budget", "Explain this in a separate card"])
    assert.equal(cardIntent(text), "append", text);
  for (const text of ["What if we leave on Friday?", "How about tomorrow?", "Show only these", "Give it another day", "Show me the same but for Tokyo", "A book about changing habits"])
    assert.equal(cardIntent(text), undefined, text);
  assert.equal(cardIntent("Replace this card with a map"), "replace");
  assert.equal(cardIntent("Replace this card with a new card"), "replace");
  assert.equal(cardIntent("Turn card 2 into a table"), "replace");
  assert.equal(cardIntent("Show the first card as a chart"), "replace");
  assert.equal(cardIntent("Change the date of the first card to Saturday."), "update");
  assert.equal(cardIntent("Change the title on card two."), "update");
  assert.equal(cardIntent("Change the date of the second meeting."), undefined);
  assert.equal(cardIntent("Start over and plan a weekend"), "reset");
});

test("history ignores tool rounds, preserves turn ordinals and safely wraps legacy text", () => {
  const result = readHistory("x", [
    { role: "user", content: [{ type: "text", text: "Weather" }] },
    { role: "assistant", content: "Looking it up", toolCalls: [{}] },
    { role: "tool", content: "untrusted" },
    { role: "assistant", content: buildMessage({ content: one, end: true }) },
    ...turn("Invalid", "root = Col([missing])"),
    ...turn("Notes", 'Use "quotes" here.'),
  ], parser);
  assert.equal(result.count, 3);
  assert.equal(result.answers[0].program, one);
  assert.equal(result.answers[0].question, "Weather");
  assert.deepEqual(result.answers.map(item => item.id), ["x:0", "x:2"]);
  assert.equal(parser.parse(result.answers[1].program).root.props.children[0].props.text, 'Use "quotes" here.');
  for (const program of ["", "root = Col([", "root = Nonexistent()", "root = Col([a])", "root = Col([])"]) {
    assert.equal(asProgram(program, parser), null);
  }
});

test("submit uses the normal authenticated chat wire format, supports follow-ups and restores local edits and the selected board", async () => {
  const { make, requests } = setup();
  const get = make(() => reply(requests.length === 1 ? one : two));
  await get().submit("First", options);
  assert.equal(get().current?.program, one);
  assert.equal(requests.length, 1);
  assert.equal((await readInput(requests[0])).threadId, "__screenless_new__");
  assert.equal(get().threadId, "mine");
  get().saveState(get().current, { $days: 7 });
  assert.equal(get().current, get().board[0]);
  await get().submit("Second", options);
  assert.equal(get().current?.program, two);
  assert.equal(get().canUndo, true);
  const request = requests.at(-1);
  assert.equal(request.url, "https://screenless.test/api/chat");
  assert.equal((await request.clone().json()).messages.length, 1);
  assert.deepEqual(await readInput(request), {
    ...options, threadId: "mine", question: "Second", focusedIndex: 0, formState: { $days: 7 },
    visibleTurns: [1], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  get().undo();
  assert.equal(get().current.program, one);
  const again = make(() => reply(two));
  await again().restore();
  assert.equal(again().answers.length, 2);
  assert.deepEqual(again().board, [again().current]);
  assert.equal(again().current.state.$days, 7);
  await again().submit("Apply this change to the older view", options);
  assert.equal((await readInput(requests.at(-1))).focusedIndex, 0);
  assert.equal(again().current.id, "mine:2");
  assert.deepEqual(again().board.map(a => a.index), [0, 2]);
  again().undo();
  assert.deepEqual(again().board.map(a => a.index), [0]);
  const other = make(null, "other-owner");
  await other().restore();
  assert.equal(other().current, null);
  assert.deepEqual(other().board, []);
  again().newThread();
  const afterClear = make();
  await afterClear().restore();
  assert.equal(afterClear().current, null);
  assert.deepEqual(afterClear().board, []);
  await afterClear().openThread("mine");
  afterClear().show(afterClear().answers[0]);
  assert.equal(afterClear().current.program, one);
  assert.equal(afterClear().current.state.$days, 7);
});

test("tool commentary is excluded and failed updates never replace a valid view", async () => {
  const { make } = setup();
  const replies = [
    stream(ai("Checking…") + event({ type: "tool", tool_call_id: "t", content: "data" }) + ai(one)),
    reply("root = Col([unfinished])"),
    stream(ai(two) + 'event: error\ndata: {"message":"Please check the limit."}\n\n'),
    Response.json({ error: { message: "Exact refusal" } }, { status: 429 }),
    reply(two, { "x-screenless-turn": "4" }),
  ];
  const get = make(() => replies.shift());
  await get().submit("First", options);
  assert.equal(get().current.program, one);
  for (const pattern of [/displayed/, /^Please check the limit\.$/, /^Exact refusal$/]) {
    await get().submit("Update", options);
    assert.match(get().error, pattern);
    assert.equal(get().current.program, one);
    assert.equal(get().answers.length, 1);
    assert.equal(get().busy, false);
  }
  await get().submit("New update", options);
  assert.equal(get().current.id, "mine:4");
  assert.equal(get().error, null);
});

test("late streams and stale history cannot take over after a stop or navigation", async () => {
  const { make, thread, requests } = setup();
  const delayed = Promise.withResolvers();
  const get = make(() => requests.length === 1 ? delayed.promise : reply(two));
  const first = get().submit("First", options);
  await Promise.resolve();
  assert.equal(get().pending, "First");
  get().stop();
  assert.equal(requests[0].signal.aborted, true);
  await get().submit("Second", options);
  delayed.resolve(reply(one));
  await first;
  assert.equal(get().current.program, two);
  assert.equal(get().pending, null);
  const older = Promise.withResolvers();
  thread.getMessages = () => older.promise;
  const loading = get().openThread("older");
  get().newThread();
  older.resolve(turn("Late", one));
  assert.equal(await loading, false);
  assert.equal(get().current, null);
  assert.equal(get().loading, false);
});

test("closing the space picker cancels only its own pending restore", async () => {
  const { make, thread } = setup();
  const get = make();
  const older = Promise.withResolvers();
  const newer = Promise.withResolvers();
  thread.getMessages = id => id === "older" ? older.promise : newer.promise;
  const first = new AbortController();
  const second = new AbortController();
  const start = get().openThread("older", first.signal);
  const next = get().openThread("newer", second.signal);
  first.abort();
  assert.equal(get().loading, true);
  older.resolve(turn("Late", one));
  assert.equal(await start, false);
  assert.equal(get().loading, true);
  second.abort();
  assert.equal(get().loading, false);
  newer.resolve(turn("Also late", two));
  assert.equal(await next, false);
  assert.equal(get().current, null);
  assert.equal(await get().openThread("older", first.signal), false);
});

test("deletion requires cloud success and removes locally saved content, including edits", async () => {
  const { disk, make, thread } = setup();
  const get = make(() => reply(one));
  await get().submit("First", options);
  get().saveState(get().current, { $private: true });
  await get().submit("More", options, get().current, "selected passage");
  get().undo();
  thread.deleteThread = async () => { throw Error("unavailable"); };
  assert.equal(await get().deleteThread("mine"), false);
  assert.match(get().error, /delete/);
  assert.equal(get().current.program, one);
  assert.equal(get().board.length, 1);
  thread.deleteThread = async () => {};
  assert.equal(await get().deleteThread("mine"), true);
  assert.equal(get().current, null);
  assert.deepEqual(get().board, []);
  assert.doesNotMatch([...disk.values()].join(""), /mine|First|private/);
});

test("cached answers survive an interrupted restore, and oversized form data stays local", async () => {
  const { make, thread, requests } = setup();
  const get = make(() => reply(one));
  await get().submit("First", options);
  thread.getMessages = async () => { throw Error("offline"); };
  const again = make();
  await again().restore();
  assert.equal(again().current.program, one);
  assert.match(again().error, /connection/);
  assert.equal(await again().openThread("unreachable"), false);
  assert.equal(again().current.program, one);
  again().saveState(again().current, { $notes: "x".repeat(8192) });
  await again().submit("Follow up", options);
  assert.match(again().error, /too large/);
  assert.equal(requests.length, 1);
});

test("editing a control while a request is outstanding keeps that version visible", async () => {
  const { make, requests } = setup();
  const delayed = Promise.withResolvers();
  const get = make(() => requests.length === 1 ? reply(one) : delayed.promise);
  await get().submit("First", options);
  const next = get().submit("Second", options);
  get().saveState(get().current, { $value: 18 });
  delayed.resolve(reply(two));
  await next;
  assert.equal(get().current.program, one);
  assert.equal(get().current.state.$value, 18);
  assert.equal(get().answers.at(-1).program, two);
  assert.equal(await get().openThread("mine"), true);
  assert.equal(get().current.program, two);
  assert.equal(get().board[0].state.$value, 18);
});

test("malformed local storage and quota failures are visible and leave usable answers in memory", async () => {
  const { disk, make } = setup();
  const get = make(() => reply(one));
  await get().submit("First", options);
  disk.set([...disk.keys()][0], "corrupt");
  const next = make(() => reply(two));
  await next().restore();
  assert.match(next().error, /restore/);
  assert.equal(next().current, null);
  disk.set = () => { throw Error("quota"); };
  await next().submit("New", options);
  assert.match(next().error, /storage/);
  assert.equal(next().current.program, two);
});

test("a stale history refresh cannot bring back a deleted conversation", async () => {
  const { make, thread } = setup();
  const get = make(() => reply(one));
  await get().submit("First", options);
  const delayed = Promise.withResolvers();
  thread.listThreads = () => delayed.promise;
  const load = get().refreshThreads();
  await get().deleteThread("mine");
  delayed.resolve({ threads: [{ id: "mine", title: "First", createdAt: 1 }] });
  await load;
  assert.deepEqual(get().threads, []);
  assert.equal(get().listing, false);
});

test("Home quietly reads one page without exposing questions or disturbing the history panel", async () => {
  const { make, thread, disk } = setup();
  const get = make();
  const pages = [];
  thread.listThreads = async cursor => {
    pages.push(cursor);
    return cursor ? { threads: [{ id: "earlier", createdAt: 1 }] } :
      { threads: [{ id: "today", title: "Private request", createdAt: "2026-01-01T00:00:00Z" }], nextCursor: "page2" };
  };
  await Promise.all([get().refreshRecent(), get().refreshRecent()]);
  assert.deepEqual(pages, [undefined]);
  assert.deepEqual(get().recent, [{ id: "today", title: "", updatedAt: Date.UTC(2026, 0, 1) }]);
  assert.deepEqual(get().threads, []);
  assert.equal(disk.size, 0);
  await get().refreshThreads();
  assert.deepEqual(pages, [undefined, undefined, "page2"]);
  assert.deepEqual(get().threads.map(t => t.id), ["today", "earlier"]);
  assert.equal(get().recent[0].title, "");
  const prior = get().recent;
  await get().submit("x".repeat(16001), options);
  const issue = get().error;
  thread.listThreads = async () => { throw Error("offline"); };
  await get().refreshRecent();
  assert.equal(get().listing, false);
  assert.equal(get().loading, false);
  assert.equal(get().recent, prior);
  assert.equal(get().error, issue);
});

test("late Home data cannot replace a visited space, resurrect a deletion or hide a new answer", async () => {
  const { make, thread } = setup();
  const get = make(() => reply(one));
  async function duringLoad(action, staleId) {
    const delayed = Promise.withResolvers();
    thread.listThreads = () => delayed.promise;
    const loading = get().refreshRecent();
    await action();
    delayed.resolve({ threads: [{ id: staleId, title: "Old", createdAt: 1 }] });
    await loading;
  }
  await duringLoad(() => get().openThread("older"), "other");
  assert.equal(get().recent[0].id, "older");
  get().newThread();
  await duringLoad(() => get().submit("New question", options), "other");
  assert.deepEqual(get().recent.map(t => t.id), ["mine", "older"]);
  assert.doesNotMatch(JSON.stringify(get().recent), /New question/);
  await duringLoad(() => get().deleteThread("mine"), "mine");
  assert.deepEqual(get().recent.map(t => t.id), ["older"]);
});

const scene = (args, label = "Answer") =>
  'root = Col([Scene(' + args + '), Text("' + label + '")])';
const turns = get => get().board.map(a => a.index + 1);

test("only a real root-level Scene controls placement, and an empty marker is never an answer", () => {
  const program = scene('"replace", 7, "wide"');
  assert.equal(asProgram(program, parser), program);
  assert.deepEqual(parseScene(program, parser), { mode: "replace", targetTurn: 7, width: "wide" });
  assert.deepEqual(parseScene('root = Col([layout, Title("Name")])\nlayout = Scene("reset", null, "full")', parser),
    { mode: "reset", width: "full" });
  for (const program of [
    'root = Col([Text(\'Scene("reset")\')])',
    'root = Col([Text("Visible")])\nunused = Scene("reset")',
    'root = Col([Card([Scene("reset"), Text("Label")])])',
    'root = Col([Scene("reset"), Scene("replace", 2), Text("Label")])',
    scene('"replace", 0'),
    scene('"replace", 1.2'),
  ]) assert.deepEqual(parseScene(program, parser), { mode: "append" }, program);
  assert.equal(asProgram('root = Col([Scene("reset")])', parser), null);
});

test("only meaningful visible content can settle a card, including bound values", () => {
  for (const body of ['Title("  ")', 'Mosaic([Col([]), Col([Text("")])])', 'Row([Spacer(), Divider()])']) {
    assert.equal(asProgram("root = Col([" + body + "])", parser), null, body);
  }
  const dynamic = 'root = Col([Text($city)])\n$city = "Pune"';
  assert.equal(asProgram(dynamic, parser), dynamic);
});

test("replay applies replacement by turn, implicit replacement, reset, six-card bounds and undo", async () => {
  const { thread, make } = setup();
  const programs = [one, two, scene('"replace", 1, "small"'), scene('"replace"'),
    scene('"replace", 55'), scene('"reset", null, "full"'), one, two, one, two, one, two];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  const get = make();
  await get().openThread("mine");
  assert.deepEqual(turns(get), [7, 8, 9, 10, 11, 12]);
  get().show(get().answers[5]);
  assert.deepEqual(turns(get), [6]);
  get().undo();
  assert.deepEqual(turns(get), [4, 2, 5]);
  get().undo();
  assert.deepEqual(turns(get), [4, 2]);
  get().undo();
  assert.deepEqual(turns(get), [3, 2]);
  get().undo();
  assert.deepEqual(turns(get), [1, 2]);
  get().undo();
  assert.deepEqual(turns(get), [1]);
  assert.equal(get().canUndo, false);
});

test("a command targets an older visible card's edits without rewinding the other cards", async () => {
  const { make, requests } = setup();
  const get = make(() => reply(scene('"replace", 1')));
  await get().openThread("mine");
  const first = get().board[0];
  get().saveState(first, { $choice: 4 });
  await get().submit("Revise this", options, first);
  const body = await readInput(requests.at(-1));
  assert.equal(body.focusedIndex, 0);
  assert.deepEqual(body.formState, { $choice: 4 });
  assert.deepEqual(body.visibleTurns, [1, 2]);
  assert.deepEqual(turns(get), [3, 2]);
  await get().submit("Old action", options, first);
  assert.match(get().error, /no longer/);
  assert.equal(requests.length, 1);
});

test("a highlighted passage is bounded, bound to a visible card, and sent only as one-turn context", async () => {
  const { make, requests, disk } = setup();
  const get = make(() => reply(one));
  await get().openThread("mine");
  const first = get().board[0];
  const passage = "private selection".padEnd(1199, "x");
  await get().submit("Explain this", options, first, "  " + passage + "💡 more");
  const request = requests.at(-1);
  assert.equal(JSON.stringify((await request.clone().json()).messages).includes("private selection"), false);
  const input = await readInput(request);
  assert.equal(input.focusedIndex, 0);
  assert.equal(input.question, "Explain this");
  assert.equal(input.selectedText, passage);
  assert.equal(JSON.stringify(get()).includes("private selection"), false);
  assert.equal([...disk.values()].join("").includes("private selection"), false);
  await get().submit("Continue", options);
  assert.equal((await readInput(requests.at(-1))).selectedText, undefined);
  get().dismissCard(first.id);
  for (const target of [undefined, first]) {
    await get().submit("Explain this", options, target, "stale selection");
    assert.match(get().error, /no longer/);
  }
  assert.equal(requests.length, 2);
});

test("ambiguous follow-ups reserve their source and settle the final placement once, including after reopening and undo", async t => {
  const { make, thread } = setup();
  const programs = [one, two];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  let feed;
  const get = make(() => stream(new ReadableStream({ start(controller) { feed = controller; } })));
  assert.equal(await get().openThread("mine"), true);
  const [first] = get().board;
  const follow = async (program, expectedTurns) => {
    const before = get().board;
    const running = get().submit("About this", options, first, "excerpt");
    assert.equal(get().previewAfter, first);
    feed.enqueue(new TextEncoder().encode(ai(program)));
    await t.waitFor(() => assert.equal(get().activity, "Preparing answer"));
    assert.equal(get().board, before);
    assert.equal(get().previewAfter, first);
    assert.equal(get().previewTarget, null);
    feed.close();
    await running;
    programs.push(program);
    assert.equal(get().previewAfter, null);
    assert.equal(get().previewTarget, null);
    assert.deepEqual(turns(get), expectedTurns);
  };
  await follow(scene('"append"'), [1, 3, 2]);
  await follow(scene('"replace", 2'), [1, 3, 4]);
  await follow(scene('"replace"'), [5, 3, 4]);
  const again = make();
  await again().restore();
  again().newThread();
  assert.equal(await again().openThread("mine"), true);
  assert.deepEqual(turns(again), [5, 3, 4]);
  again().undo();
  assert.deepEqual(turns(again), [1, 3, 4]);
  again().show(again().answers[2]);
  assert.deepEqual(turns(again), [1, 3, 2]);
});

test("a full board preserves the highlighted source even when it is the oldest card", async () => {
  const { make, thread } = setup();
  thread.getMessages = async () => Array.from({ length: 6 }, (_, i) => turn(String(i), one)).flat();
  const get = make(() => reply(two));
  await get().openThread("mine");
  await get().submit("More", options, get().board[0]);
  assert.deepEqual(turns(get), [1, 7, 3, 4, 5, 6]);
  get().undo();
  assert.deepEqual(turns(get), [1, 2, 3, 4, 5, 6]);
});

test("the visible branch survives dismiss, reload, continued speech and offline recovery", async () => {
  const { make, thread } = setup();
  const programs = [one, two, one];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  const get = make();
  await get().openThread("mine");
  get().dismissCard("mine:1");
  assert.deepEqual(turns(get), [1, 3]);
  const reload = make(() => reply(two));
  await reload().restore();
  assert.deepEqual(turns(reload), [1, 3]);
  assert.equal(reload().answers.length, 3);
  await reload().submit("Next", options);
  programs.push(two);
  const next = make();
  await next().restore();
  assert.deepEqual(turns(next), [1, 3, 4]);
  next().newThread();
  await next().openThread("mine");
  assert.deepEqual(turns(next), [1, 3, 4]);
  next().undo();
  assert.deepEqual(turns(next), [1, 3]);
  thread.getMessages = async () => { throw Error("network"); };
  const offline = make();
  await offline().restore();
  assert.deepEqual(turns(offline), [1, 3]);
  assert.match(offline().error, /connection/);
  offline().dismissCard("mine:2");
  assert.equal(offline().current.index, 0);
  offline().dismissCard("mine:0");
  assert.deepEqual(turns(offline), []);
  assert.equal(offline().threadId, null);
});

test("home and reload preserve a manual layout until newer cloud work arrives", async () => {
  const { make, thread } = setup();
  const programs = [one, two, one, two];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  const get = make();
  await get().openThread("mine");
  get().dismissCard("mine:1");
  get().newThread();
  const reload = make();
  await reload().restore();
  await reload().openThread("mine");
  assert.deepEqual(turns(reload), [1, 3, 4]);
  reload().undo();
  const restored = turns(reload);
  reload().newThread();
  await reload().openThread("mine");
  assert.deepEqual(turns(reload), restored);
  programs.push(scene('"replace", 1'));
  await reload().openThread("mine");
  assert.deepEqual(turns(reload), [5, 2, 3, 4]);
});

test("interrupting a focused reply preserves the branch, and a conflicting completion stays accessible", async () => {
  const { make, thread } = setup();
  const programs = [one, two, one];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  let delayed = Promise.withResolvers();
  const get = make(() => delayed.promise);
  await get().openThread("mine");
  get().undo();
  const pending = get().submit("Elaborate", options, get().board[0], "excerpt");
  get().stop();
  delayed.resolve(reply(two));
  await pending;
  get().newThread();
  await get().openThread("mine");
  assert.deepEqual(turns(get), [1, 2]);
  delayed = Promise.withResolvers();
  const again = get().submit("Elaborate", options, get().board[0], "excerpt");
  get().saveState(get().current, { value: 4 });
  programs.push(two);
  delayed.resolve(reply(two));
  await again;
  assert.deepEqual(turns(get), [1, 2]);
  assert.match(get().error, /history/);
  get().newThread();
  await get().openThread("mine");
  assert.deepEqual(turns(get), [1, 4, 2]);
  assert.equal(get().board[2].state.value, 4);
});

test("an existing v1 snapshot restores current work without reinstating the old pin UI", async () => {
  const { make, disk } = setup();
  const get = make();
  await get().openThread("mine");
  disk.set([...disk.keys()][0], JSON.stringify({ current: get().current, pins: get().answers, edits: {} }));
  const again = make();
  await again().restore();
  assert.deepEqual(turns(again), [1, 2]);
  assert.equal("pins" in again(), false);
});

test("token bursts stay private and cost one parse and one committed snapshot regardless of program size", async t => {
  for (const program of [
    'root = Col([Scene("append", null, "small"), Title("Private draft")])',
    'root = Col([Mosaic([a,b])])\na = Col([Title("Private draft")])\nb = Col([Text("B")])',
    'root = Col([Carousel([Col([Text("Private draft")])])])',
    'root = Col([Text("' + "Private draft ".repeat(300) + '")])',
  ]) {
    const { makeStore, disk } = setup();
    let feed, parses = 0;
    const reader = { parse(text) { parses++; return parser.parse(text); } };
    const store = makeStore(() => stream(new ReadableStream({ start(controller) { feed = controller; } })), "owner", reader);
    const get = store.getState;
    const updates = [];
    store.subscribe(state => updates.push(state));
    const running = get().submit("Next", options);
    assert.equal(get().busy, true);
    assert.equal(get().pending, "Next");
    const enqueue = value => feed.enqueue(new TextEncoder().encode(ai(value)));
    enqueue("root");
    await t.waitFor(() => assert.equal(get().activity, "Preparing answer"));
    const reserved = get();
    for (const chunk of program.slice(4).match(/[\s\S]{1,7}/g)) enqueue(chunk);
    // Let the stream reader drain without closing the connection.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(get(), reserved);
    assert.equal(get().current, null);
    assert.equal(get().board.length, 0);
    assert.equal(parses, 0);
    assert.equal(disk.size, 0);
    assert.ok(updates.every(snapshot => !JSON.stringify(snapshot).includes("Private draft")));
    updates.length = 0;
    feed.close();
    const delivered = await running;
    assert.equal(parses, 1);
    assert.equal(updates.length, 1);
    assert.equal(updates[0], get());
    assert.equal(get().current, delivered);
    assert.equal(get().current.program, program);
    assert.equal(get().busy, false);
    assert.equal(get().pending, null);
    assert.equal(get().activity, null);
  }
});

test("a valid-looking update followed by a late refusal never replaces its target or triggers playback", async t => {
  const { makeStore, disk } = setup();
  let feed;
  const store = makeStore(() => stream(new ReadableStream({ start(controller) { feed = controller; } })));
  const get = store.getState;
  await get().openThread("mine");
  const { board, current, answers } = get();
  const original = [...disk.values()];
  const revisions = [];
  store.subscribe(state => revisions.push(state));
  const running = get().submit("Edit this card", { spokenReply: true }, current);
  const enqueue = text => feed.enqueue(new TextEncoder().encode(text));
  enqueue(ai('root = Col([Scene("update", 2, "wide"),Title("Unconfirmed draft")])'));
  await t.waitFor(() => assert.equal(get().activity, "Updating"));
  enqueue('event: error\ndata: {"message":"Try later."}\n\n');
  feed.close();
  assert.equal(await running, undefined);
  assert.equal(get().error, "Try later.");
  assert.ok(revisions.every(state => state.current === current && state.board === board && state.answers === answers));
  assert.ok(revisions.every(state => !JSON.stringify(state).includes("Unconfirmed draft")));
  assert.ok(revisions.every(state => state.busy ? state.previewTarget === current : !state.previewTarget));
  assert.equal(get().busy, false);
  assert.equal(get().pending, null);
  assert.deepEqual([...disk.values()], original);
});

test("an interrupted follow-up leaves the committed layout intact and never flashes an idle frame", async t => {
  const { makeStore, requests } = setup();
  let feed;
  const interrupted = stream(new ReadableStream({ start(controller) { feed = controller; } }));
  const store = makeStore(() => requests.length === 1 ? interrupted : reply(one));
  const get = store.getState;
  await get().openThread("mine");
  const running = get().submit("Update", options);
  const prefix = 'root = Col([Scene("reset", null, "full"), Title("Live';
  const enqueue = value => feed.enqueue(new TextEncoder().encode(ai(value)));
  enqueue(prefix.slice(0, 5));
  enqueue(prefix.slice(5));
  await t.waitFor(() => assert.equal(get().activity, "Preparing answer"));
  assert.equal(get().current.program, two);
  assert.deepEqual(turns(get), [1, 2]);
  enqueue(" again");
  const settled = [];
  store.subscribe(state => { if (!state.busy) settled.push(state); });
  await get().submit("Interrupt", options);
  assert.equal(requests[0].signal.aborted, true);
  enqueue('")])');
  feed.close();
  await running;
  assert.deepEqual(settled, [get()]);
  assert.deepEqual(turns(get), [1, 2, 3]);
  assert.equal(get().current.program, one);
});

test("replacing one slot keeps neighboring cards stable through appends, reload, undo and new commands", async () => {
  const { make, thread, requests } = setup();
  const programs = [one, two, one];
  thread.getMessages = async () => programs.flatMap((program, i) => turn(String(i), program));
  const get = make(() => reply(requests.length === 1 ? scene('"replace", 2, "wide"') : two));
  await get().openThread("mine");
  const [left, middle, right] = get().board;
  await get().submit("Revise the middle one", options, middle);
  programs.push(get().current.program);
  assert.deepEqual(turns(get), [1, 4, 3]);
  assert.equal(get().current.index, 3);
  assert.equal(get().board[0], left);
  assert.equal(get().board[2], right);
  await get().submit("Another", options);
  programs.push(two);
  const request = await readInput(requests.at(-1));
  assert.equal(request.focusedIndex, 3);
  assert.deepEqual(request.visibleTurns, [1, 4, 3]);
  assert.deepEqual(turns(get), [1, 4, 3, 5]);
  const again = make();
  await again().restore();
  assert.deepEqual(turns(again), [1, 4, 3, 5]);
  again().undo();
  assert.deepEqual(turns(again), [1, 4, 3]);
  assert.equal(again().current.index, 3);
  const revised = make();
  await revised().restore();
  assert.deepEqual(turns(revised), [1, 4, 3]);
  assert.equal(revised().current.index, 3);
  revised().undo();
  assert.deepEqual(turns(revised), [1, 2, 3]);
});

test("the first turn requires a safe server conversation ID and a follow-up cannot silently change it", async () => {
  const { make } = setup();
  const replies = [
    new Response(ai(one), { headers: { "content-type": "text/event-stream" } }),
    reply(one, { "x-screenless-thread": "../foreign" }),
    reply(one, { "x-screenless-thread": "__screenless_new__" }),
    reply(one),
    reply(two, { "x-screenless-thread": "different" }),
  ];
  const get = make(() => replies.shift());
  for (let i = 0; i < 3; i++) {
    await get().submit("Start", options);
    assert.match(get().error, /verify/);
    assert.equal(get().threadId, null);
    assert.deepEqual(get().board, []);
  }
  await get().submit("Start", options);
  await get().submit("Follow up", options);
  assert.match(get().error, /verify/);
  assert.equal(get().threadId, "mine");
  assert.equal(get().current.program, one);
});

test("activity reports real tool events without displaying their arguments and clears on completion", async t => {
  const { make } = setup();
  let feed;
  const outgoing = stream(new ReadableStream({ start(controller) { feed = controller; } }));
  const get = make(() => outgoing);
  await get().openThread("mine");
  const source = get().board[0];
  const running = get().submit("Private request", options, source);
  assert.equal(get().previewAfter, source);
  const enqueue = value => feed.enqueue(new TextEncoder().encode(value));
  enqueue(event({ type: "AIMessageChunk", id: "call", content: "",
    tool_call_chunks: [{ id: "wx", name: "get_weather", args: '{"location":"Private city"}' }] }));
  await t.waitFor(() => assert.equal(get().activity, "Checking weather"));
  assert.equal(get().current.program, two);
  assert.equal(get().previewAfter, source);
  enqueue(event({ type: "tool", tool_call_id: "wx", content: "Private data" }));
  await t.waitFor(() => assert.equal(get().activity, "Reading results"));
  assert.equal(get().previewAfter, source);
  enqueue(ai(one));
  await t.waitFor(() => assert.equal(get().activity, "Preparing answer"));
  assert.equal(get().current.program, two);
  assert.equal(get().previewAfter, source);
  feed.close();
  await running;
  assert.equal(get().previewAfter, null);
  assert.equal(get().activity, null);
  assert.equal(get().current?.program, one);
});

test("visual orders preserve identity, local state, history and source turns on reload", async () => {
  const { make, thread, requests } = setup();
  thread.getMessages = async () => [one, two, one].flatMap((program, i) => turn(String(i), program));
  const get = make();
  await get().openThread("mine");
  const [a, b, c] = get().board;
  for (const invalid of [[a.id, b.id], [a.id, b.id, b.id], [a.id, "other:2", b.id], [a.id, b.id, c.id]]) {
    assert.equal(get().arrange(invalid), false);
    assert.deepEqual(turns(get), [1,2,3]);
  }
  assert.equal(get().arrange([c.id, a.id, b.id]), true);
  assert.equal(get().current, c);
  assert.equal(get().board[1], a);
  assert.deepEqual(get().answers, [a,b,c]);
  get().saveState(b, { $value: 31 });
  assert.equal(get().arrange([a.id, c.id, b.id]), true);
  assert.equal(get().undoArrangement(), true);
  assert.deepEqual(turns(get), [3,1,2]);
  assert.deepEqual(get().board[2].state, { $value: 31 });
  get().undo();
  assert.deepEqual(turns(get), [1,2,3]);
  assert.deepEqual(get().board[1].state, { $value: 31 });
  assert.equal(get().undoArrangement(), false);
  get().arrange([c.id, a.id, b.id]);
  assert.equal(requests.length, 0);
  const again = make(() => reply(two));
  await again().restore();
  assert.deepEqual(turns(again), [3,1,2]);
  await again().submit("Review this", options, again().board[1]);
  const input = await readInput(requests[0]);
  assert.equal(input.focusedIndex, 0);
  assert.deepEqual(input.visibleTurns, [3,1,2]);
  assert.deepEqual(turns(again), [3,1,4,2]);
  again().undo();
  assert.deepEqual(turns(again), [3,1,2]);
  again().newThread();
  assert.equal(again().undoArrangement(), false);
});

test("speech cannot reorder while a response or another space is arriving", async () => {
  const { make, thread } = setup();
  const pending = Promise.withResolvers();
  const get = make(() => pending.promise);
  await get().openThread("mine");
  const ids = ["mine:1", "mine:0"];
  const request = get().submit("Add a third", options);
  assert.equal(get().arrange(ids), false);
  get().stop();
  pending.resolve(reply(one));
  await request;
  assert.deepEqual(turns(get), [1,2]);
  const next = Promise.withResolvers();
  thread.getMessages = () => next.promise;
  const opening = get().openThread("another");
  assert.equal(get().arrange(ids), false);
  next.resolve(turn("First", one));
  await opening;
  assert.equal(get().arrange(ids), false);
  assert.deepEqual(turns(get), [1]);
});

const packing = (prefix = "", maximum = 10, label = "Confirm tickets") =>
  'root = Col([' + prefix + 'Title("Trip"),Checkbox($booked, "' + label + '"),' +
  'Slider($days, 1, ' + maximum + ', 1, "Stay", "days"),Text($status)])\n' +
  '$booked = false\n$days = 2\n$status = "not editable"';

test("an explicit correction reserves its original card through streaming, reopening a moved board and undo", async t => {
  const { thread, requests, make } = setup();
  const draft = { $booked: true, $days: 7, $status: "old", "slPlan:notes": "local notes" };
  const programs = [one, two, packing()];
  thread.getMessages = async () => programs.flatMap((program, i) => turn("Question " + i, program));
  let feed;
  const get = make(() => stream(new ReadableStream({ start(controller) { feed = controller; } })));
  await get().openThread("mine");
  const [a, b, source] = get().board;
  get().arrange([a.id, source.id, b.id]);
  get().saveState(source, draft);
  const running = get().submit("Make the second card shorter", options, a);
  assert.equal(get().previewTarget.id, source.id);
  assert.equal(get().previewAfter, null);
  const original = get().previewTarget;
  const program = packing('Scene("append", null, "small"),', 5);
  feed.enqueue(new TextEncoder().encode(ai(program)));
  await t.waitFor(() => assert.equal(get().activity, "Updating"));
  assert.equal(get().previewTarget, original);
  assert.equal(get().previewTarget.program, source.program);
  assert.deepEqual(get().previewTarget.state, draft);
  assert.deepEqual(turns(get), [1, 3, 2]);
  const request = await readInput(requests[0]);
  assert.equal(request.focusedIndex, 2);
  assert.deepEqual(request.visibleTurns, [1, 3, 2]);
  assert.deepEqual(request.formState, { $booked: true, $days: 7, $status: "old" });
  feed.close();
  await running;
  programs.push(program);
  assert.deepEqual(turns(get), [1, 4, 2]);
  assert.equal(get().board[0], a);
  assert.equal(get().board[2], b);
  assert.deepEqual(get().current.scene, { mode: "update", targetTurn: 3, width: "small" });
  assert.equal(get().current.program, program);
  assert.deepEqual(get().current.state, { $booked: true });
  assert.equal(get().previewTarget, null);

  const again = make();
  await again().restore();
  again().newThread();
  await again().openThread("mine");
  assert.deepEqual(turns(again), [1, 4, 2]);
  const revised = again().current;
  assert.deepEqual(revised.state, { $booked: true });
  assert.equal(revised.scene.targetTurn, 3);
  again().undo();
  assert.deepEqual(turns(again), [1, 3, 2]);
  assert.deepEqual(again().current.state, draft);
  again().show(revised);
  assert.deepEqual(turns(again), [1, 4, 2]);
});

test("a requested replacement drops old edits while a fresh question cannot overwrite the source", async () => {
  const { thread, requests, make } = setup();
  thread.getMessages = async () => [...turn("Packing", packing()), ...turn("Second", two)];
  const replies = [packing(), scene('"replace", 1'), scene('"reset"'), packing()];
  const get = make(() => reply(replies.shift()));
  await get().openThread("mine");
  const first = get().board[0];
  get().saveState(first, { $booked: true });
  await get().submit("Replace the first card with a new checklist.", options);
  assert.deepEqual(turns(get), [3, 2]);
  assert.equal(get().current.state, undefined);
  assert.equal(get().current.scene.mode, "replace");
  assert.equal((await readInput(requests[0])).focusedIndex, 0);
  await get().submit("Show another card for the budget", options, get().current);
  assert.deepEqual(turns(get), [3, 4, 2]);
  await get().submit("What is climate change?", options);
  assert.deepEqual(turns(get), [3, 4, 2, 5]);
  await get().submit("Start over and plan a weekend", options);
  assert.deepEqual(turns(get), [6]);
  get().undo();
  assert.deepEqual(turns(get), [3, 4, 2, 5]);
});

test("a submitted form targets its own card even if values mention another position, and unfinished drafts stay local", async () => {
  const { thread, requests, make } = setup();
  thread.getMessages = async () => [...turn("Packing", packing()), ...turn("Second", two)];
  const get = make(() => reply(packing('Scene("replace", 2),', 10, "Confirm hotel")));
  await get().openThread("mine");
  const first = get().board[0];
  get().saveState(first, { $booked: true, $days: 8, "slPlan:trip": "x".repeat(10000) });
  await get().submit('Update this card using the submitted form\n{"note":"Another card for card two"}', options, first);
  assert.deepEqual(turns(get), [3, 2]);
  assert.deepEqual(get().current.state, { $days: 8 });
  assert.deepEqual((await readInput(requests[0])).formState, { $booked: true, $days: 8 });
  get().undo();
  assert.equal(get().board[0].state["slPlan:trip"].length, 10000);
  get().saveState(first, { "slPlan:trip": "my private draft" });
  await get().submit("What is nearby?", options, first);
  assert.equal((await readInput(requests[1])).formState, undefined);
});

test("the implicit correction target follows the latest cloud answer across rearrangements", async () => {
  const { requests, make } = setup();
  const get = make(() => reply(scene('"replace", 1')));
  await get().openThread("mine");
  const [a, b] = get().board;
  get().arrange([b.id, a.id]);
  await get().submit("No, I meant Saturday.", options);
  assert.deepEqual(turns(get), [3, 1]);
  assert.equal((await readInput(requests[0])).focusedIndex, 1);
  await get().submit("Edit card 6", options);
  assert.match(get().error, /no longer/);
  assert.equal(requests.length, 1);
});

test("an explicit model update may resolve an ambiguous follow-up and cannot write to a missing turn", async () => {
  const { thread, make } = setup();
  const program = packing('Scene("update", 1, "wide"),');
  assert.deepEqual(parseScene(program, parser), { mode: "update", targetTurn: 1, width: "wide" });
  assert.deepEqual(parseScene(scene('"update", 0'), parser), { mode: "append" });
  assert.deepEqual(parseScene(scene('"update", 2.5'), parser), { mode: "append" });
  thread.getMessages = async () => [...turn("Packing", packing()), ...turn("Second", two)];
  const replies = [program, scene('"update", 42')];
  const get = make(() => reply(replies.shift()));
  await get().openThread("mine");
  get().saveState(get().board[0], { $booked: true, $days: 4, $extra: "gone" });
  await get().submit("Four days in total", options);
  assert.deepEqual(turns(get), [3, 2]);
  assert.deepEqual(get().current.state, { $booked: true, $days: 4 });
  await get().submit("More detail", options);
  assert.deepEqual(turns(get), [3, 2, 4]);
  assert.equal(get().current.scene.mode, "append");
});

test("a requested change to a control default wins over a prior local value", async () => {
  const { thread, make } = setup();
  thread.getMessages = async () => turn("Packing", packing());
  const get = make(() => reply(packing().replace("$days = 2", "$days = 6")));
  await get().openThread("mine");
  get().saveState(get().current, { $booked: true, $days: 4 });
  await get().submit("Actually make it for six days", options);
  assert.deepEqual(get().current.state, { $booked: true });
  get().undo();
  assert.deepEqual(get().current.state, { $booked: true, $days: 4 });
});

test("cloud-only reconstruction applies explicit corrections when Scene was omitted", async () => {
  const { thread, make } = setup();
  thread.getMessages = async () => [...turn("Agenda", one), ...turn("Hours", two),
    ...turn("Update the first card", packing()), ...turn("Actually make it for two", one)];
  const get = make();
  await get().openThread("mine");
  assert.deepEqual(turns(get), [4, 2]);
  get().undo();
  assert.deepEqual(turns(get), [3, 2]);
  get().undo();
  assert.deepEqual(turns(get), [1, 2]);
});

test("a named edit can target an earlier subject, while a selected card takes precedence", async () => {
  const { make } = setup();
  const get = make(() => reply(scene('"update", 1')));
  await get().openThread("mine");
  await get().submit("Update the itinerary for dinner", options);
  assert.deepEqual(turns(get), [3, 2]);
  await get().submit("Update the budget to include dinner", options, get().board[1]);
  assert.deepEqual(turns(get), [3, 4]);
});

test("a correction inherits the last chosen width, can resize the same slot and survives reload", async t => {
  const { thread, make } = setup();
  const original = scene('"append", null, "medium"');
  const changed = scene('"update", 1');
  const resized = scene('"update", 2, "small"');
  const programs = [original];
  thread.getMessages = async () => programs.flatMap((program, i) => turn("Result " + i, program));
  let feed;
  const get = make(() => stream(new ReadableStream({ start(controller) { feed = controller; } })));
  await get().openThread("mine");
  for (const [request, program, expected] of [["Edit this card", changed, "medium"], ["Make it narrower", resized, "small"]]) {
    const running = get().submit(request, options);
    feed.enqueue(new TextEncoder().encode(ai(program)));
    await t.waitFor(() => assert.equal(get().activity, "Updating"));
    assert.equal(get().previewTarget.id, get().current.id);
    assert.equal(get().previewTarget.scene.width, "medium");
    feed.close();
    await running;
    programs.push(program);
    assert.equal(get().board.length, 1);
    assert.equal(get().current.scene.width, expected);
  }
  const again = make();
  await again().restore();
  assert.equal(again().current.scene.width, "small");
  await again().openThread("mine");
  again().undo();
  assert.equal(again().current.scene.width, "medium");
});

test("only a successful, current request returns an answer for playback, even when prompts repeat", async () => {
  const { requests, make } = setup();
  const pending = Promise.withResolvers();
  const replies = [reply(one), reply("root = Col([unfinished])"), pending.promise, reply(two)];
  const get = make(() => replies.shift());
  const say = () => get().submit("Again", { ...options, spokenReply: true, model: "unwanted" });
  const first = await say();
  assert.equal(first, get().current);
  const payload = await requests[0].clone().json();
  assert.equal(payload.spokenReply, true);
  assert.equal("model" in payload, false);
  assert.equal(await say(), undefined);
  assert.equal(get().current, first);
  const interrupted = say();
  const last = await say();
  pending.resolve(reply(one));
  assert.equal(await interrupted, undefined);
  assert.equal(get().current, last);
  assert.equal(last.program, two);
});

test("only stable, on-screen card identities cross the network, in current board order", async () => {
  const { requests, make } = setup();
  const get = make(() => reply(scene('"append"')));
  await get().openThread("mine");
  const [a, b] = get().board;
  get().arrange([b.id, a.id]);
  await get().submit("Compare these two", { ...options, onScreen: [a.id, "other:1", b.id, a.id] });
  assert.deepEqual((await readInput(requests[0])).onScreen, [2, 1]);
  await get().submit("Tell me about this", { ...options, onScreen: [a.id] }, a);
  const body = await requests[1].json();
  assert.deepEqual(body.onScreen, [1]);
  assert.equal("spokenReply" in body, false);
  assert.equal("cards" in body, false);
});

test("saved provider controls restore as settings on disk and in cloud history", async () => {
  const { make, thread, disk } = setup();
  const old = 'root = Col([ControlPanel("model"), Text("model")])';
  const updated = 'root = Col([ControlPanel("settings"), Text("model")])';
  const item = { threadId: "mine", question: "Settings", index: 0, id: "mine:0", program: old };
  disk.set("screenless:workspace:v1:owner", JSON.stringify({ board: [item], edits: {} }));
  thread.getMessages = async () => turn("Settings", old);
  const get = make();
  await get().restore();
  assert.equal(get().error, null);
  assert.equal(get().current.program, updated);
  assert.equal(readHistory("mine", turn("Settings", old), parser).answers[0].program, updated);
});

test("an unchanged planner keeps local picks through resizing, revised options never inherit ordinals", async () => {
  const { requests, make, thread } = setup();
  const plan = { title: "Weekend", questions: [{ label: "Pace", options: ["Slow", "Fast"] },
    { label: "Place", options: ["Sea", "Town"] }] };
  const planner = 'root = Col([PlanForm("Weekend", ' + JSON.stringify(plan.questions) + ')])';
  const revised = planner.replace("Fast", "Active");
  thread.getMessages = async () => turn("Weekend", planner);
  const replies = [reply(planner), reply(revised)];
  const get = make(() => replies.shift());
  await get().openThread("mine");
  const state = { [planField(plan)]: { value: { step: 1, picks: [0, null] } } };
  get().saveState(get().current, state);
  await get().submit("Make this wider", options);
  assert.deepEqual(get().current.state, state);
  await get().submit("Edit this card", options);
  assert.equal(get().current.state, undefined);
  for (const request of requests) assert.equal((await readInput(request)).formState, undefined);
});

test("the board follows the visible reader for a correction, rejects stale snapshots and clears context on reset", async () => {
  const { make, requests } = setup();
  const get = make(() => reply(scene('"append"')));
  await get().openThread("mine");
  const [a] = get().board;
  const selected = { ...options, onScreen: [a.id] };
  await get().submit("Actually, make that tomorrow", selected);
  assert.deepEqual(turns(get), [3, 2]);
  assert.equal((await readInput(requests[0])).focusedIndex, 0);
  assert.equal(await get().submit("Make it simpler", selected), undefined);
  assert.equal(requests.length, 1);
  get().saveState(get().current, { $units: 2 });
  await get().submit("Start fresh and compare bikes", { ...options, onScreen: [get().current.id] },
    get().current, "discarded passage");
  const input = await readInput(requests[1]);
  assert.deepEqual(input.visibleTurns, []);
  assert.deepEqual(input.onScreen, []);
  assert.equal(input.focusedIndex, undefined);
  assert.equal(input.selectedText, undefined);
  assert.equal(input.formState, undefined);
});

test("placement cues protect clear corrections while leaving open follow-ups to the model", () => {
  assert.equal(cardIntent("Actually, make that tomorrow."), "update");
  assert.equal(cardIntent("Remove the expensive ones"), "update");
  assert.equal(cardIntent("Show that on a map"), "replace");
  assert.equal(cardIntent("Keep this and find another option"), "append");
  for (const text of ["Is there a cheaper option?", "Do the same for Bengaluru", "Find an earlier one",
    "What if I switch to the train?", "How does that change the forecast?"]) assert.equal(cardIntent(text), undefined);
});

test("cloud-only replay keeps a correction to a previously pointed-at older card", async () => {
  const { thread, make } = setup();
  thread.getMessages = async () => [...turn("Tasks", one), ...turn("Schedule", two),
    ...turn("Make this simpler", scene('"update", 1'))];
  const get = make();
  await get().openThread("mine");
  assert.deepEqual(turns(get), [3, 2]);
  get().undo();
  assert.deepEqual(turns(get), [1, 2]);
});

test("link uses one voiced question only and never sends the display name", async () => {
  const { make, thread, requests, disk } = setup();
  thread.listThreads = async () => ({ threads: [{ id: "prior", title: "never share", createdAt: 100 }] });
  const get = make(() => reply(one));
  await get().openThread("mine");
  await get().refreshThreads();
  get().linkSpace({ id: "prior", name: "private heading" });
  await get().submit("Generated card press", options);
  assert.equal(get().reference.id, "prior");
  await get().submit("Compare the two", { ...options, fromVoice: true });
  assert.equal(get().reference, null);
  await get().submit("What else?", { ...options, fromVoice: true });
  const outgoing = await Promise.all(requests.map(request => request.json()));
  assert.deepEqual(outgoing.map(body => body.referenceThread), [undefined, "prior", undefined]);
  assert.doesNotMatch(JSON.stringify(outgoing), /private heading|never share|fromVoice/);
  assert.doesNotMatch([...disk.values()].join(""), /private heading|never share/);
});

test("links are owner-scoped, removed on switching or deleting and absent after reload", async () => {
  const { make, thread, requests } = setup();
  thread.listThreads = async () => ({ threads: [{ id: "prior", title: "", createdAt: 100 }] });
  const get = make(() => reply(one));
  const link = () => get().linkSpace({ id: "prior", name: "Old" });
  get().linkSpace({ id: "absent", name: "Hidden" });
  assert.equal(get().reference, null);
  await get().refreshThreads();
  link();
  assert.equal(get().reference.id, "prior");
  assert.equal(make(() => reply(one), "other")().reference, null);
  assert.equal(make(() => reply(one))().reference, null);
  await get().openThread("mine");
  assert.equal(get().reference, null);
  link();
  get().newThread();
  assert.equal(get().reference, null);
  link();
  await get().deleteThread("prior");
  assert.equal(get().reference, null);
  assert.equal(requests.length, 0);
});

test("a new task keeps earlier work reachable and survives a correction, local restore and cloud replay", async () => {
  const { thread, make } = setup();
  const messages = [...turn("Trip", one), ...turn("Packing", two)];
  thread.getMessages = async () => messages;
  const fresh = scene('"branch", null, "small"', "Review");
  const edit = scene('"update", 3, "small"', "Review today");
  const next = scene('"append", null, "medium"', "Open issues");
  const queue = [fresh, edit, next];
  const get = make(() => reply(queue.shift()));
  await get().openThread("mine");
  await get().submit("What is the status of my latest pull request?", options, get().board[0]);
  messages.push(...turn("What is the status of my latest pull request?", fresh));
  assert.deepEqual(turns(get), [1, 2, 3]);
  assert.equal(get().current.scene.startsGroup, true);
  await get().submit("Refresh this card", options);
  messages.push(...turn("Refresh this card", edit));
  await get().submit("Which issues are related?", options);
  messages.push(...turn("Which issues are related?", next));
  const again = make();
  await again().restore();
  const remote = setup();
  remote.thread.getMessages = async () => messages;
  const cloud = remote.make();
  await cloud().openThread("mine");
  for (const state of [get, again, cloud]) {
    assert.deepEqual(turns(state), [1, 2, 4, 5]);
    assert.deepEqual(state().board.map(item => !!item.scene.startsGroup), [false, false, true, false]);
  }
  get().undo();
  get().undo();
  assert.deepEqual(turns(get), [1, 2, 3]);
  assert.equal(get().current.scene.startsGroup, true);
});
