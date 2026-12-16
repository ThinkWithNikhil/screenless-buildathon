import { Component, createRef, type PointerEvent, type ReactNode } from "react";
import type { FrameSize } from "./use-frame-size";
import type { Spread } from "./board-layout";
import { swipeStep } from "./interaction";

type Frame = { rect: DOMRect; opacity: number; parked: boolean };
type Layout = { cards: Map<string, Frame>; hadFocus: boolean };
type Props = {
  children: ReactNode;
  spread: Spread;
  size: FrameSize;
  count: number;
  center: string | null;
  current?: string;
  lead?: string;
  incoming?: string;
  onStep(delta: number): boolean;
};

function measure(card: HTMLElement): Frame {
  return { rect: card.getBoundingClientRect(), opacity: Number(getComputedStyle(card).opacity), parked: !!card.dataset.origin };
}

const easing = "cubic-bezier(.2,.82,.2,1)";

/** React's pre-mutation snapshot sees the actual moving pixels, including any
 * half-finished animation. Never measure for each token. */
export class SpatialBoard extends Component<Props, object, Layout | null> {
  private root = createRef<HTMLDivElement>();
  private consumedSwipe = false;
  private motions = new Map<HTMLElement, Animation>();
  private drag?: { id: number; x: number; y: number; time: number; hasLeft: boolean; hasRight: boolean };
  private reading = new Map<string, number>();

  private begin = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary) return this.cancelDrag();
    this.consumedSwipe = false;
    const { center, spread, count } = this.props;
    if ((!center && count === spread.slots.length) || this.props.incoming || e.pointerType !== "touch" || !window.getSelection()?.isCollapsed) return;
    const target = e.target as HTMLElement;
    if (target.closest("button,a,input,select,textarea,pre,table,canvas,svg,[role=slider],[role=tab],[contenteditable],.openui-intelligent-carousel")) return;
    const root = e.currentTarget;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, time: e.timeStamp,
      hasLeft: center ? !!root.querySelector("[data-side=left]") : spread.start > 0,
      hasRight: center ? !!root.querySelector("[data-side=right]") : spread.start + spread.slots.length < count };
  };

  private track = (e: PointerEvent<HTMLDivElement>) => {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    if (Math.abs(dx) < 5 && !e.currentTarget.hasAttribute("data-tracking")) return;
    if (Math.abs(e.clientY - drag.y) > Math.abs(dx) || !window.getSelection()?.isCollapsed) return this.cancelDrag();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const edge = dx > 0 ? !drag.hasLeft : !drag.hasRight;
    e.currentTarget.dataset.tracking = "";
    e.currentTarget.style.translate = (edge ? 42 * Math.tanh(dx / 120) : dx) + "px 0";
  };

  private release = (e: PointerEvent<HTMLDivElement>) => {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    const delta = swipeStep(e.clientX - drag.x, e.clientY - drag.y, e.timeStamp - drag.time, e.currentTarget.offsetWidth);
    // An accepted gesture leaves the dragged position in place for the next
    // pre-mutation snapshot. Otherwise the board springs back on its own.
    this.consumedSwipe = !!delta;
    if (!delta || !this.props.onStep(delta)) this.cancelDrag();
  };

  private cancelDrag = () => {
    this.drag = undefined;
    this.root.current?.removeAttribute("data-tracking");
    this.root.current?.style.removeProperty("translate");
  };

  private elements() {
    return Array.from(this.root.current!.querySelectorAll<HTMLElement>(":scope > [data-card]:not([hidden])"));
  }

  private previews() {
    const fit = this.root.current!.closest(".sl-fit");
    return Array.from(fit?.querySelectorAll<HTMLElement>(".sl-shelf [data-origin]") ?? []);
  }

  getSnapshotBeforeUpdate(previous: Props) {
    const { spread, center, incoming } = this.props;
    if (previous.size === this.props.size && previous.spread.key === spread.key && previous.center === center && previous.incoming === incoming &&
        previous.lead === this.props.lead) return null;
    const root = this.root.current!;
    const elements = this.elements();
    if (!previous.center && center) {
      this.reading = new Map(elements.map(card => [card.dataset.card!, card.firstElementChild?.scrollTop ?? 0]));
    }
    const cards = new Map(elements.map(card => [card.dataset.card!, measure(card)]));
    // Keep a location for each parked object as well as its live surface.
    // The bounds on screen include any unfinished move we need to interrupt.
    for (const preview of this.previews()) cards.set(preview.dataset.origin!, measure(preview));
    return { cards, hadFocus: !!root.closest(".sl-fit")?.contains(document.activeElement) };
  }

  componentWillUnmount() {
    for (const animation of this.motions.values()) animation.cancel();
    this.motions.clear();
  }

  componentDidUpdate(previous: Props, _: object, snapshot: Layout | null) {
    if (!snapshot) return;
    if (this.drag) {
      // Each card will now move from its measured drag position. The parent
      // must not animate the same displacement a second time.
      this.root.current!.style.removeProperty("translate");
      void this.root.current!.offsetWidth;
      this.cancelDrag();
    }
    const { center, current } = this.props;
    const cards = this.elements();
    // Rotation and window resizing have already changed the coordinate system.
    const moving = previous.size === this.props.size && typeof matchMedia !== "undefined" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const animation of this.motions.values()) animation.cancel();
    this.motions.clear();

    const returning = !center && previous.center;
    if (returning) {
      for (const card of cards) {
        const top = this.reading.get(card.dataset.card!);
        if (card.firstElementChild && top !== undefined) card.firstElementChild.scrollTop = top;
      }
      this.reading.clear();
    }

    const landing = center || (returning ? previous.center : this.props.lead);
    const active = cards.find(card => card.dataset.card === landing);
    if (active && (center || (snapshot.hadFocus && !this.root.current?.contains(document.activeElement))) &&
        !active.closest("[inert]") && document.activeElement !== active) {
      active.toggleAttribute("data-returning", true);
      active.focus({ preventScroll: true });
      active.removeAttribute("data-returning");
    }

    if (!moving) return;
    // Only the new answer inherits a particle slot. A failed or interrupted
    // turn returns its source to the original position at full opacity.
    const handoff = current !== previous.current ? previous.incoming : undefined;
    const fresh = [...cards, ...this.previews()].map(card => [card, measure(card)] as const);
    for (const [card, to] of fresh) {
      const id = card.dataset.card ?? card.dataset.origin!;
      const from = snapshot.cards.get(id) ??
        (id === current && handoff ? snapshot.cards.get(handoff) : undefined);
      if (!from) {
        if (!to.opacity) continue;
        this.animate(card, [{ opacity: .1, translate: "0 6px", scale: ".976" }, {}], 175);
        continue;
      }
      const a = from.rect, b = to.rect;
      if ((!from.opacity && !to.opacity) || !a.width || !b.width || !b.height) continue;
      const dx = a.left - b.left + (a.width - b.width) / 2;
      const dy = a.top - b.top + (a.height - b.height) / 2;
      const distance = Math.hypot(dx, dy);
      if (distance < .5 && Math.abs(a.width - b.width) < .5 && Math.abs(a.height - b.height) < .5 &&
          from.opacity === to.opacity) continue;
      if (id === current && handoff && !to.parked) {
        // The complete answer can be much wider or taller than the waiting
        // field. Preserve type proportions during the handoff.
        const shift = Math.min(1, 20 / Math.max(1, distance));
        this.animate(card, [
          { translate: dx * shift + "px " + dy * shift + "px", scale: ".977", opacity: .8 },
          {},
        ], 175);
        continue;
      }
      if (from.parked !== to.parked) {
        // Crossing planes changes the presentation from live UI to a
        // short summary. Move between the same centers at a uniform scale.
        const scale = Math.max(.54, Math.min(1.48, a.width / b.width));
        this.animate(card, [
          { translate: dx + "px " + dy + "px", scale: String(scale), opacity: .38 },
          { opacity: to.opacity, offset: .67 },
          {},
        ], to.parked ? 210 : 235);
        continue;
      }
      // Small moves inherit the exact measured extent. Keep text proportions
      // intact when a large reader reflows to join a much narrower group.
      const sy = Math.min(1.24, Math.max(.8, a.height / b.height));
      const sx = Math.min(sy * 1.12, Math.max(sy / 1.12, a.width / b.width));
      const far = distance > Math.max(innerHeight, innerWidth) * 1.3;
      this.animate(card, [
        { translate: far ? "0 0" : dx + "px " + dy + "px", scale: far ? "1" : sx + " " + sy,
          opacity: far ? 0 : from.opacity },
        {},
      ], center || returning ? 220 : 185);
    }
  }

  private animate(card: HTMLElement, frames: Keyframe[], duration: number) {
    const animation = card.animate(frames, { duration, easing });
    this.motions.set(card, animation);
    animation.onfinish = () => {
      if (this.motions.get(card) === animation) this.motions.delete(card);
    };
  }

  render() {
    const { center, spread, count } = this.props;
    return <div ref={this.root} data-folded={count > spread.slots.length}
      style={{ maxWidth: spread.maxWidth,
        gridTemplateColumns: center ? undefined : spread.tracks,
        gridTemplateRows: "repeat(" + (center ? 1 : spread.rows) + ", minmax(0, max-content))" }} className="sl-board" data-stack={!!center} data-multirow={!center && spread.rows > 1} aria-label="Workspace cards"
      onClickCapture={event => {
        // Some touch browsers synthesize a click on the departing card.
        if (this.consumedSwipe && event.detail) {
          this.consumedSwipe = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDown={this.begin} onPointerMove={this.track} onPointerUp={this.release} onPointerCancel={this.cancelDrag}>
      {this.props.children}
    </div>;
  }
}
