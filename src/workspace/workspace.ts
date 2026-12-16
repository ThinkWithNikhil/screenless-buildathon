import { isElementNode, parseMessage, type ElementNode, type Parser } from "@openuidev/lang-core";
import {
  EventType, fetchLLM, getResponseErrorMessage, langGraphAdapter, langGraphMessageFormat,
  type Message, type Thread as CloudThread, type ThreadStorage, type UserMessage,
} from "@openuidev/react-headless";
import { z } from "zod";
import { createStore } from "zustand/vanilla";
import type { PersonalContext, ToolPreferences } from "@/lib/tools/preferences";
import type { SavedItem } from "@/saved";
import type { Shape } from "@/screen/board-layout";
import { isSceneWidth, sceneWidths } from "../lib/scene-width";
import { cardIntent, cardSlot, currentReference, type CardIntent } from "../lib/card-intent";
import { publicLink } from "../lib/tools/visual-search";
import { webTarget } from "../lib/web-target";
import { youtubeVideo } from "../lib/youtube";
import { compatibleEdits, sharedFields } from "./card-state";

type Fields = Record<string, unknown>;
export type TurnContext = {
  fromVoice?: boolean;
  toolPreferences?: Partial<ToolPreferences>;
  personalContext?: PersonalContext;
  savedMatches?: SavedItem[];
  memories?: string[];
  onScreen?: string[];
  spokenReply?: boolean;
  workHint?: string;
  delivery?: import("../voice/delivery").Delivery;
  homeReference?: string;
};
export type Thread = { id: string; title: string; updatedAt: number };
const scene = z.object({
  mode: z.enum(["append", "update", "replace", "reset"]),
  targetTurn: z.number().int().positive().optional(),
  startsGroup: z.literal(true).optional(),
  width: z.enum(sceneWidths).optional(),
});
export type Scene = z.infer<typeof scene>;
const maxCards = 6;

// Use tool identifiers only. Never echo a spoken command, arguments or results.
const toolActivity = new Map([
  ["get_weather", "Checking weather"], ["web_search", "Searching the web"],
  ["image_search", "Finding images"], ["calculate", "Calculating"],
  ["composio_search", "Checking connected apps"], ["composio_schema", "Checking access"],
  ["composio_execute", "Reading connected apps"],
]);
const fields = z.record(z.string(), z.unknown());
const spaceId = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const answer = z.object({
  id: z.string(), threadId: spaceId,
  index: z.number().int().nonnegative(), question: z.string(), program: z.string(),
  state: fields.optional(), scene: scene.optional(),
});
export type Answer = z.infer<typeof answer>;
const maxLayouts = 64;
const layout = z.object({
  id: spaceId, count: z.number().int().positive(),
  indexes: z.array(z.number().int().nonnegative()).min(1).max(maxCards),
});
const saved = z.object({
  // v1 cached the active answer separately. Preserve it and its local edits.
  current: answer.nullable().optional(),
  board: z.array(answer).max(maxCards).optional(),
  edits: z.record(z.string(), fields),
  parents: z.record(z.string(), z.array(z.number().int().nonnegative()).max(maxCards)).default({}),
  sources: z.record(z.string(), z.number().int().nonnegative()).default({}),
  plans: z.record(z.string(), scene).default({}),
  layouts: z.array(layout).max(maxLayouts).default([]),
});
type View = {
  reference: { id: string; name: string } | null;
  threadId: string | null;
  current: Answer | null;
  answers: Answer[];
  board: Answer[];
  threads: Thread[];
  recent: Thread[];
  loading: boolean;
  listing: boolean;
  busy: boolean;
  pending: string | null;
  activity: string | null;
  previewTarget: Answer | null;
  previewAfter: Answer | null;
  canUndo: boolean;
  error: string | null;
};
type Actions = {
  linkSpace(selection: View["reference"]): void;
  submit(text: string, options: TurnContext, focusedCard?: Answer, selectedText?: string): Promise<Answer | undefined>;
  restore(): Promise<void>;
  stop(): void;
  newThread(): void;
  openThread(id: string, signal?: AbortSignal): Promise<boolean>;
  deleteThread(id: string): Promise<boolean>;
  refreshRecent(): Promise<void>;
  refreshThreads(): Promise<void>;
  show(item: Answer): void;
  arrange(ids: string[]): boolean;
  undoArrangement(): boolean;
  dismissCard(id: string): void;
  saveState(item: Answer, state: Fields): void;
  undo(): void;
  dismissError(): void;
};

// Keep provider refusals intact. Browser/network exceptions and SDK diagnostics
// can contain internal request URLs. Never surface those as response content.
class Notice extends Error {}
function message(error: unknown, fallback: string) {
  return error instanceof Notice ? error.message : fallback;
}

export const fetchCloud: typeof fetch = async (input, init) => {
  const response = await fetch(input, { ...init, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(18000) });
  // The installed SDK handles a single re-mint on a stale frontend token.
  if (!response.ok && (response.status !== 401 || input === "/api/frontend-token")) {
    throw new Notice(await getResponseErrorMessage(response));
  }
  return response;
};

function asThread({ id, title, createdAt }: CloudThread): Thread {
  return { id, title, updatedAt: typeof createdAt === "number" ? createdAt : Date.parse(createdAt) };
}

const badView = "This answer couldn’t be displayed. Try asking again.";

function isScene(node: unknown): node is ElementNode {
  return isElementNode(node) && node.typeName === "Scene";
}

const itemCount = (items: unknown) => Array.isArray(items) ? items.length : 0;
const textLength = (value: unknown) => typeof value === "string" ? value.trim().length : 0;

function hasPhoto(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const { imageUrl, pageUrl, alt } = value as Fields;
  return textLength(alt) > 0 && textLength(alt) <= 180 && publicLink(imageUrl) && publicLink(pageUrl);
}

function wideTableRow(row: unknown) {
  // Account for the 8ch minimum cells and their gutters in card-content.css.
  return Array.isArray(row) && row.reduce((sum, cell) => sum + Math.max(8, textLength(cell)) + 2, 0) > 56;
}

// A horizontal layout earns extra room from its *contents*. For example two
// bars use the normal reading measure, even if the model chose a wide chart.
function needsWidth(kind: string, props: Fields) {
  switch (kind) {
    case "YouTube": return !!youtubeVideo(props.video);
    case "Video": return !!youtubeVideo(props.url);
    case "WebPage": {
      if (youtubeVideo(props.url)) return true;
      const target = webTarget(props.url);
      return target?.kind === "map" || target?.kind === "form" || (target?.kind === "link" && !!target.frame);
    }
    case "Grid": return itemCount(props.children) >= 3 && (typeof props.columns !== "number" || props.columns >= 3);
    case "Chart": {
      const { data, series } = props;
      if (!Array.isArray(data)) return false;
      if (data.length > 6 || itemCount(series) > 1) return true;
      // OpenUI can infer the series when none are named.
      return !itemCount(series) && data.some(row => row && Object.keys(row).length > 2);
    }
    case "Table": return wideTableRow(props.columns) || (Array.isArray(props.rows) && props.rows.some(wideTableRow));
    case "PhotoStory": return itemCount(props.images) >= 3;
    case "Compare": return [props.left, props.right].every(hasPhoto) ||
      (Array.isArray(props.rows) && props.rows.some(row => Math.max(textLength(row?.left), textLength(row?.right)) > 32));
    case "Code": case "CodeBlock": return typeof props.code === "string" && /[^\n]{60}/.test(props.code);
    default: return false;
  }
}

// Keep deliberate sizing instructions distinct from a model's default Scene.
// Form answers are data, even when a selected option happens to say "wide".
function askedForWidth(question: string) {
  if (/^\s*update this card using the submitted form\b|\b(?:do not|don['’]?t|not|without)\b/i.test(question)) return false;
  return /\b(?:full[ -]?(?:screen|width)|(?:wide|wider|bigger|larger) (?:card|panel|widget))\b/i.test(question) ||
    /\b(?:this|that|it|one|card|panel|widget) (?:wide|wider|bigger|larger)\b/i.test(question);
}

// Measure only reachable layout children. A hidden action, an orphaned
// statement or the name of a component in a code sample cannot resize a card.
export function contentShape(root: ElementNode, requested?: Scene["width"], question = ""): Shape | null {
  let visible = false, textSize = 0, checks = 0;
  let panels = 0, gallery = false, broad = false, detailed = false;
  function visit(node: unknown, depth: number) {
    if (node == null || depth > 12) return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child, depth + 1);
    } else if (isElementNode(node)) {
      const { typeName: kind, props } = node;
      if (kind === "Scene" || kind === "Spacer" || kind === "Divider") return;
      broad ||= needsWidth(kind, props);
      if (kind === "Mosaic") panels = Math.max(panels, itemCount(props.cards));
      else if (kind === "Checkbox") checks++;
      else if (kind === "Readout") detailed ||= textLength(props.value) > 22 || textLength(props.caption) > 100;
      else if (!["Title", "Text", "Markdown", "Caption", "Col", "Box", "Card", "Timer", "TimerProposal",
        "Trend", "Link", "Badge", "Icon"].includes(kind)) detailed = true;
      if (kind === "Carousel" && itemCount(props.children) >= 3) gallery = true;
      if (kind === "Mosaic") visit(props.cards, depth);
      else if (kind === "List") visit(props.items, depth);
      else if (kind === "Sequence") visit(props.steps, depth);
      else if (kind === "Spotlight") visit(props.summary, depth);
      else if (["Col", "Row", "Grid", "Box", "Card", "Carousel", "Pressable", "Form"].includes(kind))
        visit(props.children, depth);
      else if ("text" in props) visit(props.text, depth);
      else visible = true;
    } else if (typeof node !== "string" || node.trim()) {
      // Bindings and expressions resolve inside the renderer.
      if (typeof node === "string") textSize += node.trim().length;
      visible = true;
    }
  }
  visit(root, 0);
  if (!visible) return null;
  const reading = detailed || textSize > 130 || checks > 4;
  const ceiling = panels >= 3 || (panels === 2 && (broad || reading)) ? "full" :
    panels === 2 || gallery || broad ? "wide" : reading ? "medium" : "small";
  const width = requested && (sceneWidths.indexOf(requested) <= sceneWidths.indexOf(ceiling) || askedForWidth(question))
    ? requested : ceiling;
  // The gallery has the same maximum as a wide card, but needs extra room
  // for both arrow lanes before an overview can place another card beside it.
  return gallery && width === "wide" ? "gallery" : width;
}

/** Only a top-level component in the parsed Col can direct placement. Examples
 * in code, captions, nested cards, comments and orphan statements are inert. */
export function sceneFromRoot(root: ElementNode | null): Scene {
  const fallback: Scene = { mode: "append" };
  if (root?.typeName !== "Col" || !Array.isArray(root.props.children)) return fallback;
  const markers = root.props.children.filter(isScene);
  if (markers.length !== 1 || markers[0].hasDynamicProps) return fallback;
  const { mode: requested, targetTurn, width } = markers[0].props;
  // A branch is an ordinary append with a visual boundary. It cannot
  // replace a card or reset the thread, even on a malformed response.
  const mode = requested === "branch" ? "append" : requested;
  if (mode !== "append" && mode !== "replace" && mode !== "update" && mode !== "reset") return fallback;
  const scene: Scene = { mode };
  if (requested === "branch" && targetTurn == null) scene.startsGroup = true;
  if ((mode === "replace" || mode === "update") && targetTurn != null) {
    if (typeof targetTurn !== "number" || !Number.isSafeInteger(targetTurn) || targetTurn < 1) return fallback;
    scene.targetTurn = targetTurn;
  }
  if (isSceneWidth(width)) scene.width = width;
  return scene;
}

export function parseScene(program: string, parser: Parser): Scene {
  if (!program.includes("Scene")) return { mode: "append" };
  try {
    return sceneFromRoot(parser.parse(program).root);
  } catch {
    return { mode: "append" };
  }
}

// A revision occupies its target's slot. The most recent answer may therefore
// be anywhere in grid order, while turn numbers always follow cloud history.
function latest(board: Answer[]) {
  return board.reduce<Answer | null>((last, card) =>
    !last || card.index > last.index ? card : last, null);
}

const editsCard = (mode?: CardIntent) => mode === "update" || mode === "replace";

// Keep explicit user intent ahead of a missing or conflicting model marker.
// A model can still choose the layout and resolve an ambiguous follow-up.
function resolveScene(board: Answer[], marker: Scene, intent?: CardIntent, source?: number): Scene {
  const mode = intent ?? marker.mode;
  const size = marker.width ? { width: marker.width } : {};
  if (!editsCard(mode)) {
    if (mode === "append" && marker.startsGroup && board.length) return { mode, ...size, startsGroup: true };
    return { mode, ...size };
  }
  const index = intent && source !== undefined ? source :
    marker.targetTurn !== undefined ? marker.targetTurn - 1 : source ?? latest(board)?.index;
  const target = board.find(item => item.index === index);
  if (!target) return { mode: "append", ...size };
  const width = marker.width ?? (mode === "update" ? target.scene?.width : undefined);
  return { mode, targetTurn: target.index + 1, ...(width && { width }),
    ...(target.scene?.startsGroup && { startsGroup: true }) };
}

// A deliberate focus anchors a related answer. Implicit focus on the newest
// turn still appends at the end. Use one placement rule during and after streaming.
function placement(board: Answer[], scene: Scene, source?: number) {
  const anchor = board.find(card => card.index === source) ?? null;
  const target = !editsCard(scene.mode) ? null : scene.targetTurn === undefined
    ? anchor ?? latest(board) : board.find(card => card.index + 1 === scene.targetTurn) ?? null;
  return { previewTarget: target, previewAfter: scene.mode === "append" && !scene.startsGroup ? anchor : null };
}

function place(board: Answer[], item: Answer, parser: Parser, source?: number) {
  const scene = item.scene ?? parseScene(item.program, parser);
  if (scene.mode === "reset") return [item];
  const { previewTarget: target, previewAfter: after } = placement(board, scene, source);
  if (target) return board.map(card => card === target ? item : card);
  const next = [...board];
  if (next.length === maxCards) {
    const oldest = Math.min(...next.filter(card => card !== after).map(card => card.index));
    next.splice(next.findIndex(card => card.index === oldest), 1);
  }
  next.splice(after ? next.indexOf(after) + 1 : next.length, 0, item);
  return next;
}

/** Text replies can still use the library's Markdown component. Never turn an
 * invalid or interrupted OpenUI program into a page of code. */
function parseAnswer(raw: string, parser: Parser, legacy = false) {
  try {
    let program = parseMessage(raw).content.trim();
    if (!program || program.length > 256 * 1024) return null;
    if (legacy) program = restoredProgram(program);
    const parsed = parser.parse(program);
    const { root, rootExpression, meta } = parsed;
    if (!meta.statementCount && !/(?:^|\n)\s*(?:\$?[\w.-]+\s*=|\w+\s*\(|```openui|\]\]>openui)/im.test(program)) {
      program = `root = Col([Markdown(${JSON.stringify(program)})])`;
      const wrapped = parser.parse(program);
      return wrapped.root && !wrapped.meta.errors.length && !wrapped.meta.incomplete ? { program, parsed: wrapped } : null;
    }
    if ((!root && !rootExpression) || meta.incomplete || meta.errors.length || meta.unresolved.length) return null;
    if (root && !contentShape(root)) return null;
    return { program, parsed };
  } catch {
    return null;
  }
}

export function asProgram(raw: string, parser: Parser): string | null {
  return parseAnswer(raw, parser)?.program ?? null;
}

// Only migrate old programs at the point of replay. Skip quoted strings
// so that examples, user-visible labels and literal values stay untouched.
function restoredProgram(program: string) {
  if (!program.includes("ControlPanel") || !program.includes("model") || !/^\s*root\s*=/m.test(program))
    return program;
  return program.replace(/"(?:[^"\\]|\\.)*"|\bControlPanel\s*\(\s*"model"\s*\)/g,
    match => match.startsWith('"') ? match : 'ControlPanel("settings")');
}

function makeAnswer(threadId: string, index: number, question: string, program: string): Answer {
  // LangGraph chunk ids can differ from Cloud item ids. Human-turn ordinals
  // stay stable across a reload and match the server's focusedIndex lookup.
  return { id: threadId + ":" + index, threadId, index, question, program };
}

export function readHistory(threadId: string, messages: Message[], parser: Parser) {
  let index = -1;
  let question = "";
  const answers: Answer[] = [];
  for (const entry of messages) {
    if (entry.role === "user") {
      ++index;
      question = typeof entry.content === "string" ? entry.content : entry.content
        .map(part => part.type === "text" ? part.text : "").join("");
    } else if (question && entry.role === "assistant" && !entry.toolCalls?.length && entry.content) {
      const result = parseAnswer(entry.content, parser, true);
      if (!result) continue;
      if (answers.at(-1)?.index === index) answers.pop();
      const item = makeAnswer(threadId, index, question, result.program);
      item.scene = sceneFromRoot(result.parsed.root);
      answers.push(item);
    }
  }
  // On a second device there may be no saved host decisions. Replay the
  // actual words and Scene once in order, after discarding tool rounds.
  let board: Answer[] = [];
  for (const item of answers) {
    const intent = cardIntent(item.question);
    const slot = editsCard(intent) ? cardSlot(item.question, board.length) : undefined;
    // The old pointer selection does not travel with the question. Honor a
    // recorded target rather than guessing that “this” meant the newest turn.
    const source = slot === undefined ? undefined : board[slot]?.index ?? -1;
    item.scene = resolveScene(board, item.scene ?? { mode: "append" }, intent, source);
    board = place(board, item, parser);
  }
  return { answers, count: index + 1 };
}

type Options = {
  owner: string;
  thread: ThreadStorage;
  parser: Parser;
  storage?: Pick<Storage, "getItem" | "setItem">;
  send?: typeof fetch;
};

const idle = { busy: false, loading: false, pending: null, activity: null, previewTarget: null, previewAfter: null };

// Home uses the local answer heading. A cloud title may contain a transcript.
function forHome(threads: Thread[]) {
  return threads.slice(0, 100).map(({ id, updatedAt }) => ({ id, updatedAt, title: "" }));
}

export function createWorkspace({ owner, thread, parser, storage, send }: Options) {
  const key = "screenless:workspace:v1:" + owner;
  let edits: Record<string, Fields> = {};
  // Cloud history is append-only. Remember which cards were actually visible
  // before each local turn, including after a dismissal or a rewind.
  let parents: Record<string, number[]> = {};
  // Only a turn number is needed to replay a focused layout. The selected
  // passage belongs to the outgoing request and is never part of storage.
  let sources: Record<string, number> = {};
  // Persist the host's final decision independently of the raw cloud program.
  // Reopening a turn after a move or dismissal must not reinterpret an ordinal.
  let plans: Record<string, Scene> = {};
  // Keep just the ordering of a manually changed board, never a second copy
  // of its contents. Newer cloud work supersedes an older layout.
  let layouts: z.infer<typeof layout>[] = [];
  // An in-session move is reversible without rewinding a model turn. Keep
  // identities only so that changes to a form survive a visual undo.
  let moves: string[][] = [];
  let turnCount = 0;
  let request: AbortController | null = null;
  let listVersion = 0;
  let readingRecent = false;
  const deleting = new Set<string>();

  return createStore<View & Actions>((set, get) => {
    function recentWith(id: string) {
      const active = { id, updatedAt: Date.now(), title: "" };
      return [active, ...get().recent.filter(t => t.id !== id).slice(0, 99)];
    }

    function save() {
      try {
        (storage ?? window.localStorage).setItem(key, JSON.stringify({ board: get().board, parents, sources, plans, layouts, edits }));
      } catch {
        set({ error: "This browser couldn’t save your layout. Check site storage." });
      }
    }

    function withEdits(item: Answer) {
      const effective = plans[item.id] ? { ...item, scene: plans[item.id] } : item;
      return edits[item.id] ? { ...effective, state: edits[item.id] } : effective;
    }

    /** Rebuild a cloud-only layout from its markers, stopping at the requested
     * turn. A locally recorded branch can never include a later card. */
    function before(active: Answer, answers: Answer[]) {
      const byIndex = new Map(answers.map(card => [card.index, card]));
      const visible = (item: Answer) => parents[item.id]?.flatMap(i => {
        const card = byIndex.get(i);
        return card && i < item.index ? [card] : [];
      });
      const source = visible(active);
      if (source) return source;
      let board: Answer[] = [];
      for (const item of answers) {
        if (item.index >= active.index) break;
        board = place(visible(item) ?? board, item, parser, sources[item.id]);
      }
      return board;
    }

    function select(board: Answer[], answers: Answer[], {
      remember, history = [], recent = get().recent,
    }: { remember?: boolean; history?: string[][]; recent?: Thread[] } = {}) {
      moves = history;
      const current = latest(board);
      if (current && remember) {
        const id = current.threadId;
        layouts = [{ id, count: turnCount, indexes: board.map(item => item.index) },
          ...layouts.filter(entry => entry.id !== id)].slice(0, maxLayouts);
      }
      // Publish placement, restored form state and the end of the reservation in
      // one snapshot. Subscribers must never see a new card beside its placeholder.
      set({ ...idle, current, board, answers, recent, threadId: current?.threadId ?? null, error: null,
        reference: current && current.threadId === get().threadId ? get().reference : null,
        canUndo: moves.length > 0 || current !== null && answers.some(a => a.index < current.index &&
          (!parents[current.id] || parents[current.id].includes(a.index))) });
      save();
    }

    function arrange(ids: string[], rewind = false) {
      const { board, answers, threadId, busy, loading } = get();
      if (!threadId || busy || loading || deleting.has(threadId) ||
          ids.length !== board.length || new Set(ids).size !== board.length) return false;
      const next = ids.flatMap(id => board.find(card => card.id === id) ?? []);
      if (next.length !== board.length || next.every((card, index) => card === board[index])) return false;
      const history = rewind ? moves.slice(1) : [board.map(card => card.id), ...moves].slice(0, 12);
      select(next, answers, { remember: true, history });
      return true;
    }

    function stop() {
      request?.abort();
      request = null;
      if (get().loading || get().busy) set(idle);
    }

    async function openThread(id: string, { selected, snapshot, signal }: {
      selected?: Answer; snapshot?: Answer[]; signal?: AbortSignal;
    } = {}) {
      if (deleting.has(id) || signal?.aborted) return false;
      stop();
      const next = request = new AbortController();
      const cancel = () => { if (request === next) stop(); };
      signal?.addEventListener("abort", cancel, { once: true });
      set({ loading: true, error: null, reference: null });
      try {
        const messages = await thread.getMessages(id);
        if (next.signal.aborted) return false;
        const history = readHistory(id, messages, parser);
        const answers = history.answers.map(withEdits);
        const active = selected ? answers.find(item => item.id === selected.id) : answers.at(-1);
        if (!active) throw new Notice(history.count ? badView : "This conversation has no saved answer.");
        turnCount = history.count;
        // Reload restores the active snapshot. Reopening a space after a
        // dismissal or undo uses the same order if no new turn has arrived.
        const prior = layouts.find(entry => entry.id === id && entry.count === history.count);
        const indexes = selected ? snapshot?.map(card => card.index) : prior?.indexes;
        const visible = indexes?.flatMap(index => answers.find(a => a.index === index) ?? []);
        const board = visible?.length && visible.length === indexes?.length && new Set(visible).size === visible.length
          ? visible : place(before(active, answers), active, parser, sources[active.id]);
        select(board, answers, { remember: !!selected && !snapshot, recent: recentWith(id) });
        if (answers.length < history.count) set({ error: "Some answers couldn’t be displayed." });
        return true;
      } catch (error) {
        if (!next.signal.aborted) set({ error: message(error, "Couldn’t open this conversation. Check your connection.") });
        return false;
      } finally {
        signal?.removeEventListener("abort", cancel);
        if (!next.signal.aborted) stop();
      }
    }

    async function restore() {
      try {
        const raw = (storage ?? window.localStorage).getItem(key);
        if (!raw) return;
        const data = saved.parse(JSON.parse(raw));
        edits = data.edits;
        parents = data.parents;
        sources = data.sources;
        plans = data.plans;
        layouts = data.layouts;
        const board = (data.board ?? (data.current ? [data.current] : [])).map(item =>
          withEdits({ ...item, program: restoredProgram(item.program) }));
        const current = latest(board);
        if (new Set(board.map(card => card.id)).size !== board.length ||
            board.some(item => item.threadId !== current?.threadId || item.id !== item.threadId + ":" + item.index ||
              asProgram(item.program, parser) !== item.program)) throw new Error("Invalid snapshot");
        if (current) {
          const answers = [...board].sort((a, b) => a.index - b.index);
          set({ board, answers, current, threadId: current.threadId, canUndo: board.length > 1 });
          turnCount = current.index + 1;
          await openThread(current.threadId, { selected: current, snapshot: data.board });
        }
      } catch {
        set({ error: "Couldn’t restore the last view on this device. Open a conversation from history." });
      }
    }

    async function submit(value: string, options: TurnContext, focusedCard?: Answer, selectedText?: string): Promise<Answer | undefined> {
      const question = value.trim();
      if (!question) return;
      function fail(error: string) {
        set({ error });
        return undefined;
      }
      if (question.length > 16000) return fail("Shorten your request to 16,000 characters.");
      const { current, board, threadId } = get();
      if (threadId && deleting.has(threadId)) return fail("This conversation is being deleted.");
      const intent = cardIntent(question);
      const slot = editsCard(intent) ? cardSlot(question, board.length) : undefined;
      const visible = intent === "reset" ? [] : board;
      const displayed = options.onScreen?.length
        ? visible.filter(item => options.onScreen?.includes(item.id)) : undefined;
      const focused = intent === "reset" ? undefined : slot !== undefined ? board[slot] :
        focusedCard ? board.find(a => a.id === focusedCard.id) : displayed ? latest(displayed) : current;
      // Cap the passage without splitting a surrogate pair. A stale selection
      // must not silently move to the latest answer.
      const passage = intent === "reset" ? undefined : selectedText?.trim().slice(0, 1200).replace(/[\uD800-\uDBFF]$/, "") || undefined;
      if ((slot !== undefined && !focused) || (focusedCard && !board.some(item => item.id === focusedCard.id)) ||
          (intent !== "reset" && displayed?.length === 0 && currentReference(question)) ||
          (passage && focused?.id !== focusedCard?.id) || (passage && !focusedCard)) {
        return fail("That card is no longer on screen.");
      }
      const source = focusedCard || editsCard(intent) ? focused?.index : undefined;
      const formState = sharedFields(focused?.state);
      if (formState && new TextEncoder().encode(JSON.stringify(formState)).byteLength > 8192) {
        return fail("This form is too large to send. Shorten it or start a new conversation.");
      }
      // Supersede an old request without flashing its idle state.
      request?.abort();
      const next = request = new AbortController();
      // The last turn provides context even without a user selection. Let
      // the model resolve a named subject on an older card if nothing was
      // pointed at. Never override an explicit selection, slot or correction
      // to the immediately preceding answer.
      const anchored = focusedCard || slot !== undefined || currentReference(question);
      const planned = (marker: Scene) => resolveScene(board, marker, intent, anchored ? source : undefined);
      const started = performance.now();
      const reservation = placement(board, planned({ mode: "append" }), source);
      // A linked space belongs to one human question. Neither generated
      // buttons nor submitted forms may pull in another conversation.
      const reference = get().reference;
      const referenceThread = options.fromVoice && intent !== "reset" ? reference?.id : undefined;
      set({ loading: false, busy: true, pending: question, activity: null, ...reservation, error: null,
        reference: options.fromVoice || !threadId || intent === "reset" ? null : reference });
      try {
        const user: UserMessage = { role: "user", content: question, id: crypto.randomUUID() };
        // The board includes folded cards. Resolve the visible subset by
        // stable identity, never by an ordinal captured before rearrangement.
        const onScreen = displayed?.map(item => item.index + 1);
        const llm = fetchLLM({
          url: "/api/chat", streamAdapter: langGraphAdapter(), messageFormat: langGraphMessageFormat,
          body: { toolPreferences: options.toolPreferences, personalContext: options.personalContext,
            referenceThread, homeReference: options.homeReference, delivery: options.delivery, workHint: options.workHint,
            memories: options.memories, savedMatches: options.savedMatches, spokenReply: options.spokenReply || undefined,
            onScreen, focusedIndex: focused?.index, formState, selectedText: passage,
            visibleTurns: visible.map(item => item.index + 1), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
          headers: { "X-Screenless-Owner": owner },
          fetch: send,
        });
        // On the first turn the route creates an owner-scoped conversation
        // itself, so the browser goes directly from speech to the chat POST.
        const signal = AbortSignal.any([next.signal, AbortSignal.timeout(95000)]);
        const response = await llm.send({ threadId: threadId ?? "__screenless_new__", messages: [user], signal });
        if (next.signal.aborted) return;
        if (!response.ok) throw new Notice(await getResponseErrorMessage(response));
        if (!response.headers.get("content-type")?.startsWith("text/event-stream")) {
          throw new Notice("Couldn’t start the response. Refresh the page to check your session.");
        }
        const id = response.headers.get("x-screenless-thread") ?? threadId;
        if (!id || !/^[a-zA-Z0-9_-]{1,200}$/.test(id) || id === "__screenless_new__" || (threadId && threadId !== id)) {
          throw new Notice("Couldn’t verify the workspace for this answer.");
        }
        if (!threadId) {
          ++listVersion;
          const created = { id, title: question.slice(0, 60), updatedAt: Date.now() };
          set({ threadId: id, threads: [created, ...get().threads.filter(t => t.id !== id)], listing: false });
          turnCount = 0;
        }
        // The transport still streams for cancellation and real tool feedback.
        // A syntactically valid prefix can be superseded by a tool round, a
        // different Scene, or a refusal. Keep it entirely outside React.
        let raw = "";
        function activity(label: string) {
          if (get().activity !== label) set({ activity: label });
        }
        for await (const event of llm.streamProtocol.parse(response)) {
          if (next.signal.aborted) return;
          if (event.type === EventType.RUN_ERROR) throw new Notice(event.message);
          if (event.type === EventType.TEXT_MESSAGE_START || event.type === EventType.TOOL_CALL_START ||
              event.type === EventType.TOOL_CALL_RESULT) {
            raw = "";
            if (event.type === EventType.TOOL_CALL_START)
              activity(toolActivity.get(event.toolCallName) ?? "Working");
            if (event.type === EventType.TOOL_CALL_RESULT) activity("Reading results");
          }
          if (event.type !== EventType.TEXT_MESSAGE_CONTENT) continue;
          if (!raw.length && event.delta) activity(reservation.previewTarget ? "Updating" : "Preparing answer");
          raw += event.delta;
          if (raw.length > 256 * 1024) throw new Notice("The reply is too large. Ask for a shorter version.");
        }
        if (next.signal.aborted) return;
        // Prefer the server's count. A turn stopped in this tab may already
        // have finished saving, and a selected card may precede newer work.
        const ordinal = response.headers.get("x-screenless-turn");
        const index = ordinal && /^\d{1,9}$/.test(ordinal) ? Number(ordinal) : turnCount;
        if (get().answers.some(item => item.index >= index)) {
          throw new Notice("This conversation changed. Reopen it from history to get the latest version.");
        }
        turnCount = index + 1;
        const result = parseAnswer(raw, parser);
        if (!result) throw new Notice(badView);
        const item = makeAnswer(id, index, question, result.program);
        const scene = planned(sceneFromRoot(result.parsed.root));
        item.scene = scene;
        if (scene.mode === "update") {
          const { previewTarget } = placement(board, scene, source);
          const kept = previewTarget?.state &&
            compatibleEdits(previewTarget.state, parser.parse(previewTarget.program), result.parsed);
          if (kept) {
            item.state = kept;
            edits[item.id] = kept;
          }
        }
        plans[item.id] = scene;
        const recent = recentWith(id);
        const answers = [...get().answers, item];
        parents[item.id] = board.map(a => a.index);
        if (source !== undefined) sources[item.id] = source;
        layouts = layouts.filter(entry => entry.id !== id);
        if (get().board !== board) {
          // Keep edits made while a reply was running. The owner can still
          // choose the incoming answer from the conversation.
          set({ ...idle, answers, recent, error: "Your edits are still here. The new answer is in history." });
          save();
        } else {
          select(place(board, item, parser, source), answers, { recent });
          performance.clearMeasures?.("screenless:first-card");
          performance.measure?.("screenless:first-card", { start: started });
          // Only the request which actually delivered a new card may
          // narrate it. Comparing the last prompt fails on repeated speech.
          return item;
        }
      } catch (error) {
        if (!next.signal.aborted) set({ ...idle, error: message(error, "Couldn’t finish this request. Check your connection and try again.") });
      } finally {
        if (!next.signal.aborted) stop();
      }
    }

    // One background page, independent of the history panel's loading and
    // error states. A late response cannot undo a deletion or a newer visit.
    async function refreshRecent() {
      if (readingRecent || get().listing) return;
      const version = listVersion;
      const { recent } = get();
      readingRecent = true;
      try {
        const page = await thread.listThreads();
        if (version === listVersion && recent === get().recent) set({ recent: forHome(page.threads.map(asThread)) });
      } catch { /* Opening history provides a full refresh and reports failures. */ }
      finally { readingRecent = false; }
    }

    async function refreshThreads() {
      const version = ++listVersion;
      set({ listing: true, error: null });
      try {
        const threads: Thread[] = [];
        let cursor: string | undefined;
        do {
          const page = await thread.listThreads(cursor);
          if (version !== listVersion) return;
          threads.push(...page.threads.map(asThread));
          cursor = page.nextCursor;
        } while (cursor && threads.length < 500);
        set({ threads, recent: forHome(threads) });
      } catch (error) {
        if (version === listVersion) set({ error: message(error, "Couldn’t load your history. Check your connection.") });
      } finally {
        if (version === listVersion) set({ listing: false });
      }
    }

    async function deleteThread(id: string) {
      if (deleting.has(id)) return false;
      if (get().reference?.id === id) set({ reference: null });
      deleting.add(id);
      if (get().threadId === id || get().loading) stop();
      try {
        await thread.deleteThread(id);
        ++listVersion;
        set({ threads: get().threads.filter(t => t.id !== id), recent: get().recent.filter(t => t.id !== id),
          listing: false, error: null });
        for (const key of Object.keys(edits)) if (key.startsWith(id + ":")) delete edits[key];
        for (const key of Object.keys(parents)) if (key.startsWith(id + ":")) delete parents[key];
        for (const key of Object.keys(sources)) if (key.startsWith(id + ":")) delete sources[key];
        for (const key of Object.keys(plans)) if (key.startsWith(id + ":")) delete plans[key];
        layouts = layouts.filter(entry => entry.id !== id);
        if (get().threadId === id) get().newThread();
        else save();
        return true;
      } catch (error) {
        set({ error: message(error, "Couldn’t delete the conversation. Your local copy is unchanged.") });
        return false;
      } finally {
        deleting.delete(id);
      }
    }

    function show(item: Answer) {
      if (deleting.has(item.threadId)) return;
      stop();
      const { answers } = get();
      const active = answers.find(a => a.id === item.id);
      if (active) {
        select(place(before(active, answers), active, parser, sources[active.id]), answers, { remember: true });
      } else {
        void openThread(item.threadId, { selected: item });
      }
    }

    return {
      current: null, threadId: null, answers: [], board: [], threads: [], recent: [], canUndo: false,
      reference: null,
      linkSpace(selection) {
        const { threadId, busy, loading, threads } = get();
        if (selection && (busy || loading || selection.id === threadId || deleting.has(selection.id) ||
            !threads.some(thread => thread.id === selection.id))) return;
        set({ reference: selection });
      },
      ...idle, error: null, listing: false,
      restore, submit, stop, openThread: (id, signal) => openThread(id, { signal }), refreshRecent, refreshThreads, deleteThread, show,
      arrange: ids => arrange(ids),
      undoArrangement: () => !!moves.length && arrange(moves[0], true),
      dismissError: () => set({ error: null }),
      newThread() {
        stop();
        turnCount = 0;
        select([], []);
      },
      undo() {
        if (moves.length) {
          stop();
          get().undoArrangement();
          return;
        }
        const { answers, current } = get();
        if (!current) return;
        const previous = before(current, answers);
        if (!previous.length) return;
        stop();
        select(previous, answers, { remember: true });
      },
      dismissCard(id) {
        const { board, answers } = get();
        const visible = board.filter(item => item.id !== id);
        if (visible.length === board.length) return;
        if (!visible.length) return get().newThread();
        stop();
        select(visible, answers, { remember: true });
      },
      saveState(item, state) {
        const { current, answers, board } = get();
        const displayed = board.find(card => card.id === item.id);
        if (!displayed || displayed.state === state || JSON.stringify(displayed.state ?? {}) === JSON.stringify(state)) return;
        edits[item.id] = state;
        const edited = withEdits(displayed);
        const update = (entry: Answer) => entry.id === item.id ? edited : entry;
        set({ current: current && update(current), answers: answers.map(update), board: board.map(update) });
        save();
      },
    };
  });
}
