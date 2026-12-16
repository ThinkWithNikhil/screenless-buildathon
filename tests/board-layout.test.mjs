import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { arrange, compose, rowWidths } from "./src/screen/board-layout";
    export { useBoardLayout } from "./src/screen/use-board-layout";
  ` }, bundle: true, write: false,
  platform: "node", format: "cjs", packages: "external",
});
const compiled = {};
compileFunction(outputFiles[0].text, ["module", "require"])(compiled, createRequire(import.meta.url));
const { arrange, compose, rowWidths, useBoardLayout } = compiled.exports;

const size = (width, height, gap = 16) => ({ width, height, gap });
const desktop = size(1380, 710);
const tablet = size(920, 730);
const cards = (...shapes) => shapes.map((shape, i) => ({ id: "test:" + i, shape }));

function span(value) {
  const match = /^(\d+)\s*\/\s*span\s+(\d+)$/.exec(value);
  assert.ok(match, "invalid grid placement " + value);
  const start = Number(match[1]);
  const length = Number(match[2]);
  assert.ok(start > 0 && length > 0, "invalid grid extent " + value);
  return [start, length];
}

// Every anchor must be reachable. Check emitted grid coordinates rather
// than duplicating the layout templates.
function check(input, viewport, anchor = input.length - 1, rejected) {
  const view = arrange(input, viewport, anchor, rejected);
  if (!input.length) { assert.equal(view, undefined); return; }
  const { start, slots, maxWidth, rows } = view;
  assert.ok(start >= 0 && start <= anchor && anchor < start + slots.length);
  assert.ok(start + slots.length <= input.length && slots.length <= 6);
  assert.ok(Number.isInteger(rows) && rows > 0);
  assert.ok(Number.isFinite(maxWidth) && maxWidth > 0);
  const occupied = new Set();
  for (const slot of slots) {
    const [x, w] = span(slot.gridColumn);
    const [y, h] = span(slot.gridRow);
    assert.ok(x + w <= 13 && y + h <= rows + 1, "slot outside template");
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) {
        const cell = row * 12 + col;
        assert.equal(occupied.has(cell), false, "overlap in " + view.key);
        occupied.add(cell);
      }
    }
  }
  assert.equal(occupied.size, 12 * rows, "unfilled grid in " + view.key);
  return view;
}

test("overview, cast gallery and biography stay together with room for the gallery", () => {
  for (const detail of ["small", "wide"]) {
    const input = cards("small", "gallery", detail);
    for (const viewport of [desktop, tablet]) {
      const view = check(input, viewport);
      const [overview, gallery, bio] = view.slots.map(slot => span(slot.gridColumn)[1] * span(slot.gridRow)[1]);
      assert.ok(gallery > overview && gallery > bio);
    }
  }
});

test("nearby selections share cards instead of jumping between pages", () => {
  const input = cards(...Array(6).fill("small"));
  const short = size(1300, 270);
  assert.equal(check(input, desktop).slots.length, 6);
  assert.deepEqual(input.map((_, i) => check(input, short, i).start), [0, 0, 1, 2, 3, 3]);
  const pending = [...input, { id: "preview", shape: "wide" }];
  const view = check(pending, short);
  assert.ok(view.start <= 5);
  assert.equal(view.rows, 1);
});

test("large results can share a row with their source on wide screens", () => {
  const input = cards("small", "full");
  assert.deepEqual(check(input, desktop).slots.map(s => span(s.gridColumn)[1]), [4, 8]);
  assert.equal(check(input, tablet).slots.length, 1);
  assert.equal(check(cards("full", "full"), desktop).slots.length, 1);
  check([], desktop);
});

test("a failed fit tries alternate shapes, then folds cards without losing the requested answer", () => {
  const input = cards("small", "gallery", "small");
  const rejected = new Set();
  const first = check(input, desktop);
  rejected.add(first.key);
  let next = check(input, desktop, 2, rejected);
  assert.equal(next.slots.length, 3);
  while (next.slots.length > 1) {
    assert.ok(rejected.size < 20);
    assert.equal(rejected.has(next.key), false);
    rejected.add(next.key);
    next = check(input, desktop, 2, rejected);
  }
  assert.equal(next.start, 2);
  assert.deepEqual(check(input, desktop), first);
});

test("all shapes retain order and fill complete rows from a phone to a wide display", () => {
  const shapes = ["small", "medium", "wide", "gallery", "full"];
  for (const port of [size(290, 205, 10), size(360, 680, 10), tablet, desktop]) {
    for (const a of shapes) for (const b of shapes) for (const c of shapes) {
      const input = cards(a, b, c, b, a, c, "small");
      input[6].id = "preview";
      for (let n = 1; n <= input.length; n++) {
        for (let index = 0; index < n; index++) check(input.slice(0, n), port, index);
      }
    }
  }
});

test("the source stays beside a new answer and its estimated slot on a roomy board", () => {
  const input = cards("medium", "wide");
  const frame = size(1900, 970);
  const second = compose(input, frame, 1, false);
  assert.equal(second.spread.start, 0);
  assert.equal(second.spread.slots.length, 2);
  assert.equal(second.spread.maxWidth, 540 + frame.gap + 820);
  assert.equal(second.wing, 0);
  assert.deepEqual(compose(input, frame, 0, false), second);

  const preview = compose([input[0], { id: "preview", shape: "wide" }], frame, 1, false);
  assert.deepEqual(preview.spread.slots, second.spread.slots);
  assert.equal(preview.spread.tracks, second.spread.tracks);
  assert.equal(preview.maxStageWidth, second.maxStageWidth);
});

test("a second row supports a gallery only while measured content fits", () => {
  const input = cards("small", "gallery", "small");
  const desktopView = compose(input, desktop, 2, false);
  assert.equal(desktopView.spread.rows, 1);
  assert.equal(desktopView.spread.slots.length, 3);
  const rejected = new Set();
  let { spread } = compose(input, tablet, 2, false);
  assert.equal(spread.rows, 2);
  assert.equal(spread.slots.length, 3);
  while (spread.slots.length === 3) {
    assert.equal(rejected.has(spread.key), false);
    rejected.add(spread.key);
    spread = compose(input, tablet, 2, false, rejected).spread;
  }
  assert.equal(spread.start, 1);
  assert.equal(spread.slots.length, 2);
  rejected.add(spread.key);
  assert.equal(compose(input, tablet, 2, false, rejected).spread.start, 2);
});

test("automatic grouping preserves readable widths, explicit topic breaks and a reachable overflow", () => {
  const input = cards("small", "medium", "small", "small", "small", "small");
  const automatic = compose(input, desktop, 5, false);
  assert.equal(automatic.spread.slots.length, 3);
  assert.equal(automatic.spread.start, 3);
  assert.ok(automatic.wing >= 210);
  assert.ok(automatic.spread.maxWidth + desktop.gap + automatic.wing <= desktop.width);
  input[5].breakBefore = true;
  assert.equal(compose(input, desktop, 5, false).spread.slots.length, 1);
  assert.equal(compose(input, desktop, 4, false).spread.start, 2);
  assert.equal(compose(input, desktop, 5, false, undefined, true).spread.slots.length, 4);
  assert.equal(compose(cards("wide", "wide", "wide"), desktop, 2, false).spread.slots.length, 2);
  assert.equal(compose(cards("wide", "wide"), tablet, 1, false).spread.slots.length, 1);
  assert.equal(compose(cards("small", "full"), desktop, 1, false).spread.slots.length, 1);
  const phone = size(360, 710, 10);
  assert.equal(compose(cards("small", "small"), phone, 1, false).spread.rows, 2);
  assert.equal(compose(cards("small", "medium"), phone, 1, false).spread.rows, 2);
  assert.equal(compose(cards("small", "medium"), size(360, 480, 10), 1, false).spread.slots.length, 1);
  assert.equal(compose(cards("small", "wide"), phone, 1, false).spread.slots.length, 1);
});

test("automatic grouping keeps every anchor and every visible row within the measured deck", () => {
  for (const port of [size(290, 205, 10), size(360, 680, 10), tablet, desktop, size(1960, 950)]) {
    for (const kind of ["small", "medium", "wide", "gallery", "full"]) {
      const input = cards(kind, "small", kind, "medium", "small", kind, "small");
      for (let i = 0; i < input.length; i++) {
        const { spread, wing, maxStageWidth } = compose(input, port, i, false);
        const { slots, start } = spread;
        assert.ok(start <= i && i < start + slots.length);
        assert.ok(slots.length >= 1 && slots.length <= 3);
        const sides = Number(start > 0) + Number(start + slots.length < input.length);
        const space = maxStageWidth - (wing ? sides * (wing + port.gap) : 0);
        assert.ok(space > 0 && maxStageWidth <= port.width);
        if (slots.length > 1 && spread.rows === 1) assert.ok(spread.maxWidth <= space + .001);
        if (wing) assert.ok(wing >= 210 && wing <= 288);
      }
    }
  }
});

const stack = (input, frame, index, reading = false) => compose(input, frame, index, reading, undefined, false);

test("explicit Stack keeps every answer reachable with one or two centered side stacks", () => {
  const items = cards("small", "gallery", "medium", "full", "wide", "small", "wide");
  const normal = [360, 820, 540, 1240, 820, 360, 820];
  const expanded = [540, 960, 720, 1240, 960, 540, 960];
  for (const reading of [false, true]) {
    for (let i = 0; i < items.length; i++) {
      const { spread, wing, maxStageWidth } = stack(items, desktop, i, reading);
      assert.ok(wing >= 210 && wing <= 288);
      assert.equal(spread.rows, 1);
      assert.equal(spread.start, i);
      assert.equal(spread.slots.length, 1);
      assert.equal(spread.maxWidth, (reading ? expanded : normal)[i]);
      const sides = i === 0 || i === items.length - 1 ? 1 : 2;
      const reserve = sides * (wing + desktop.gap);
      assert.equal(maxStageWidth, Math.min(desktop.width, spread.maxWidth + reserve));
      assert.ok(maxStageWidth - reserve >= Math.min(spread.maxWidth, 540));
    }
  }
  const swapped = [...items];
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  assert.notEqual(stack(swapped, desktop, 2, false).spread.key, stack(items, desktop, 2, false).spread.key);
});

test("short or narrow frames use a compact shelf without spreading the folded answers", () => {
  const input = cards(...Array(6).fill("small"));
  for (const frame of [size(360, 720), size(1280, 350)]) {
    const { spread, wing, maxStageWidth } = stack(input, frame, 5, false);
    assert.equal(wing, 0);
    assert.equal(maxStageWidth, frame.width);
    assert.equal(spread.slots.length, 1);
    assert.equal(spread.start, 5);
  }
  // Five parked cards need one preview plus four exposed title strips.
  assert.equal(stack(input, size(1280, 445), 5, false).wing, 0);
  assert.ok(stack(input, size(1280, 446), 5, false).wing > 0);
  // Two shorter banks can fit the same frame when a middle card is active.
  assert.ok(stack(input, size(1280, 350), 3, false).wing > 0);
  const full = cards("medium", "full", "small");
  assert.equal(stack(full, size(1191, 600), 1, false).wing, 0);
  assert.equal(stack(full, size(1192, 600), 1, false).wing, 210);
  assert.ok(stack(input, tablet, 5, false).wing > 0);
  assert.equal(stack(cards("wide"), desktop, 0, false).wing, 0);
  assert.equal(stack([], desktop, 0, false).spread, undefined);
});

test("explicit overview uses the comparison grid, and focus restores a single expanded reader", () => {
  const input = cards("small", "gallery", "medium");
  for (const count of [2, 3]) {
    const group = input.slice(0, count);
    const view = compose(group, desktop, 1, false, undefined, true);
    assert.equal(view.wing, 0);
    assert.equal(view.spread.slots.length, count);
    assert.deepEqual(view.spread, arrange(group, desktop, 1));
    const rejected = new Set([view.spread.key]);
    assert.deepEqual(compose(group, desktop, 1, false, rejected, true).spread, arrange(group, desktop, 1, rejected));
    const reading = compose(group, desktop, 1, true, rejected, true);
    assert.equal(reading.spread.slots.length, 1);
    assert.equal(reading.spread.start, 1);
    assert.equal(reading.spread.maxWidth, 960);
    assert.ok(reading.wing > 0);
  }
});

test("an incoming answer owns the foreground while another card was selected or an overview was open", () => {
  const group = cards("small", "medium", "wide");
  const [source, pending, latest] = group;
  pending.id = "preview";
  function visible(id, selected, waiting, overview, center = null) {
    function Layout() {
      const { start, end, anchor } = useBoardLayout(group, id, center, selected, waiting, overview);
      assert.equal(group[anchor].id, center || (!waiting && selected) || id);
      return group.slice(start, end).map(card => card.id).join(",");
    }
    return renderToStaticMarkup(createElement(Layout));
  }
  assert.equal(visible(pending.id, source.id, true, false), pending.id);
  assert.equal(visible(pending.id, source.id, true), group.map(card => card.id).join(","));
  assert.equal(visible(pending.id, source.id, true, true), group.map(card => card.id).join(","));
  pending.id = "answer";
  assert.equal(visible(pending.id, null, false, false), pending.id);
  assert.equal(visible(latest.id, source.id, false, false), source.id);
  assert.equal(visible(latest.id, null, false, false), latest.id);
  assert.equal(visible(latest.id, source.id, false, true), group.map(card => card.id).join(","));
  assert.equal(visible(latest.id, source.id, false, true, source.id), source.id);
});

test("a mixed row respects both requested widths and leaves spare stage space unused", () => {
  const large = size(2000, 960);
  const limits = { small: 360, medium: 540, wide: 820, full: 1240 };
  for (const [shape, width] of Object.entries(limits))
    assert.equal(check(cards(shape), large).maxWidth, width);
  for (const [a, b] of [["small", "small"], ["small", "wide"], ["medium", "small"], ["medium", "wide"]]) {
    const pair = cards(a, b);
    const spread = check(pair, large);
    assert.equal(spread.maxWidth, limits[a] + limits[b] + large.gap);
    const parts = [...spread.tracks.matchAll(/repeat\((\d+), minmax\(0,([\d.]+)fr\)\)/g)];
    assert.equal(parts.length, 2);
    const pixels = parts.map(([, span, track]) => Math.round(+span * (+track + large.gap) - large.gap));
    assert.deepEqual(pixels, [limits[a], limits[b]]);
    assert.deepEqual(rowWidths(pair, 2000, 16), pixels);
  }
  const stacked = check(cards("small", "medium"), size(510, 840));
  assert.equal(stacked.rows, 2);
  assert.deepEqual(stacked.slots.map(slot => slot.maxWidth), [360, 540]);
});

test("when a pair shrinks, the wider answer gets most of the extra room", () => {
  const pair = cards("small", "wide");
  for (const width of [690, 820, 950, 1170]) {
    const [left, right] = rowWidths(pair, width, 16);
    assert.ok(left >= 303 && left <= 360 && right <= 820 && right > left);
    assert.ok(Math.abs(left + right + 16 - width) < .01);
    assert.deepEqual(rowWidths([...pair].reverse(), width, 16), [right, left]);
  }
  assert.equal(rowWidths(pair, 600, 16), undefined);
});

test("a mixed row grows continuously across the compact label threshold", () => {
  for (const row of [cards("small", "wide"), cards("small", "medium", "small")]) {
    let previous;
    for (let width = 600; width <= 1320; width++) {
      const sizes = rowWidths(row, width, 16);
      if (!sizes) continue;
      if (previous) sizes.forEach((size, i) => {
        assert.ok(size >= previous[i] && size <= previous[i] + 1.001);
      });
      previous = sizes;
    }
    assert.ok(previous);
  }
});
