import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, X } from "lucide-react";
import type { PanelSection as Section } from "./programs";
import { useHost } from "./context";
import { sectionsUI } from "./panels";
import { Panel } from "./system";
import { CustomerAccount } from "@/auth/session";

function launchTransform(el: HTMLElement, source?: DOMRect | null) {
  if (!source) return "none";
  const dx = source.left + source.width / 2 - (el.offsetLeft + el.offsetWidth / 2);
  const dy = source.top + source.height / 2 - (el.offsetTop + el.offsetHeight / 2);
  // A widget expands from its own footprint. Small toolbar controls lend
  // their direction without pulling a sheet across the entire screen.
  const tile = source.height > 80 && source.width > 100;
  const travel = tile ? 1 : Math.min(1, 64 / Math.max(1, Math.hypot(dx, dy)));
  const scale = tile ? Math.max(.52, Math.min(.9, source.width / el.offsetWidth)) : .92;
  return `translate(${dx * travel}px, ${dy * travel}px) scale(${scale})`;
}

export function Sheet({ section, back, notice, origin, rail }: {
  section?: Section; back?: () => void; notice: ReactNode; origin?: DOMRect | null; rail: ReactNode;
}) {
  const { close, workspace } = useHost();
  const dialog = useRef<HTMLDialogElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLSpanElement>(null);
  const positions = useRef(new Map<Section, { top: number; index: number }>());
  const returning = useRef(false);
  const height = useRef(0);
  const backdrop = useRef(false);
  const [exit, setExit] = useState<{ page: Section; nested: boolean; fade: Animation }>();
  const page = section ?? exit?.page;
  const mounted = !!page;

  useLayoutEffect(() => {
    const el = dialog.current;
    return () => el?.close();
  }, [mounted]);

  useLayoutEffect(() => {
    if (!section) return;
    const el = dialog.current!, content = body.current!, surface = paper.current!;
    const saved = el.open && returning.current ? positions.current.get(section) : undefined;
    returning.current = false;
    if (!el.open) {
      positions.current.clear();
      el.style.setProperty("--launch", launchTransform(sheet.current!, origin));
      // Commit the starting pose before opening the native top layer.
      void el.offsetWidth;
      el.dataset.ready = "";
      el.showModal();
    } else if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const timing = { duration: 210, easing: "cubic-bezier(.22,.8,.22,1)" };
      const ratio = height.current / surface.offsetHeight;
      // Only the paper stretches. Glyphs and touch targets stay at 1:1.
      for (const item of [surface, content]) item.getAnimations().forEach(a => a.cancel());
      if (ratio > 0 && ratio !== 1) {
        surface.animate([{ transform: `scaleY(${ratio})` }, { transform: "none" }], timing);
      }
      const crop = Math.max(0, (1 - ratio) * 50);
      content.animate([
        { transform: `translateX(${saved ? -14 : 14}px)`, opacity: .25, clipPath: `inset(${crop}% 0)` },
        { transform: "none", opacity: 1, clipPath: "inset(0% 0)" },
      ], timing);
    }
    const row = saved && content.querySelectorAll("button")[saved.index];
    (row || heading.current)?.focus({ preventScroll: true });
    content.scrollTop = saved?.top ?? 0;
  }, [section, origin]);

  function dismiss() {
    const el = dialog.current!;
    if (!section || !el.open) return;
    // Release focus and the modal layer immediately. Retain only the inert
    // paint until the transition ends, including a reversal during entry.
    el.close();
    const fade = sheet.current!.getAnimations().find(a => (a as CSSTransition).transitionProperty === "opacity");
    // Unmount a pending restore synchronously so its cleanup can abort it.
    if (fade && !(section === "history" && workspace.loading)) {
      setExit({ page: section, nested: !!back, fade });
      const finish = () => setExit(current => current?.fade === fade ? undefined : current);
      fade.finished.then(finish, finish);
    }
    close();
  }

  function returnToParent() {
    if (!back) return dismiss();
    returning.current = true;
    height.current = paper.current!.getBoundingClientRect().height;
    back();
  }

  if (!page) return null;
  // showModal makes the rest of the document inert. Keep voice in the
  // top layer too, outside the sheet's transforms and scrolling content.
  return <><dialog ref={dialog} className="sl-modal" data-section={page} aria-labelledby="sl-sheet-title"
    inert={!section}
    onCancel={e => { e.preventDefault(); returnToParent(); }}
    onPointerDown={e => { backdrop.current = e.target === dialog.current; }}
    onClick={e => { if (backdrop.current && e.target === dialog.current) dismiss(); }}>
    <div className="sl-sheet" ref={sheet} onClickCapture={e => {
      const content = body.current!;
      const trigger = (e.target as Element).closest("button");
      height.current = paper.current!.getBoundingClientRect().height;
      positions.current.set(page, {
        top: content.scrollTop,
        index: trigger && !e.detail ? Array.from(content.querySelectorAll("button")).indexOf(trigger) : -1,
      });
    }}>
      <span className="sl-sheet-paper" ref={paper} aria-hidden/>
      <div ref={body}>
        <div className="sl-sheet-bar">
          {(section ? back : exit?.nested) && <button className="sl-icon" aria-label="Back" onClick={returnToParent}><ChevronLeft size={20} /></button>}
          <h2 id="sl-sheet-title" ref={heading} tabIndex={-1}>{sectionsUI[page][0]}</h2>
          <button className="sl-icon" aria-label="Close" onClick={dismiss}><X size={18}/></button>
        </div>
        {notice}
        {page === "settings" && <CustomerAccount/>}
        <Panel key={page} section={page}/>
      </div>
    </div>
    {rail}
  </dialog><span className="sl-sheet-shade" aria-hidden/></>;
}
