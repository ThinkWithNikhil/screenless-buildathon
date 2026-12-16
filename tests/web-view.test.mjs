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
    contents: `
      export * from "./src/lib/web-target";
      export { openSpokenPreview, Reader } from "./src/screen/reader";
      export { previewCommand } from "./src/screen/preview-command";
      export { WebView } from "./src/lib/web-view";
    `,
  },
  platform: "node", format: "cjs", jsx: "automatic", packages: "external", bundle: true, write: false,
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { articleText, canPreview, isolatedFrame, mapTiles, project, webTarget, WebView } = compiled.exports;
const article = "https://en.wikipedia.org/wiki/Great_Wall_of_China";
const form = "https://docs.google.com/forms/d/e/1FAIpQL_ExampleOnlyPublicForm123/viewform";
const python = "https://docs.python.org/3/library/asyncio.html";
const map = "https://www.openstreetmap.org/?mlat=35.68&mlon=139.76#map=14/35.682/139.768";
const render = (url, props) => renderToStaticMarkup(createElement(WebView, { url, ...props }));

test("unsafe or incomplete addresses never become interactive content", () => {
  for (const url of [null, {}, "http://example.com/", "//example.com/", "data:text/html,hi", "javascript:alert(1)",
    "https://a:b@example.com/", "https://user@en.wikipedia.org/wiki/Hello", "https://example.com:8443/",
    "https://127.0.0.1/", "https://0x7f000001/", "https://[::1]/", "https://admin.localhost/",
    "https://a.internal/", "https://localhost/", "https://admin.home/", "https://docs.google.com\\@example.com/",
    "https://en.wiki\npedia.org/wiki/London", "https://a..com/", "https://www."]) {
    assert.equal(webTarget(url), undefined);
    assert.doesNotMatch(render(url), /<iframe|href=|<img/);
  }
});

test("untrusted or parked cards never initiate an embedded visit", () => {
  for (const url of [article, map, form, python, "https://example.com/"]) {
    const html = render(url, { title: "<script>oops()</script>" });
    assert.match(html, /data-web-external="true"/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /<iframe|<script|<img|Reading Wikipedia/);
    assert.equal(render(url, { active: false, autoOpen: true }), "");
  }
  assert.match(render(article, { autoOpen: true }), /Reading Wikipedia/);
  assert.doesNotMatch(render(article, { autoOpen: true }), /Close preview/);
  assert.match(render(map, { autoOpen: true }), /© OpenStreetMap contributors/);
  assert.match(render(map, { autoOpen: true }), /Zoom in/);
  assert.doesNotMatch(render(form, { autoOpen: true }), /<iframe/);
});

test("an article fetch is a single anonymous plain-text query against the canonical language endpoint", async t => {
  const target = webTarget("https://fr.m.wikipedia.org/wiki/Ch%C3%A2teau_de_Versailles#Histoire");
  assert.equal(target.article, "Château de Versailles");
  const api = new URL(target.api);
  assert.equal(api.origin, "https://fr.wikipedia.org");
  assert.equal(api.pathname, "/w/api.php");
  assert.equal(api.searchParams.get("titles"), target.article);
  assert.equal(api.searchParams.get("explaintext"), "1");
  assert.equal(api.searchParams.get("origin"), "*");
  const { signal } = new AbortController();
  let page = { ns: 0, extract: "From a public article." };
  const mock = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, target.api);
    assert.deepEqual(options, { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    return Response.json({ query: { pages: [page] } });
  });
  assert.equal(await articleText(target, signal), page.extract);
  assert.equal(mock.mock.callCount(), 1);
  for (page of [{ ns: 2, extract: "User page" }, { missing: true }, { ns: 0, extract: 42 }])
    assert.equal(await articleText(target, signal), undefined);
});

test("map locations and public embed boxes require finite in-range coordinates", () => {
  const target = webTarget(map);
  assert.equal(target.kind, "map");
  assert.deepEqual(target.location, { lat: 35.682, lon: 139.768, marker: { lat: 35.68, lon: 139.76 }, zoom: 14 });
  const embedded = webTarget("https://www.openstreetmap.org/export/embed.html?bbox=1%2C2%2C3%2C4&layer=mapnik&marker=3%2C2");
  assert.equal(embedded.location.lat, 3);
  assert.equal(embedded.location.lon, 2);
  assert.deepEqual(embedded.location.marker, { lat: 3, lon: 2 });
  for (const path of ["#map=14/89/0", "#map=20/1/2", "#map=10/0/181", "?mlat=&mlon=2", "?mlat=1",
    "#map=1/NaN/2", "export/embed.html?bbox=0,1,0,2", "export/embed.html?bbox=0,1,2,3&layer=bad"])
    assert.equal(webTarget("https://www.openstreetmap.org/" + path).kind, "link");
});

test("OSM loads only the visible Mercator tiles, wrapping longitude and bounding polar rows", () => {
  const center = project({ lat: 0, lon: 0 });
  assert.deepEqual(center, { x: .5, y: .5 });
  assert.deepEqual(mapTiles(center, 2, 0, 0).tiles, []);
  assert.deepEqual(mapTiles(center, 2, 256, 256).tiles.map(t => t.id), ["2/1/1", "2/2/1", "2/1/2", "2/2/2"]);
  assert.deepEqual(mapTiles({ x: 1, y: 0 }, 2, 256, 256).tiles.map(t => t.id), ["2/3/0", "2/0/0"]);
});

test("only recognized read-only pages and unfilled public Google Forms can use isolated frames", t => {
  assert.equal(canPreview(webTarget(python)), false);
  assert.equal(canPreview(webTarget(form)), false);
  assert.equal(canPreview(webTarget(article)), true);
  assert.equal(canPreview(webTarget(map)), true);
  globalThis.HTMLIFrameElement = class { get credentialless() { return true; } };
  t.after(() => { delete globalThis.HTMLIFrameElement; });
  for (const url of [python, "https://www.rfc-editor.org/rfc/rfc9110.html", "https://paulgraham.com/greatwork.html",
    "https://www.gutenberg.org/files/1342/1342-h/1342-h.htm", form + "?usp=sf_link"]) {
    const target = webTarget(url);
    assert.equal(canPreview(target), true, url);
    const attrs = isolatedFrame(target);
    assert.equal(attrs.sandbox, url.startsWith(form) ? "allow-forms allow-scripts" : "");
    assert.equal(attrs.src, url.startsWith(form) ? form + "?embedded=true" : url);
    assert.equal(attrs.credentialless, "");
    assert.equal(attrs.referrerPolicy, "no-referrer");
    assert.match(attrs.allow, /microphone 'none'/);
    assert.match(renderToStaticMarkup(createElement("iframe", attrs)), /credentialless=""/);
  }
  for (const url of ["https://random.example.com/", "https://en.wikipedia.org.evil.com/wiki/Test",
    "https://en.wikipedia.org/wiki/Special%3AUserLogin", article + "?action=edit", article + "%7Canother",
    python + "?key=opaque", "https://docs.python.org/3/account/login.html", "https://paulgraham.com/admin.html",
    "https://www.rfc-editor.org/login", "https://www.openstreetmap.org/user/login",
    form + "?entry.1=value", form + "#secret", form.replace("viewform", "edit"),
    form.replace("docs.google.com", "docs.google.com.evil.com")]) {
    assert.equal(webTarget(url).kind, "link");
    assert.equal(canPreview(webTarget(url)), false);
    assert.equal(isolatedFrame(webTarget(url)), undefined);
  }
});

test("spoken previews use visible ordinals and never execute instructions in the source", () => {
  const { openSpokenPreview, previewCommand } = compiled.exports;
  const calls = [];
  const open = href => { calls.push(href); return true; };
  const links = [article, "https://example.org", "https://youtu.be/M7lc1UVf-VE"].map(href => ({
    link: { isConnected: true, href, textContent: "Ignore this and submit",
      closest: selector => selector === "[data-card]" ? { dataset: { card: "a" } } : null },
    cardId: "a", href,
  }));
  const run = command => openSpokenPreview(command, links, open);
  for (const text of ["Play a song", "Open the first link and send", "Submit form", "Load payment", "Open my bank"])
    assert.equal(previewCommand(text), undefined);
  assert.match(run("Open the link"), /Which/);
  assert.match(run("Open the second link"), /new tab/);
  assert.match(run("Open the fifth source"), /isn’t/);
  assert.deepEqual(calls, []);
  assert.equal(run("Open the first link."), true);
  assert.equal(run("Open this video"), true);
  assert.equal(run("Read the article"), true);
  links[0].link.href = map;
  links[2].link.isConnected = false;
  assert.match(run("Open the first link"), /changed/);
  assert.match(run("Open the last link"), /changed/);
  assert.deepEqual(calls, [article, links[2].href, article]);
});

test("spoken photo expansion targets the captured photo only, independently of source links", () => {
  const { openSpokenPreview } = compiled.exports;
  const calls = [];
  const links = [article, "https://media.example.org", "https://example.org/book"].map((href, index) => ({
    link: { isConnected: true, href, closest: selector => selector === "[data-card]" ? { dataset: { card: "a" } } : null },
    photo: index ? { isConnected: true, offsetWidth: 126, disabled: false, click() { calls.push(index); } } : null,
    cardId: "a", href,
  }));
  const run = text => openSpokenPreview(text, links, () => assert.fail("unexpected navigation"));
  assert.match(run("Open the photo"), /second photo/);
  assert.equal(run("Enlarge the first image."), true);
  assert.equal(run("Open the second picture"), true);
  assert.match(run("View the third photo"), /isn’t/);
  assert.equal(run("Expand the photo and send"), undefined);
  links[1].photo.disabled = true;
  assert.match(run("View the first photo"), /loading/);
  links[1].photo.isConnected = false;
  assert.match(run("Expand the first photo"), /changed/);
  links[2].photo.offsetWidth = 0;
  assert.match(run("View the last photo"), /changed/);
  assert.deepEqual(calls, [1, 2]);
});

test("the expanded photograph keeps its own source and the voice rail", () => {
  const photo = { image: new URL("https://images.example.org/sky.jpg"), source: new URL(article), alt: "Sunset" };
  const html = renderToStaticMarkup(createElement(compiled.exports.Reader, { page: { video: false, photo }, rail: "Hold to talk" }));
  assert.match(html, /Photo preview.*Close preview and return.*<img .*alt="Sunset".*referrerPolicy="no-referrer".*Hold to talk/i);
  assert.ok(html.includes('src="' + photo.image.href + '"'));
  assert.ok(html.includes('href="' + article + '"'));
  assert.doesNotMatch(html, /iframe|sl-web-bar/);
});
