import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/home-plan.ts"], bundle: true, platform: "node",
  format: "cjs", packages: "external", write: false,
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { briefing, composeHome, forecastCue, ideaInput, inboxBefore, nextAppointment } = compiled.exports;

const now = Date.parse("2026-12-16T23:45:00Z");
const at = (minutes, ms = 0) => new Date(now + minutes * 60000 + ms).toISOString();
const calendar = (items, patch) => ({
  toolkit: "googlecalendar", id: "googlecalendar", connected: true, home: true,
  glance: { title: "Up next", items }, ...patch,
});
const soon = { label: "Review", at: at(20), url: "https://calendar.google.com/event" };

test("a lead appointment uses the nearest future instant, including offsets and midnight", () => {
  const items = [
    soon,
    { label: "All day", at: "2026-12-17" },
    { label: "No time zone", at: "2026-12-16T23:46:00" },
    { label: "Just started", at: at(0) },
    { label: "Earlier", at: at(-5) },
    { label: "Invalid", at: "Not-a-timeT00:00Z" },
  ];
  const next = nextAppointment([calendar(items)], now, at(0), null);
  assert.equal(next.label, soon.label);
  assert.equal(next.url, soon.url);
  assert.equal(next.minutes, 20);
  const offset = { label: "Earlier review", at: "2026-12-17T05:17:01+05:30" };
  const earlier = nextAppointment([calendar([...items, offset])], now, at(0), null);
  assert.equal(earlier.time, now + 121000);
  assert.equal(earlier.minutes, 3);
  assert.equal(nextAppointment([calendar(items.slice(1))], now, at(0), null), undefined);
});

test("only a fresh, allowed calendar can affect Home within the next 90 minutes", () => {
  const read = (patch, updated = at(0), error = null, start = at(90)) =>
    nextAppointment([calendar([{ ...soon, at: start }], patch)], now, updated, error);
  assert.equal(read({}, at(-10)).minutes, 90);
  assert.equal(read({}, at(0), null, at(90, 1)), undefined);
  for (const timestamp of [null, "invalid", at(-10, -1), at(1, 1)])
    assert.equal(read({}, timestamp), undefined);
  for (const patch of [{ connected: false }, { home: false }, { error: "Reconnect" },
    { toolkit: "gmail" }, { glance: undefined }])
    assert.equal(read(patch), undefined);
  assert.equal(read({}, at(0), "Refresh failed"), undefined);
});

test("a daypart follows the local date and focus duration leaves time before an appointment", () => {
  for (const [hour, period] of [[4, "night"], [5, "morning"], [12, "afternoon"], [17, "evening"], [22, "night"]]) {
    const brief = briefing(new Date(2027, 0, 1, hour));
    assert.equal(brief.date, "2027-01-01");
    assert.equal(brief.period, period);
  }
  for (const [minutes, expected] of [[10, 5], [19, 10], [20, 15], [29, 20], [90, 25]]) {
    const event = { minutes, time: Date.parse(at(minutes)), label: "Call" };
    assert.equal(briefing(new Date(now), event).minutes, expected);
  }
});

test("Home idea requests exclude the timer, appointment and personal records even when sharing a topic", () => {
  const next = nextAppointment([calendar([soon])], now, at(0), null);
  const brief = briefing(new Date(2026, 11, 16, 15), next, { name: "Private task" }, "Printmaking");
  const basic = { date: "2026-12-16", period: "afternoon", minutes: 15 };
  brief.related = { kind: "continue", id: "private", title: "Project notes" };
  brief.inbox = { count: 19, url: "https://mail.google.com/" };
  assert.deepEqual(ideaInput(brief, false), basic);
  assert.deepEqual(ideaInput(brief, true), { ...basic, interest: "Printmaking" });
  assert.deepEqual(ideaInput({ ...brief, interest: undefined }, true), basic);
});

const afternoon = new Date(2026, 11, 16, 15);
const frame = (width, height) => ({ width, height, gap: 12.5 });
const app = id => ({ kind: "apps", apps: [{ id, toolkit: id, connected: true, home: true,
  glance: { title: "Latest", items: [{ label: "One" }, { label: "Two" }, { label: "Three" }] } }] });

test("inbox prep uses only an enabled, fresh Gmail count before relevant work appointments", () => {
  const url = "https://mail.google.com/";
  const source = { ...app("gmail").apps[0], glance: { items: [{ label: "19", url }] } };
  const read = (event, patch, date = afternoon, age = 0) => inboxBefore(
    { label: "Team sync", minutes: 30, ...event }, [{ ...source, ...patch }], date,
    new Date(+date - age * 60000).toISOString(), null);
  assert.deepEqual(read(), { count: 19, url });
  for (const patch of [{ connected: false }, { home: false }, { home: undefined }, { error: "Reconnect" },
    { glance: { items: [{ label: "0", url }] } }, { glance: { items: [{ label: "19", url: "https://example.com/" }] } }])
    assert.equal(read({}, patch), undefined);
  for (const event of [{ minutes: 14 }, { minutes: 46 }, { label: "Movie night" }])
    assert.equal(read(event), undefined);
  assert.equal(read({}, {}, afternoon, 11), undefined);
  assert.equal(read({}, {}, new Date(2026, 11, 19, 12)), undefined);
  assert.equal(read({}, {}, new Date(2026, 11, 16, 18)), undefined);
});

const forecast = (sat, sun) => ({
  place: "Tokyo, Japan", time_utc: afternoon.toISOString().slice(0, 16), temperature_c: 12.4, conditions: "partly cloudy",
  forecast: Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (16 + i), conditions: "clear sky",
    precipitation_probability_max_pct: i === 3 ? sat : i === 4 ? sun : 0,
  })),
});

test("weekend suggestions compare daily peaks in the forecast city and never imply free time", () => {
  const brief = briefing(afternoon, undefined, undefined, "Photography");
  const cue = forecastCue(forecast(10, 65), brief, afternoon);
  assert.deepEqual(cue.day, { title: "Photography in Tokyo", label: "Saturday", date: "2026-12-19", peaks: [10, 65] });
  assert.match(cue.text, /peaks at 10% versus 65% on Sunday/);
  assert.doesNotMatch(cue.text, /free|available|booked/i);
  assert.equal(forecastCue(forecast(75, 15), brief, afternoon).day.date, "2026-12-20");
  const data = forecast(10, 65);
  for (const patch of [{ timer: {} }, { revisit: {} }, { date: "2026-12-19" }, { interest: "Jazz" }])
    assert.equal(forecastCue(data, { ...brief, ...patch }, afternoon), undefined);
  for (const other of [forecast(null, 70), forecast(25, 30), forecast(50, 90), forecast(-1, 50),
    { ...data, forecast: data.forecast.slice(0, 4) }])
    assert.equal(forecastCue(other, brief, afternoon), undefined);
  data.forecast[3].conditions = "thunderstorm";
  assert.equal(forecastCue(data, brief, afternoon), undefined);
});

test("an outdoor event gets current conditions only for an explicit match to the saved city", () => {
  const read = (label, patch, date = afternoon) => forecastCue(forecast(10, 70), {
    ...briefing(afternoon, { label, minutes: 35 }), ...patch,
  }, date);
  const walk = "Morning walk in Tokyo";
  assert.deepEqual(read(walk), { text: "Tokyo now · 12°C, partly cloudy." });
  for (const event of ["Morning walk", "Morning walk in Tokyoto", "Tokyo call"])
    assert.equal(read(event), undefined);
  for (const patch of [{ timer: {} }, { related: {} }, { inbox: {} }])
    assert.equal(read(walk, patch), undefined);
  assert.equal(read(walk, {}, new Date(+afternoon + 41 * 60000)), undefined);
});

test("related actions replace duplicate slots, keeping other projects and distinct events", () => {
  const source = calendar([soon, { label: "Later review", at: at(45) }]);
  const next = nextAppointment([source], now, at(0), null);
  const tiles = [{ kind: "apps", apps: [source] }, { kind: "continue", id: "a" }, { kind: "saved" }, app("gmail")];
  const memory = { saved: { items: [{ title: "Project notes" }] } };
  const plan = patch => composeHome(tiles, frame(1040, 620), { ...briefing(afternoon, next), ...patch }, memory).tiles;
  const space = plan({ related: { kind: "continue", id: "a" } });
  assert.ok(!space.some(t => t.kind === "continue"));
  assert.equal(space[1].apps[0].glance.items[0].label, "Later review");
  assert.ok(plan({ related: { kind: "continue", id: "b" } }).some(t => t.kind === "continue"));
  assert.ok(!plan({ related: { kind: "saved", title: "Project notes" } }).some(t => t.kind === "saved"));
  assert.ok(!plan({ inbox: { count: 19 } }).some(t => t.apps?.some(a => a.toolkit === "gmail")));
});

test("a first visit always has a usable lead even without supporting data", () => {
  for (const size of [frame(278, 212), frame(348, 720), frame(1440, 800)]) {
    const result = composeHome([], size, briefing(afternoon), {});
    assert.deepEqual(result.tiles.map(t => t.kind), ["brief"]);
    assert.deepEqual(result.spans, [12]);
    assert.ok(result.height > 0 && result.height <= size.height);
  }
});

test("only the exact lead event is removed from the calendar, without mutating the provider", () => {
  const sameName = { ...soon, at: at(50) };
  const simultaneous = { label: "Lunch", at: soon.at };
  const source = calendar([soon, simultaneous, sameName]);
  const next = nextAppointment([source], now, at(0), null);
  const plan = (app, timer) => composeHome([{ kind: "apps", apps: [app] }], frame(1040, 600),
    briefing(new Date(now), next, timer), {});
  const glance = plan(source).tiles[1].apps[0].glance;
  assert.deepEqual(glance.items, [simultaneous, sameName]);
  assert.deepEqual(source.glance.items, [soon, simultaneous, sameName]);
  assert.deepEqual(plan(calendar([soon])).tiles.map(t => t.kind), ["brief"]);
  const busy = plan(source, { id: "one", name: "Reading", status: "running" });
  assert.deepEqual(busy.tiles[1].apps[0].glance.items, source.glance.items);
});

test("the active timer appears once and keeps the same position as it counts down", () => {
  const tiles = [app("spotify"), { kind: "timer" }, { kind: "audio" }, { kind: "weather", city: "Pune" }];
  const plan = seconds => composeHome(tiles, frame(1040, 620), briefing(afternoon, undefined,
    { id: "one", name: "Reading", status: "running", remainingSeconds: seconds }), {});
  const first = plan(602);
  assert.equal(first.tiles[0].brief.timer.id, "one");
  assert.ok(!first.tiles.some(tile => tile.kind === "timer"));
  assert.ok(first.spans[0] > first.spans[1]);
  const later = plan(601);
  assert.deepEqual(later.tiles.map(t => t.kind), first.tiles.map(t => t.kind));
  assert.deepEqual(later.spans, first.spans);
  assert.deepEqual(later.rows, first.rows);
});

test("mixed Home layouts fit every row and preserve access to selected apps on short and narrow screens", () => {
  const ids = ["gmail", "spotify", "youtube"];
  const tiles = [...ids.map(app), { kind: "weather", city: "Pune" }, { kind: "audio" }];
  for (const width of [278, 409, 410, 609, 610, 819, 820, 959, 960, 1220]) {
    for (const height of [245, 315, 472, 565, 800]) {
      const size = frame(width, height);
      const plan = composeHome(tiles, size, briefing(afternoon), {});
      const sources = plan.tiles.flatMap(tile => tile.apps?.map(a => a.id) ?? []);
      assert.deepEqual(sources.sort(), [...ids].sort());
      assert.ok(plan.height <= height);
      assert.ok(plan.rows.reduce((a, b) => a + b + size.gap) <= plan.height);
      assert.equal(plan.spans.length, plan.tiles.length);
      let used = 0, rows = 0;
      for (const span of plan.spans) {
        used += span;
        assert.ok(span > 0 && used <= 12);
        if (used === 12) { used = 0; rows++; }
      }
      assert.equal(used, 0);
      assert.equal(rows, plan.rows.length);
    }
  }
});

test("recent work hands over to Saved, with no duplicate or private request context", () => {
  const resume = { id: "island", heading: "Island notes", count: 2, updatedAt: afternoon.getTime() };
  const memory = { resume, saved: { label: "Saved books", items: [{ title: "Maps" }], total: 1 } };
  const make = (hours, next, timer) => briefing(new Date(+afternoon + hours * 3600000), next, timer, undefined, memory);
  const tiles = [{ kind: "continue", ...resume }, { kind: "saved" }];
  for (const [hours, lead, other] of [[0, "continue", "saved"], [7, "saved", "continue"]]) {
    const brief = make(hours);
    assert.equal(brief.revisit.kind, lead);
    assert.deepEqual(composeHome(tiles, frame(1024, 600), brief, memory).tiles.map(t => t.kind), ["brief", other]);
    assert.deepEqual(Object.keys(ideaInput(brief, true)).sort(), ["date", "minutes", "period"]);
  }
  assert.equal(make(0, { label: "Dinner", minutes: 32 }).revisit, undefined);
  assert.equal(make(0, undefined, { name: "Timer" }).revisit, undefined);
});
