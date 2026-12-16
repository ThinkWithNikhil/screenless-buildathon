"use client";

import { useEffect, useLayoutEffect, useState, type MouseEvent, type PointerEvent as ReactPointer } from "react";

type Controls = {
  start(): void;
  stop(): void;
  cancel(): void;
  disabled?: boolean;
};
type PointerHold = {
  id: number;
  target: HTMLElement;
  bounds: DOMRect;
  marginX: number;
  marginY: number;
  outside: boolean;
};
type Source = "Space" | "Enter" | PointerHold;

function inside({ bounds, marginX, marginY }: PointerHold, { clientX, clientY }: Pick<PointerEvent, "clientX" | "clientY">) {
  return clientX >= bounds.left - marginX && clientX <= bounds.right + marginX &&
    clientY >= bounds.top - marginY && clientY <= bounds.bottom + marginY;
}

const interactive = [
  "input", "textarea", "select", "button", "summary", "a[href]", "audio[controls]", "video[controls]",
  "[contenteditable]:not([contenteditable=false])", "[role=button]", "[role=switch]", "[role=checkbox]",
  "[role=radio]", "[role=slider]", "[role=tab]", "[role=menuitem]", "[role=combobox]", "[role=textbox]",
  "[role=option]", "[role=listbox]", "[role=treeitem]", "[role=spinbutton]", "[role=searchbox]",
].join(",");

function keyName(event: KeyboardEvent) {
  if (event.code === "Space" || event.key === " " || event.key === "Spacebar") return "Space";
  if (event.code === "Enter" || event.code === "NumpadEnter" || event.key === "Enter") return "Enter";
}

/** One physical key or pointer owns each hold, even across React rerenders. */
export function createHold(controls: Controls, changed: (held: boolean, cancelOnRelease: boolean) => void) {
  let source: Source | null = null;
  function begin(owner: Source) {
    if (source || controls.disabled || document.hidden) return;
    source = owner;
    changed(true, false);
    controls.start();
  }
  function finish(submit: boolean) {
    if (!source) return;
    if (typeof source !== "string") {
      window.removeEventListener("pointermove", pointerMove, true);
      window.removeEventListener("pointerout", pointerExit, true);
    }
    source = null;
    changed(false, false);
    if (submit && !document.hidden && !controls.disabled) controls.stop();
    else controls.cancel();
  }
  const cancel = () => finish(false);
  const visibility = () => { if (document.hidden) cancel(); };

  function down(event: KeyboardEvent) {
    if (event.key === "Escape" && source) {
      event.preventDefault();
      return cancel();
    }
    const key = keyName(event);
    if (!key || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey ||
        event.altKey || event.shiftKey || controls.disabled || document.hidden) return;
    if (source === key) return event.preventDefault();
    if (source || event.repeat) return;
    const target = event.composedPath()[0];
    const element = target instanceof Element ? target : null;
    if (!element?.closest("[data-screenless-hold]") &&
        (key !== "Space" || element?.closest(interactive))) return;
    event.preventDefault();
    begin(key);
  }

  function up(event: KeyboardEvent) {
    if (source !== keyName(event)) return;
    event.preventDefault();
    finish(true);
  }

  function pointerDown(event: ReactPointer<HTMLElement>) {
    const target = event.currentTarget;
    if (event.defaultPrevented || event.button !== 0 || !event.isPrimary || event.ctrlKey ||
        source || controls.disabled || document.hidden || !target.isConnected) return;
    event.preventDefault();
    // Capture is an enhancement. Some webviews expose PointerEvent but omit
    // capture or reject it on a live element. Keep tracking at window scope.
    try { target.setPointerCapture?.(event.pointerId); }
    catch (error) {
      // A replayed press may already have ended before hydration.
      if (!target.isConnected || (error instanceof DOMException && error.name === "NotFoundError")) return;
    }
    window.addEventListener("pointermove", pointerMove, true);
    window.addEventListener("pointerout", pointerExit, true);
    // Keep the original hit area as the label and pressed scale change.
    // Allow for the finger's contact patch and a little hand movement.
    const margin = event.pointerType === "touch" ? 10 : 2;
    begin({
      id: event.pointerId, target, bounds: target.getBoundingClientRect(),
      marginX: Math.max(margin, (event.width || 0) / 2), marginY: Math.max(margin, (event.height || 0) / 2),
      outside: false,
    });
  }
  function pointerExit(event: PointerEvent) {
    if (!source || typeof source === "string" || source.id !== event.pointerId) return;
    // Without capture the release can be lost outside the browser window.
    if (event.pointerType === "mouse" && event.relatedTarget === null &&
        !source.target.hasPointerCapture?.(event.pointerId)) cancel();
  }
  function pointerMove(event: PointerEvent) {
    if (!source || typeof source === "string" || source.id !== event.pointerId) return;
    if (!source.target.isConnected || (event.pointerType === "mouse" && !(event.buttons & 1))) return cancel();
    const outside = !inside(source, event);
    if (source.outside === outside) return;
    source.outside = outside;
    changed(true, outside);
  }
  function pointerEnd(event: PointerEvent) {
    if (!source || typeof source === "string" || source.id !== event.pointerId) return;
    // A touch can transfer implicit capture from a child to the button.
    if (event.type === "lostpointercapture" && event.target instanceof Element &&
        event.target !== source.target && source.target.isConnected) return;
    // The final move can be coalesced, so always check the release itself.
    finish(event.type === "pointerup" && source.target.isConnected && inside(source, event));
  }

  function attach() {
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerup", pointerEnd, true);
    window.addEventListener("pointercancel", pointerEnd, true);
    window.addEventListener("lostpointercapture", pointerEnd, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerup", pointerEnd, true);
      window.removeEventListener("pointercancel", pointerEnd, true);
      window.removeEventListener("lostpointercapture", pointerEnd, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", visibility);
      cancel();
    };
  }
  function configure(next: Controls) {
    controls = next;
    if (next.disabled) cancel();
  }
  const bind = {
    "data-screenless-hold": "",
    "aria-keyshortcuts": "Space Enter",
    onPointerDown: pointerDown,
    onContextMenu: (event: MouseEvent) => event.preventDefault(),
  };
  return { bind, configure, attach };
}

export function useHold(controls: Controls) {
  const [state, setState] = useState({ held: false, cancelOnRelease: false });
  const [hold] = useState(() => createHold(controls, (held, cancelOnRelease) =>
    setState({ held, cancelOnRelease })));
  useLayoutEffect(() => hold.configure(controls), [hold, controls]);
  useEffect(() => hold.attach(), [hold]);
  return { ...state, bind: { ...hold.bind, "aria-disabled": controls.disabled || undefined } };
}

