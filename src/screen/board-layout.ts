import type { SceneWidth } from "../lib/scene-width";
import type { FrameSize } from "./use-frame-size";

/** The foreground and explicit overview use the same grid coordinates.
 * Answers outside a spread remain addressable by their original index. */
export type Shape = SceneWidth | "gallery";
export type Tile = { id: string; shape: Shape; slotId?: string; breakBefore?: boolean };
export type Slot = {
  gridColumn: string; gridRow: string;
  maxWidth?: number; justifySelf?: "start" | "center" | "end"; alignSelf?: "center";
};
export type Spread = { start: number; slots: Slot[]; rows: number; maxWidth: number; tracks?: string; key: string };

// Stacked rows share tracks. Bound their cards individually and keep the
// neighboring edges together even when the row has room to spare.
function cell(col: number, span: number, row: number, shape?: Shape, rows = 1): Slot {
  const slot: Slot = { gridColumn: col + " / span " + span, gridRow: row + " / span " + rows };
  if (shape) {
    slot.maxWidth = preferredWidth[shape];
    slot.justifySelf = span === 12 ? "center" : col === 1 ? "end" : col + span === 13 ? "start" : "center";
    if (rows > 1) slot.alignSelf = "center";
  }
  return slot;
}

const widths = { small: 276, medium: 306, wide: 328, gallery: 420, full: 650 };
// A requested comparison can trade some width for another view. Automatic
// placement keeps prose readable and leaves enough room for a media pair.
const readingWidths = { small: 302, medium: 380, wide: 510, gallery: 530, full: 820 };
const heights = { small: 170, medium: 192, wide: 202, gallery: 320, full: 330 };
export const preferredWidth = { small: 360, medium: 540, wide: 820, gallery: 820, full: 1240 };
const expandedWidth = { small: 540, medium: 720, wide: 960, gallery: 960, full: 1240 };

// Start every reader at its minimum and share remaining space in proportion
// to the room each requested. A compact fact beside a chart stays compact
// even when the pair sits on an ultrawide monitor.
export function rowWidths(items: Tile[], width: number, gap: number, minimumWidths = widths) {
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const room = width - gap * (items.length - 1);
  const minimums = items.map(({ shape }) => minimumWidths[shape]);
  const minimum = sum(minimums);
  if (room < minimum) return;
  // Give short labels a little more room before spending space on media.
  const comfortable = minimums.map(value => Math.max(303, value));
  const baseline = sum(comfortable);
  if (room < baseline) {
    const fraction = (room - minimum) / (baseline - minimum);
    return minimums.map((min, i) => min + fraction * (comfortable[i] - min));
  }
  const extra = items.map(({ shape }, i) => preferredWidth[shape] - comfortable[i]);
  const fraction = Math.min(1, (room - baseline) / sum(extra));
  return comfortable.map((min, i) => min + fraction * extra[i]);
}

function rowSpans(items: Tile[]) {
  if (items.length === 1) return [12];
  if (items.some(item => item.shape === "full")) {
    return items.map(item => item.shape === "full" ? 8 : 4);
  }
  const rank = { small: 1, medium: 2, wide: 3, gallery: 4, full: 5 };
  const weights = items.map(({ shape }) => rank[shape]);
  const largest = Math.max(...weights);
  if (new Set(weights).size === 1) return items.map(() => 12 / items.length);
  if (items.length === 2) return weights.map(weight => weight === largest ? 7 : 5);
  if (weights.filter(weight => weight === largest).length === 1) {
    if (new Set(weights).size === 3) {
      const ranked = [...weights].sort((a, b) => a - b);
      return weights.map(weight => 3 + ranked.indexOf(weight));
    }
    return weights.map(weight => weight === largest ? 6 : 3);
  }
  return [4, 4, 4];
}

function* candidates(cards: Tile[], { width, height, gap }: FrameSize, start: number,
  automatic = false): Generator<Spread> {
  const n = cards.length;
  const ids = cards.map(item => item.id + ":" + item.shape).join(",");
  if (n === 1) {
    yield { start, slots: [cell(1, 12, 1)], rows: 1, maxWidth: preferredWidth[cards[0].shape], key: ids };
    return;
  }
  const full = cards.filter(item => item.shape === "full").length;
  if (full && (n !== 2 || full === 2)) return;
  if (automatic && (full || height < Math.max(...cards.map(c => heights[c.shape])))) return;
  if (width < 560 && cards.some(item => item.shape === "gallery")) return;
  const cap = 1440;
  const available = Math.min(width, cap);
  // A single phone-width column can use its entire width for each card.
  // Measure both heights before keeping the vertical pair.
  const portraitPair = n === 2 && available < 560 && height >= 520 &&
    cards.every(card => card.shape === "small" || card.shape === "medium");
  const minimums = automatic && !portraitPair ? readingWidths : widths;
  const fits = (card: Tile, span: number) => (available + gap) * span / 12 - gap >= minimums[card.shape];
  function rows(counts: number[]): Spread | undefined {
    const slots: Slot[] = [];
    const single = counts.length === 1;
    let h = gap * (counts.length - 1);
    for (const [i, count] of counts.entries()) {
      const items = cards.slice(slots.length, slots.length + count);
      const spans = rowSpans(items);
      if (!single && count > 1 && !items.every((card, j) => fits(card, spans[j]))) return;
      h += Math.max(...items.map(item => heights[item.shape]));
      let col = 1;
      for (const span of spans) {
        slots.push(cell(col, span, i + 1, single ? undefined : cards[slots.length].shape));
        col += span;
      }
    }
    if (h > height && counts.length > 1) return;
    const key = ids + "/" + counts.join("-");
    if (single) {
      const sizes = rowWidths(cards, available, gap, minimums);
      if (!sizes) return;
      const spans = rowSpans(cards);
      // Retain the 12-column coordinates used for navigation and transitions.
      // The internal gaps of each span are already included in its width.
      const tracks = sizes.map((size, i) => {
        const span = spans[i];
        const weight = (size + gap) / span - gap;
        return "repeat(" + span + ", minmax(0," + weight + "fr))";
      }).join(" ");
      const maxWidth = sizes.reduce((a, b) => a + b, 0) + gap * (n - 1);
      return { start, slots, rows: 1, maxWidth, tracks, key };
    }
    const widest = Math.max(...cards.map(card => preferredWidth[card.shape]));
    const maxWidth = Math.min(cap, widest * Math.max(...counts) + gap * (Math.max(...counts) - 1));
    return { start, slots, rows: counts.length, maxWidth, key };
  }

  // A single flow is easiest to read. At tablet widths a tall primary
  // result can sit beside two short references without orphaning either.
  if (n <= 3) {
    const single = rows([n]);
    if (single) yield single;
    // If a full-height row was rejected for crowding, splitting its height
    // would only make things worse. Drop the farthest neighbor instead.
    if (automatic && single) return;
  }
  if (full) return;
  if (automatic && cards.some(c => !fits(c, 12))) return;
  if (n === 3) {
    if (automatic && cards.filter(c => c.shape === "wide" || c.shape === "gallery").length > 1) return;
    const main = cards.findIndex(item => item.shape === "gallery");
    const largest = Math.max(...cards.map(item => preferredWidth[item.shape]));
    const hero = main >= 0 ? main : cards.findIndex(item => preferredWidth[item.shape] === largest);
    const others = cards.filter((_, i) => i !== hero);
    // On portrait displays a full row for media shows more complete items.
    if (main >= 0 && height >= heights.gallery + Math.max(...others.map(c => heights[c.shape])) + gap &&
        others.every(c => fits(c, 6))) {
      let col = 1;
      const slots = cards.map((_, i) => {
        if (i === hero) return cell(1, 12, hero === 2 ? 2 : 1, cards[i].shape);
        const slot = cell(col, 6, hero === 2 ? 1 : 2, cards[i].shape);
        col += 6;
        return slot;
      });
      yield { start, slots, rows: 2, maxWidth: cap, key: ids + "/media" };
    }
    if (fits(cards[hero], 7) && others.every(c => fits(c, 5)) &&
        height >= heights[others[0].shape] + heights[others[1].shape] + gap) {
      const left = hero === 0;
      let row = 1;
      const slots = cards.map(({ shape }, i) => i === hero ?
        cell(left ? 1 : 6, 7, 1, shape, 2) : cell(left ? 8 : 1, 5, row++, shape));
      yield { start, slots, rows: 2, maxWidth: cap, key: ids + "/feature" };
    }
  }
  if (automatic && (n === 3 || height < 520 || cards.some(c => c.shape === "gallery" || c.shape === "wide"))) return;
  const patterns = n === 2 ? [[1, 1]] : n === 3 ? [[1, 2], [2, 1], [1, 1, 1]] :
    n === 4 ? [[2, 2]] : n === 5 ? [[3, 2], [2, 3]] : [[3, 3], [2, 2, 2]];
  for (const counts of patterns) {
    const grid = rows(counts);
    if (grid) yield grid;
  }
}

// The shelf is a separate row in .sl-fit. Budget it only if a card folds,
// so showing it never causes a new measurement of the workspace itself.
const shelfHeight = 44;

/** Find the largest comfortable neighborhood around one card. Adjacent
 * selections share their context instead of jumping between partitions.
 * Prefer an answer's immediate source to an unrelated group of older cards.
 */
export function arrange(cards: Tile[], size: FrameSize, anchor: number,
  rejected: ReadonlySet<string> = new Set()): Spread | undefined {
  if (!cards[anchor]) return;
  const withShelf = { ...size, height: size.height - shelfHeight - size.gap };
  const options: { spread: Spread; score: number }[] = [];
  for (let count = Math.min(6, cards.length); count >= 1; count--) {
    const first = Math.max(0, anchor + 1 - count);
    const last = Math.min(anchor, cards.length - count);
    for (let start = first; start <= last; start++) {
      const group = cards.slice(start, start + count);
      // Longer pieces of work need more breathing room than small readouts.
      if (count > 4 && group.some(card => card.shape !== "small")) continue;
      const frame = count < cards.length ? withShelf : size;
      for (const spread of candidates(group, frame, start)) {
        if (count > 1 && rejected.has(spread.key)) continue;
        const source = anchor > start ? 1 : 0;
        const offCenter = Math.abs((count - 1) / 2 - (anchor - start));
        options.push({ spread, score: count * 10 + source * 4 - offCenter - spread.rows });
        break;
      }
    }
    // No smaller group can beat a valid one of this size.
    if (options.length) return options.sort((a, b) => b.score - a.score)[0].spread;
  }
}

// A side preview should never turn a long answer into a narrow strip.
// Reserve the active card's minimum before sizing either stack.
const readerMinimum = { small: 360, medium: 440, wide: 540, gallery: 540, full: 740 };
const expandedMinimum = { small: 440, medium: 540, wide: 640, gallery: 640, full: 740 };

// The front preview plus projected corners takes 190px. Each additional
// title owns a 52px control and a 12px gap for the projected edges.
function sideWidth(size: FrameSize, before: number, after: number, reserve: number, cap = 288) {
  const sides = Number(before > 0) + Number(after > 0);
  if (!sides || size.height < 190 + (Math.max(before, after) - 1) * 64) return 0;
  const room = Math.floor((size.width - reserve) / sides - size.gap);
  return room < 210 ? 0 : Math.min(room, Math.max(210, Math.round(size.width * .22)), cap);
}

function withSides(size: FrameSize, count: number, spread: Spread, wing: number) {
  const sides = Number(spread.start > 0) + Number(spread.start + spread.slots.length < count);
  const maxStageWidth = wing ? Math.min(size.width, spread.maxWidth + sides * (wing + size.gap)) : size.width;
  return { spread, wing, maxStageWidth };
}

/** Keep the nearest source and a second neighbor in reading order. Side
 * previews only spend surplus width. A shorter shelf can preserve a group
 * that would otherwise have to shed a reader. */
function neighborhood(cards: Tile[], size: FrameSize, anchor: number, rejected?: ReadonlySet<string>) {
  for (let count = Math.min(3, cards.length); count >= 2; count--) {
    const first = Math.max(0, anchor + 1 - count);
    const last = Math.min(anchor, cards.length - count);
    // At a middle card prefer one on either side. For a pair prefer the
    // preceding card, where the source of a new answer sits.
    const starts = Array.from({ length: last - first + 1 }, (_, i) => first + i)
      .sort((a, b) => Math.abs(a + 1 - anchor) - Math.abs(b + 1 - anchor));
    for (const start of starts) {
      const group = cards.slice(start, start + count);
      if (group.some((card, i) => i > 0 && card.breakBefore)) continue;
      const after = cards.length - start - count;
      const sides = Number(start > 0) + Number(after > 0);
      // Give readers at least half of their requested extra width before
      // spending any of it on side previews.
      const reserve = group.reduce((sum, { shape }) =>
        sum + (readingWidths[shape] + preferredWidth[shape]) / 2, (count - 1) * size.gap);
      const wing = sideWidth(size, start, after, Math.min(reserve, 1440));
      const frame = {
        width: size.width - (wing ? sides * (wing + size.gap) : 0),
        height: size.height - (!wing && sides ? shelfHeight + size.gap : 0),
        gap: size.gap,
      };
      for (const spread of candidates(group, frame, start, true)) {
        // Account for the entire deck. A change outside the neighborhood
        // can move the group even if every one of its readers stayed put.
        spread.key += "/" + cards.map(c => c.id).join(",");
        if (!rejected?.has(spread.key)) return withSides(size, cards.length, spread, wing);
      }
    }
  }
}

/** Undefined leaves placement to the workspace. Explicit Show all / Stack
 * override it, and Focus always gives one surface the expanded reader. */
export function compose(cards: Tile[], size: FrameSize, anchor: number, reading: boolean,
  rejected?: ReadonlySet<string>, overview?: boolean) {
  const active = cards[anchor];
  if (!active || (overview && !reading)) {
    return { spread: arrange(cards, size, anchor, rejected), wing: 0, maxStageWidth: size.width };
  }
  if (!reading && overview === undefined) {
    const group = neighborhood(cards, size, anchor, rejected);
    if (group) return group;
  }
  const maxWidth = (reading ? expandedWidth : preferredWidth)[active.shape];
  const minimum = (reading ? expandedMinimum : readerMinimum)[active.shape];
  const wing = sideWidth(size, anchor, cards.length - anchor - 1, minimum, active.shape === "small" ? 240 : 288);
  const key = [wing ? "depth" : "solo", anchor, active.shape, ...cards.map(card => card.id)].join("/");
  const spread: Spread = { start: anchor, slots: [cell(1, 12, 1)], rows: 1, maxWidth, key };
  return withSides(size, cards.length, spread, wing);
}
