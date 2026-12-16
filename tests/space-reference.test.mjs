import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { buildMessage } from "@openuidev/lang-core";
import { buildSync } from "esbuild";
import { readInput } from "../src/server/input.ts";

const { outputFiles } = buildSync({
  entryPoints: ["src/server/space-reference.ts"], platform: "node", format: "cjs",
  bundle: true, packages: "external", write: false,
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { spaceReference } = compiled.exports;
const signal = new AbortController().signal;
const history = [new HumanMessage("private question"), new AIMessage('root = Col([Text("Earlier answer")])'),
  new HumanMessage("Latest question"), new AIMessage({ content:"", tool_calls:[{id:"call",name:"private",args:{}}] }),
  new ToolMessage({ content:"private result",tool_call_id:"call" })];
const pick = raw => spaceReference("other", "owner", signal, async () => true,
  async () => [...history, new AIMessage(raw)]);

test("reference must be a distinct real thread ID, never a supplied answer", async () => {
  const parse = referenceThread => readInput(new Request("https://screenless.test", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({threadId:"mine",referenceThread, otherSpace:"private",messages:[{role:"user",content:"Compare"}]}),
  }));
  for (const invalid of ["mine","__screenless_new__","x/../y","",7,null,{},"a".repeat(201)])
    assert.equal(await parse(invalid),400);
  assert.deepEqual(await parse("other"),{threadId:"mine",question:"Compare",referenceThread:"other"});
});

test("owner verification precedes any linked history read", async () => {
  assert.equal(await spaceReference("foreign","owner",signal,async (...args) => {
    assert.deepEqual(args, ["foreign","owner",signal]);
    return false;
  }, async () => assert.fail("wrong owner")), undefined);
});

test("the reference contains only visible, static text in the latest completed answer", async () => {
  const content = 'root = Col([Scene("append",null,"small","hidden speech"), Title("Distance"), Readout("12 km","On foot"), ControlPanel("settings")])\norphan = Text("private")';
  assert.deepEqual(await pick(buildMessage({ content, end:true })), {untrusted:true,latestAnswer:"Distance\n12 km\nOn foot"});
  assert.equal(await pick(buildMessage({content,end:false})), undefined);
  assert.equal(await pick({content,tool_calls:[{id:"b",name:"read",args:{}}]}), undefined);
  for (const raw of ['root = Col([ControlPanel("settings")])','root = Col([Text("API key abcdef")])',
      'root = Col([Text("https://example.com/?secret=123")])','root = Col([Text("Bearer abc")])','not a program'])
    assert.equal(await pick(raw),undefined);
  assert.equal((await pick('root = Col([Text("' + "long answer ".repeat(90) + '")])')).latestAnswer.length,640);
});
