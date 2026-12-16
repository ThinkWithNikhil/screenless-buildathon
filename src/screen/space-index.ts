import { isElementNode, type ElementNode } from "@openuidev/lang-core";
import { youtubeVideo } from "@/lib/youtube";
import { createStore } from "zustand/vanilla";
import { z } from "zod";
import type { Shape } from "./board-layout";
import { contentShape, sceneFromRoot } from "@/workspace/workspace";
import { parseProgram, type Answer, type Thread } from "@/workspace/use-workspace";

const limit = 40;
const preview = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  heading: z.string().max(72).optional(),
  count: z.number().int().min(1).max(6),
});
type Preview = z.infer<typeof preview>;
type Disk = Pick<Storage, "getItem" | "setItem">;

// Follow visible layout children only. A title in a popover, a form value or an
// unreferenced statement must never become the label of a saved space.
function* visibleNodes(node: unknown, depth = 0): Generator<ElementNode> {
  if (!isElementNode(node) || node.partial || depth > 8) return;
  yield node;
  if (!["Col", "Row", "Card", "Grid", "Box", "Mosaic"].includes(node.typeName)) return;
  const items = node.typeName === "Mosaic" ? node.props.cards : node.props.children;
  if (Array.isArray(items)) for (const item of items) yield* visibleNodes(item, depth + 1);
}

const normalized = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]+/gu, " ").trim();
type Summary = {
  heading?: string;
  shape: Shape;
  kind?: "gallery" | "chart" | "list" | "profile" | "timeline" | "controls" | "map" | "table" | "timer" | "diagram" | "video" | "page" | "form" | "flight" | "train" | "bus" | "recipe";
  film?: { url: string; title?: string };
  excerpt?: string;
};
const summaries = new WeakMap<Answer, Summary>();

// Share one parse between the board and Recents. Words inside an example,
// a hidden action or an unreferenced statement cannot change the layout.
function summarize(card: Answer): Summary {
  try {
    const { root, meta } = parseProgram(card.program);
    if (meta.errors.length || meta.incomplete || meta.unresolved.length) return { shape: "medium" };
    const requested = card.scene?.width ?? sceneFromRoot(root).width;
    // Legacy responses can contain a bare watch link. Promote only a
    // standalone, static URL. Never discard a sibling control or explanation.
    const children = root?.typeName === "Col" && Array.isArray(root.props.children)
      ? root.props.children.filter(n => !isElementNode(n) || !["Scene", "Title"].includes(n.typeName)) : [];
    const media = children.length === 1 && isElementNode(children[0]) ? children[0] : undefined;
    const source = media && !media.hasDynamicProps && ["Video", "WebPage", "Link"].includes(media.typeName)
      ? youtubeVideo(media.props.url) : undefined;
    const film = source ? { url: source.url, title: [media?.props.title, media?.props.text]
      .find((n): n is string => typeof n === "string" && !!n.trim())?.slice(0, 160) } : undefined;
    // Size a promoted link for the player that actually occupies its slot.
    const surface = film && media ? { ...media, typeName: "Video" } : root;
    const shape = surface && contentShape(surface, requested, card.question) || "medium";
    let heading: string | undefined;
    let kind: Summary["kind"];
    let sample: unknown;
    let checks = 0;
    for (const node of visibleNodes(root)) {
      // A folded card is a small read-only summary of the visible surface.
      // Never evaluate a binding or copy an input value into the preview.
      switch (node.typeName) {
        case "Video": case "WebPage": case "PlanForm":
          kind ??= node.typeName === "Video" ? "video" : node.typeName === "WebPage" ? "page" : "form";
          if (!node.hasDynamicProps && typeof node.props.title === "string" && node.props.title.trim())
            heading ??= node.props.title.trim();
          break;
        case "Image": kind ??= "gallery"; break;
        case "PhotoStory":
          kind ??= "gallery";
          if (!node.hasDynamicProps && Array.isArray(node.props.images) && node.props.images.length)
            sample ??= node.props.images.length === 1 ? node.props.images[0]?.alt : node.props.images.length + " photos";
          break;
        case "Carousel":
          kind ??= "gallery";
          if (Array.isArray(node.props.children) && node.props.children.length)
            sample ??= node.props.children.length + (node.props.children.length === 1 ? " item" : " items");
          break;
        case "Readout":
          if (!node.hasDynamicProps && (typeof node.props.value === "string" || typeof node.props.value === "number"))
            sample ??= String(node.props.value);
          break;
        case "TravelOptions":
          if (!node.hasDynamicProps) {
            const { mode, from, to, duration } = node.props;
            if (mode === "flight" || mode === "train" || mode === "bus") kind ??= mode;
            if (typeof from === "string" && typeof to === "string")
              sample ??= from + " → " + to + (typeof duration === "string" ? " · " + duration : "");
          }
          break;
        case "Recipe":
          kind ??= "recipe";
          if (!node.hasDynamicProps) {
            const { time, servings } = node.props;
            sample ??= [time, servings].filter(value => typeof value === "string" && value).join(" · ");
          }
          break;
        case "Compare": case "Table": kind ??= "table"; break;
        case "Trend": case "Chart": kind ??= "chart"; break;
        case "Svg": kind ??= "diagram"; break;
        case "TimerProposal": kind ??= "timer"; break;
        case "ControlPanel": case "Slider": kind ??= "controls"; break;
        case "Checkbox": kind ??= "list"; checks++; break;
        case "Spotlight":
          kind ??= "profile";
          if (!node.hasDynamicProps) sample ??= node.props.summary;
          break;
        case "Sequence":
          kind ??= "timeline";
          if (!node.hasDynamicProps && Array.isArray(node.props.steps)) {
            const stops = node.props.steps;
            const first = stops[0]?.label, last = stops.at(-1)?.label;
            if (typeof first === "string" && typeof last === "string" && stops.length > 1)
              sample = first + " – " + last;
          }
          break;
        case "PersonalPick":
          if (node.props.kind === "place" || node.props.kind === "plan") kind ??= "map";
          break;
        case "Text":
          if (!node.hasDynamicProps && typeof node.props.text === "string") sample ??= node.props.text;
      }
      if (!heading && node.typeName === "Title" && node.hasDynamicProps === false && typeof node.props.text === "string") {
        heading = node.props.text.replace(/\s+/g, " ").trim() || undefined;
      }
    }
    if (film) {
      kind = "video";
      heading ??= film.title;
    }
    const question = normalized(card.question);
    if (heading && question && normalized(heading).includes(question)) heading = undefined;
    if (heading && heading.length > 72) heading = heading.slice(0, 71).trimEnd() + "…";
    const excerpt = checks && kind === "list" ? checks + (checks === 1 ? " item" : " items") :
      typeof sample === "string" && heading && sample !== heading && (!question || !normalized(sample).includes(question))
        ? sample.replace(/\s+/g, " ").trim().slice(0, 140) : undefined;
    return { shape, heading, kind, excerpt, ...(film && { film }) };
  } catch {
    return { shape: "medium" };
  }
}

function summary(card: Answer) {
  const previous = summaries.get(card);
  if (previous) return previous;
  const result = summarize(card);
  summaries.set(card, result);
  return result;
}
export const cardPreview = summary;
export const cardHeading = (card: Answer) => summary(card).heading;
export const cardShape = (card: Answer) => summary(card).shape;

// The cloud supplies the list and permissions. Local metadata only decorates
// rows the cloud returned. Never use a thread title (it can be the prompt).
export function createSpaceIndex(owner: string, storage?: Disk) {
  const key = "screenless:spaces:v1:" + owner;
  const store = createStore(() => ({ entries: [] as Preview[], issue: false }));
  let previous: Answer[] = [];

  function load() {
    try {
      const raw = (storage ?? window.localStorage).getItem(key);
      const entries = raw ? preview.array().max(limit).parse(JSON.parse(raw)) : [];
      store.setState({ entries, issue: false });
    } catch {
      store.setState({ entries: [], issue: true });
    }
  }
  function save(entries: Preview[]) {
    try {
      (storage ?? window.localStorage).setItem(key, JSON.stringify(entries));
      store.setState({ entries, issue: false });
    } catch {
      store.setState({ entries, issue: true });
    }
  }
  function forget(id: string) {
    save(store.getState().entries.filter(item => item.id !== id));
  }
  function remember(board: Answer[]) {
    if (board.length === previous.length && board.every((card, i) =>
      previous[i].id === card.id && previous[i].program === card.program)) return;
    previous = board;
    if (!board.length) return;
    const id = board[0].threadId;
    let heading: string | undefined;
    for (const item of board) {
      heading = cardHeading(item);
      if (heading) break;
    }
    const entry = { id, heading, count: board.length };
    const others = store.getState().entries.filter(item => item.id !== id);
    save([entry, ...others].slice(0, limit));
  }
  return { key, store, load, remember, forget };
}

type TimeSlot = { id: string; time?: string; iso?: string; minutes?: number };

export function groupSpaces(threads: Thread[], hour24: boolean, now = new Date()) {
  const groups = new Map<string, TimeSlot[]>();
  const previous = new Date(now);
  previous.setDate(now.getDate() - 1);
  const day = new Intl.DateTimeFormat([], { dateStyle: "medium" });
  const clock = new Intl.DateTimeFormat([], { timeStyle: "medium", hourCycle: hour24 ? "h23" : "h12" });
  const stamp = (date: Date) => Number.isFinite(date.getTime()) ? date.getTime() : -Infinity;
  const sorted = threads.map(({ id, updatedAt }) => ({ id, date: new Date(updatedAt) }))
    .sort((a, b) => stamp(b.date) - stamp(a.date));
  for (const { id, date } of sorted) {
    const valid = Number.isFinite(date.getTime());
    const label = !valid ? "Undated" : date.toDateString() === now.toDateString() ? "Today" :
      date.toDateString() === previous.toDateString() ? "Yesterday" : day.format(date);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(valid ? {
      id, time: clock.format(date), iso: date.toISOString(), minutes: date.getHours() * 60 + date.getMinutes(),
    } : { id });
  }
  return [...groups];
}
