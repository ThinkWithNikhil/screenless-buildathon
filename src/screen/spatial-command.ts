import type { Answer } from "@/workspace/use-workspace";
import { cardPreview } from "./space-index";

type Slot = { id: string; left: number; right: number; top: number; bottom: number };
export type SpatialSnapshot = {
  slots: Slot[];
  front?: string;
  before?: string;
  after?: string;
};

export type SpatialCommand =
  | { kind: "focus"; id: string }
  | { kind: "dismiss"; id: string }
  | { kind: "target"; id: string }
  | { kind: "arrange"; ids: string[]; id: string }
  | { kind: "board" }
  | { kind: "undo" }
  | { kind: "clarify"; message: string };

// Read layout once on microphone release. Offsets ignore the temporary
// transforms used for depth, hover and motion. A placeholder can change
// the visible group while speech recognition is finishing.
export function spatialSnapshot(stage: HTMLElement | null): SpatialSnapshot {
  const slots: Slot[] = [];
  const board = stage?.querySelector<HTMLElement>(".sl-board");
  if (!board || board.closest("[inert]")) return { slots };
  let front: string | undefined;
  for (const el of board.querySelectorAll<HTMLElement>(":scope > [data-card]:not([hidden]):not([aria-busy=true])")) {
    const id = el.dataset.card;
    if (!id || !el.offsetWidth || !el.offsetHeight) continue;
    if (el.dataset.plane === "front") front = id;
    slots.push({ id, left: el.offsetLeft, right: el.offsetLeft + el.offsetWidth,
      top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight });
  }
  const frame = board.closest(".sl-fit");
  const bank = (position: string) =>
    frame?.querySelector<HTMLElement>('.sl-bank[data-position="' + position + '"] [data-depth="0"]')?.dataset.origin;
  return { slots, front, before: bank("before"), after: bank("after") };
}

const ordinals = ["first", "second", "third", "fourth", "fifth", "sixth"];
const cardinals = ["one", "two", "three", "four", "five", "six"];
const aliases = new Map([
  ["movie", "video"], ["player", "video"], ["article", "page"], ["website", "page"], ["graph", "chart"], ["plot", "chart"], ["photos", "gallery"], ["images", "gallery"],
  ["checklist", "list"], ["route", "map"], ["flights", "flight"], ["trains", "train"], ["buses", "bus"], ["sequence", "timeline"],
]);
const side = "(?:(?:top |bottom )?(?:left|right)(?: hand(?: side)?)?|top|bottom|middle|center|centre)";
const ordinal = "(?:" + ordinals.join("|") + "|last|next|previous|seventh|eighth|ninth|tenth|\\d+(?:st|nd|rd|th))";
const number = "(?:" + cardinals.join("|") + "|seven|eight|nine|ten|\\d+)";
const pointer = "(?:this|that|current|selected|focused)";
const location = new RegExp("^" + side + "$");
const address = new RegExp([
  "(?:" + [side, ordinal, pointer].join("|") + ") (?:card|one)",
  "card (?:number )?" + number,
  "(?:card|one) (?:on|at|in|to) the " + side,
].map(pattern => "\\b" + pattern + "\\b").join("|"), "g");
const kinds = "recipe|flights?|trains?|bus(?:es)?|chart|graph|gallery|timeline|checklist|table|diagram|map|video|player|form|page|article|website";
const visual = new RegExp("^(?:the )?(?:" + [side, ordinal, pointer, "it", kinds].join("|") + ")$");
const byType = new RegExp("\\bthe (" + kinds + ")\\b");
const normalize = (s: string) => s.normalize("NFKC").toLowerCase()
  .replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}+]+/gu, " ").trim();

function slotNumber(ref: string) {
  const numeric = /^(\d+)(?:st|nd|rd|th)?$/.exec(ref);
  if (numeric) return Number(numeric[1]) - 1;
  const slot = Math.max(ordinals.indexOf(ref), cardinals.indexOf(ref));
  return slot < 0 ? undefined : slot;
}

// An edge in a grid can contain two cards. Do not pick the top one by
// accident. Corners use visual rows, even when the media card spans a row.
function position(ref: string, view: SpatialSnapshot) {
  let matches = view.slots;
  if (!matches.length) return;
  if (matches.length === 1 && (ref === "left" || ref === "right")) {
    return ref === "left" ? view.before : view.after;
  }
  // A single row can have different card heights, centered vertically.
  // Its tallest card is not the "top card".
  const row = Math.max(...matches.map(c => c.top)) < Math.min(...matches.map(c => c.bottom));
  if (ref === "middle" || ref === "center" || ref === "centre") {
    // A hero beside two small cards has no single middle card.
    if (!row && !matches.every(c => c.left === matches[0].left)) return null;
    const sorted = [...matches].sort((a, b) => row ? a.left - b.left : a.top - b.top);
    return sorted.length % 2 ? sorted[Math.floor(sorted.length / 2)].id : null;
  }
  const vertical = ref.includes("top") || ref.includes("bottom");
  if (vertical && !row) {
    const top = ref.includes("top");
    const edge = top ? Math.min(...matches.map(c => c.top)) : Math.max(...matches.map(c => c.bottom));
    matches = matches.filter(c => Math.abs((top ? c.top : c.bottom) - edge) <= 1);
  }
  if (ref.includes("left") || ref.includes("right")) {
    const left = ref.includes("left");
    const edge = left ? Math.min(...matches.map(c => c.left)) : Math.max(...matches.map(c => c.right));
    matches = matches.filter(c => Math.abs((left ? c.left : c.right) - edge) <= 1);
  }
  return matches.length > 1 ? null : matches[0]?.id;
}

// A missing reference is different from several matching references.
// Never read a prompt, an input value, an excerpt or model markup as a name.
function resolve(ref: string, board: readonly Answer[], active: string | undefined, view: SpatialSnapshot) {
  const name = ref.replace(/^the /, "").replace(/^(?:card|one) (?:on |at |in |to )?(?:the )?(?:number )?/, "")
    .replace(/ (?:card|one)$/, "").replace(/ hand(?: side)?$/, "");
  if (/^(?:this|that|current|selected|it|focused)$/.test(name)) return active;
  if (name === "last") return board.at(-1)?.id;
  if (name === "previous" || name === "next") {
    const index = board.findIndex(c => c.id === active);
    return index < 0 ? undefined : board[index + (name === "next" ? 1 : -1)]?.id;
  }
  const number = slotNumber(name);
  if (number !== undefined) return board[number]?.id;
  if (location.test(name)) return position(name, view);
  if (name.length < 2) return;
  const candidates = board.map(item => {
    const { heading, kind, shape } = cardPreview(item);
    return { id: item.id, title: normalize(heading ?? ""), kind: kind ?? shape };
  });
  const exact = candidates.filter(c => c.title === name);
  const typed = candidates.filter(c => c.kind === (aliases.get(name) ?? name));
  const matches = exact.length ? exact : typed.length ? typed :
    candidates.filter(c => (" " + c.title + " ").includes(" " + name + " "));
  return matches.length > 1 ? null : matches[0]?.id;
}

const clarify = (message: string): SpatialCommand => ({ kind: "clarify", message });
const ambiguous = clarify("Which card? Say its title or number.");
const missing = clarify("I couldn’t find that card. Try its number or title.");
const stationary = clarify("That card is already there.");

// Follow-ups keep the original language intact. Only unambiguous references
// change the source turn. A multi-card question still goes to the agent.
function followUp(text: string, find: (name: string) => string | null | undefined): SpatialCommand | undefined {
  const explicit = text.match(address);
  if ((explicit && explicit.length > 1) || /\b(?:both|between|compare|versus)\b/.test(text)) return;
  let id: string | null | undefined;
  if (explicit) id = find(explicit[0]);
  else {
    const name = text.match(/\bthe (.{1,72}?) card\b/)?.[1] ??
      text.match(byType)?.[1];
    if (!name || /\b(?:and|or)\b/.test(name)) return;
    id = find(name);
  }
  if (id === null) return ambiguous;
  if (id) return { kind: "target", id };
  if (explicit) return missing;
}

export function spatialCommand(text: string, board: readonly Answer[], activeId: string | null | undefined,
  snapshot?: SpatialSnapshot, zoomed?: string | null): SpatialCommand | undefined {
  if (!board.length || text.length > 420) return;
  const command = normalize(text).replace(/^please /, "").replace(/ please$/, "");
  if (/^(?:zoom out|exit focus|close focus|show (?:the )?board)$/.test(command) ||
      (zoomed && /^(?:go )?back$/.test(command))) return { kind: "board" };
  if (/^undo (?:the |that |my |last )?(?:move|swap|reorder|layout)$/.test(command)) return { kind: "undo" };

  const view = snapshot ?? { slots: [] };
  const ids = board.map(c => c.id);
  const active = zoomed ?? activeId ?? view.front ?? ids.at(-1);
  const find = (name: string) => {
    const id = resolve(name, board, active, view);
    return id && !ids.includes(id) ? undefined : id;
  };
  if (/^(?:next|previous) card$/.test(command)) {
    const id = find(command);
    return id ? { kind: "focus", id } : missing;
  }
  if (/^(?:zoom in|focus)$/.test(command)) {
    return active && ids.includes(active) ? { kind: "focus", id: active } : missing;
  }

  const direct = /^(focus(?: on)?|zoom (?:in(?: on)?|into)|expand|open|show(?: me)?|dismiss|close|hide) (.+)$/.exec(command);
  if (direct && !/\b(?:and|then|also)\b/.test(direct[2])) {
    const [, verb, ref] = direct;
    const explicit = ref.match(address)?.[0] === ref.replace(/^the /, "");
    if (explicit || / card$/.test(ref) || visual.test(ref) || /^(?:focus|zoom|expand|dismiss)/.test(verb)) {
      const id = find(ref);
      if (id === null) return ambiguous;
      if (id) return { kind: /^(dismiss|close|hide)$/.test(verb) ? "dismiss" : "focus", id };
      if (explicit) return missing;
    }
  }
  const swap = /^swap (.+)$/.exec(command);
  if (swap) {
    const pair = swap[1].replace(/ (card|one)s$/, " $1").match(/^(.+?) (?:and|with) (.+)$/);
    if (pair && (/\b(?:and|then|also)\b/.test(pair[2]) ||
      (!/\bcards?\b/.test(command) && !visual.test(pair[1]) && !visual.test(pair[2])))) return;
    const visible = view.slots.length ? view.slots.map(c => c.id) : ids;
    const both = /^(?:them|these two|(?:the |both |the two |these )?cards)$/.test(swap[1]);
    if (both && visible.length !== 2) return ambiguous;
    if (both || pair) {
      const a = both ? visible[0] : find(pair![1]);
      const b = both ? visible[1] : find(pair![2]);
      if (a === null || b === null) return ambiguous;
      if (!a || !b || !ids.includes(a) || !ids.includes(b)) return /\bcards?\b/.test(command) ? missing : undefined;
      if (a === b) return stationary;
      const from = ids.indexOf(a), to = ids.indexOf(b);
      ids[from] = b;
      ids[to] = a;
      return { kind: "arrange", ids, id: a };
    }
  }
  const move = /^(?:move|put|place) (.+?) (before|after|to the left of|to the right of|to position|to) (.+)$/.exec(command) ??
    /^(?:move|put|place) (.+) (left|right|first|last)$/.exec(command);
  if (move) {
    const [, ref, where, other] = move;
    // A calendar event or order may share a name with a card. Require
    // a visual reference before interpreting a move as a local operation.
    if (!ref.match(address) && !/ card$/.test(ref) && !visual.test(ref)) return;
    if (other && /\b(?:and|then|also)\b/.test(other)) return;
    const id = find(ref);
    if (id === null) return ambiguous;
    if (!id) return /\bcard\b/.test(ref) ? missing : undefined;
    const index = ids.indexOf(id);
    ids.splice(index, 1);
    let target: number;
    if (where === "to" || where === "to position") {
      if (!other) return;
      const dest = other.replace(/^the /, "");
      const slot = slotNumber(dest);
      // In a spread flanked by folded neighbors, moving the right reader
      // to the left should trade the pair, not send it behind the first fold.
      if ((dest === "left" || dest === "right") && view.slots.length === 2 && view.slots.some(c => c.id === id)) {
        const edge = position(dest, view);
        target = board.findIndex(c => c.id === edge);
        if (target < 0) return ambiguous;
      } else if (/^(?:left|front|start|beginning)$/.test(dest)) target = 0;
      else if (/^(?:right|end|back)$/.test(dest)) target = ids.length;
      else if (slot !== undefined) {
        if (slot < 0 || slot > ids.length) return missing;
        target = slot;
      } else return;
    } else if (/^(?:left|right|first|last)$/.test(where)) {
      target = where === "first" ? 0 : where === "last" ? ids.length : index + (where === "left" ? -1 : 1);
    } else {
      if (!other) return;
      const neighbor = find(other);
      if (neighbor === null) return ambiguous;
      if (!neighbor) return /\bcard\b/.test(other) ? missing : undefined;
      if (neighbor === id) return stationary;
      target = ids.indexOf(neighbor) + Number(where === "after" || where === "to the right of");
    }
    if (target < 0 || target > ids.length || target === index) return stationary;
    ids.splice(target, 0, id);
    return { kind: "arrange", ids, id };
  }
  return followUp(command, find);
}
