import { publicLink } from "./tools/visual-search";

type Point = { lat: number; lon: number };
export type MapLocation = Point & { zoom: number; marker?: Point };
type Target = { href: string; host: string } & (
  | { kind: "link"; frame?: string }
  | { kind: "article"; article: string; api: string }
  | { kind: "map"; location: MapLocation }
  | { kind: "form"; frame: string }
);

function point(lat?: string | null, lon?: string | null): Point | undefined {
  const decimal = /^-?\d{1,3}(?:\.\d{1,12})?$/;
  if (lat && lon && decimal.test(lat) && decimal.test(lon) && Math.abs(+lat) <= 85.05112878 && Math.abs(+lon) <= 180)
    return { lat: +lat, lon: +lon };
}

function mapLocation({ pathname, searchParams: params, hash }: URL): MapLocation | undefined {
  if (pathname === "/export/embed.html") {
    if (params.has("layer") && params.get("layer") !== "mapnik") return;
    const box = params.get("bbox")?.split(",");
    if (box?.length !== 4) return;
    const sw = point(box[1], box[0]), ne = point(box[3], box[2]);
    if (!sw || !ne || sw.lat >= ne.lat || sw.lon >= ne.lon) return;
    const pin = params.get("marker")?.split(",");
    const marker = pin && point(pin[0], pin[1]);
    if (pin && (!marker || pin.length !== 2)) return;
    const span = Math.max((ne.lon - sw.lon) / 360, projectedY(sw.lat) - projectedY(ne.lat));
    return { lat: (sw.lat + ne.lat) / 2, lon: (sw.lon + ne.lon) / 2, marker,
      zoom: Math.max(1, Math.min(19, Math.floor(-Math.log2(span)))) };
  }
  if (pathname !== "/") return;
  const marker = point(params.get("mlat"), params.get("mlon"));
  if ((params.has("mlat") || params.has("mlon")) && !marker) return;
  if (!hash) return marker && { ...marker, marker, zoom: 15 };
  const match = /^#map=(\d{1,2})\/([^/]+)\/([^/&]+)$/.exec(hash);
  const center = match && point(match[2], match[3]);
  if (match && center && +match[1] >= 1 && +match[1] <= 19) return { ...center, marker, zoom: +match[1] };
}

// Only known public, read-only destinations. Even a syntactically public
// hostname could resolve to a private network. No arbitrary frame targets.
const reading = new Map([
  ["docs.python.org", /^\/3\/(?:[a-z0-9._-]+\/)*[a-z0-9._-]+\.html$/i],
  ["www.rfc-editor.org", /^\/rfc\/rfc\d{1,6}(?:\.html|\.txt)?$/],
  ["www.gutenberg.org", /^\/files\/(\d{1,7})\/\1-h\/\1-h\.html?$/],
  ["paulgraham.com", /^\/[a-z0-9_-]+\.html$/i],
  ["www.paulgraham.com", /^\/[a-z0-9_-]+\.html$/i],
]);

export function isolatedFrame(target?: Target) {
  if (!target || target.kind === "article" || target.kind === "map" || !target.frame ||
      typeof HTMLIFrameElement === "undefined" || !("credentialless" in HTMLIFrameElement.prototype)) return;
  return {
    credentialless: "",
    sandbox: target.kind === "form" ? "allow-forms allow-scripts" : "",
    referrerPolicy: "no-referrer" as const,
    allow: "camera 'none'; microphone 'none'; geolocation 'none'; payment 'none'; clipboard-read 'none'; clipboard-write 'none'",
    src: target.frame,
  };
}

export function canPreview(target?: Target) {
  return target?.kind === "article" || target?.kind === "map" || !!isolatedFrame(target);
}

// Reconstruct each endpoint from a fixed origin and provider-specific fields.
export function webTarget(value: unknown): Target | undefined {
  const url = publicLink(value);
  if (!url || typeof value !== "string" || /[\s\\\p{Cc}\p{Bidi_Control}]/u.test(value) ||
      !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value) || url.hostname.includes("..")) return;
  const { href, hostname: host, pathname } = url;
  const link = { kind: "link" as const, href, host };

  const wiki = /^([a-z]{2,3}(?:-[a-z]{2,10})?|simple)(?:\.m)?\.wikipedia\.org$/.exec(host);
  if (wiki && pathname.startsWith("/wiki/") && !url.search) {
    let article: string;
    try { article = decodeURIComponent(pathname.slice(6)).replaceAll("_", " ").trim(); }
    catch { return link; }
    if (!article || article.length > 255 || /[|:#<>\[\]{}\\\p{Cc}\p{Bidi_Control}]/u.test(article)) return link;
    const api = new URL("https://" + wiki[1] + ".wikipedia.org/w/api.php");
    api.search = new URLSearchParams({ action: "query", format: "json", formatversion: "2", origin: "*",
      prop: "extracts", explaintext: "1", exintro: "1", exchars: "1200", redirects: "1", titles: article }).toString();
    return { kind: "article", href, host, article, api: api.href };
  }
  if (host === "www.openstreetmap.org" || host === "openstreetmap.org") {
    const location = mapLocation(url);
    if (location) return { kind: "map", href, host, location };
  }
  if (host === "docs.google.com" && /^\/forms\/d\/e\/[A-Za-z0-9_-]{20,160}\/viewform\/?$/.test(pathname) &&
      !url.hash && [...url.searchParams.keys()].every(key => key === "usp" || key === "embedded")) {
    const form = url.origin + pathname.replace(/\/$/, "");
    return { kind: "form", href: form, host, frame: form + "?embedded=true" };
  }
  if (reading.get(host)?.test(pathname) && !url.search && !/\b(?:login|logout|signin|account|auth|admin|password)\b/i.test(pathname))
    return { ...link, frame: url.origin + pathname };
  return link;
}

// Normalized Web Mercator. Only request the visible raster tiles. Zooming
// never changes the center, and a marker stays attached to its coordinates.
function projectedY(lat: number) {
  return (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
}

export function project({ lat, lon }: Point) {
  return { x: (lon + 180) / 360, y: projectedY(lat) };
}

export function mapTiles(center: { x: number; y: number }, zoom: number, width: number, height: number) {
  const tiles = [];
  const n = 2 ** zoom;
  const left = Math.round(center.x * 256 * n - width / 2), top = Math.round(center.y * 256 * n - height / 2);
  if (width > 0 && height > 0) {
    for (let y = Math.max(0, Math.floor(top / 256)); y < Math.min(n, Math.ceil((top + height) / 256)); y++) {
      for (let x = Math.floor(left / 256); x < Math.ceil((left + width) / 256); x++) {
        tiles.push({ x: x * 256 - left, y: y * 256 - top, id: zoom + "/" + ((x % n + n) % n) + "/" + y });
      }
    }
  }
  return { left, top, tiles };
}

export async function articleText(target: Extract<Target, { kind: "article" }>, signal: AbortSignal) {
  const result = await fetch(target.api, { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal });
  if (!result.ok) return;
  const page = (await result.json())?.query?.pages?.[0];
  if (page?.ns !== 0 || typeof page.extract !== "string") return;
  return page.extract.trim().slice(0, 2000) || undefined;
}
