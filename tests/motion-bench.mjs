// node tests/motion-bench.mjs [output.html]. No application routes, credentials or network.
// Open the file with ?matrix for four real viewport sizes. Add &layout=1…6,
// &long, &home=0 for first use, or &home=6 for connected and personal data.
// ?shortcuts&reset&fail runs six local navigation commands, one per hold.
// ?mic&reset&metrics uses the browser’s actual audio encoder. Hold Space or the mic
// for a second to encode a silent-to-you synthetic tone with real MediaRecorder.
// Expect Settings, tracks ended, one upload, an audio MIME type and nonzero bytes.
// Add &wait=3000 to test Stop, &fail for HTTP 502 or &denied for denied permission.
// This mode requires a user gesture. No hardware microphone or audio service is used.
// ?flow&reset starts with Tokyo. Hold Space for an itinerary, a packing
// checklist, then a shorter itinerary that revises the existing one.
// &auto performs one hold and release (automatic in ?matrix&flow).
// &wait=3000 delays the first chunk by 3s. &metrics reports release-to-DOM
// timing with simulated input/network. &phone shows a single phone viewport.
// ?matrix&gallery and ?matrix&table each isolate one wide content type.
// Omit matrix for a full-size board. Add &metrics for its visible bounds.
// Measurements show extra scrollable pixels as x,y and cards as x,y,w,h.
// y+N denotes the inner reader’s own overflow. &reset reseeds a standalone board.
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

// ?launch shows first paint. ?planner and ?revise exercise real form state
// and conflicting placement hints. ?movie and ?reader optionally load public
// content only with an explicit --live-embeds after the output path.
const media = process.argv.includes("--live-embeds");
const out = process.argv[2] ?? "/tmp/screenless-motion.html";
const { outputFiles } = await build({
  entryPoints: { bench: "tests/motion-bench/client.jsx" }, bundle: true, write: false,
  outdir: "memory", jsx: "automatic", minify: true, external: ["/screenless.svg"],
  loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl" },
  define: { __LIVE_EMBEDS__: JSON.stringify(media), "process.env.NODE_ENV": '"production"', "process.env": "{}" },
});
const mark = await readFile("public/screenless.svg");
const css = outputFiles.find(file => file.path.endsWith(".css")).text
  .replaceAll("/screenless.svg", "data:image/svg+xml;base64," + mark.toString("base64"));
const extraFrames = media ? " https://www.youtube-nocookie.com https://docs.python.org" : "";
const extraMedia = media ? " https://tile.openstreetmap.org https://upload.wikimedia.org; connect-src https://en.wikipedia.org" : "";
const script = outputFiles.find(file => file.path.endsWith(".js")).text;
await writeFile(out, `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Screenless · motion test</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' file:${extraFrames}; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:${extraMedia}; font-src data:">
<style>${css}</style><div id="app"></div>
<script>${script.replace(/<\/script/gi, "<\\/script")}</script></html>`);
console.log(out);

