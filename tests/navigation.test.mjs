import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/navigation.ts"], bundle: true, write: false, format: "esm",
});
const { navigation, wantsPair } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("explicit panel navigation handles speech punctuation without a model call", () => {
  for (const [command, panel] of [
    ["Please, open the settings.", "settings"], ["Show me my saved items", "saved"],
    ["Go to App Gallery, please.", "accounts"], ["show timers", "timers"],
    ["Show my recent spaces.", "history"], ["open ambient sounds", "sounds"], ["Open voice settings", "voice"],
  ]) assert.deepEqual(navigation(command, 0, -1), { panel });
  assert.equal(navigation("Take me back home!", 0, -1), "home");
  assert.equal(navigation("Open model settings", 0, -1), undefined);
});

test("voice opens the Swiggy links locally and leaves food and order requests to the agent", () => {
  for (const app of ["Swiggy", "Instamart", "Swiggy Food", "Swiggy Insta Mart"]) {
    assert.deepEqual(navigation("Open " + app + ", please!", 0, -1), { panel: "accounts", app: app.toLowerCase() });
  }
  for (const text of ["show my Swiggy orders", "open Swiggy and order dosa", "show me Instamart prices"]) {
    assert.equal(navigation(text, 0, -1), undefined);
  }
});

test("explicit comparisons keep the source visible without consuming a request for new content", () => {
  for (const request of ["Show trains beside this card", "Add a route and keep both visible", "Show a second chart next to it"]) {
    assert.equal(wantsPair(request), true);
    assert.equal(navigation(request, 2, 1), undefined);
  }
  for (const request of ["Hotels next to the station", "Best side-by-side fridges", "Don’t keep both open"])
    assert.equal(wantsPair(request), false);
  assert.equal(navigation("Show them side by side", 2, 1), "board");
});

test("spatial navigation respects board order, current focus and boundaries", () => {
  for (const [command, card] of [
    ["Focus the first card", 0], ["expand this card", 1], ["next card", 2],
    ["open the last card", 3], ["Previous card", 0], ["focus on the third card", 2],
  ]) assert.deepEqual(navigation(command, 4, 1), { card });
  assert.equal(navigation("back to the board", 2, 0), "board");
  assert.equal(navigation("Show these cards side by side.", 2, 0), "board");
  assert.equal(navigation("Stack the cards.", 2, 0), "stack");
  assert.equal(navigation("Fold cards", 0, -1), undefined);
  assert.equal(navigation("Stack cards in a game", 2, 0), undefined);
  assert.equal(navigation("next card", 4, 3), undefined);
  assert.equal(navigation("expand this card", 0, -1), undefined);
});

test("questions, data requests and commands with side effects go to the normal tools and review path", () => {
  for (const text of ["open my calendar", "show me my saved items from yesterday", "show my calendar",
    "set a timer", "open settings and change the voice", "what's on this card?", "find a route home",
    "connect my apps", "edit the second card", "open voice settings on my phone", "undo"]) {
    assert.equal(navigation(text, 3, 1), undefined, text);
  }
});
