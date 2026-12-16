"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Headphones, Layers, LayoutGrid, PanelsTopLeft, SlidersHorizontal, Undo2, X } from "lucide-react";
import { useSaved } from "@/saved";
import { AppRequest, Pick, EventProposal } from "./personal";
import { useConnections } from "@/connections";
import { useHold } from "@/voice/use-hold";
import type { Answer } from "@/workspace/use-workspace";
import { ThemeProvider } from "@openuidev/intelligent-ui-library";
import { defaultDarkTheme } from "@openuidev/react-ui";
import { Controls, type Section, type PickData, type EventData } from "@/lib/library";
import { useSounds } from "@/sounds";
import { useFeedback } from "../sounds/feedback";
import { useTimers, formatTimer } from "@/timers";
import { useDictation } from "@/voice/use-dictation";
import type { Delivery } from "@/voice/delivery";
import { cleanLine, spokenLine } from "@/voice/readback";
import { parseScene, parseProgram, useWorkspace } from "@/workspace/use-workspace";
import { useHomeCache } from "./home-ideas";
import { usePreferences } from "./preferences";
import { dailyTopic } from "./home-memory";
import { useMinute } from "./home";
import { useMemory, memoryInterests, memoryCommand, relevantProfile } from "./memory";
import { spatialCommand, spatialSnapshot, type SpatialSnapshot } from "./spatial-command";
import { homeProgram, type PanelSection } from "./programs";
import { HostContext, type Host } from "./context";
import { sectionsUI } from "./panels";
import { Countdown } from "./answer";
import { localActions, refersToHome, spokenAction } from "./spoken-actions";
import { navigation, wantsPair } from "./navigation";
import { Panel, SystemView } from "./system";
import { captureLinks, previewCommand, type CapturedLinks } from "./preview-command";
import { Reader, openSpokenPreview, readerLink, type Reading } from "./reader";
import { cardPreview } from "./space-index";
import { BackgroundSettingsPanel } from "./home-background";
import { Sheet } from "./sheet";
import { VoiceRail } from "./voice-rail";
import { SpaceReference, useSpaceIndex } from "./spaces";
import { revisedSelection, selectedCard, useHomeLift, useSelection, type CardSelection } from "./interaction";

function typography(theme: typeof defaultDarkTheme) {
  const family = theme.fontBody;
  if (!family) return {};
  return Object.fromEntries(Object.entries(theme)
    .filter(([, v]) => typeof v === "string" && v.endsWith(family))
    .map(([key, v]) => [key, v.slice(0, -family.length) + "var(--font-sans)"]));
}
const darkTheme = {
  ...typography(defaultDarkTheme),
  background: "#131313", foreground: "#212121",
  textNeutralPrimary: "#fafafa", textNeutralSecondary: "#b9b9b9",
  textNeutralLink: "#fff", textAccentPrimary: "#111",
  interactiveAccentDefault: "#f5f5f5", interactiveAccentHover: "#dedede",
  interactiveAccentPressed: "#cacaca", interactiveAccentDisabled: "#888",
  borderAccent: "#ffffff33", borderAccentEmphasis: "#fff",
};
export const controls = {
  watch: (topic: string, cadence: "daily" | "weekends") => <div className="sl-inline-controls">
    <BackgroundSettingsPanel proposal={{ topic, cadence }}/>
  </div>,
  connect: (app: string) => <AppRequest app={app}/>,
  pick: (data: PickData) => <Pick {...data}/>,
  event: (data: EventData) => <EventProposal key={JSON.stringify(data)} {...data}/>,
  panel: (section: Section) => <div className="sl-inline-controls">
    <h2>{sectionsUI[section][0]}</h2><Panel section={section}/>
  </div>,
  timer: (name: string, seconds: number) => <Countdown name={name} seconds={seconds}/>,
};

export default function Screenless({ owner, configured, integrations, transcription }: { owner: string; configured: boolean; integrations: boolean; transcription?: boolean }) {
  const settings = usePreferences(owner);
  const { prefs } = settings;
  const saved = useSaved(owner);
  const workspace = useWorkspace(owner, prefs.tools);
  const [editingProfile, editProfile] = useState(false);
  const memory = useMemory(owner);
  const date = useMinute();
  const likes = prefs.personalContext?.likes ?? "";
  const topics = useMemo(() => memoryInterests(memory.items), [memory.items]);
  const localTopic = date ? dailyTopic([likes, ...topics].join(","), date) : undefined;
  // Home's two permissions are independent. Never fall back to an unshared
  // topic when a profile or memory is empty, invalid, or just cleared.
  const homeTopic = date ? dailyTopic([prefs.shareInterest ? likes : "",
    ...(memory.shareHome ? topics : [])].join(","), date) : undefined;
  const edition = useMemo(() => owner && prefs.homeFocus ? {} : undefined, [owner, prefs.homeFocus]);
  const reads = useMemo(() => owner && prefs.tools.web ? {} : undefined, [owner, prefs.tools.web]);
  const homeCache = useHomeCache(owner, prefs,
    configured && !!homeTopic && settings.ready && !workspace.busy && !!workspace.board.length, homeTopic);
  const [savedQuery, setSavedQuery] = useState("");
  const [hint, setHint] = useState<string>();
  const [requestedApp, requestApp] = useState<string>();
  const spaces = useSpaceIndex(owner, workspace);
  const timers = useTimers(owner);
  const sounds = useSounds(owner);
  const cue = useFeedback(prefs.feedback);
  const [pages, setPages] = useState<PanelSection[]>([]);
  const [calendarDay, setCalendarDay] = useState<Date>();
  const launcher = useRef<DOMRect | null>(null);
  const restoreClock = useRef(false);
  const [origin, setOrigin] = useState<DOMRect | null>(null);
  const [selection, select] = useState<CardSelection | null>(null);
  const connections = useConnections(settings.ready && integrations && prefs.tools.composio, owner);
  const stage = useRef<HTMLElement>(null);
  const lastRequest = useRef<string | null>(null);
  const announced = useRef(false);
  const section = pages.at(-1);
  const [reading, read] = useState<Reading>();
  const { board, busy, current, loading, stop, undo } = workspace;
  const pending = busy || loading;
  const passage = useSelection(stage);
  if (selection && selection.turn !== current?.id) {
    const mode = current && (current.scene ?? parseScene(current.program)).mode;
    select(mode === "replace" || mode === "update" ? revisedSelection(selection, board, current) : null);
  }
  const chosen = selection?.id;
  const zoomed = selection?.expanded && (!busy || workspace.previewTarget?.id === chosen) ? chosen ?? null : null;
  // Show all and Stack override automatic placement for this turn.
  // The toolbar also reflects groups that fit without an explicit command.
  const [layout, setLayout] = useState<{ turn: string; all: boolean }>();
  const [allVisible, setAllVisible] = useState(false);
  const overview = !current || board.length < 2 ? undefined : layout?.turn === current.id ? layout.all :
    current.scene?.mode === "append" && wantsPair(current.question) ? true : undefined;
  const canStack = !zoomed && (overview ?? allVisible);
  if (layout && layout.turn !== current?.id) {
    // A correction keeps the same workspace. Don't drop an explicit Stack
    // or Show all midway through editing an existing surface.
    const revision = current && (current.scene?.mode === "update" || current.scene?.mode === "replace") &&
      layout.turn.startsWith(current.threadId + ":") && current.index > Number(layout.turn.split(":").at(-1));
    setLayout(revision ? { turn: current.id, all: layout.all } : undefined);
  }
  const focused = (!section && passage) || chosen || null;
  function focus(id: string | null, expanded = id === zoomed) {
    const slot = board.findIndex(card => card.id === id);
    select(id && slot >= 0 ? { id, expanded, slot, turn: current?.id } : null);
  }
  function zoom(id: string | null) {
    if (passage) window.getSelection()?.removeAllRanges();
    if (!id && zoomed) focus(zoomed, false);
    else focus(id, true);
  }
  function showBoard(all: boolean) {
    if (passage) window.getSelection()?.removeAllRanges();
    if (current) setLayout({ turn: current.id, all });
    focus(chosen ?? null, false);
  }

  const [actions] = useState(localActions);
  const spoken = useRef<{
    home?: ReturnType<typeof actions.captureHome>;
    card?: Answer; passage?: string; links?: CapturedLinks; snapshot?: SpatialSnapshot; run?: ReturnType<typeof actions.capture>;
  } | null>(null);
  function capture() {
    // Sample at release, so pointing at a different card while speaking works.
    const range = window.getSelection();
    const id = !reading && !section && selectedCard(stage.current, range);
    spoken.current = {
      home: !section && !reading && !board.length && !pending ? actions.captureHome() : undefined,
      card: board.find(item => item.id === (id || focused)),
      passage: id ? range?.toString().trim().slice(0, 1200) : undefined,
      links: section || reading || id || pending ? undefined : captureLinks(stage.current, focused || current?.id),
      snapshot: section || reading ? undefined : spatialSnapshot(stage.current),
      run: reading ? undefined : section === "memory" ? actions.capture("memory") :
        !section && !board.length && !busy ? actions.capture("home") :
        !section && !id && !pending && (focused || current?.id) ? actions.capture(`form:${focused || current?.id}`) : undefined,
    };
  }
  const voice = useDictation({
    owner: transcription ? owner : undefined, lang: prefs.lang, busy: pending,
    capture,
    meter(level) {
      // Input levels change many times per second. Keep the graph, cards
      // and context providers out of this hot path.
      const host = stage.current?.closest<HTMLElement>(".sl");
      if (!host) return;
      const value = level.toFixed(2);
      host.querySelector<HTMLElement>(".sl-sky")?.style.setProperty("--level", value);
      host.querySelector<HTMLElement>(".sl-meter")?.style.setProperty("--level", value);
    },
    interrupt() { spoken.current = null; lastRequest.current = null; if (pending) stop(); },
    feedback(enabled) { cue(enabled ? "on" : "off"); },
    saved: prefs.delivery,
    persist(delivery) { return settings.update({ delivery }); },
    notify: setHint,
    local(text) {
      // Local memory drafts never go to the language or workspace service.
      // Also keep direct host actions off the network and their latency path.
      if (memoryCommand(text) || spokenAction(text) || previewCommand(text)) return true;
      const snapshot = spoken.current?.snapshot;
      const id = spoken.current?.card?.id ?? current?.id;
      if (navigation(text, board.length, board.findIndex(card => card.id === id))) return true;
      if (!section && !reading && !spoken.current?.passage) {
        const command = spatialCommand(text, board, id, snapshot, zoomed);
        if (command && command.kind !== "target") return true;
      }
      return false;
    },
    read() {
      const reference = spoken.current;
      spoken.current = null;
      if (reference?.passage) return cleanLine(reference.passage);
      if (reference?.home) return !section && !reading && !board.length ? cleanLine(reference.home()) : undefined;
      const item = reference?.card ?? current;
      if (!item || section || reading || !board.some(card => card.id === item.id)) return;
      return spokenLine(parseProgram(item.program).root, true);
    },
    async onFinal(text, reply, delivery, workHint) {
      const reference = spoken.current;
      spoken.current = null;
      let summary: string | undefined;
      const result = reference?.run?.(text, line => { if (reply) summary = cleanLine(line); });
      if (result === "changed") { setHint("That item changed. Try again."); return; }
      if (result === "handled") { cue("open"); return summary; }
      let homeReference: string | undefined;
      if (reference?.home && refersToHome(text)) {
        homeReference = reference.home();
        if (!homeReference || section || reading || board.length || pending) {
          setHint("That item changed. Try again.");
          return;
        }
      }
      const opened = !section && !reading && !pending && openSpokenPreview(text, reference?.links, openLink);
      if (typeof opened === "string") { setHint(opened); return; }
      if (opened) return;
      const answer = await send(text, reference?.card, reference?.passage, true, reference?.snapshot, reply, homeReference, delivery, workHint);
      if (reply && answer) return spokenLine(parseProgram(answer.program).root);
    },
  });
  const checking = voice.status === "finishing";
  // A delayed transcript must not unmount Home before its local command can
  // run. Chat still reserves its first card as soon as submission begins.
  const working = Boolean(board.length || busy);
  const media = board.find(item => item.id === (zoomed || focused || current?.id)) ?? (board.length === 1 ? board[0] : undefined);
  const film = media && cardPreview(media).film && !pending ? media : undefined;
  const hold = useHold({
    start() {
      spoken.current = null;
      lastRequest.current = null;
      if (pending) stop();
      setHint(undefined);
      workspace.dismissError();
      voice.start();
      cue("hold");
    },
    stop() {
      capture();
      voice.stop();
    },
    cancel() { spoken.current = null; voice.cancel(); cue("cancel"); },
    disabled: voice.live || checking || !settings.ready,
  });
  const timer = timers.items.find(t => t.status === "running") ?? timers.items.find(t => t.status === "paused");
  useHomeLift(stage, !reading && !working && !section && !pending && !voice.active, () => open("history"));

  function openLink(url: string, title?: string) {
    const page = readerLink(url, title);
    if (!page) return false;
    openReader(page);
    return true;
  }
  function openReader(page: Reading) {
    if (!voice.live) voice.cancel();
    else voice.silence();
    cue("open");
    read(page);
  }
  function closeReader() {
    if (!voice.live) voice.cancel();
    read(undefined);
    cue("close");
  }
  function open(target: PanelSection, day?: Date, app?: string) {
    read(undefined);
    if (target !== "memory") memory.cancel();
    if (target === "saved") setSavedQuery("");
    setHint(undefined);
    editProfile(false);
    if (target === "accounts") requestApp(app);
    if (!section) {
      setOrigin(launcher.current);
      restoreClock.current = !!document.activeElement?.matches(".sl-system-clock:focus-visible");
    }
    if (target === "calendar") setCalendarDay(day);
    if (!voice.live) voice.cancel();
    cue("open");
    setPages(stack => stack.at(-1) === target ? stack : [...stack, target]);
  }
  function back() {
    memory.cancel();
    setPages(stack => stack.slice(0, -1));
  }
  function close() {
    memory.cancel();
    setPages([]);
    setCalendarDay(undefined);
    cue("close");
  }
  // The modal owns a new rail, so the clock that opened it no longer exists
  // for the browser's native dialog focus restoration.
  useLayoutEffect(() => {
    if (!section && restoreClock.current) {
      restoreClock.current = false;
      stage.current?.closest(".sl")?.querySelector<HTMLElement>(":scope > .sl-rail .sl-system-clock")?.focus();
    }
  }, [section]);
  function reset() {
    read(undefined);
    memory.cancel();
    setHint(undefined);
    voice.cancel();
    voice.clearError();
    lastRequest.current = null;
    setPages([]);
    setCalendarDay(undefined);
    focus(null);
    workspace.newThread();
  }
  function send(text: string, target?: Answer, excerpt?: string, fromVoice = false, snapshot?: SpatialSnapshot, reply = false, homeReference?: string, delivery?: Delivery, workHint?: string) {
    if (!text.trim()) return;
    if (!fromVoice) {
      if (voice.live) voice.silence();
      else voice.cancel();
    }
    voice.clearError();
    setHint(undefined);
    if (reading) {
      if (/^(?:go back|back|close(?: this| (?:(?:this|the) )?(?:video|preview|page|photo|image|picture))?|cancel)[.!?]*$/i.test(text.trim()))
        return closeReader();
      read(undefined);
    }
    // Commands about the user's memory always stop here, before chat or tools.
    if (fromVoice && memory.command(text)) return open("memory");
    memory.cancel();
    if (fromVoice && !excerpt) {
      if (section && /^(?:go back|back|close(?: this| settings| memory)?|cancel)[.!?]*$/i.test(text.trim()))
        return pages.length > 1 ? back() : close();
      if (!section && /^(?:undo(?: that| (?:the )?last (?:change|edit))?|go back to what we had before|restore (?:the )?previous (?:card|version))[.!?]*$/i.test(text.trim())) {
        if (!workspace.canUndo) return setHint("There’s no earlier change to restore.");
        undo();
        cue("close");
        return focus(null);
      }
      const targetId = target?.id ?? current?.id;
      const route = navigation(text, board.length, board.findIndex(card => card.id === targetId));
      const spatial = !section && route !== "home" && !(route && typeof route === "object" && "panel" in route)
        ? spatialCommand(text, board, target?.id, snapshot, zoomed) : undefined;
      if (spatial) {
        if (spatial.kind === "clarify") return setHint(spatial.message);
        if (spatial.kind === "board") {
          cue("close");
          return zoomed && !/show (?:the )?board/i.test(text) ? zoom(null) : showBoard(true);
        }
        if (spatial.kind === "focus") { cue("open"); return zoom(spatial.id); }
        if (spatial.kind === "dismiss") {
          workspace.dismissCard(spatial.id);
          cue("close");
          return focus(null);
        }
        if (spatial.kind === "arrange") {
          if (!workspace.arrange(spatial.ids)) return setHint("The board changed. Try moving the card again.");
          cue("open");
          if (current) setLayout({ turn: current.id, all: true });
          return focus(spatial.id, false);
        }
        if (spatial.kind === "undo") {
          if (!workspace.undoArrangement()) return setHint("There’s no layout change to undo.");
          cue("close");
          return focus(null);
        }
        target = board.find(item => item.id === spatial.id);
        if (!target) return setHint("That card is no longer on screen.");
        focus(target.id);
      } else if (route) {
        if (route === "home") { cue("close"); return reset(); }
        if (typeof route === "object" && "panel" in route) return open(route.panel, undefined, route.app);
        setPages([]);
        setCalendarDay(undefined);
        if (route === "board" || route === "stack") { cue("close"); return showBoard(route === "board"); }
        cue("open");
        return zoom(board[route.card].id);
      }
    }
    setPages([]);
    setCalendarDay(undefined);
    announced.current = false;
    lastRequest.current = text.trim();
    cue("send");
    const source = fromVoice ? target : target ?? board.find(item => item.id === focused);
    if (excerpt) {
      if (source) focus(source.id);
      window.getSelection()?.removeAllRanges();
    }
    const matches = fromVoice ? saved.find(text) : [];
    const memories = fromVoice ? memory.recall(text) : [];
    return workspace.submit(text, {
      focusedCard: source, selectedText: excerpt, spokenReply: reply, homeReference, delivery, fromVoice, workHint,
      onScreen: (snapshot ?? spatialSnapshot(stage.current)).slots.map(slot => slot.id),
      savedMatches: matches.length ? matches : undefined,
      memories: memories.length ? memories : undefined,
      personalContext: fromVoice ? relevantProfile(owner, prefs.personalContext, text) : undefined,
    });
  }
  // Play the ready cue only when the card can be acted on.
  const problem = voice.error || workspace.error;
  useEffect(() => {
    if (problem) cue("error");
  }, [problem, cue]);
  useEffect(() => {
    if (!lastRequest.current || announced.current || problem) return;
    if (!busy && current?.question === lastRequest.current) {
      announced.current = true;
      cue("ready");
    }
  }, [busy, current, problem, cue]);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Escape" && voice.error && !pending) {
        event.preventDefault();
        voice.clearError();
        return;
      }
      if (section || reading) return;
      if (event.key === "Escape") {
        lastRequest.current = null;
        if (voice.active || voice.speaking || pending) cue("cancel");
        if (voice.active || voice.speaking) {
          spoken.current = null;
          voice.cancel();
          voice.silence();
        } else if (pending) stop();
        else if (passage) window.getSelection()?.removeAllRanges();
        else if (zoomed) select(previous => previous && { ...previous, expanded: false });
        else if (overview && current) setLayout({ turn: current.id, all: false });
        else if (focused) select(null);
        else if (working) workspace.newThread();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" &&
          !event.shiftKey && workspace.canUndo && !(event.target as HTMLElement)?.closest?.("input,textarea,[contenteditable]")) {
        event.preventDefault();
        voice.cancel();
        undo();
        select(null);
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [section, reading, pending, working, focused, passage, stop, undo, voice, workspace, cue, overview, zoomed, current]);

  const host: Host = {
    editingProfile: section === "settings" && editingProfile,
    personalize: () => { open("settings"); editProfile(true); },
    finishProfile: () => editProfile(false), homeCache, edition, reads,
    owner, saved, memory, homeTopic, localTopic, localInterests: topics.join(","), bindActions: actions.bind,
    savedQuery: section === "saved" ? savedQuery : undefined,
    openSaved: title => { open("saved"); setSavedQuery(title); },
    requestedApp: section === "accounts" ? requestedApp : undefined,
    openAccounts: app => open("accounts", undefined, app),
    settings, workspace, connections, timers, sounds, voice, configured, integrations,
    navigating: checking && board.length > 0, covered: !!section || !!reading, openLink,
    openPhoto: photo => openReader({ video: false, photo }),
    askHome(question, reference) {
      if (!pending && !board.length && !section) void send(question, undefined, undefined, false, undefined, false, reference);
    },
    open, close, send, reset, focused, focus, overview, onBoardFit: setAllVisible, zoomed, zoom, spaces, calendarDay, openCalendar: date => open("calendar", date),
  };
  const message = timers.alert || sounds.error || settings.error || workspace.error || timers.error || hint;
  const notice = message && <div className="sl-notice" role="alert">
    <span>{message}</span>
    {message !== timers.error && <button className="sl-icon" aria-label="Dismiss" onClick={() => {
      if (timers.alert) timers.dismissAlert();
      else if (sounds.error) sounds.clearError();
      else if (settings.error) settings.clearError();
      else if (workspace.error) workspace.dismissError();
      else setHint(undefined);
    }}><X size={16}/></button>}
  </div>;

  const state = voice.status !== "idle" ? voice.status : pending ? "working" : voice.speaking ? "speaking" : voice.preparing ? "preparing" : voice.live ? "live" : "idle";
  const rail = <VoiceRail state={state} hold={hold} selection={!!passage && !section && !reading} stop={() => {
    lastRequest.current = null;
    cue("cancel");
    if (pending) stop();
    spoken.current = null;
    voice.cancel();
  }}/>;
  const program = homeProgram(working);

  return <HostContext.Provider value={host}>
    <Controls.Provider value={controls}>
      <ThemeProvider mode="dark" darkTheme={darkTheme}>
        <div className="sl" data-theme="dark"
          data-state={state} data-live={voice.live} data-working={working}
          onClick={() => { launcher.current = null; }}
          onClickCapture={e => {
            const link = (e.target as Element).closest<HTMLAnchorElement>("a[href]");
            if (link && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey &&
                !link.closest("[inert], [data-web-external], .sl-video-fallback, .sl-reader, [download]") &&
                openLink(link.href, link.textContent?.trim().slice(0, 160))) {
              e.preventDefault();
              e.stopPropagation();
              const source = link.closest<HTMLElement>("[data-card]")?.dataset.card;
              if (source) focus(source);
              return;
            }
            const button = (e.target as Element).closest("button");
            const source = button?.closest(".sl-tile") ?? button;
            launcher.current = source && e.detail > 0 ? source.getBoundingClientRect() : null;

            if (button?.getAttribute("role") === "switch" && !button.disabled) {
              const activating = button.getAttribute("aria-checked") !== "true";
              cue(activating ? "on" : "off", activating && button.dataset.preview === "feedback");
            }
            if (button?.classList.contains("sl-play")) cue(button.ariaLabel?.startsWith("Pause") ? "stop" : "start");
            // Mouse clicks shouldn't leave Space trapped on the last control.
            if (button && e.detail > 0) button.blur();
          }}>
          <div className="sl-display">
            <div className="sl-sky" aria-hidden/>
            <header className="sl-header">
              <SpaceReference/>
              <nav aria-label="Screenless">
                {!working && integrations && <button className="sl-icon" title="App gallery" aria-label="App gallery"
                  data-attention={!!connections.error} onClick={() => open("accounts")}>
                  <LayoutGrid size={18}/>
                </button>}
                {timer &&
                  <button className="sl-live" onClick={() => open("timers")} aria-label={"Timers · " + timer.name}>
                    {formatTimer(timer.remainingSeconds)}
                  </button>}
                {sounds.playing &&
                  <button className="sl-icon" onClick={() => open("sounds")} aria-label="Now playing"><Headphones size={18}/></button>}
                {film && <button className="sl-icon" aria-label="Dismiss video" title="Dismiss video"
                  onClick={() => { voice.cancel(); workspace.dismissCard(film.id); focus(null); }}><X size={18}/></button>}
                {board.length > 1 && <button className="sl-icon" disabled={pending}
                  title={canStack ? "Stack cards" : "Show all cards"}
                  aria-label={canStack ? "Stack cards" : "Show all cards"}
                  onClick={() => showBoard(!canStack)}>
                  {canStack ? <PanelsTopLeft size={18}/> : <LayoutGrid size={17}/>}
                </button>}
                {working && workspace.canUndo && <button className="sl-icon" title="Undo (⌘Z)" aria-label="Undo"
                  onClick={() => { voice.cancel(); undo(); focus(null); }}><Undo2 size={18}/></button>}
                <button className="sl-icon" title="Recent spaces" aria-label="Recent spaces"
                  onClick={() => open("history")}><Layers size={19}/></button>
                <button className="sl-icon" title="Settings" aria-label="Settings" onClick={() => open("settings")}>
                  <SlidersHorizontal size={19}/>
                </button>
              </nav>
            </header>
            <main className="sl-stage" ref={stage} data-zoomed={!!zoomed} onClick={event => {
              if ((event.target as Element).closest("[data-card], .sl-shelf")) return;
              if (zoomed) zoom(null);
              else if (overview) focus(null);
            }}>
              <SystemView program={program}/>
            </main>
            <div className="sl-notices">{!section && notice}</div>
          </div>
          {!section && !reading && rail}
          <Sheet section={section} origin={origin} notice={notice} rail={section && !reading && rail}
            back={pages.length > 1 ? back : undefined}/>
          {reading && <Reader page={reading} close={closeReader} rail={rail}/>}
        </div>
      </ThemeProvider>
    </Controls.Provider>
  </HostContext.Provider>;
}
