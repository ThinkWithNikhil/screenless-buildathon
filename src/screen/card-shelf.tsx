import { useEffect, useEffectEvent, useRef } from "react";
import type { Answer } from "@/workspace/use-workspace";
import { ArrowUpRight, Bus, Plane, TrainFront, ChartNoAxesCombined, ClipboardList, CookingPot, Globe2, Play, GalleryHorizontalEnd, LayoutGrid, ListChecks, MapPinned,
  PanelsTopLeft, Route, Rows2, Shapes, SlidersHorizontal, Table2, TextAlignStart, Timer } from "lucide-react";
import { cardPreview } from "./space-index";

const icons = {
  gallery: GalleryHorizontalEnd, full: LayoutGrid, small: Rows2, medium: TextAlignStart, wide: TextAlignStart,
  video: Play, page: Globe2, form: ClipboardList, list: ListChecks, timeline: Route, chart: ChartNoAxesCombined, controls: SlidersHorizontal,
  recipe: CookingPot, flight: Plane, train: TrainFront, bus: Bus, profile: PanelsTopLeft, table: Table2, diagram: Shapes, map: MapPinned, timer: Timer,
};

// Sample only decoded images in the mounted answer. A folded preview must
// never start an image request or send private data to a thumbnail service.
function PhotoStrip({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    const target = canvas.closest(".sl-fit")?.querySelector('[data-card="' + CSS.escape(id) + '"]');
    if (!ctx || !target) return;
    const images = Array.from(target.querySelectorAll<HTMLImageElement>(
      ".sl-photograph img, img.openui-intelligent-photo, .openui-intelligent-photo img"
    )).slice(0, 3);
    const draw = () => {
      const loaded = images.filter(img => img.complete && img.naturalWidth && img.naturalHeight);
      canvas.hidden = !loaded.length;
      if (!loaded.length) return;
      canvas.width = loaded.length * 92 - 8;
      loaded.forEach((img, i) => {
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(i * 92, 0, 84, 84, 14);
        ctx.clip();
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, i * 92, 0, 84, 84);
        ctx.restore();
      });
    };
    draw();
    for (const img of images) img.addEventListener("load", draw);
    return () => { for (const img of images) img.removeEventListener("load", draw); };
  }, [id]);
  return <canvas ref={ref} className="sl-photo-strip" height={84} hidden aria-hidden="true"/>;
}

type Props = {
  cards: { item?: Answer }[];
  stacked: boolean;
  start: number;
  end: number;
  disabled: boolean;
  onChoose(index: number): boolean;
};

/** Keep every folded object directly addressable. A heading comes only
 * from a visible answer. A spoken request is never used as a tab name. */
export function CardShelf({ cards, start, end, stacked, disabled, onChoose }: Props) {
  const step = useEffectEvent((delta: number) => onChoose(delta < 0 ? start - 1 : end));
  const count = cards.length - (end - start);
  useEffect(() => {
    if (!count || disabled) return;
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey ||
          (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !window.getSelection()?.isCollapsed ||
          document.querySelector("dialog[open]")) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (!target.closest(".sl-shelf") && target.closest(
        "button,a,input,select,textarea,pre,table,[role=grid],[role=slider],[role=tab],[contenteditable]," +
        ".openui-table-container,.openui-intelligent-markdown-table-scroll,.openui-intelligent-carousel"
      )) return;
      if (step(e.key === "ArrowLeft" ? -1 : 1)) e.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [count, disabled]);

  if (!count) return null;
  function preview(i: number, depth: number) {
    const { item } = cards[i];
    if (!item) return null;
    const { heading, kind, shape, excerpt } = cardPreview(item);
    const title = heading || "Card " + (i + 1);
    const Icon = icons[kind ?? shape];
    return <button key={item.id} disabled={disabled} aria-label={"Show " + title} title={title}
      data-origin={item.id} data-depth={Math.min(3, depth)} onClick={() => onChoose(i)}>
      <Icon size={16} aria-hidden="true"/><span dir="auto">{title}</span>
      {stacked && !depth && <>
        {(kind === "gallery" || kind === "profile" || kind === "recipe" || kind === "timeline" || kind === "table") && <PhotoStrip id={item.id}/>}
        {excerpt && <small dir="auto">{excerpt}</small>}
        <ArrowUpRight size={15} aria-hidden="true"/>
      </>}
    </button>;
  }

  // Both fans open toward the active card. Earlier work is kept in order
  // on the left and the closest later answer is at the front on the right.
  return <nav className="sl-shelf" aria-label="Other cards">
    {stacked ? <>
      {start > 0 && <div className="sl-bank" data-position="before">
        {Array.from({ length: start }, (_, i) => preview(i, start - 1 - i))}
      </div>}
      {end < cards.length && <div className="sl-bank" data-position="after">
        {Array.from({ length: cards.length - end }, (_, i) => preview(cards.length - 1 - i, cards.length - 1 - i - end))}
      </div>}
    </> : cards.map((_, i) => i < start || i >= end ? preview(i, 0) : null)}
  </nav>;
}
