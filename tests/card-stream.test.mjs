import assert from "node:assert/strict";
import test from "node:test";
import { AIMessageChunk, ToolMessage } from "@langchain/core/messages";
import { EventType, langGraphAdapter } from "@openuidev/react-headless";
import { cardStream, GatewayRefusal } from "../src/server/card-stream.ts";

const decode = response => Array.fromAsync(langGraphAdapter().parse(response));
const chunk = (content, id = "a") => [new AIMessageChunk({ content, id }), { diagnostics: "private metadata" }];

test("tool feedback arrives promptly but even a complete-looking card waits for successful persistence", async () => {
  let source;
  const stream = cardStream(new ReadableStream({ start(controller) { source = controller; } }));
  const reader = stream.getReader();
  source.enqueue(chunk("private preamble"));
  source.enqueue([new AIMessageChunk({
    content: "", tool_call_chunks: [{ id: "tool", name: "get_weather", args: "private city", index: 0 }],
  }), {}]);
  const start = new TextDecoder().decode((await reader.read()).value);
  assert.match(start, /get_weather/);
  assert.doesNotMatch(start, /private/);
  source.enqueue([new ToolMessage({ content: "private reading", tool_call_id: "tool" }), {}]);
  const end = new TextDecoder().decode((await reader.read()).value);
  assert.doesNotMatch(end, /private/);
  source.enqueue(chunk("private correction", "b"));
  const program = 'root = Col([Scene("append", null, "medium"), Title("చికెన్ కర్రీ")])';
  for (const char of program) source.enqueue(chunk(char, "c"));
  source.enqueue(chunk("", "metadata"));
  const next = reader.read();
  await new Promise(resolve => setImmediate(resolve));
  source.close();
  const output = new TextDecoder().decode((await next).value);
  const events = await decode(new Response(start + end + output));
  assert.deepEqual(events.filter(e => e.type === EventType.TEXT_MESSAGE_CONTENT).map(e => e.delta), [program]);
  assert.doesNotMatch(output, /private/);
});

test("a late failure never publishes the partial card or internal diagnostics", async () => {
  for (const [error, message] of [
    [new Error("private storage diagnostic"), "Screenless couldn’t finish this response."],
    [new Error("private wrapper", { cause: new GatewayRefusal("Allowance reached.", 429) }), "Allowance reached."],
  ]) {
    let source;
    const result = decode(new Response(cardStream(new ReadableStream({ start(controller) { source = controller; } }))));
    source.enqueue(chunk('root = Col([Title("Partial")])'));
    await new Promise(resolve => setImmediate(resolve));
    source.error(error);
    const events = await result;
    assert.deepEqual(events.map(e => e.type), [EventType.RUN_ERROR]);
    assert.equal(events[0].message, message);
  }
});

test("closing the response cancels upstream work while holding an incomplete program", async () => {
  let reason;
  const stream = cardStream(new ReadableStream({
    start(controller) { controller.enqueue(chunk("root = Col(")); },
    cancel(value) { reason = value; },
  }));
  await stream.cancel("interrupted");
  assert.equal(reason, "interrupted");
});
