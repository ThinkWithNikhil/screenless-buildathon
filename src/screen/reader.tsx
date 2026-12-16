import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { previewCommand, type CapturedLinks } from "./preview-command";
import { ArrowUpRight, X } from "lucide-react";
import type { PhotoPreview } from "./context";
import { VideoPlayer } from "@/lib/video";
import { WebView } from "@/lib/web-view";
import { canPreview, webTarget } from "@/lib/web-target";
import { youtubeVideo } from "@/lib/youtube";

export function readerLink(url: string, title?: string) {
  if (!/^https:\/\//i.test(url)) return;
  const video = youtubeVideo(url);
  if (video) return { video: true, url: video.url, title };
  const target = webTarget(url);
  if (target && canPreview(target)) return { video: false, url: target.href, title };
}

export type Reading = NonNullable<ReturnType<typeof readerLink>> | { video: false; photo: PhotoPreview };

// Only existing, visible, app-approved previews. Do not click model actions,
// open a new tab, submit a form or send an ambiguous command to an app.
export function openSpokenPreview(text: string, links: CapturedLinks,
  open: (url: string, title?: string) => boolean) {
  const command = links && previewCommand(text);
  if (!links || !command) return;
  const { kind, index, close } = command;
  const matches = links.filter(({ href, toggle, photo }) => {
    if (kind === "photo") return !!photo;
    if (kind === "preview") return toggle?.getAttribute("aria-expanded") === String(close);
    if (kind === "video") return !!youtubeVideo(href);
    if (kind === "article" || kind === "map") return webTarget(href)?.kind === kind;
    return true;
  });
  if (!matches.length) return;
  if (index === undefined && matches.length > 1)
    return kind === "photo" ? "Which one? Say “Open the second photo”." : "Which one? Say “Open the second link”.";
  const chosen = matches.at(index ?? 0);
  if (!chosen) return kind === "photo" ? "That photo isn’t on this card." : "That link isn’t on this card.";
  const { href, link, toggle, cardId } = chosen;
  if (!link.isConnected || link.href !== href || link.closest("[inert], [hidden]") ||
      link.closest<HTMLElement>("[data-card]")?.dataset.card !== cardId) return "That card changed. Try again.";
  if (kind === "photo") {
    const button = chosen.photo;
    if (!button?.isConnected || !button.offsetWidth) return "That photo changed. Try again.";
    if (button.disabled) return "That photo is still loading.";
    button.click();
    return true;
  }
  if (!readerLink(href)) return "Open this link in a new tab.";
  if (toggle && toggle.isConnected) {
    if (toggle.getAttribute("aria-expanded") === String(close)) toggle.click();
    return true;
  }
  return open(href, link.textContent?.trim().slice(0, 160));
}

// Expand the same crop, including portraits in a wide slot. Scale uniformly
// and reveal the missing edges, so faces never stretch on their way in.
function expandPhoto(photo: HTMLImageElement, origin?: HTMLImageElement) {
  if (!origin?.isConnected || !photo.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const a = origin.getBoundingClientRect(), b = photo.getBoundingClientRect();
  if (!a.width || !a.height || !b.width || !b.height) return;
  const style = getComputedStyle(origin);
  const fit = style.objectFit === "contain" ? Math.min : Math.max;
  const scale = fit(a.width / b.width, a.height / b.height);
  const w = scale * b.width, h = scale * b.height;
  const fraction = parseFloat(style.objectPosition.split(" ")[1]) / 100;
  const y = Number.isFinite(fraction) ? fraction : .5;
  const dx = a.left + a.width / 2 - (b.left + b.width / 2);
  const dy = a.top + (a.height - h) * y + h / 2 - (b.top + b.height / 2);
  const vertical = Math.max(0, (h - a.height) / scale);
  const side = Math.max(0, (w - a.width) / (2 * scale));
  const top = vertical * y, bottom = vertical - top;
  photo.animate([{
    transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
    clipPath: `inset(${top}px ${side}px ${bottom}px round ${13/scale}px)`,
  }, { transform: "none", clipPath: "inset(0px round 13px)" }],
  { duration: 245, easing: "cubic-bezier(.2,.82,.2,1)" });
}

function FullPhoto({ image, source, alt, origin }: PhotoPreview) {
  const [failed, fail] = useState(false);
  return <figure className="sl-photo-view">
    {failed ? <p role="status">This photo couldn’t load.</p> :
      // Show the exact public image already decoded in the card, uncropped.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={image.href} alt={alt} referrerPolicy="no-referrer"
        onLoad={event => expandPhoto(event.currentTarget, origin)} onError={() => fail(true)}/>}
    <figcaption>
      <a href={source.href} target="_blank" rel="noopener noreferrer">
        <span>{source.hostname.replace(/^www\./, "")}</span><ArrowUpRight size={14} aria-hidden/>
      </a>
    </figcaption>
  </figure>;
}

// One temporary layer for a link opened from a card or Saved. The source
// stays mounted, preserving its position and controls across a round trip.
export function Reader({ page, close, rail }: { page: Reading; close(): void; rail: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  const photo = "photo" in page;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // Give Space to the voice rail until a keyboard user tabs to a control.
    if (photo) el.focus({ preventScroll: true });
    return () => el.close();
  }, [photo]);
  return <><dialog ref={dialog} className="sl-modal sl-reader"
    aria-label={photo ? "Photo preview" : page.video ? "Video player" : "Web preview"}
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={event => { backdrop.current = event.target === dialog.current; }}
    onClick={event => { if (backdrop.current && event.target === dialog.current) close(); }}>
    <div className="sl-reader-frame" data-film={page.video} data-photo={photo}>
      <button type="button" className="sl-icon" aria-label="Close preview and return" onClick={close}><X size={18}/></button>
      {photo ? <FullPhoto {...page.photo}/> : <div className="sl-reader-body">
        {page.video ? <VideoPlayer url={page.url} title={page.title}/> :
          <WebView url={page.url} title={page.title} autoOpen/>}
      </div>}
    </div>
    {rail}
  </dialog><span className="sl-sheet-shade" aria-hidden/></>;
}
