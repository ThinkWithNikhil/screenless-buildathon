import { useEffect, useEffectEvent, useSyncExternalStore, type RefObject } from "react";
import type { Answer } from "@/workspace/use-workspace";

type Stage = RefObject<HTMLElement | null>;

export type CardSelection = { id: string; expanded: boolean; turn?: string; slot: number };

/** Focus follows an edit of its slot, never an unrelated answer or an older
 * card occupying that position after undo. */
export function revisedSelection(previous: CardSelection, board: Answer[], current: Answer | null) {
  if (!current || !previous.expanded || board[previous.slot]?.id !== current.id ||
      !previous.id.startsWith(current.threadId + ":") || board.some(item => item.id === previous.id)) return null;
  const turn = Number(previous.turn?.split(":").at(-1));
  if (!(current.index > turn)) return null;
  return { ...previous, id: current.id, turn: current.id };
}

/** Only a single visible, settled answer can be a speech reference. Native
 * selection is the highlight. We don't copy its text until the user submits. */
export function selectedCard(stage: HTMLElement | null, selection: Selection | null) {
  if (!stage || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
  const region = selection.getRangeAt(0).commonAncestorContainer;
  const element = region.nodeType === 1 ? region as Element : region.parentElement;
  const body = element?.closest<HTMLElement>(".sl-output:not([inert])");
  if (!body || !stage.contains(body) || body.closest("[inert]")) return null;
  return body.closest<HTMLElement>("[data-card]")?.dataset.card ?? null;
}

function subscribe(notify: () => void) {
  document.addEventListener("selectionchange", notify);
  return () => document.removeEventListener("selectionchange", notify);
}

export function useSelection(stage: Stage) {
  return useSyncExternalStore(subscribe, () => selectedCard(stage.current, window.getSelection()), () => null);
}

// A short, deliberate flick is enough. A diagonal sweep through widgets is not.
export function lifted(dx: number, dy: number, elapsed: number) {
  return -dy > 1.5 * Math.abs(dx) && (dy < -64 || (dy < -24 && -dy > .55 * elapsed));
}

export function swipeStep(dx: number, dy: number, elapsed: number, width: number) {
  const distance = Math.abs(dx);
  if (distance <= 1.4 * Math.abs(dy) || distance < 24 ||
      (distance < Math.min(120, width * .23) && distance < .5 * elapsed)) return 0;
  return dx < 0 ? 1 : -1;
}

/** Only the vacant margin on Home owns this gesture. Preserve native document
 * scrolling, pinch zoom, widget controls, and the microphone's slide-off. */
export function useHomeLift(stage: Stage, enabled: boolean, open: () => void) {
  const reveal = useEffectEvent(open);
  useEffect(() => {
    const viewport = stage.current;
    const display = viewport?.closest<HTMLElement>(".sl-display");
    if (!viewport || !enabled || !display) return;
    let drag: { id: number; x: number; y: number; time: number } | undefined;
    function start(e: PointerEvent) {
      if (!e.isPrimary) return cancel();
      if (e.pointerType !== "touch" || !(e.target instanceof Element) ||
        e.target.closest("button,a,input,.sl-tile,.sl-notice,.sl-header")) return;
      if (viewport!.contains(e.target) && viewport!.scrollHeight > viewport!.clientHeight) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp };
    }
    function cancel() {
      if (!drag) return;
      drag = undefined;
      viewport!.style.removeProperty("translate");
      viewport!.removeAttribute("data-tracking");
    }
    function track(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const dy = Math.min(0, e.clientY - drag.y);
      viewport!.dataset.tracking = "";
      viewport!.style.translate = "0 " + Math.max(-84, dy) + "px";
    }
    function end(e: PointerEvent) {
      if (!drag || drag.id !== e.pointerId) return;
      const show = lifted(e.clientX - drag.x, e.clientY - drag.y, e.timeStamp - drag.time);
      cancel();
      if (show) reveal();
    }
    function measure() {
      display!.toggleAttribute("data-lift", viewport!.scrollHeight <= viewport!.clientHeight);
    }
    const resize = new ResizeObserver(measure);
    resize.observe(viewport);
    if (viewport.firstElementChild) resize.observe(viewport.firstElementChild);
    display.addEventListener("pointerdown", start);
    display.addEventListener("pointermove", track);
    display.addEventListener("pointerup", end);
    display.addEventListener("pointercancel", cancel);
    return () => {
      cancel();
      resize.disconnect();
      display.removeAttribute("data-lift");
      display.removeEventListener("pointerdown", start);
      display.removeEventListener("pointermove", track);
      display.removeEventListener("pointerup", end);
      display.removeEventListener("pointercancel", cancel);
    };
  }, [stage, enabled]);
}
