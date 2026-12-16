import test from "node:test";
import assert from "node:assert/strict";
import { reservation, cardPoints } from "../src/screen/particle-layout.ts";

test("the request only estimates card width and ignores submitted form values", () => {
  for (const [text, width] of [
    [null, "medium"],
    ["Set a timer", "small"],
    ["Recipe for curry", "medium"],
    ["Compare my options", "medium"],
    ["Create a checklist", "small"],
    ["Flights tomorrow", "medium"],
    ["Play a video", "wide"],
    ["Show a photo album", "wide"],
    ["Update this card using the submitted form\n{ video: true }", "medium"],
  ]) assert.equal(reservation(text), width);
});

test("the same card size and particle budget always yield the same positions", () => {
  for (const count of [0, 1, 1100, 4000]) {
    const points = cardPoints(540, 234, count);
    assert.ok(points instanceof Float32Array);
    assert.equal(points.length, count * 2);
    assert.deepEqual(cardPoints(540, 234, count), points);
  }
});

test("growing into a taller card keeps each grain near its original position", () => {
  const waiting = cardPoints(540, 234, 4357);
  const ready = cardPoints(540, 297, 4357);
  const shift = (297 - 234) / 2;
  for (let i = 0; i < ready.length; i += 2) {
    const travel = Math.hypot(ready[i] - waiting[i], ready[i + 1] - waiting[i + 1] - shift);
    assert.ok(travel < shift + 4, "a corner particle should never scatter the rest of the field");
  }
});

test("particles fill a continuous rounded card across compact, regular and wide surfaces", () => {
  for (const [w, h] of [[256, 118], [540, 234], [820, 358]]) {
    const points = cardPoints(w, h, 4000);
    const cells = new Uint16Array(10 * 8);
    const edges = [Infinity, Infinity, Infinity, Infinity];
    const inset = 8;
    let middle = 0;
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i], y = points[i + 1];
      const distances = [x - inset, w - inset - x, y - inset, h - inset - y];
      distances.forEach((d, side) => { edges[side] = Math.min(edges[side], d); });
      // Require rounded cutouts in all four corners, allowing the radius to
      // vary with card size. A simple rectangular fill fails this check.
      const dx = Math.min(distances[0], distances[1]);
      const dy = Math.min(distances[2], distances[3]);
      assert.ok(Math.hypot(Math.max(0, 14 - dx), Math.max(0, 14 - dy)) <= 14.001);

      const u = (x - inset) / (w - inset * 2), v = (y - inset) / (h - inset * 2);
      const col = Math.min(9, Math.floor(u * 10)), row = Math.min(7, Math.floor(v * 8));
      cells[row * 10 + col]++;
      if (u > .25 && u < .75 && v > .25 && v < .75) middle++;
    }
    assert.ok(edges.every(d => d >= 0 && d < 4), "the silhouette reaches each inset edge");
    assert.ok(cells.every(n => n >= 4), "no gaps between rows or columns");
    assert.ok(middle >= 400, "enough particles inside the card to avoid a hollow frame");
  }
});
