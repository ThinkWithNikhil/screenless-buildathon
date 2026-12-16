import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, BookOpen, ChevronRight, Crosshair, FileText, Globe2, Map as MapIcon, MapPin, Minus, Plus, X } from "lucide-react";
import { articleText, canPreview, isolatedFrame, mapTiles, project, webTarget, type MapLocation } from "./web-target";

type Target = NonNullable<ReturnType<typeof webTarget>>;
type Props = { url: string; title?: string; active?: boolean; autoOpen?: boolean };

function External({ href, label, children }: { href: string; label?: string; children: ReactNode }) {
  return <a href={href} data-web-external="true" target="_blank" rel="noopener noreferrer" aria-label={label} title={label}>
    {children}
  </a>;
}

function Article({ target }: { target: Extract<Target, { kind: "article" }> }) {
  const [text, setText] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); setText(""); }, 9000);
    articleText(target, controller.signal).catch(() => undefined).then(copy => {
      clearTimeout(timer);
      if (!controller.signal.aborted) setText(copy ?? "");
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [target]);

  if (!text) return <p className="sl-web-hint" role="status">{text == null ? "Reading Wikipedia…" :
    "No preview available. Open the article in a new tab."}</p>;
  return <div className="sl-web-reader">
    <p dir="auto">{text}</p>
    <small>Excerpt from <External href={target.href}>Wikipedia contributors</External> ·{" "}
      <External href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</External>
    </small>
  </div>;
}

function StreetMap({ location }: { location: MapLocation }) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(location.zoom);
  const [center, setCenter] = useState(() => project(location));
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      resize({ width, height });
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  const world = 256 * 2 ** zoom;
  const { tiles, left, top } = mapTiles(center, zoom, size.width, size.height);
  const marker = location.marker && project(location.marker);
  const move = (x: number, y: number) => setCenter({ x: ((x % 1) + 1) % 1, y: Math.min(1, Math.max(0, y)) });
  return <div className="sl-web-map">
    <div className="sl-web-terrain" ref={frame} role="region" tabIndex={0}
      aria-label="OpenStreetMap. Drag or use the arrow keys to move."
      onKeyDown={e => {
        const x = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
        const y = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
        if ((!x && !y) || e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault(); e.stopPropagation();
        move(center.x + x * 80 / world, center.y + y * 80 / world);
      }}
      onPointerDown={e => {
        e.stopPropagation();
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: center.x + e.clientX / world, y: center.y + e.clientY / world };
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (start?.id === e.pointerId) move(start.x - e.clientX / world, start.y - e.clientY / world);
      }}
      onLostPointerCapture={() => { drag.current = null; }} onDoubleClick={e => e.stopPropagation()}>
      {tiles.map(tile =>
        // Native images expose only the public app origin to OSM and follow its
        // HTTP cache policy. Anonymous CORS excludes third-party credentials.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={tile.id + ":" + Math.floor((tile.x + left) / world)} alt="" draggable={false}
          crossOrigin="anonymous" referrerPolicy="origin" width={256} height={256}
          style={{ left: tile.x, top: tile.y }} onError={() => fail(true)}
          src={"https://tile.openstreetmap.org/" + tile.id + ".png"}/>)}
      {marker && <MapPin aria-hidden size={30} className="sl-web-pin" fill="#242424" strokeWidth={1.7}
        style={{ left: (marker.x + Math.round(center.x - marker.x)) * world - left, top: marker.y * world - top }}/>}
    </div>
    <div className="sl-web-zoom">
      <button type="button" aria-label="Zoom in" disabled={zoom >= 19} onClick={() => setZoom(zoom + 1)}><Plus size={18}/></button>
      <button type="button" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom(zoom - 1)}><Minus size={18}/></button>
      <button type="button" aria-label="Recenter map" onClick={() => { setCenter(project(location)); setZoom(location.zoom); }}>
        <Crosshair size={17}/>
      </button>
    </div>
    {failed && <span role="status">Some tiles couldn’t load. Open the full map.</span>}
    <External href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</External>
  </div>;
}

function PublicFrame({ target }: { target: Extract<Target, { kind: "form" | "link" }> }) {
  // A sandbox alone doesn't omit cookies. Never set src unless the browser
  // supports an isolated credentialless context. Cross-origin load events
  // fire even when framing was denied, so never claim success based on one.
  const attrs = isolatedFrame(target);
  if (!attrs) return null;
  const form = target.kind === "form";
  return <>
    <p className="sl-web-hint">{form ? "Responses go to the form owner. Use a new tab if sign-in is required or the form is blank." :
      "Read-only preview. If the site blocks it, open in a new tab."}</p>
    <iframe {...attrs} title={form ? "Google Forms" : target.host}/>
  </>;
}

const labels = {
  article: [BookOpen, "Read"], map: [MapIcon, "Explore"], form: [FileText, "Load form"], link: [Globe2, "Preview"],
} as const;
const subscribe = () => () => {};

function Panel({ target, title, autoOpen }: { target: Target; title?: string; autoOpen?: boolean }) {
  const [open, show] = useState(!!autoOpen && (target.kind === "article" || target.kind === "map"));
  const preview = useSyncExternalStore(subscribe, () => canPreview(target), () => target.kind === "article" || target.kind === "map");
  const [Icon, action] = labels[target.kind];
  const heading = target.kind === "article" ? target.article :
    typeof title === "string" && title.trim().slice(0, 120) || (target.kind === "map" ? "OpenStreetMap" :
      target.kind === "form" ? "Google Forms" : target.host);
  return <section className="sl-web-view" aria-label={heading} data-kind={target.kind}>
    <div className="sl-web-bar">
      <Icon aria-hidden size={19} strokeWidth={1.65}/>
      <div>
        <bdi title={heading}>{heading}</bdi>
        <small>{heading === target.host ? preview ? "Read-only page" : "Open in a new tab" : target.host}</small>
      </div>
      {preview && !(autoOpen && open) && <button type="button" data-inline-preview aria-expanded={open} onClick={() => show(!open)}
        aria-label={open ? "Close preview" : action}>
        {open ? <X size={17}/> : <>{action}<ChevronRight size={14}/></>}
      </button>}
      <External href={target.href} label={"Open " + target.host + " in a new tab"}><ArrowUpRight size={18}/></External>
    </div>
    {open && (target.kind === "map" ? <StreetMap location={target.location}/> :
      target.kind === "article" ? <Article target={target}/> :
      <PublicFrame target={target}/>)}
  </section>;
}

export function WebView({ url, title, active = true, autoOpen }: Props) {
  const target = useMemo(() => webTarget(url), [url]);
  if (!target) return <p className="sl-web-hint" role="status">This link isn’t a valid public HTTPS address.</p>;
  return active ? <Panel key={target.href} target={target} title={title} autoOpen={autoOpen}/> : null;
}
