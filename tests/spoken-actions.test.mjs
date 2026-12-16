import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/spoken-actions.ts"], bundle: true, write: false, format: "esm",
});
const { localActions, spokenAction, refersToHome } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

test("Home and memory support exact voice gestures, leaving open-ended requests for chat", () => {
  for (const [text, action] of [
    ["Show me another idea.", "nextIdea"], ["Please, reveal the answer!", "reveal"],
    ["Back to the question", "question"], ["Resume this space", "resume"],
    ["Open that saved item", "saved"], ["Show me Saturday", "saturday"],
    ["Open this article.", "article"], ["Show me the story", "article"],
    ["Start that session", "start"], ["Save it.", "remember"],
  ]) assert.equal(spokenAction(text), action);
  assert.equal(refersToHome("Explain this article."), true);
  for (const text of ["Open this article in my mail", "Another idea about maps", "Open Gmail", "open the link", "Confirm", "Delete it",
    "Save it and send it to my friends", "View Sunday lunch", "Start this meeting", "Show me my calendar"])
    assert.equal(spokenAction(text), undefined, text);
});

test("delayed speech only runs a visible action on the same item with its latest handler", () => {
  const actions = localActions(), fired = [];
  const dispose = actions.bind("home", "one", { nextIdea: () => fired.push("stale") });
  const run = actions.capture("home");
  const clear = actions.bind("home", "one", { nextIdea: () => fired.push("live") });
  dispose();
  assert.equal(run("save it"), undefined);
  assert.equal(run("another idea"), "handled");
  clear();
  assert.equal(run("another idea"), "changed");
  actions.bind("home", "two", { nextIdea: () => fired.push("wrong item") });
  assert.equal(run("another idea"), "changed");
  assert.deepEqual(fired, ["live"]);
});

test("a memory confirmation cannot target a changed draft or an unrelated surface", () => {
  const actions = localActions();
  actions.bind("home", "idea", { nextIdea: assert.fail });
  actions.bind("memory", "draft", { remember: assert.fail });
  const confirm = actions.capture("memory");
  assert.equal(confirm("another idea"), undefined);
  assert.equal(actions.capture("home")("save it"), undefined);
  actions.bind("memory", "revised", { remember: assert.fail });
  assert.equal(confirm("save it"), "changed");
});

test("voice can select and review visible choices, never submit or follow a generated action", () => {
  for (const [text, action] of [
    ["Please choose option two.", "option2"], ["Option 1", "option1"], ["Select option three", "option3"],
    ["Pick option four", "option4"], ["Next question", "nextQuestion"],
    ["Previous question", "previousQuestion"], ["Review my choices", "reviewChoices"],
  ]) assert.equal(spokenAction(text), action);
  for (const text of ["Option five", "Pick option 1 and continue", "Choose pizza", "Send these choices",
    "Open my account", "Update card", "Submit", "Continue"])
    assert.equal(spokenAction(text), undefined, text);

  const actions = localActions(), picks = [];
  actions.bind("form:A", "pace", { option2: () => picks.push("slow") });
  actions.bind("form:B", "pace", { option2: assert.fail });
  const run = actions.capture("form:A");
  assert.equal(run("Option two"), "handled");
  actions.bind("form:A", "time", { option2: assert.fail });
  assert.equal(run("Option two"), "changed");
  assert.deepEqual(picks, ["slow"]);
});

test("voice follow-ups use only the addressed Home item, even during refresh", () => {
  const actions = localActions();
  const reported = [];
  actions.bind("home", "today", { nextFocus: () => "Review the map" }, "Walk. Starts in 30 min");
  const read = actions.captureHome();
  const command = actions.capture("home");
  const dispose = actions.bind("home", "today", { nextFocus: () => "Check the route" }, "Walk. Starts in 29 min");
  assert.equal(read(), "Walk. Starts in 29 min");
  assert.equal(command("What’s next?", line => reported.push(line)), "handled");
  assert.deepEqual(reported, ["Check the route"]);
  dispose();
  actions.bind("home", "tomorrow", { nextFocus: assert.fail }, "Private event");
  assert.equal(read(), undefined);
  assert.equal(command("Next priority"), "changed");
  for (const text of ["Explain this.", "Help me prepare for that meeting", "Plan next steps", "What's this task about?"])
    assert.ok(refersToHome(text), text);
  for (const text of ["Show the weather this week", "Open Gmail", "My plan for that trip", "Compare these two"])
    assert.ok(!refersToHome(text), text);
  assert.equal(spokenAction("Hide this for today."), "skipFocus");
  assert.equal(spokenAction("Undo hide"), "undoFocus");
  assert.equal(spokenAction("What needs my attention?"), "firstFocus");
});

test("short step commands stay local to the captured recipe", () => {
  const actions = localActions();
  const bind = key => actions.bind("form:A", key, { nextStep: () => "Stir." });
  bind("first");
  const command = actions.capture("form:A");
  const lines = [];
  assert.equal(command("Read the next step.", line => lines.push(line)), "handled");
  assert.deepEqual(lines, ["Stir."]);
  assert.equal(command("Show the next step in a new card."), undefined);
  assert.equal(spokenAction("Go to the previous step."), "previousStep");
  assert.equal(spokenAction("Repeat that step."), "readStep");
  assert.equal(spokenAction("First step."), "firstStep");
  bind("second");
  assert.equal(command("Next step."), "changed");
});
