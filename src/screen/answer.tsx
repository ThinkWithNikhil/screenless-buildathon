import { Component, memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Renderer, type ActionEvent } from "@openuidev/react-lang";
import { Check, Play, X, Maximize2, Minimize2 } from "lucide-react";
import { VideoActive, VideoPlayer } from "@/lib/video";
import { publicLink } from "@/lib/tools/visual-search";
import { visualEvent } from "@/lib/visual-events";
import { library, WebActive } from "@/lib/library";
import { formatTimer } from "@/timers";
import type { Answer } from "@/workspace/use-workspace";
import { AnswerContext, useHost } from "./context";
import { cardPreview, cardShape } from "./space-index";
import type { Shape, Slot, Tile } from "./board-layout";
import { wantsPair } from "./navigation";
import { useBoardLayout } from "./use-board-layout";
import { CardShelf } from "./card-shelf";
import { Stardust } from "./stardust";
import { reservation } from "./particle-layout";
import { SpatialBoard } from "./spatial-board";

export function Countdown({ name, seconds }: { name: string; seconds: number }) {
  const { timers, open } = useHost();
  const [started, setStarted] = useState(false);
  if (!name || !Number.isInteger(seconds) || seconds < 1 || seconds > 359999) return null;
  return <button className="sl-action" onClick={() => {
    if (started) return open("timers");
    if (timers.start(name, seconds)) {
      setStarted(true);
      open("timers");
    }
  }}>
    {started ? <Check size={16}/> : <Play size={16}/>}
    {started ? "View timers" : "Start " + name + " · " + formatTimer(seconds)}
  </button>;
}

// A renderer failure belongs to one surface. A new revision resets it.
class CardBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  componentDidCatch() { visualEvent("render-error"); }
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <p role="alert">This card couldn’t open. Try asking again.</p>;
    return this.props.children;
  }
}

// Focus, audio levels and tool progress change the host frequently. Keep the
// expensive OpenUI tree stable while its event handlers use the latest host.
const Program = memo(Renderer);
function reportErrors(errors: {severity?: string}[]) {
  if (errors.some(error => error.severity !== "warning")) visualEvent("schema-error");
}
class SavedProgram extends Component<{
  item: Answer;
  onAction(event: ActionEvent): void;
  onUpdate(state: Record<string, unknown>): void;
}> {
  private action = (event: ActionEvent) => this.props.onAction(event);
  private update = (state: Record<string, unknown>) => this.props.onUpdate(state);
  render() {
    const { item } = this.props;
    return <Program library={library} response={item.program} isStreaming={false}
      initialState={item.state} publishObservability={false}
      onError={reportErrors} onAction={this.action} onStateUpdate={this.update}/>;
  }
}

const interactive = "button, input, select, textarea, a, summary, [contenteditable], [role=button], [role=slider], [role=tab]";

function Result({ item, pending, index, center, slot, shape, foreground }: {
  slot?: Slot; shape: Shape; pending: boolean; foreground: boolean;
  item?: Answer; index: number; center: number;
}) {
  const { workspace: w, voice, send, focus, focused, zoom, covered, openLink } = useHost();
  const [issue, setIssue] = useState("");
  const expanded = center >= 0 && index === center;
  const aside = center >= 0 && !expanded;
  const offset = index - center;
  const hidden = aside || (!expanded && !slot);
  const reader = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (hidden || !reader.current) return;
    const el = reader.current;
    if (el.querySelector("[data-photo-rejected]")) visualEvent("rejected");
    function update() {
      const extra = el.scrollHeight - el.clientHeight;
      if (extra > 2 && el.tabIndex !== 0) el.tabIndex = 0;
      else if (extra <= 2) el.removeAttribute("tabindex");
      el.toggleAttribute("data-more", extra - el.scrollTop > 2);
    }
    update();
    const resize = new ResizeObserver(update);
    resize.observe(el);
    resize.observe(el.firstElementChild!);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [hidden, item?.program]);
  const { heading, film } = item ? cardPreview(item) : {};
  const revising = pending && !!item;
  const forming = pending && !item;
  function toggle() {
    if (item && !pending) zoom(expanded ? null : item.id);
  }
  function action(event: ActionEvent) {
    if (!item || pending) return;
    if (event.type === "continue_conversation") {
      const extra = event.params.context ? "\n" + JSON.stringify(event.params.context) : "";
      send(event.humanFriendlyMessage + extra, item);
    } else if (event.type === "open_url") {
      const url = event.params.url;
      if (typeof url === "string" && publicLink(url)) {
        if (!openLink(url)) window.open(url, "_blank", "noopener,noreferrer");
      } else setIssue("This link isn’t a valid web address.");
    } else setIssue("That action isn’t available here.");
  }

  return <article className="sl-result" aria-label={forming ? "Preparing answer" : heading || "Result card"} data-card={item?.id ?? "preview"}
    hidden={hidden} style={expanded ? { gridColumn: "1 / -1", gridRow: "1" } : slot}
    data-plane={foreground ? "front" : "reference"} data-width={shape} data-active={!hidden && !!item && focused === item.id}
    data-side={aside ? offset < 0 ? "left" : "right" : undefined}
    data-away={hidden || undefined} inert={hidden}
    data-film={!!film} data-revising={revising} data-expanded={expanded} aria-busy={pending} data-forming={forming} tabIndex={item && !hidden && !pending ? 0 : -1}
    onFocus={event => {
      if (item && !aside && !pending && event.target.matches(":focus-visible") &&
          !event.target.closest(".sl-card-actions") && !event.currentTarget.hasAttribute("data-returning")) focus(item.id);
    }}
    onKeyDown={event => {
      if (!item || aside || pending || event.defaultPrevented || event.nativeEvent.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.target !== event.currentTarget) return;
      if (event.key === "Enter" && !event.repeat) toggle();
    }}
    onDoubleClick={event => {
      // Double-clicking a word still selects it. Only blank paper toggles focus.
      if (!aside && !(event.target as Element).closest(interactive) && window.getSelection()?.isCollapsed) toggle();
    }}
    onClick={event => {
      // Selecting the card in capture can re-render controlled radios before
      // React observes the browser's checked value in the bubble phase.
      if (item && focused !== item.id && !aside && !pending &&
          !(event.target as Element).closest(".sl-card-actions")) focus(item.id);
    }}>
    <div className="sl-output sl-paper" inert={pending || aside} ref={reader}>
      <div className="sl-content">
        {item && <CardBoundary key={item.id}>
          <AnswerContext.Provider value={item}>
            <VideoActive.Provider value={!hidden && !pending && !covered}>
              <WebActive.Provider value={!hidden}>
                {film ? <VideoPlayer url={film.url} title={film.title ?? heading}/> :
                  <SavedProgram item={item} onAction={action}
                    onUpdate={state => { if (!pending) w.saveState(item, state); }}/>}
              </WebActive.Provider>
            </VideoActive.Provider>
          </AnswerContext.Provider>
        </CardBoundary>}
        {issue && <p role="alert">{issue}</p>}
      </div>
    </div>
    {item && !film && <div className="sl-card-actions" inert={pending || aside}>
      <button className="sl-card-toggle" aria-label={expanded ? "Return to board" : "Focus card"} onClick={toggle}
        title={expanded ? "Return to board (Esc)" : "Focus card (Enter)"}>
        {expanded ? <Minimize2 size={14}/> : <Maximize2 size={14}/>}
        <span>{expanded ? "Board" : "Focus"}</span>
      </button>
      <button className="sl-icon" aria-label="Dismiss card" onClick={() => {
        voice.cancel();
        w.dismissCard(item.id);
        focus(null);
      }}><X size={16}/></button>
    </div>}
    <Stardust ready={!pending} revising={revising}/>
  </article>;
}

// The turn ID comes from the server at the *end* of a stream. Transfer
// the temporary identity to the saved card so that its canvas, scroll
// position and in-flight transitions survive even a one-packet answer.
function useSlotKeys(board: Answer[], current: string | undefined, incoming: string | undefined) {
  const [slots, setSlots] = useState({
    before: current, incoming, serial: 0, keys: new Map<string, string>(),
  });
  if (slots.incoming !== incoming) {
    const keys = new Map(board.map(({ id }) => [id, slots.keys.get(id) ?? id]));
    if (slots.incoming && current && slots.before !== current && !keys.has(slots.incoming)) {
      keys.set(current, slots.incoming === "preview" ? "slot-" + slots.serial :
        slots.keys.get(slots.incoming) ?? slots.incoming);
    }
    setSlots({ keys, before: current, incoming, serial: slots.serial + 1 });
  }
  return useCallback((id: string) =>
    id === "preview" ? "slot-" + slots.serial : slots.keys.get(id) ?? id, [slots]);
}

// Only split the thread on a clear break. Lists, photos, timers and other
// general-purpose surfaces can accompany any task.
function startsTopic(question?: string | null) {
  return /^(?:new (?:topic|subject)|unrelated|switch(?:ing)? (?:topics|gears)|something (?:else|different))\b/i.test(question?.trim() ?? "");
}

function task(item: Answer) {
  switch (cardPreview(item).kind) {
    case "recipe": return "cooking";
    case "flight": case "train": case "bus": return "travel";
    case "controls": return "settings";
  }
}

export function Board() {
  const { workspace: w, voice, navigating, zoomed, zoom, focus, focused, overview, onBoardFit } = useHost();
  const { board, current, previewTarget, previewAfter } = w;
  const waiting = w.busy || (voice.status === "finishing" && !navigating);
  // Edits keep the existing surface and its input state. A new request gets
  // exactly one temporary slot until the final, validated program takes over.
  const incoming = waiting ? previewTarget?.id ?? "preview" : undefined;
  const estimate = reservation(w.pending);
  const fresh = startsTopic(w.pending);
  const slotKey = useSlotKeys(board, current?.id, incoming);
  const after = w.busy ? previewAfter?.id : focused;
  const center = incoming === "preview" ? -1 : board.findIndex(item => item.id === zoomed);
  const cards = useMemo(() => {
    const items: (Tile & { item?: Answer })[] = board.map((item, index) => {
      const previous = index > 0 ? task(board[index - 1]) : undefined;
      const next = task(item);
      const breakBefore = !wantsPair(item.question) && (item.scene?.startsGroup || startsTopic(item.question) || !!(previous && next && previous !== next));
      return { id: item.id, slotId: slotKey(item.id), shape: cardShape(item), item, breakBefore };
    });
    if (incoming === "preview") {
      const anchor = board.findIndex(item => item.id === after);
      items.splice(anchor < 0 ? items.length : anchor + 1, 0,
        { id: incoming, slotId: slotKey(incoming), shape: estimate, breakBefore: fresh });
    }
    return items;
  }, [board, incoming, after, estimate, fresh, slotKey]);
  const selected = board[center]?.id ?? null;
  const placement = incoming === "preview" ? wantsPair(w.pending ?? "") || undefined : overview;
  const { root, size, spread, start, end, goTo, wing, anchor, maxStageWidth } =
    useBoardLayout(cards, incoming ?? current?.id, selected, focused, waiting, placement);
  const first = center < 0 ? start : center;
  const last = center < 0 ? end : center + 1;
  const allVisible = last - first === cards.length;
  useLayoutEffect(() => {
    if (!waiting) onBoardFit?.(allVisible);
  }, [allVisible, onBoardFit, waiting]);
  function choose(i: number) {
    if (waiting || !cards[i]) return false;
    if (center >= 0) zoom(cards[i].id);
    else {
      if (!goTo(i)) return false;
      focus(cards[i].id);
    }
    window.getSelection()?.removeAllRanges();
    return true;
  }

  const pointed = cards.findIndex(card => card.id === focused);
  const front = !waiting && pointed >= first && pointed < last ? pointed : anchor;
  const deck = wing ? {
    "--wing": wing + "px",
    "--before": first > 0 ? "calc(var(--wing) + var(--gap))" : "0px",
    "--after": last < cards.length ? "calc(var(--wing) + var(--gap))" : "0px",
  } as CSSProperties : undefined;

  return <div className="sl-fit" ref={root} data-depth={!!wing} style={deck}>
    <div className="sl-deck" style={{ maxWidth: maxStageWidth }}>
      <div className="sl-plane">
        {spread && <SpatialBoard size={size} spread={spread} count={cards.length} current={current?.id}
          center={selected} lead={cards[front]?.id} incoming={incoming} onStep={delta => choose(delta < 0 ? first - 1 : last)}>
          {cards.map(({ id, item, shape, slotId }, i) => <Result key={slotId} index={i} center={center} item={item}
            foreground={i === front} shape={shape} slot={spread.slots[i - start]} pending={id === incoming}/>)}
        </SpatialBoard>}
      </div>
      <CardShelf stacked={!!wing} cards={cards} start={first} end={last} onChoose={choose} disabled={waiting}/>
    </div>
  </div>;
}
