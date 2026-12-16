// Opt-in, paid integration check against the real agent and public search.
// No typed prompt, production history, auth session or connected app is read.
// The SDK's conversation write is captured in memory and never forwarded.
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HumanMessage } from "@langchain/core/messages";
import { createParser, parseMessage } from "@openuidev/lang-core";

if (!process.argv.includes("--live") || !process.env.THESYS_API_KEY) {
  console.log("Opt in with node --env-file=.env tests/visual-eval.mjs --live. Uses paid public search and inference.");
  process.exit(0);
}
const cases = [
  ["landmark", "Show two photographs of the Lotus Temple in Delhi, with a caption for each.", /sl-story/],
  ["recipe", "Show me how to make mint tea for two, with a photo of the finished drink.", /sl-recipe/],
  ["watch", "Keep an eye on interaction design for me every weekend.", /WatchTopic\(\s*"[^"]+"\s*,\s*"weekends"/i],
  ["comparison", "Compare these two subscriptions side by side. Cedar costs $8 a month for 40 GB. Elm costs $12 for 100 GB.", /sl-comparison/],
  ["fact", "What's the capital of Finland?", /sl-value/],
];
const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export {createChatGraph} from "./src/agent";
    export {cardStream} from "./src/server/card-stream";
    export {profiles, workload} from "./src/server/intelligence";
    export {library} from "./src/lib/library";
    export {Renderer} from "@openuidev/react-lang";
  ` },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", jsx: "automatic",
});
process.env.SCREENLESS_VISUAL_METRICS = "1";
process.env.SCREENLESS_AUTH = "local";
const network = globalThis.fetch;
const events = [];
const log = entry => {
  try {
    const event = JSON.parse(entry);
    if (event.visual || event.usage) events.push(event);
  } catch {}
};
console.info = console.debug = log;
let output = "", calls = 0, searches = 0;
let ceiling = 0;
const cap = Math.min(495000, Number(process.env.VISUAL_EVAL_MICROS ?? 495000));
if (!(cap > 0)) throw Error("Invalid evaluation budget");
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const u = new URL(req.url);
  if (u.origin !== "https://api.thesys.dev" || req.method !== "POST") throw Error("Unexpected endpoint");
  const body = await req.clone().json();
  if (u.pathname === "/v1/conversations/visual-eval/items") {
    output = body.items.at(-1)?.content?.[0]?.text ?? "";
    return Response.json({ data: body.items.map((item, i) => ({ ...item, id: "local_" + i })) });
  }
  if (u.pathname === "/v1/chat/completions") {
    if (calls++ >= 2 || body.model !== profiles.standard.model) throw Error("Model cap");
    const reserve = (Math.ceil(JSON.stringify(body).length / 4) + 256) * profiles.standard.write +
      body.max_completion_tokens * profiles.standard.output;
    if (ceiling + reserve > cap) throw Error("Cost cap");
    ceiling += reserve;
  } else if (u.pathname === "/v1/search/images" || u.pathname === "/v1/search/web") {
    if (searches++ >= 2) throw Error("Search cap");
  } else throw Error("Unexpected route");
  return network(req, { redirect: "error" });
};
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const {createChatGraph, profiles, workload, library, Renderer, cardStream} = compiled.exports;
const parser = createParser(library.toJSONSchema(), library.root);
const selected = process.argv.slice(3);
if (selected.some(choice => !cases.some(([name]) => choice === name))) {
  throw Error("Select landmark, recipe, fact, watch or comparison");
}
for (const [name, question, expected] of cases) {
  if (selected.length && !selected.includes(name)) continue;
  const spent = ceiling;
  events.length = 0;
  calls = searches = 0;
  output = "";
  const start = Date.now();
  const graph = createChatGraph(workload({ question }), { web: true, images: true }, "local:visual-eval", []);
  const result = {};
  try {
    const stream = await graph.stream({ conversationId: "visual-eval", turnStart: 0, messages: [new HumanMessage(question)] },
      { streamMode: "messages", signal: AbortSignal.timeout(55000), recursionLimit: 8 });
    await new Response(cardStream(stream, () => output)).text();
    if (!output) throw Error("Incomplete");
    const response = parseMessage(output).content;
    result.schemaErrors = parser.parse(response).meta.errors.length;
    const html = renderToStaticMarkup(createElement(Renderer, { response, library, isStreaming: false, publishObservability: false }));
    result.expected = expected.test(name === "watch" ? response : html);
    if (process.env.SCREENLESS_EVAL_DIR && !result.schemaErrors) {
      const { writeFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      await writeFile(join(process.env.SCREENLESS_EVAL_DIR, name + ".txt"), response, {flag:"wx", mode: 0o600});
    }
    result.photo = html.includes("<img");
    result.source = html.includes("Photo source");
    result.controls = html.includes("<button");
  } catch {
    result.failed = true;
  }
  const usage = events.filter(event => event.usage);
  if (usage.length === calls && usage.every(event => event.measured && Number.isFinite(event.estimatedMicros)))
    ceiling = spent + usage.reduce((sum, event) => sum + event.estimatedMicros, 0);
  const program = events.find(event => event.visual === "program");
  result.pass = !result.failed && !result.schemaErrors && result.expected && (name === "fact" || name === "watch" || name === "comparison"
    ? !result.photo && !searches && (name !== "comparison" || result.controls)
    : result.photo && result.source && result.controls && (program?.paired ?? 0) >= (name === "recipe" ? 1 : 2));
  if (!result.pass) process.exitCode = 1;
  console.log(JSON.stringify({ name, elapsedMs: Date.now() - start, ...result, ceiling, events }));
}
