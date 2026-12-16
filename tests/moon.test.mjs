import test from "node:test";
import assert from "node:assert/strict";
import { moonPhase, upcomingPhases } from "../src/moon/phase.ts";
import { diameter, drawDisc } from "../src/moon/disc.ts";

// Independent reference epochs from the US Naval Observatory.
// https://aa.usno.navy.mil/calculated/moon/phases?year=2026
test("quarter crossings follow USNO times, including across year end", () => {
  const crossings = upcomingPhases(new Date("2026-12-15T00:00:00Z"));
  const expected = [
    ["First quarter", "2026-12-17T05:42Z", 50],
    ["Full moon", "2026-12-24T01:28Z", 100],
    ["Last quarter", "2026-12-30T18:59Z", 50],
    ["New moon", "2027-01-07T20:24Z", 0],
  ];
  for (const [i, { date, name }] of crossings.entries()) {
    const [phase, iso, percent] = expected[i];
    assert.equal(name, phase);
    assert.ok(Math.abs(date.getTime() - Date.parse(iso)) < 5 * 60_000);
    assert.equal(moonPhase(date).name, phase);
    assert.equal(moonPhase(date).illumination, percent);
  }
});

// https://aa.usno.navy.mil/calculated/moon/fraction?task=12&tz=0&tz_label=false&tz_sign=1&year=2026
test("illumination agrees with USNO noon UT samples through the year", () => {
  const percent = [10, 4, 14, 5, 3, 0, 2, 10, 20, 22, 32, 33];
  percent.forEach((expected, month) => {
    const actual = moonPhase(new Date(Date.UTC(2026, month, 15, 12)));
    assert.ok(Math.abs(actual.illumination - expected) <= 1);
  });
  assert.deepEqual(moonPhase(new Date("2026-12-15T17:30+05:30")), moonPhase(new Date("2026-12-15T12:00Z")));
  assert.throws(() => moonPhase(new Date(NaN)), RangeError);
});

test("the north-up moon lights the right side while waxing and the left while waning", () => {
  const pixels = new Uint8ClampedArray(diameter * diameter * 4);
  function brightness(at) {
    const start = (diameter * diameter / 2 + diameter * at) * 4;
    let total = 0;
    for (let i = start; i < start + 4 * diameter / 8; i += 4) total += pixels[i];
    return total / (diameter / 8);
  }
  drawDisc(pixels, 0, true);
  assert.equal(pixels[3], 0);
  assert.ok(brightness(0.75) > 3 * brightness(0.125));
  drawDisc(pixels, 0, false);
  assert.ok(brightness(0.125) > 3 * brightness(0.75));
});
