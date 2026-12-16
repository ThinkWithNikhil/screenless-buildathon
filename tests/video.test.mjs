import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { createParser } from "@openuidev/lang-core";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { embedUrl, observePlayer, youtubeVideo } from "../src/lib/youtube.ts";

const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { VideoActive, VideoPlayer } from "./src/lib/video";
      export { library } from "./src/lib/library";
    `,
  },
  platform: "node", format: "cjs", jsx: "automatic",
  packages: "external", bundle: true, write: false, outfile: "video-test.cjs",
});
const compiled = {};
const require = createRequire(import.meta.url);
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, require);
const { Renderer } = require("@openuidev/react-lang");
const { library, VideoActive, VideoPlayer } = compiled.exports;
const parser = createParser(library.toJSONSchema(), library.root);
const id = "M7lc1UVf-VE";
const canonical = "https://www.youtube.com/watch?v=" + id;
const player = "https://www.youtube-nocookie.com";

test("YouTube links and IDs resolve to one canonical video and keep timestamps", () => {
  for (const input of [id, canonical, "https://youtu.be/" + id, "https://youtube.com/shorts/" + id,
    "https://m.youtube.com/watch?list=abc&v=" + id, "https://www.youtube.com/live/" + id,
    "https://music.youtube.com/watch?v=" + id, "https://youtu.be/" + id + "/", player + "/embed/" + id + "?si=private"]) {
    assert.deepEqual(youtubeVideo(input), { id, url: canonical, start: 0 });
  }
  for (const input of [canonical + "&t=3723", canonical + "&start=3723", canonical + "#t=1h2m3s",
    "https://youtu.be/" + id + "?si=private&t=62m3s"]) {
    assert.deepEqual(youtubeVideo(input), { id, url: canonical + "&t=3723s", start: 3723 });
  }
  for (const invalidTime of ["-4", "3.4", "2x", "5s4m", "7hZZZ", "99999999999999999"]) {
    assert.equal(youtubeVideo(canonical + "&t=" + invalidTime).start, 0);
  }
});

test("the embed uses only a fixed privacy-enhanced host and app-controlled options", () => {
  const video = youtubeVideo(canonical + "&start=43&autoplay=1&origin=https://tracker.test&list=x&controls=0&si=secret");
  const embed = new URL(embedUrl(video, "https://screenless.example.com"));
  assert.equal(embed.origin, player);
  assert.equal(embed.pathname, "/embed/" + id);
  assert.deepEqual(Object.fromEntries(embed.searchParams), {
    autoplay: "0", playsinline: "1", enablejsapi: "1", origin: "https://screenless.example.com", start: "43",
  });
  assert.equal(new URL(embedUrl(youtubeVideo(id), "http://localhost:3000")).searchParams.has("start"), false);
});

test("malformed IDs, playlists, redirectors and lookalike hosts never become a frame", () => {
  for (const input of [undefined, 234, {}, "", id + "x", id.slice(1), id.slice(1) + ".",
    id + "/extra", "javascript:alert(1)", "data:text/html,x", "https://www.youtube.com/playlist?list=" + id,
    "https://www.youtube.com/redirect?q=" + canonical, "https://youtube.com.evil.test/embed/" + id,
    "https://fake.youtube.com/embed/" + id, "https://you\\tu.be/" + id,
    "https://user@www.youtube.com/watch?v=" + id, "https://youtu.be:4444/" + id, "//youtu.be/" + id,
    "http://youtu.be/" + id, "https://youtu.be/" + id + "/other", canonical + "&v=" + id,
    canonical + "%2Fabc", canonical + "&x=" + "a".repeat(2100)]) {
    assert.equal(youtubeVideo(input), undefined, String(input));
  }
});

test("OpenUI reserves space for streaming video and never loads a partial or parked frame", () => {
  function render(response, isStreaming = false, active = true) {
    const { meta } = parser.parse(response);
    assert.equal(meta.incomplete, isStreaming);
    assert.deepEqual(meta.errors, []);
    const output = createElement(Renderer, { library, response, isStreaming, publishObservability: false });
    return renderToStaticMarkup(createElement(VideoActive.Provider, { value: active }, output));
  }
  const start = 'root = Col([Scene("append", null, "wide"), Video("' + canonical;
  const complete = start + '", "Player demo")])';
  assert.match(render(start, true), /sl-video-player.*aria-hidden="true"/);
  assert.match(render(complete), /sl-video-player/);
  assert.match(render('root = Col([Video("' + id + '")])'), /sl-video-player/);
  assert.match(render(complete.replace("Video(", "WebPage(")), /sl-video-player/);
  assert.doesNotMatch(render(complete, false, false), /iframe|sl-video-player|youtube/);
  assert.doesNotMatch(render(start, true), /iframe|src=|href=/);
  const bad = renderToStaticMarkup(createElement(VideoPlayer, { url: "https://fake.test/" + id }));
  assert.match(bad, /role="status"/);
  assert.doesNotMatch(bad, /iframe|src=|href=|fake\.test/);
});

function mockPlayer() {
  const events = [], failed = [], timeouts = new Set(), intervals = new Set();
  const page = Object.assign(new EventTarget(), {
    setTimeout(fn) { timeouts.add(fn); return fn; },
    clearTimeout(fn) { timeouts.delete(fn); },
    setInterval(fn) { intervals.add(fn); return fn; },
    clearInterval(fn) { intervals.delete(fn); },
  });
  const frame = Object.assign(new EventTarget(), {
    id: "demo", ownerDocument: Object.assign(new EventTarget(), { defaultView: page }), src: player + "/embed/" + id,
    contentWindow: { postMessage(data, target) { events.push({ data: JSON.parse(data), target }); } },
  });
  const cleanup = observePlayer(frame, error => failed.push(error));
  return {
    frame, page, events, failed, intervals, timeouts, cleanup,
    message(data, origin = player, source = frame.contentWindow) {
      page.dispatchEvent(Object.assign(new Event("message"), { data, origin, source }));
    },
  };
}

test("switching tabs requests a pause without reloading or automatically restarting playback", () => {
  const { frame, events, cleanup } = mockPlayer();
  const doc = frame.ownerDocument;
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  cleanup();
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(events.length, 1);
  assert.equal(events[0].data.func, "pauseVideo");
  assert.equal(events[0].target, player);
});

test("only the right iframe may report an error and cleanup stops all listeners", () => {
  const { frame, events, failed, intervals, timeouts, cleanup, message } = mockPlayer();
  frame.dispatchEvent(new Event("load"));
  assert.equal(timeouts.size, 0);
  assert.equal(intervals.size, 1);
  assert.equal(events.length, 2);
  assert.ok(events.every(event => event.target === player));
  assert.equal(events[0].data.event, "listening");
  assert.deepEqual(events[1].data.args, ["onError"]);
  message(JSON.stringify({ event: "onReady" }));
  assert.equal(intervals.size, 0);
  const error = JSON.stringify({ event: "onError", info: 150 });
  message("bad input");
  message(error, "https://www.youtube-nocookie.com.evil.test");
  message(error, player, {});
  assert.deepEqual(failed, []);
  message(error);
  assert.match(failed[0], /only plays on YouTube/);
  cleanup();
  frame.dispatchEvent(new Event("error"));
  frame.dispatchEvent(new Event("load"));
  message(error);
  assert.equal(failed.length, 1);
  assert.equal(events.length, 2);
});

test("private, restricted, blocked and stalled videos yield local fallback text", () => {
  for (const [info, expected] of [[100, /private/], [101, /only plays on YouTube/],
    [153, /couldn’t open/], ["message from provider", /couldn’t open/]]) {
    const demo = mockPlayer();
    demo.message({ event: "onError", info });
    assert.match(demo.failed[0], expected);
    demo.cleanup();
    assert.equal(demo.timeouts.size, 0);
  }
  const blocked = mockPlayer();
  blocked.page.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), {
    effectiveDirective: "frame-src", disposition: "enforce", blockedURI: player,
  }));
  assert.match(blocked.failed[0], /couldn’t open/);
  blocked.cleanup();
  const stalled = mockPlayer();
  stalled.timeouts.forEach(fn => fn());
  assert.match(stalled.failed[0], /couldn’t open/);
  stalled.cleanup();
});
