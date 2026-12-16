import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createParser } from "@openuidev/lang-core";

// Bundle the actual TSX modules in memory, including CSS module class maps.
// Resolve React and OpenUI from the installed packages so the renderer and
// server use the same React instance. No Next server or DOM is required.
const { outputFiles } = buildSync({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { formatTimer } from "./src/timers";
      export { lifted, swipeStep, selectedCard, revisedSelection } from "./src/screen/interaction";
      export { Countdown } from "./src/screen/answer";
      export { default as Screenless, controls as hostControls } from "./src/screen/screenless";
      export { VoiceRail } from "./src/screen/voice-rail";
      export { Sheet } from "./src/screen/sheet";
      export { systemLibrary, SystemView, Panel } from "./src/screen/system";
      export { HostContext } from "./src/screen/context";
      export { homeProgram, panelProgram } from "./src/screen/programs";
      export { widgetKeys, readPreferences, restorePreferences, preferenceKey, savePreferences } from "./src/screen/preferences";
      export { sections, Controls, library } from "./src/lib/library";
      export { DEFAULT_TOOLS } from "./src/lib/tools/preferences";
    `,
  },
  platform: "node", format: "cjs", jsx: "automatic", packages: "external",
  bundle: true, write: false, outfile: "system-test.cjs",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const {
  systemLibrary, SystemView, Panel, HostContext, homeProgram, panelProgram,
  widgetKeys, readPreferences, sections, Controls, library, DEFAULT_TOOLS, Countdown, Screenless,
} = compiled.exports;
const parser = createParser(systemLibrary.toJSONSchema(), systemLibrary.root);
const modelParser = createParser(library.toJSONSchema(), library.root);
const prefs = {
  lang: "", feedback: false, hour24: false,
  widgets: Object.fromEntries(widgetKeys.map(name => [name, true])), tools: DEFAULT_TOOLS,
};

function parse(program, kind) {
  const { root, meta } = parser.parse(program);
  assert.deepEqual(meta.errors, [], program);
  assert.deepEqual(meta.unresolved, [], program);
  assert.deepEqual(meta.orphaned, [], program);
  assert.equal(meta.incomplete, false, program);
  assert.equal(root?.typeName, "Surface", program);
  assert.equal(root.props.kind, kind, program);
  return root.props.items;
}

// These strings stand in for account content and speech. None of them belongs
// in an app-generated layout instruction, a chat bubble or the title of a card.
const privatePhrase = "Original spoken request";
const accounts = [
  { toolkit: "googlecalendar", name: "Google Calendar", connected: true,
    glance: { title: "Upcoming", items: [{ label: "Design review", detail: "Friday" }] } },
  { toolkit: "github", name: "GitHub", connected: true,
    glance: { title: "Assigned", items: [{ label: "Review changes", detail: "PR 5" }] } },
];
const disconnected = { toolkit: "googledrive", name: "Google Drive", connected: false };

function answer(program, index = 0) {
  return { id: "mine:" + index, threadId: "mine", index, question: privatePhrase, program };
}

function checkVoiceLayout(html, label) {
  assert.equal(html.includes(privatePhrase), false, label);
  assert.doesNotMatch(html.replace(/<input[^>]*aria-label="Search (?:integrations|saved items)"[^>]*type="search"[^>]*>/g, "").replace(/<input[^>]*aria-label="Import saved items"[^>]*type="file"[^>]*>/g, ""), /<textarea|<input(?![^>]*type="range")|sl-composer|Pinned answers|Pin answer|Ask Screenless/i, label);
}

function render(program, { board = [], settings = prefs, integrations = true, linked = [], overview, previewTarget = null,
  calendarDay, zoomed = null, previewAfter = null, busy = Boolean(previewTarget), playing = false, timers = [],
  voiceStatus = "idle", live = false, supported = true, memory } = {}) {
  const enabled = integrations && settings.tools.composio;
  const host = {
    owner: "test", memory, saved: { items: [], sharing: false, error: "" },
    configured: true, integrations, focused: zoomed, calendarDay, zoomed, overview,
    settings: { prefs: settings },
    timers: { items: timers }, voice: { supported, live, active: voiceStatus !== "idle", status: voiceStatus },
    sounds: { playing, name: "Ocean", track: "ocean", volume: 0.4, stopAfter: 0 },
    connections: {
      enabled, accounts: enabled ? [...linked, disconnected] : [],
      cards: linked.map(app => ({ ...app, id: app.toolkit })),
      loading: false, error: null, updatedAt: null, authorization: null, authError: null,
    },
    workspace: {
      current: board.at(-1) ?? null, board, answers: board, pending: busy ? privatePhrase : null,
      busy, previewTarget, previewAfter, recent: [], threads: [{ id: "mine", title: privatePhrase, updatedAt: 1000000 }],
    },
  };
  const controls = {
    ...compiled.exports.hostControls,
    panel: section => createElement(Panel, { section }),
    timer: (name, seconds) => createElement(Countdown, { name, seconds }),
  };
  const html = renderToStaticMarkup(createElement(HostContext.Provider, { value: host },
    createElement(Controls.Provider, { value: controls }, createElement(SystemView, { program }))));
  checkVoiceLayout(html, program);
  return html;
}

function classCount(html, name) {
  return Array.from(html.matchAll(/class="([^"]+)"/g))
    .filter(match => match[1].split(/\s+/).includes(name)).length;
}

test("the app shell offers a single press-and-hold control without a chat composer", () => {
  const html = renderToStaticMarkup(createElement(Screenless, { owner: "test", configured: true, integrations: true }));
  checkVoiceLayout(html, "app shell");
  assert.equal((html.match(/data-screenless-hold=/g) ?? []).length, 1);
  assert.match(html, /aria-keyshortcuts="[^"]*Space/);
  assert.match(html, /aria-label="Hold to speak"/);
  assert.match(html, /aria-label="Settings"/);
  assert.doesNotMatch(html, /aria-label="(?:Saved|Return home)"/);
  assert.doesNotMatch(html, />Connect apps</);
  assert.match(html, /data-theme="dark"/);
  assert.doesNotMatch(html, /sl-page-dock|sl-pages|sl-stepper/);
  assert.match(html, /<footer class="sl-rail">.*Screenless home.*data-screenless-hold=.*role="status".*sl-system-clock.*Open calendar.*<\/footer>/);
  assert.doesNotMatch(html, /sl-light|sl-listening/);
  assert.doesNotMatch(html, /aria-label="(?:History|New conversation|Send)"/);
});

test("the strip owns speech, cancellation, recovery and work feedback, even in a sheet", () => {
  const { VoiceRail, Sheet } = compiled.exports;
  function strip(state, { cancel = false, error = null, sheet = false, selection = false, live = false } = {}) {
    const active = ["starting", "ready", "listening", "finishing"].includes(state);
    const hold = { held: active || !!error, cancelOnRelease: cancel, bind: { "data-screenless-hold": "" } };
    const value = {
      voice: { active, error, live },
      workspace: { activity: "Checking access" },
      settings: { prefs }, timers: { items: [] },
    };
    const rail = createElement(VoiceRail, { state, hold, selection });
    const html = renderToStaticMarkup(createElement(HostContext.Provider, { value },
      sheet ? createElement(Sheet, { section: "voice", rail }) : rail));
    checkVoiceLayout(html, state);
    assert.equal(classCount(html, "sl-hold"), 1);
    assert.equal(classCount(html, "sl-stop"), Number(!live && (!!error || ["speaking", "working", "finishing", "preparing"].includes(state))));
    return html;
  }
  assert.match(strip("starting"), /Starting…/);
  assert.match(strip("listening"), /aria-pressed="true".*sl-meter.*Listening/);
  assert.match(strip("listening", { cancel: true }), /Release to cancel/);
  for (const state of ["starting", "listening", "live", "preparing", "speaking", "working"]) {
    const stripHtml = strip(state, { live: true });
    assert.match(stripHtml, /End conversation and stop microphone/);
    assert.doesNotMatch(stripHtml, /Hold to speak/);
  }
  assert.match(strip("finishing"), /Understanding…/);
  assert.match(strip("working"), /Checking access.*aria-label="Stop"/);
  assert.match(strip("speaking"), /AI voice.*aria-label="Stop"/);
  assert.match(strip("idle", { selection: true }), /Hold to ask about selection/);
  assert.match(strip("idle", { error: "Allow microphone access" }), /aria-pressed="false".*Allow microphone access.*Dismiss voice message/);
  assert.match(strip("listening", { sheet: true }), /<dialog.*<footer class="sl-rail">.*Listening.*<\/footer><\/dialog>/);
});

test("the same Home program adapts to connected apps and live activity without embedding user data", () => {
  const timer = { name: "Tea", durationSeconds: 300, remainingSeconds: 250, status: "running" };
  for (const working of [true, false]) {
    const program = homeProgram(working);
    assert.deepEqual(parse(program, "home").map(item => item.typeName), [working ? "Board" : "Home"]);
    const board = working ? [answer('root = Col([Scene("append",null,"small"),Text("Current result")])')] : [];
    for (const linked of [[], accounts.slice(0, 1), accounts]) {
      for (const timers of [false, true]) for (const sounds of [false, true]) {
        const settings = { ...prefs, widgets: { timers, sounds } };
        const html = render(program, { settings, board, linked, timers: [timer], playing: true });
        assert.equal(classCount(html, "sl-home"), 1);
        assert.equal(classCount(html, "sl-tile"), working ? 0 : linked.length + Number(timers) + Number(sounds));
        assert.equal(html.includes("Current result"), working);
        assert.equal(html.includes("Pause Tea"), !working && timers);
        assert.equal(html.includes("Pause Ocean"), !working && sounds);
        for (const app of accounts) {
          const value = app.glance.items[0].label;
          assert.equal(program.includes(value), false);
          assert.equal(html.includes(value), !working && linked.includes(app));
        }
      }
    }
  }
});

const workingHome = homeProgram(true);

test("saved theme choices are ignored while the owner's other preferences survive reloads", () => {
  const choices = {
    ...prefs, hour24: true, lang: "en-IN", feedback: true,
    widgets: { ...prefs.widgets, timers: false }, tools: { ...prefs.tools, composio: false },
  };
  for (const old of [{ theme: "light", horizon: "dawn" }, { version: 2, theme: "system", horizon: "haze" }]) {
    const parsed = readPreferences(JSON.stringify({
      ...choices, ...old, clock: true, widgets: { ...choices.widgets, moon: true },
    }));
    assert.deepEqual(parsed, { version: 2, ...choices });
    assert.deepEqual(readPreferences(JSON.stringify(parsed)), parsed);
  }
  assert.deepEqual(readPreferences(null), { version: 2, ...prefs });
  assert.throws(() => readPreferences("invalid"));
  assert.throws(() => readPreferences(JSON.stringify({ ...prefs, tools: { ...prefs.tools, web: "false" } })));
});

test("retired selectors are removed per account and never grant microphone access", () => {
  const { restorePreferences, savePreferences, preferenceKey } = compiled.exports;
  const original = { ...prefs, hour24: true, lang: "te-IN", homeIdeas: false, personalContext: {
    city: "Kochi", likes: "Jazz", preferences: "",
  } };
  const legacy = JSON.stringify({ ...original, speak: true, talkBack: true, dictation: "browser", model: "old", future: 1 });
  const data = new Map([
    ["openui-cloud:selected-model", "old"], ["screenless:model:v1:one", "old"], ["screenless:model:v1:two", "old"],
    [preferenceKey("one"), legacy], [preferenceKey("two"), legacy],
  ]);
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  const restored = restorePreferences(storage, "one");
  assert.deepEqual(restored, { version: 2, ...original });
  assert.equal(data.has("openui-cloud:selected-model"), false);
  assert.equal(data.has("screenless:model:v1:one"), false);
  assert.deepEqual(JSON.parse(data.get(preferenceKey("one"))), { ...original, future: 1 });
  assert.equal(data.get(preferenceKey("two")), legacy);
  assert.equal(data.get("screenless:model:v1:two"), "old");
  savePreferences(storage, "one", restored, { delivery: { tone: "warm" } });
  assert.deepEqual(restorePreferences(storage, "one").delivery, { tone: "warm" });
  assert.equal(restorePreferences(storage, "one").talkBack, undefined);
  storage.removeItem = () => { throw Error("Read only"); };
  assert.deepEqual(restorePreferences(storage, "two"), restored);
});

test("Voice explains when the mic stays open and only offers to stop an active conversation", () => {
  const settings = render(panelProgram("settings"));
  assert.doesNotMatch(settings, /Model|Read answers aloud|Dictation|Recent spaces/);
  assert.equal(sections.includes("model"), false);
  assert.ok(modelParser.parse('root = Col([ControlPanel("model")])').meta.errors.length);
  for (const deleted of ['Group([Go("model")])', 'Group([Switch("speak")])', 'Detail("dictation")', 'Detail("gateway")']) {
    assert.ok(parser.parse('root = Surface("panel", [' + deleted + '])').meta.errors.length);
  }
  const program = panelProgram("voice");
  const idle = render(program);
  assert.match(idle, /Talk to me/);
  assert.match(idle, /Read this aloud/);
  assert.match(idle, /Go silent/);
  assert.equal((idle.match(/<select/g) ?? []).length, 1);
  assert.doesNotMatch(idle, /Browser only|Read answers aloud|Stop conversation/);
  const resumed = render(program, { settings: { ...prefs, delivery: { language: "te", tone: "warm" } } });
  assert.match(resumed, /Saved speaking style/);
  assert.match(resumed, /Telugu · warm/);
  assert.doesNotMatch(resumed, /Stop conversation/);
  const live = render(program, { live: true });
  assert.match(live, /<button[^>]*>.*Stop conversation<\/button>/);
  assert.match(live, /<select disabled/);
  const unavailable = render(program, { supported: false });
  assert.match(unavailable, /Microphone unavailable/);
  assert.doesNotMatch(unavailable, /Talk to me/);
});

test("a spoken Scene summary survives parsing without appearing in a visible card", () => {
  const program = 'root = Col([Scene("append",null,"small","Your bag is packed."), Title("Packing")])';
  const { root, meta } = modelParser.parse(program);
  assert.deepEqual(meta.errors, []);
  assert.equal(root.props.children[0].props.spokenSummary, "Your bag is packed.");
  const html = render(workingHome, { board: [answer(program)] });
  assert.match(html, /Packing/);
  assert.doesNotMatch(html, /Your bag is packed/);
});

test("the clock format lives in Widgets, including on restored display controls", () => {
  assert.equal(sections.includes("appearance"), false);
  for (const token of ['Group([Go("appearance")])', 'Detail("theme")', 'Group([Switch("moon")])', 'Group([Switch("clock")])']) {
    assert.ok(parser.parse(`root = Surface("panel", [${token}])`).meta.errors.length);
  }
  const settings = render(panelProgram("settings"));
  assert.match(settings, />Widgets</);
  assert.doesNotMatch(settings, /Appearance|Horizon|sl-themes|sl-wallpapers/);
  const old = 'root = Col([ControlPanel("appearance")])';
  assert.deepEqual(modelParser.parse(old).meta.errors, []);
  for (const html of [render(panelProgram("widgets")), render(workingHome, { board: [answer(old)] })]) {
    assert.doesNotMatch(html, /Week calendar|Moon phase/);
    assert.match(html, /Active timers/);
    assert.match(html, /Now playing/);
    assert.match(html, /24-hour time/);
    assert.doesNotMatch(html, /Appearance|Horizon|sl-themes|sl-wallpapers/);
  }
});

test("idle utilities stay out of Home and return when needed", () => {
  const html = render(homeProgram(false));
  assert.equal(classCount(html, "sl-tile"), 0);
  assert.doesNotMatch(html, /sl-clock|sl-lunar|sl-focus|sl-audio|sl-pages/);
  assert.match(html, /Explore apps/);
  const playing = render(homeProgram(false), { playing: true });
  assert.match(playing, /<input[^>]+type="range"[^>]+value="40"/);
  assert.match(playing, /aria-label="Pause Ocean"/);
  assert.equal(classCount(playing, "sl-tile"), 1);
});

test("the calendar opens a local date across month and year boundaries", () => {
  const panel = panelProgram("calendar");
  for (const [calendarDay, month, label] of [
    [new Date(2026, 11, 31, 23, 59), "December 2026", "Thursday, December 31, 2026"],
    [new Date(2027, 0, 1, 0, 1), "January 2027", "Friday, January 1, 2027"],
    [new Date(2028, 1, 29, 12), "February 2028", "Tuesday, February 29, 2028"],
  ]) {
    const html = render(panel, { calendarDay });
    assert.ok(html.includes('role="grid" aria-label="' + month + '"'));
    assert.equal((html.match(/aria-selected="true"/g) ?? []).length, 1);
    assert.ok(html.includes('tabindex="0" aria-label="' + label + '"'));
    assert.match(html, /Plan day/);
  }
  // Without a date selection, wait for the browser to supply local today.
  assert.doesNotMatch(render(panel), /role="grid"/);
  assert.doesNotMatch(render(panel, { calendarDay: new Date(NaN) }), /role="grid"/);
});

test("private memory review is a local sheet only and keeps notes out of generated layouts", () => {
  const memory = { items: [{ text: "I like photography", id: "one" }], sharing: false, shareHome: false };
  const program = panelProgram("memory");
  assert.doesNotMatch(program, /photography/);
  assert.ok(parse(program, "panel").length);
  const sheet = render(program, { memory });
  assert.match(sheet, /I like photography/);
  assert.equal((sheet.match(/aria-checked="false"/g) ?? []).length, 2);
  assert.doesNotMatch(render(panelProgram("settings"), { memory }), /photography/);
  assert.equal(sections.includes("memory"), false);
  const attempt = answer('root = Col([ControlPanel("memory")])');
  assert.doesNotMatch(render(workingHome, { memory, board: [attempt] }), /photography/);
  const draft = render(program, { memory: { ...memory, pending: { kind: "add", text: "I prefer trains" } } });
  assert.match(draft, /Remember this\?/);
  assert.match(draft, /I prefer trains/);
  assert.doesNotMatch(draft, /photography/);
});

test("all system panels render directly and as live controls inside generated cards", () => {
  for (const section of sections) {
    const program = panelProgram(section);
    assert.ok(parse(program, "panel").length, section);
    const panel = render(program);
    assert.equal(classCount(panel, "sl-panel"), 1, section);
    // Calendar and lunar data depend on the browser's clock after hydration.
    if (section !== "moon" && section !== "calendar") assert.match(panel, /<button|<select/, section);
    const card = answer(`root = Col([Scene("append",null,"wide"),ControlPanel(${JSON.stringify(section)})])`);
    const html = render(workingHome, { board: [card] });
    assert.equal(classCount(html, "sl-result"), 1, section);
    assert.equal(classCount(html, "sl-panel"), 1, section);
    assert.doesNotMatch(html, /ControlPanel\(|Scene\(/);
  }
});

test("a full-width mosaic keeps the earlier result mounted and accessible", () => {
  const program = [
    'root = Col([Scene("append", null, "full"), Mosaic([first, second, third])])',
    'first = Col([ControlPanel("settings")])',
    'second = Col([ControlPanel("accounts")])',
    'third = Col([ControlPanel("voice")])',
  ].join("\n");
  const { root, meta } = modelParser.parse(program);
  assert.deepEqual(meta.errors, []);
  assert.deepEqual(meta.unresolved, []);
  assert.equal(meta.incomplete, false);
  assert.deepEqual(root.props.children.map(child => child.typeName), ["Scene", "Mosaic"]);
  const board = [answer('root = Col([Text("Earlier result")])'), answer(program, 1)];
  const html = render(workingHome, { board, linked: accounts });
  assert.equal(classCount(html, "sl-result"), 2);
  assert.match(html, /data-card="mine:0"[^>]*inert=""[^>]*tabindex="-1"/i);
  assert.match(html, /data-origin="mine:0"/);
  assert.match(html, /data-card="mine:1"[^>]*data-width="full"/);
  assert.equal(classCount(html, "sl-mosaic"), 1);
  assert.equal(classCount(html, "sl-panel"), 3);
  for (const label of ["Earlier result", "Widgets", "GitHub", "Google Drive", "Voice language"]) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /Mosaic\(|Scene\(|ControlPanel\(/);
});

test("an optimistic slot exists before the first token and never includes the request", () => {
  for (const state of [{ voiceStatus: "finishing" }, { busy: true }]) {
    const html = render(workingHome, state);
    assert.equal(classCount(html, "sl-result"), 1);
    assert.match(html, /<article[^>]*aria-busy="true"[^>]*data-forming="true"/);
    assert.match(html, /<canvas[^>]*aria-hidden="true"/);
    assert.equal(classCount(html, "sl-card-actions"), 0);
    assert.doesNotMatch(html, /sl-stepper|sl-pages/);
  }
});

test("a follow-up reserves one surface beside the source without exposing the request", () => {
  const board = [answer('root = Col([Text("Earlier result")])')];
  const html = render(workingHome, { board, busy: true });
  assert.match(html, /Earlier result/);
  assert.doesNotMatch(html, /data-origin=|<article[^>]*hidden/);
  assert.match(html, /data-card="mine:0"[^>]*data-plane="reference"/);
  assert.equal(classCount(html, "sl-result"), 2);
  assert.match(html, /data-card="preview"[^>]*aria-busy="true"[^>]*data-forming="true"/);
  assert.match(html, /<canvas/);
});

test("a pending revision keeps the requested card in place and disables its actions", () => {
  const board = [answer('root = Col([Text("Old duration")])'),
    answer('root = Col([Text("Keep this card")])', 1)];
  const html = render(workingHome, { board, previewTarget: board[0] });
  assert.equal(classCount(html, "sl-result"), 2);
  assert.match(html, /Old duration/);
  assert.match(html, /Keep this card/);
  assert.match(html, /<article[^>]+data-card="mine:0"[^>]+aria-busy="true"[^>]*>[^<]*<div[^>]+inert=/);
  assert.match(html, /class="sl-card-actions" inert=""/);
  assert.equal(classCount(html, "sl-card-actions"), 2);
});

test("a revision keeps the edited paper in a reordered board even with a gap in turn numbers", () => {
  const board = [answer('root = Col([Text("Original")])', 5), answer('root = Col([Text("Neighbor")])', 1)];
  const html = render(workingHome, { board, previewTarget: board[0] });
  assert.equal(classCount(html, "sl-result"), 2);
  assert.match(html, /data-card="mine:5"[^>]*aria-busy="true".*Original.*data-card="mine:1".*Neighbor/);
  assert.doesNotMatch(html, /data-card="preview"/);
});

test("a standalone watch link or video becomes just the player while mixed answers retain their content", () => {
  const url = "https://www.youtube.com/watch?v=M7lc1UVf-VE";
  for (const component of [`Video("${url}", "Test player")`, `WebPage("${url}", "Test player")`, `Link("Watch", "${url}")`]) {
    const program = `root = Col([Scene("append", null, "wide"), Title("Example"), ${component}])`;
    const html = render(workingHome, { board: [answer(program)] });
    assert.match(html, /data-film="true"/);
    assert.equal(classCount(html, "sl-video-player"), 1);
    assert.doesNotMatch(html, /sl-card-actions|Focus card|Dismiss card|<h[1-6]|<iframe/);
  }
  const mixed = render(workingHome, { board: [answer(`root = Col([Text("Intro"), Video("${url}")])`)] });
  assert.match(mixed, /Intro/);
  assert.match(mixed, /data-film="false"/);
  assert.equal(classCount(mixed, "sl-video-player"), 1);
  assert.equal(classCount(mixed, "sl-card-actions"), 1);
});

test("model output cannot target a raw account slot or replace the app shell", () => {
  for (const part of ['Home()', 'Glance(0)', 'Connect()', 'Board()', 'Surface("home",[])',
    'ControlPanel("unknown")', 'Scene("erase")', 'Scene("append",null,"unsupported")']) {
    assert.ok(modelParser.parse(`root = Col([${part}])`).meta.errors.length, part);
  }
});

test("Home filters disconnected accounts and renders provider labels as plain text", () => {
  const program = homeProgram(false);
  const linked = [{
    ...accounts[0],
    glance: { title: "Upcoming", items: [{ label: '<svg onload="anything">ControlPanel("voice")</svg>' }] },
  }];
  const html = render(program, { linked: [...linked, { ...accounts[1], connected: false }] });
  assert.equal(classCount(html, "sl-account"), 1);
  assert.match(html, /&lt;svg onload=/);
  assert.doesNotMatch(html, /<svg onload=|Voice language|Review changes/);
});

test("tools mirror server capabilities and undeclared sections and tools fail validation", () => {
  const controls = parse(panelProgram("tools"), "panel").flatMap(item => item.props.items ?? []);
  const names = controls.filter(item => item.typeName === "Capability").map(item => item.props.name);
  assert.deepEqual(names.sort(), Object.keys(DEFAULT_TOOLS).sort());
  for (const part of ['Detail("unknown")', 'Group([Capability("unknown")])', 'Group([Go("unknown")])']) {
    const { meta } = parser.parse(`root = Surface("panel", [${part}])`);
    assert.ok(meta.errors.length, part);
  }
});

test("countdowns show elapsed units once at each boundary", () => {
  const { formatTimer } = compiled.exports;
  for (const [seconds, label] of [[0, "00:00"], [59, "00:59"], [60, "01:00"], [1500, "25:00"],
    [3599, "59:59"], [3601, "1:00:01"], [359999, "99:59:59"]]) {
    assert.equal(formatTimer(seconds), label);
  }
});

test("app setup requires server configuration and the owner's tool permission", () => {
  const program = panelProgram("accounts");
  const unavailable = render(program, { integrations: false });
  assert.match(unavailable, /Connected apps aren’t available/);
  assert.doesNotMatch(unavailable, />Connect<|Google Drive/);
  const settings = { ...prefs, tools: { ...prefs.tools, composio: false } };
  const disabled = render(program, { settings });
  assert.match(disabled, /Enable connected apps/);
  assert.doesNotMatch(disabled, />Connect<|Google Drive/);
  const home = render(homeProgram(false), { settings, linked: accounts });
  assert.doesNotMatch(home, /Design review|Review changes|sl-account/);
  const enabled = render(program);
  assert.match(enabled, /Google Drive/);
  assert.match(enabled, />Connect</);
});

test("past spaces keep their values without restoring a text keyboard", () => {
  // OpenUI initializes reactive defaults in a client effect after hydration.
  const program = [
    'root = Col([Input(7, "Count", "number"), TextArea("Carry forward", "Notes"), Input($old, "Old value")])',
    '$old = "Saved"',
  ].join("\n");
  const html = render(workingHome, { board: [answer(program)] });
  assert.equal(classCount(html, "sl-readout"), 3);
  assert.doesNotMatch(html, /<input|<textarea|contenteditable/i);
  assert.match(html, />7</);
  assert.match(html, /Carry forward/);
});

test("focus keeps the full board mounted and leaves only the selected card interactive", () => {
  const board = Array.from({ length: 4 }, (_, i) => answer('root = Col([Title("Topic ' + i + '")])', i));
  const html = render(workingHome, { board, zoomed: "mine:1" });
  assert.equal(classCount(html, "sl-result"), 4);
  assert.equal((html.match(/<article [^>]*hidden/g) || []).length, 3);
  assert.match(html, /data-stack="true"/);
  assert.match(html, /data-card="mine:1"[^>]*data-expanded="true"[^>]*tabindex="0"/i);
  assert.match(html, /data-card="mine:3"[^>]*data-away="true"[^>]*inert/);
  assert.equal((html.match(/class="sl-output sl-paper" inert/g) || []).length, 3);
  assert.equal(classCount(html, "sl-shelf"), 1);
  assert.match(html, /aria-label="Show Topic 0"/);
  assert.match(html, /aria-label="Show Topic 2"/);
  assert.doesNotMatch(html, /aria-label="Show Topic 1"|sl-stepper|2 \/ 4/);
  assert.doesNotMatch(html, /Original spoken request/);
});

test("the shelf uses an ordinal when a folded card has no visible answer heading", () => {
  const board = [answer('root = Col([Text("A detail")])'), answer('root = Col([Title("Neighbor")])', 1)];
  const html = render(workingHome, { board, zoomed: "mine:1" });
  assert.match(html, /aria-label="Show Card 1"/);
  assert.doesNotMatch(html, /aria-label="Show Neighbor"/);
});

test("an incoming companion takes the front slot immediately after its source", () => {
  const board = [answer('root = Col([Title("Source")])'), answer('root = Col([Title("Neighbor")])', 1)];
  const html = render(workingHome, { board, busy: true, previewAfter: board[0], zoomed: board[0].id });
  assert.match(html, /data-stack="false"/);
  assert.match(html, /data-card="mine:0".*data-card="preview".*data-card="mine:1"/);
  assert.equal(classCount(html, "sl-card-actions"), 2);
});

test("motion follows a deliberate swipe and leaves short, diagonal and vertical scrolling alone", () => {
  const { lifted, swipeStep } = compiled.exports;
  assert.equal(lifted(3, -61, 65), true);
  assert.equal(lifted(10, -70, 500), true);
  assert.equal(lifted(10, 90, 80), false);
  assert.equal(lifted(70, -75, 80), false);
  assert.equal(lifted(0, -20, 10), false);
  assert.equal(swipeStep(-102, 14, 340, 320), 1);
  assert.equal(swipeStep(44, 2, 60, 350), -1);
  assert.equal(swipeStep(22, 1, 20, 320), 0);
  assert.equal(swipeStep(-67, 2, 450, 420), 0);
  assert.equal(swipeStep(165, 210, 150, 310), 0);
});

test("only a single range inside one settled output is eligible for speech", () => {
  const { selectedCard } = compiled.exports;
  const card = { dataset: { card: "x:1" } };
  const output = { closest: query => query === "[data-card]" ? card : null };
  const text = { parentElement: { closest: () => output } };
  const stage = { contains: el => el === output };
  const selection = { rangeCount: 1, isCollapsed: false, getRangeAt: () => ({ commonAncestorContainer: text }) };
  assert.equal(selectedCard(stage, selection), "x:1");
  assert.equal(selectedCard(stage, { ...selection, rangeCount: 2 }), null);
  assert.equal(selectedCard(stage, { ...selection, isCollapsed: true }), null);
  assert.equal(selectedCard({ contains: () => false }, selection), null);
  assert.equal(selectedCard(stage, { ...selection, getRangeAt: () => ({ commonAncestorContainer: {} }) }), null);
  output.closest = () => ({ inert: true });
  assert.equal(selectedCard(stage, selection), null);
});

test("reading focus follows only a newer revision at the same location in the same space", () => {
  const { revisedSelection } = compiled.exports;
  const reading = { expanded: true, turn: "mine:1", slot: 0, id: "mine:0" };
  const newer = answer("x", 2);
  const same = answer("y", 1);
  assert.equal(revisedSelection(reading, [newer, same], newer).id, newer.id);
  assert.equal(revisedSelection(reading, [same, newer], newer), null);
  assert.equal(revisedSelection(reading, [same], same), null);
  const other = { ...newer, threadId: "other", id: "other:2" };
  assert.equal(revisedSelection(reading, [other], other), null);
});

test("personal recommendations render real search destinations, explicit saves and a targeted account request", () => {
  const program = [
    'root = Col([Scene("append", null, "wide"), Title("Tonight"), place, music, signIn])',
    'place = PersonalPick("place", "Tea & cake", "A quiet break", "Tea & cake, Pune")',
    'music = PersonalPick("music", "Piano", "Instrumental", "A / B")',
    'signIn = ConnectApp("YouTube")',
  ].join("\n");
  assert.deepEqual(modelParser.parse(program).meta.errors, []);
  const html = render(workingHome, { board: [answer(program)] });
  assert.match(html, /https:\/\/www.google.com\/maps\/search\/\?api=1&amp;query=Tea%20%26%20cake%2C%20Pune/);
  assert.match(html, /https:\/\/open.spotify.com\/search\/A%20%2F%20B/);
  assert.equal((html.match(/>Save<\/button>/g) ?? []).length, 2);
  assert.match(html, /Connect YouTube/);
  const untrusted = 'root = Col([PersonalPick("place", "Museum", "Exhibition", "https://unsafe.example/path")])';
  assert.doesNotMatch(render(workingHome, { board: [answer(untrusted)] }), /unsafe.example|href=/);
  const route = 'root = Col([PersonalPick("plan", "An evening out", "Three stops", null, ["A & B", "C", "D"])])';
  assert.deepEqual(modelParser.parse(route).meta.errors, []);
  assert.match(render(workingHome, { board: [answer(route)] }), /maps\/dir\/\?api=1&amp;origin=A\+%26\+B&amp;destination=D&amp;waypoints=C/);
  const connected = 'root = Col([ConnectApp("Google Calendar")])';
  assert.match(render(workingHome, { board: [answer(connected)], linked: [{ ...accounts[0], accountCount: 1 }] }), /Continue with Google Calendar/);
});

test("food cards encode a single Swiggy search and grocery cards open Instamart without a list or account", () => {
  const dish = "ఇడ్లీ & దోస #2";
  const program = [
    'root = Col([Scene("append", null, "wide"), meal, groceries])',
    'meal = PersonalPick("food", "Breakfast", "A warm start", "' + dish + '")',
    'groceries = PersonalPick("grocery", "Pantry", "Restock breakfast staples", "Milk and oats")',
  ].join("\n");
  assert.deepEqual(modelParser.parse(program).meta.errors, []);
  const html = render(workingHome, { board: [answer(program)], integrations: false });
  assert.deepEqual(Array.from(html.matchAll(/href="([^"]+)"/g), match => match[1]), [
    "https://www.swiggy.com/search?query=" + encodeURIComponent(dish),
    "https://www.swiggy.com/instamart",
  ]);
  assert.match(html, /View on Swiggy/);
  assert.match(html, /Open Instamart/);
  assert.equal((html.match(/>Save<\/button>/g) ?? []).length, 2);
});

test("a URL or bidi control in the food lookup cannot create a link", () => {
  for (const lookup of ["https://unsafe.example/path", "Dosa\u202eabc"]) {
    const program = 'root = Col([PersonalPick("food", "Breakfast", "Warm", "' + lookup + '")])';
    assert.doesNotMatch(render(workingHome, { board: [answer(program)] }), /unsafe\.example|href=/);
  }
});

test("Swiggy and Instamart app requests always offer public destinations without a connection prompt", () => {
  const program = 'root = Col([ConnectApp("Swiggy"), ConnectApp("Instamart")])';
  for (const options of [{}, { integrations: false }, { settings: { ...prefs, tools: { ...prefs.tools, composio: false } } }]) {
    const html = render(workingHome, { board: [answer(program)], ...options });
    assert.match(html, /href="https:\/\/www\.swiggy\.com\/search"/);
    assert.match(html, /href="https:\/\/www\.swiggy\.com\/instamart"/);
    assert.doesNotMatch(html, /Connect (Swiggy|Instamart)|Enable connected apps|Connected apps are unavailable/);
  }
});

test("the event proposal requires a connection then a separate review button, including after reload", () => {
  const program = 'root = Col([CalendarProposal("Dinner", "2030-03-22T18:30:00+05:30", "2030-03-22T20:30:00+05:30", "Pune")])';
  assert.deepEqual(modelParser.parse(program).meta.errors, []);
  assert.match(render(workingHome, { board: [answer(program)] }), /Connect Google Calendar/);
  const linked = [{ ...accounts[0], accountCount: 1 }];
  const html = render(workingHome, { board: [answer(program)], linked });
  assert.match(html, /Review in Calendar/);
  assert.match(html, /Dinner/);
  assert.match(render(workingHome, { board: [answer(program.replaceAll(":00+05", "+05"))], linked }), /Review in Calendar/);
  assert.doesNotMatch(html, /Confirm and add|Added to Calendar/);
  const streaming = render(workingHome, { busy: true, linked });
  assert.match(streaming, /inert=""/);
  assert.doesNotMatch(streaming, /Review in Calendar|Dinner/);
});

test("profile details stay out of the home program and collapsed settings", () => {
  const settings = { ...prefs, personalContext: { city: "HiddenCity", likes: "HiddenLikes", preferences: "" } };
  const program = homeProgram(false);
  assert.match(program, /Home\(\)/);
  assert.doesNotMatch(program, /Hidden/);
  assert.match(render(program, { settings }), /Local weather/);
  const html = render(panelProgram("settings"), { settings });
  assert.match(html, /About me/);
  assert.doesNotMatch(html, /HiddenCity|HiddenLikes|<textarea/);
  const off = { ...settings, tools: { ...prefs.tools, weather: false } };
  assert.doesNotMatch(render(program, { settings: off }), /Local weather|HiddenCity/);
});

test("a related pair stays live until Stack or a deliberate topic change", () => {
  const board = [
    answer('root = Col([Title("Walking tour"), Text("Stop at the gardens.")])'),
    answer('root = Col([Title("Walking break"), TimerProposal("Rest", 300)])', 1),
  ];
  const open = render(workingHome, { board });
  assert.doesNotMatch(open, /<article[^>]*hidden|sl-shelf/);
  assert.equal(classCount(open, "sl-result"), 2);
  assert.match(open, /data-card="mine:1"[^>]*data-plane="front"/);
  const stack = render(workingHome, { board, overview: false });
  assert.match(stack, /data-origin="mine:0"/);
  board[1].question = "New topic, find something else";
  assert.match(render(workingHome, { board }), /data-origin="mine:0"/);
});

test("a change from cooking to flights folds the recipe and keeps its preview available", () => {
  const board = [
    answer('root = Col([Title("చికెన్ కర్రీ"), Recipe("35 min", "4 servings", ["Chicken"], ["Cook."])])'),
    answer('root = Col([Title("Flights"), TravelOptions("flight", "BLR", "BOM", [{label:"Saturday",fare:"₹5,840"}], "1h 40m")])', 1),
  ];
  const stack = render(workingHome, { board });
  assert.match(stack, /data-depth="true"/);
  assert.match(stack, /data-position="before"/);
  assert.match(stack, /data-origin="mine:0"/);
  assert.match(stack, /35 min · 4 servings/);
  assert.match(stack, /data-card="mine:1"[^>]*data-plane="front"/);
  assert.match(stack, /class="sl-route"/);
  const open = render(workingHome, { board, overview: true });
  assert.doesNotMatch(open, /<article[^>]*hidden|sl-shelf/);
  assert.equal(classCount(open, "sl-result"), 2);
  assert.equal(classCount(open, "sl-recipe"), 1);
});
