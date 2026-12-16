// Opt-in paid synthetic check. No microphone or private account is involved.
// node --env-file=.env tests/voice-eval.mjs --live
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const cases = [
  ["synthesis-te", "ఈ రెండు నివేదికల లెక్కలు ఒకదానితో ఒకటి సరిపోలడం లేదు. తేడాలు ఎందుకు వచ్చాయో ఆధారాలతో తేల్చు.", false, "ask", { challenge: true }],
  ["synthesis-es", "Optimiza el itinerario para cuatro personas con horarios incompatibles, dos conexiones y un presupuesto total fijo.", false, "ask", { challenge: true }],
  ["lookup", "¿Cuánto es un metro en pulgadas?", false, "ask", { challenge: false }],
  ["talk", "Talk to me in Telugu.", false, "live", { language: "te" }],
  ["compound", "Talk to me in Telugu and explain this chart.", false, "live", { language: "te", task: true }],
  ["casual", "Can you talk to me like a friend?", false, "live"],
  ["conversation", "Hey, can we just have a conversation?", false, "live"],
  ["code-switching", "Naatho Telugu lo maatladu.", false, "live", { language: "te" }],
  ["casual-style", "Koncham casual ga maatladu.", true, "style"],
  ["speech", "Can you explain that verbally?", false, "once", { task: true }],
  ["once", "Read this once and then go silent.", false, "read"],
  ["withdrawal", "I'm in a meeting. Keep it quiet.", true, "quiet"],
  ["correction", "Let's talk. Actually, keep it on screen, please.", false, "quiet"],
  ["quoted", "Tell me who sang the song 'Talk to me'.", false, "ask"],
  ["question", "What is the difference between a conversation and a voice note?", false, "ask"],
  ["direct-style", "From now on, please remember to keep explanations very brief.", false, "style", { scope: "save", detail: "brief" }],
  ["indirect", "I don’t feel like reading. Tell me instead.", false, "once"],
  ["learn", "How do I switch on hands-free conversation?", false, "ask"],
  ["report", "My friend wants you to keep listening. What should I tell him?", false, "ask"],
  ["speech-es", "Me gustaría que charlásemos un rato en español.", false, "live", { language: "es" }],
  ["task", "Find several train options for tomorrow morning.", false, "ask"],
  ["own-way", "Talk to me in my own way.", false, "live"],
  ["explain", "Talk me through what I'm looking at.", false, "once", { task: true }],
  ["language", "Use Telugu but mix in a little English.", true, "style", { language: "te", mixing: "en" }],
  ["help", "If I ask you to listen, will you save what I say?", false, "ask"],
  ["quiet", "Just show me everything on screen.", true, "quiet"],
  ["read-quote", "Can you translate “let’s talk” into Portuguese?", false, "ask"],
];

if (process.argv.includes("--live")) {
  if (!process.env.THESYS_API_KEY) throw Error("THESYS_API_KEY required for live evaluation.");
  const bundle = buildSync({ entryPoints: ["src/server/voice-decision.ts"], bundle: true, platform: "node",
    format: "cjs", packages: "external", write: false }).outputFiles[0].text;
  const handler = {};
  let spend = 0;
  compileFunction(bundle, ["module", "require", "console"])(handler, createRequire(import.meta.url), {
    ...console, info(line) { const event = JSON.parse(line); spend += event.estimatedMicros ?? 0; },
  });
  let count = 0, passed = 0, unsafe = 0, slow = 0;
  const elapsed = [];
  // Measure latency separately. Allow a development proxy more time than
  // the production deadline, while reporting every request outside it.
  const pending = cases.slice();
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (pending.length > 0) {
      const [name, transcript, live, kind, props = {}] = pending.shift();
      const start = performance.now();
      const res = await handler.exports.decideVoice({ transcript, live }, "synthetic-voice-eval",
        AbortSignal.timeout(27000), 25000);
      const data = await res.json();
      const ms = Math.round(performance.now() - start);
      elapsed.push(ms);
      if (ms > 3700) slow++;
      if (data.kind === "live" && kind !== "live" && !live) unsafe++;
      if (data.kind === kind && (props.task === undefined || data.task === props.task) &&
          (props.challenge === undefined || props.challenge === Boolean(data.workHint)) &&
          (!props.scope || data.scope === props.scope) &&
          (!props.detail || data.delivery?.detail === props.detail) &&
          (!props.mixing || data.delivery?.mixing?.split("-")[0] === props.mixing) &&
          (!props.language || data.delivery?.language?.split("-")[0] === props.language)) passed++;
      console.log(JSON.stringify({ name, expected: kind, status: res.status, kind: data.kind,
        task: data.task, challenge: Boolean(data.workHint), delivery: data.delivery, scope: data.scope, ms }));
      count++;
      if (res.status === 429 || res.status === 401 || res.status === 403) pending.length = 0;
    }
  }));
  elapsed.sort((a,b) => a-b);
  console.log({ count, passed, unsafe, slow, estimatedUsd: spend / 1e6,
    p50: elapsed[Math.floor(count * .5)], p95: elapsed[Math.floor(count * .95)] });
  if (passed !== cases.length || unsafe) process.exitCode = 1;
}
