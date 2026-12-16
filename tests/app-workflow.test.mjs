import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { HumanMessage } from "@langchain/core/messages";
import { EventType, langGraphAdapter } from "@openuidev/react-headless";
import { buildSync } from "esbuild";

function testAgent() {
  const { outputFiles } = buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      export { createChatGraph } from "./src/agent";
      export { cardStream } from "./src/server/card-stream";
    ` },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  });
  const compiled = {};
  compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
  return compiled.exports;
}

// Run the real LangGraph, OpenAI streaming adapter and OpenUI persistence.
// This file has its own test process. Replace network and credentials before
// loading the agent so neither requests nor traces can leave this fixture.
test("one graph discovers, reads independent records, follows a result and saves the completed turn once", async t => {
  const env = process.env;
  process.env = { APP_ID: "test", NODE_ENV: "development", THESYS_API_KEY: "test-only", COMPOSIO_API_KEY: "test-only" };
  t.after(() => { process.env = env; });

  const prompts = [], writes = [], reads = [], usage = [], requests = [];
  t.mock.method(console, "info", entry => usage.push(JSON.parse(entry)));
  const call = (name, args, index = 0) => ({
    id: "call_" + prompts.length + "_" + index, type: "function", index,
    function: { name, arguments: JSON.stringify(args) },
  });
  const reply = (delta, capped = false) => {
    const chunk = { id: "reply-" + prompts.length, object: "chat.completion.chunk", model: prompts.at(-1).model,
      choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: capped ? "length" : delta.tool_calls ? "tool_calls" : "stop" }] };
    const completion_tokens = capped ? prompts.at(-1).max_completion_tokens : 20;
    const usage = { prompt_tokens: 40, completion_tokens, total_tokens: 40 + completion_tokens };
    const events = [chunk, { ...chunk, choices: [], usage }].map(value => "data: " + JSON.stringify(value) + "\n\n");
    return new Response(events.join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  };
  const output = 'root = Col([Scene("append", null, "small"), Title("Sunrise")])';
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body = req.method === "POST" ? await req.json() : {};
    requests.push(url.pathname);
    if (url.pathname === "/v1/chat/completions") {
      prompts.push(body);
      if (prompts.length === 1) return reply({ tool_calls: [call("composio_search", { query: ["read records", "find title"] })] });
      if (prompts.length === 2) return reply({ tool_calls: [1, 2].map((page, i) =>
        call("composio_execute", { slug: "FIXTURE_LIST", args: { page } }, i)) });
      if (prompts.length === 3) {
        const id = JSON.parse(body.messages.at(-1).content).data.id;
        return reply({ tool_calls: [call("composio_execute", { slug: "FIXTURE_TITLE", args: { id } })] });
      }
      if (prompts.length === 5) return reply({ tool_calls: [call("composio_search", { query: "more records" })] }, true);
      return reply({ content: output });
    }
    if (url.pathname === "/v1/conversations/fixture/items" && req.method === "POST") {
      writes.push(body.items);
      return Response.json({ data: body.items.map((item, i) => ({ ...item, id: "item_" + i })) });
    }
    if (url.origin !== "https://backend.composio.dev") throw Error("Unexpected network request.");
    if (url.pathname.endsWith("/session") && body.connected_accounts) {
      assert.equal(body.user_id, "test:owner");
      assert.deepEqual(body.toolkits, { enable: ["fixture"] });
      assert.deepEqual(body.connected_accounts, { fixture: ["ca_fixture"] });
      return Response.json({ session_id: "trs_pinned", config: { ...body, toolkits: { enabled: ["fixture"] },
        tags: { enabled: body.tags.enable, disabled: body.tags.disable } } });
    }
    if (url.pathname.endsWith("/session")) return Response.json({ session_id: "trs_fixture" });
    if (url.pathname.endsWith("/search")) {
      const schema = tool_slug => ({ toolkit: "FIXTURE", tool_slug, hasFullSchema: true, input_schema: { type: "object" } });
      return Response.json({ success: true, tool_schemas: { list: schema("FIXTURE_LIST"), title: schema("FIXTURE_TITLE") },
        toolkit_connection_statuses: [{ toolkit: "fixture", has_active_connection: true, connection_details: { name: "private-profile" } }] });
    }
    if (url.pathname.endsWith("/connected_accounts"))
      return Response.json({ items: [{ id: "ca_fixture", user_id: "test:owner", toolkit: { slug: "fixture" }, status: "ACTIVE" }] });
    if (url.pathname.endsWith("/execute")) {
      assert.ok(url.pathname.endsWith("/trs_pinned/execute"));
      reads.push(body);
      const data = body.tool_slug === "FIXTURE_LIST" ? { id: "record-" + body.arguments.page } : { title: "Sunrise" };
      return Response.json({ result_type: "completed", log_id: "log_" + reads.length, data });
    }
    throw Error("Unexpected app request.");
  });
  const { createChatGraph, cardStream } = testAgent();
  const graph = createChatGraph("standard", { composio: true }, "test:owner", []);
  const stream = await graph.stream({
    conversationId: "fixture", turnStart: 1, messages: [new HumanMessage("Private context"), new HumanMessage("Find the second title")],
  }, { streamMode: "messages", recursionLimit: 14 });
  const result = await new Response(cardStream(stream)).text();
  assert.doesNotMatch(result, /record-2|fixture|private|tool_schemas|sessionId|langgraph_step/i);
  const events = [];
  for await (const event of langGraphAdapter().parse(new Response(result))) events.push(event);
  const byType = type => events.filter(event => event.type === type);
  assert.deepEqual(byType(EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta), [output]);
  assert.deepEqual(byType(EventType.TOOL_CALL_START).map(event => event.toolCallName),
    ["composio_search", "composio_execute", "composio_execute", "composio_execute"]);
  assert.equal(byType(EventType.TOOL_CALL_ARGS).length, 0);
  assert.equal(byType(EventType.TOOL_CALL_RESULT).length, 4);
  assert.equal(byType(EventType.TOOL_CALL_END).length, 4);
  assert.equal(prompts.length, 4);
  const config = JSON.parse(prompts[0].messages[0].content[0].text.split("\n").slice(1).join("\n"));
  const { schema, componentGroups } = config.chatLibrary;
  for (const component of ["Input", "TextArea", "Form", "YouTube"]) {
    assert.ok(!schema.$defs[component] && !schema.properties[component] && !schema.required.includes(component));
    assert.ok(!componentGroups.some(group => group.components.includes(component)));
  }
  for (const component of ["Recipe", "TravelOptions", "PlanForm", "Video", "Scene"])
    assert.ok(schema.$defs[component]);
  assert.equal(usage.length, 4);
  assert.ok(usage.every(entry => entry.measured && entry.inputTokens === 40 && entry.outputTokens === 20));
  assert.doesNotMatch(JSON.stringify(usage), /Private|fixture|Sunrise|owner|records/i);
  assert.equal(requests.filter(path => path.endsWith("/connected_accounts")).length, 2);
  assert.equal(requests.filter(path => path.endsWith("/search")).length, 1);
  assert.equal(requests.filter(path => path.endsWith("/session")).length, 2);
  assert.equal(requests.length, 13);
  for (const [i, prompt] of prompts.entries()) {
    const escalated = i >= 2;
    assert.equal(prompt.model, escalated ? "openai/gpt-6.2-astra" : "openai/gpt-6.2-sol");
    assert.equal(prompt.reasoning_effort, escalated ? "medium" : "low");
    assert.equal(prompt.max_completion_tokens, escalated ? 5300 : 3000);
    assert.equal(prompt.stream_options.include_usage, true);
    assert.doesNotMatch(JSON.stringify(prompt), /private-profile|ca_fixture/);
  }
  assert.deepEqual(reads.map(read => read.arguments), [{ page: 1 }, { page: 2 }, { id: "record-2" }]);
  assert.ok(reads.every(read => !Object.hasOwn(read, "account")));
  assert.equal(writes.length, 1);
  assert.doesNotMatch(JSON.stringify(writes), /Private context|private-profile|ca_fixture|trs_pinned/);
  assert.match(JSON.stringify(writes), /Find the second title/);

  // A truncated tool call may look syntactically complete. Neither execute
  // nor store it, even with usage metadata arriving after finish_reason.
  const next = createChatGraph("standard", { composio: true }, "test:owner", []);
  const capped = await next.stream({
    conversationId: "fixture", turnStart: 0, messages: [new HumanMessage("Find more records")],
  }, { streamMode: "messages", recursionLimit: 14 });
  assert.match(await new Response(cardStream(capped)).text(), /cut short/);
  assert.equal(usage.at(-1).status, 502);
  assert.equal(usage.at(-1).outputTokens, 3000);
  assert.equal(requests.length, 14);
  assert.equal(writes.length, 1);
});

test("a sourced photo is expanded exactly once before both the history write and the single card event", async t => {
  const env = process.env;
  process.env = { APP_ID: "test", NODE_ENV: "development", THESYS_API_KEY: "test-only" };
  t.after(() => { process.env = env; });
  t.mock.method(console, "info", () => {});
  const image = "https://cdn.example.org/rose-water.jpg?name=rose&size=2";
  const page = "https://example.org/tea";
  const answer = 'root = Col([Scene("append",null,"medium"), Title("Rose tea"), Recipe("5 min","1 cup",["Petals"],["Steep."],{imageUrl:"photo:1",alt:"Fresh rose tea"})])';
  const prompts = [], writes = [], searches = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body = await req.json();
    if (url.pathname === "/v1/chat/completions") {
      prompts.push(body);
      const delta = prompts.length === 1 ? {
        tool_calls: [{ id: "call_image", type: "function", index: 0,
          function: { name: "image_search", arguments: JSON.stringify({ query: "rose tea" }) } }],
      } : { content: answer };
      const chunk = { id: "reply-" + prompts.length, object: "chat.completion.chunk", model: body.model,
        choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: delta.tool_calls ? "tool_calls" : "stop" }] };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname === "/v1/search/images") {
      searches.push(body);
      return Response.json({ results: [{ title: "Fresh rose tea", image_url: image, page_url: page }] });
    }
    if (url.pathname === "/v1/conversations/fixture/items") {
      writes.push(body.items);
      return Response.json({ data: body.items.map((item, i) => ({ ...item, id: "item_" + i })) });
    }
    throw Error("Unexpected request.");
  });
  const { createChatGraph, cardStream } = testAgent();
  let saved;
  const graph = createChatGraph("standard", { images: true }, "test:owner", [], program => { saved = program; });
  const stream = await graph.stream({
    conversationId: "fixture", turnStart: 1,
    messages: [new HumanMessage("Private context"), new HumanMessage("Make rose tea")],
  }, { streamMode: "messages", recursionLimit: 14 });
  const response = new Response(cardStream(stream, () => saved));
  const received = [];
  for await (const event of langGraphAdapter().parse(response)) {
    if (event.type === EventType.TEXT_MESSAGE_CONTENT) received.push(event.delta);
  }
  assert.deepEqual(searches, [{ query: "rose tea" }]);
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[0].tools.map(tool => tool.function.name), ["image_search"]);
  assert.ok(prompts[1].messages.at(-1).content.includes("photo:1"));
  assert.ok(!prompts[1].messages.at(-1).content.includes(image));
  assert.equal(writes.length, 1);
  assert.ok(saved?.includes(image) && saved.includes(page));
  assert.doesNotMatch(saved, /photo:1|source:1|Private context/);
  assert.deepEqual(received, [saved]);
  assert.deepEqual(writes[0].at(-1).content, [{ type: "output_text", text: saved }]);
});
