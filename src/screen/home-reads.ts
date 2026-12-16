import { useEffect, useMemo, useState } from "react";
import { publicLink } from "@/lib/tools/visual-search";
import { webTarget } from "@/lib/web-target";
import type { HomeRead } from "@/server/home-reads";
import { attentionKey, type Attention } from "./attention";

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const regions = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
const words = (value: string) => value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
const ignore = new Set(["with", "your", "from", "what", "the", "this", "that", "about", "best", "into", "more", "today",
  "and", "for", "how", "which", "have", "when", "you", "new", "day", "will", "who", "are", "now", "near", "work",
  "notes", "meeting", "event", "review", "check", "project", "report", "latest", "update", "analysis", "overview",
  "draft", "agenda", "tomorrow", "yesterday", "team", "first", "second", "third", "guide", "online", "summary"]);
const terms = (value: string) => words(value).filter(word => word.length >= 3 && /\p{L}/u.test(word) && !ignore.has(word));

function provenance(row: HomeRead) {
  const date = shortDate.format(Date.parse(row.date));
  const place = row.rank ? "#" + row.rank + " most read" : "Most read";
  switch (row.kind) {
    case "discovery": {
      const published = row.publishedAt && /^\d{4}-\d\d-\d\d$/.test(row.publishedAt) && Number.isFinite(Date.parse(row.publishedAt))
        ? shortDate.format(Date.parse(row.publishedAt)) + ", " + row.publishedAt.slice(0, 4) : undefined;
      return [row.topic, row.evidence === "paper" && "Paper", published].filter(Boolean).join(" · ");
    }
    case "regional": {
      if (typeof row.country !== "string" || !/^[A-Z]{2}$/.test(row.country)) return;
      const region = regions.of(row.country);
      return region && place + " in " + region + " · " + date;
    }
    case "popular": return place + " · " + date;
    case "featured": return "Featured article · " + date;
    case "anniversary": return "On " + date + (row.year ? ", " + row.year : "");
  }
}

// Only paired, source-attributed public photos can make an unsolicited request.
// Wikimedia supplies the credit and license on its canonical file page.
export function homePhoto(row: HomeRead) {
  const image = publicLink(row.imageUrl), source = publicLink(row.imageSource);
  if (!image || !source || image.search || image.hash || source.search || source.hash ||
      image.hostname !== "upload.wikimedia.org" || source.hostname !== "commons.wikimedia.org" ||
      /%(?:25|2f|5c|3f|23|00|0d|0a)/i.test(image.pathname)) return;
  const path = /^\/wikipedia\/commons\/thumb\/([a-f0-9])\/\1[a-f0-9]\/([^/?#\\]+\.(?:jpe?g|png|webp))\/\d{2,4}px-\2$/iu.exec(image.pathname);
  if (!path) return;
  try {
    if (decodeURIComponent(source.pathname) !== "/wiki/File:" + decodeURIComponent(path[2])) return;
  } catch { return; }
  return { src: image.href, source: source.href };
}

// The server returns the same public pool to everyone in a region. Matching
// against interests, saved city and the current user's items happens here.
export function selectReads(pool: HomeRead[], personal: Pick<Attention, "title">[], hidden: string[], prefs: {
  day: string; period: string; city?: string; likes?: string; topic?: string;
}): Attention[] {
  const topics = new Set(terms([prefs.likes, prefs.topic].join(" ")));
  const city = words(prefs.city?.split(",")[0] ?? "").join(" ");
  const titles = new Set(personal.map(row => words(row.title).join(" ")));
  const related = new Set(personal.flatMap(row => terms(row.title)));
  const seen = new Set<string>();
  const urls = new Set<string>();
  const choices = [];
  for (const row of pool) {
    const id = attentionKey("article\n" + row.url);
    if (hidden.includes(id) || urls.has(row.url)) continue;
    const title = words(row.title).join(" ");
    if (!title || seen.has(title) || titles.has(title)) continue;
    const context = provenance(row);
    if (!context) continue;
    seen.add(title);
    urls.add(row.url);
    const text = title + " " + words(row.description).join(" ");
    const local = city.length >= 3 && (" " + text + " ").includes(" " + city + " ");
    const tokens = new Set(terms(text));
    const matches = [...tokens].filter(t => topics.has(t)).length;
    const links = [...tokens].filter(t => related.has(t) && t.length >= 5).length;
    const fit = (local ? 30 : 0) + Math.min(matches, 3) * 12 + Math.min(links, 3) * 5;
    const regional = row.kind === "regional";
    // Rotate among well-ranked peers within the day. Never reshuffle on a clock tick.
    const variation = parseInt(attentionKey([prefs.day, prefs.period, id].join("/")), 36) % 100;
    const summary = row.description.length >= 65 && /[.!?]$/.test(row.description);
    // A rotation must never put a worldwide curiosity ahead of a real local match.
    const tier = row.kind === "discovery" ? 5 : local ? 4 : matches ? 3 : links ? 2 : regional ? 1 : 0;
    const priority = fit + (regional ? 2 : 0) + (summary ? 2 : 0) + variation / 10 - Math.min(row.rank ?? 1, 100) / 12;
    const photo = homePhoto(row);
    const host = publicLink(row.url)?.hostname;
    const item: Attention = { kind: "article", reading: row.kind, id, url: row.url, title: row.title, reason: row.description,
      context, source: !host || host === "en.wikipedia.org" ? "Wikipedia" : host.replace(/^www\./, ""),
      score: row.kind === "discovery" ? 36 : fit ? 21 : regional ? 17 : 11, ...(photo && { photo }),
      ...(["feature", "regular", "compact"].includes(row.presentation ?? "") && { presentation: row.presentation }) };
    choices.push({ item, priority, tier, kind: row.kind });
  }
  choices.sort((a, b) => b.tier - a.tier || b.priority - a.priority);
  // One lead per source before repeating any section of the daily feed.
  const kinds = new Set<string>();
  const first = choices.filter(row => {
    if (kinds.has(row.kind)) return false;
    kinds.add(row.kind);
    return true;
  });
  return first.concat(choices.filter(row => !first.includes(row))).slice(0, 6).map(row => row.item);
}

export function usePicks(pool: HomeRead[], titleKey: string, hidden: string[], day: string, period: string,
  city?: string, likes?: string, topic?: string) {
  return useMemo(() => selectReads(pool, titleKey.split("\n").map(title => ({ title })), hidden,
    { day, period, city, likes, topic }), [pool, titleKey, hidden, day, period, city, likes, topic]);
}

export function readPool(value: unknown, now: number, topics: string[] = []) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).filter((row): row is HomeRead => {
    if (!row || (row.kind === "discovery" ? !topics.includes(row.topic) || !publicLink(row.url) :
        !["regional", "popular", "anniversary", "featured"].includes(row.kind) ||
        typeof row.url !== "string" || !row.url.startsWith("https://en.wikipedia.org/wiki/") ||
        webTarget(row.url)?.kind !== "article") ||
        ![row.title, row.description].every(text => typeof text === "string" && text.trim() &&
          text.length <= 500 && !/[<>\p{Cc}\p{Bidi_Control}]/u.test(text)) ||
        typeof row.date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(row.date) ||
        (row.kind === "regional" && (typeof row.country !== "string" || !/^[A-Z]{2}$/.test(row.country))) ||
        (row.year !== undefined && !Number.isSafeInteger(row.year)) ||
        (row.rank !== undefined && !(Number.isSafeInteger(row.rank) && row.rank > 0))) return false;
    const dt = Date.parse(row.date);
    return dt <= now && now - dt < 5 * 86400000 && new Date(dt).toISOString().startsWith(row.date);
  });
}

const emptyPool: HomeRead[] = [];
type Batch = { key: string; items: HomeRead[]; retry: number; expires: number };
export type ReadCache = { batch?: Batch };
export function useReads(owner: string, day: string, enabled: boolean, covered: boolean, now: number, cache?: ReadCache) {
  const key = JSON.stringify([owner, day]);
  const [batch, setBatch] = useState<Batch | undefined>(() => cache?.batch);
  const [retry, refresh] = useState(0);
  const expired = !!batch && batch.expires <= now;
  const current = enabled && batch?.key === key && batch.retry === retry && !expired ? batch.items : undefined;
  const loaded = !!current?.length;
  useEffect(() => {
    if (!enabled || covered || loaded) return;
    let controller: AbortController | undefined;
    let disposed = false;
    async function load() {
      if (document.hidden || controller || disposed) return;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 12000);
      let items: HomeRead[] = [];
      try {
        const response = await fetch("/api/home/reads", { headers: { "X-Screenless-Owner": owner },
          signal: controller.signal, cache: "no-store", redirect: "error" });
        if (response.ok) items = readPool((await response.json())?.items, Date.now());
      } catch { /* The user can still use local actions and connected apps. */ }
      finally {
        clearTimeout(timeout);
        controller = undefined;
        if (!disposed) {
          const expires = Date.now() + (items.length ? 3 * 3600000 : 300000);
          if (cache && items.length) cache.batch = { key, items, retry: 0, expires };
          setBatch({ key, items, retry, expires });
        }
      }
    }
    const timer = setTimeout(load, 60);
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", load);
      controller?.abort();
    };
  }, [owner, enabled, covered, loaded, expired, key, retry, cache]);
  return { pool: current ?? emptyPool, loading: enabled && !current, failed: enabled && current?.length === 0,
    retry: () => refresh(n => n + 1) };
}
