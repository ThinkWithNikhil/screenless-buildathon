import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

const require = createRequire(import.meta.url);
const bundle = buildSync({
  entryPoints: ["src/app/page.tsx"], platform: "node", format: "cjs", jsx: "automatic",
  bundle: true, packages: "external", external: ["@/*", "./screen.css"], write: false, outfile: "launch.cjs",
}).outputFiles[0].text;
const load = compileFunction(bundle, ["module", "require", "process", "window"]);

function page(currentSession, { customer = true, hydrated = false } = {}) {
  const stubs = {
    "next/headers": { headers: () => new Headers() },
    "next/navigation": { notFound() { throw Error("404"); } },
    "@/server/access": { browserOwner: async () => "test-owner" },
    "@/server/customer-auth": { customerMode: () => customer, currentSession, providers: () => ({}), OwnerLinkRequired: class extends Error {} },
    "@/auth/sign-in": { SignIn: ({ error }) => error || "Sign-in form" },
    "@/auth/session": { CustomerSession: ({ children }) => children },
    "@/screen/screenless": { default: ({ owner }) => "Workspace " + owner },
  };
  if (hydrated) stubs.react = { ...require("react"), useSyncExternalStore: (_, client) => client() };
  const mod = {};
  load(mod, id => {
    if (id === "@/screen/screenless" && !hydrated) assert.fail("Server loaded the interactive workspace");
    return id.endsWith(".css") ? {} : stubs[id] ?? require(id);
  }, { env: {} }, hydrated ? {} : undefined);
  const element = createElement(mod.exports.default, { searchParams: Promise.resolve({}) });
  return renderToReadableStream(createElement("html", null, createElement("body", null, element)), { onError() {} });
}

test("Customer auth streams the real frame before a slow session check and can settle on sign-in", { timeout: 3000 }, async () => {
  const pending = Promise.withResolvers();
  const body = await page(() => pending.promise);
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const frame = (await reader.read()).value;
  pending.resolve(null);
  assert.match(frame, /Opening Screenless/);
  assert.match(frame, /sl-sky/);
  assert.match(frame, /sl-rail/);
  assert.match(frame, />Reload<\/a>/);
  assert.doesNotMatch(frame, /Sign-in form|Workspace|test-owner|<button/);
  let result = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    result += value;
  }
  assert.match(result, /Sign-in form/);
});

test("Access keeps the HTTP error path open and customer session failures show recovery", async () => {
  await assert.rejects(page(async () => null, { customer: false }), /404/);
  const failed = await page(async () => { throw Error("sensitive"); });
  const html = await new Response(failed).text();
  assert.match(html, /verify your session/);
  assert.doesNotMatch(html, /sensitive|Workspace/);
});

test("The workspace replaces the first frame on the first client snapshot", async () => {
  const valid = async () => ({ subject: "owner", integrations: false });
  const initial = await new Response(await page(valid, { customer: false })).text();
  assert.match(initial, /Opening Screenless/);
  assert.doesNotMatch(initial, /Workspace test-owner/);
  const ready = await new Response(await page(valid, { customer: false, hydrated: true })).text();
  assert.match(ready, /Workspace test-owner/);
  assert.doesNotMatch(ready, /Opening Screenless|Reload/);
});
