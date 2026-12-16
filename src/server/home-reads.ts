import { readBody } from "./input";

export type HomeRead = {
  title: string;
  url: string;
  description: string;
  date: string;
  kind: "regional" | "popular" | "featured" | "anniversary" | "discovery";
  imageUrl?: string;
  imageSource?: string;
  topic?: string;
  publishedAt?: string;
  evidence?: "paper" | "reference" | "article";
  presentation?: "feature" | "regular" | "compact";
  batch?: string;
  country?: string;
  rank?: number;
  year?: number;
};

const wikipedia = "https://en.wikipedia.org";
const regionalLimit = 20; // MediaWiki's maximum number of intro extracts per request.
const day = 86400000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const datePath = (date: string) => date.replaceAll("-", "/");
const regions = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};
const rows = (value: unknown) => Array.isArray(value) ? value.slice(0, 1000).map(object) : [];
const rank = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 1000;

// Unsolicited Home suggestions should be safe to glance at in public.
const avoid = /\b(?:nude|nudity|erotic|porn\w*|xxx|sex(?:ual)?|rape|abuse|suicide|assault|hostage|massacre|terror(?:ism|ists?)?|murder\w*|kill(?:ing|ed|er)s?|deadly|shooting|bombing|beheading|assassination|disambiguation)\b/i;
const unsafe = /[<>\\\p{Cc}\p{Cs}\p{Bidi_Control}]|https?:|javascript:|www\.|&(?:#\d+|\w+);/iu;
function titleOf(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 120 || unsafe.test(raw)) return;
  const title = raw.replaceAll("_", " ").trim().normalize("NFC");
  if (title.length < 2 || !/\p{L}/u.test(title) || /[|:#/?[\]{}%]/.test(title) ||
      /^(?:\.|main page$|deaths in |list of |lists of |wikipedia$)/i.test(title) || avoid.test(title)) return;
  return title;
}

// MediaWiki's sentence limit can split at initials. Ask for a bounded
// plaintext intro instead and only use a complete, card-sized opening.
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
function opening(extract: string) {
  if (!extract) return;
  const intro = extract.trimStart();
  const sentence = sentences.segment(intro).containing(0)?.segment.trim();
  if (!sentence || sentence.length < 30 || sentence.length > 220 ||
      !/[^.][.!?]$/.test(sentence) || /\b(?:[A-Z]|Dr|Mr|Ms|Mrs|St|Prof|Rev|Lt|Gen|lit|e\.g|i\.e)\.$/.test(sentence) ||
      /[\[\]…]|\.\.\./.test(sentence) || sentence.split("(").length !== sentence.split(")").length ||
      unsafe.test(sentence)) return;
  return sentence;
}

// Allow only a Wikimedia Commons thumbnail tied to its own file page.
// Remote embeds, non-free local covers, tracking parameters and SVGs stay out.
export function commonsImage(thumbnail: unknown) {
  const {source, width, height} = object(thumbnail);
  if (typeof source !== "string" || source.length > 1024 ||
      typeof width !== "number" || typeof height !== "number" ||
      !Number.isFinite(width) || !Number.isFinite(height) ||
      width < 200 || height < 110 || width > 1600 || height > 2400 ||
      width / height < .42 || width / height > 3) return {};
  let canonical: string;
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" || !["thumb.wikimedia.org","upload.wikimedia.org"].includes(url.hostname) ||
        url.port || url.username || url.password || url.hash || /[\\\s\p{Cc}]/u.test(source) ||
        [...url.searchParams.keys()].some(key => !["utm_source","utm_campaign","utm_content"].includes(key))) return {};
    canonical = "https://upload.wikimedia.org" + url.pathname;
  } catch { return {}; }
  const path = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/thumb\/([a-f0-9])\/\1[a-f0-9]\/([^/?#\\]+\.(?:jpe?g|png|webp))\/\d{2,4}px-\2$/iu.exec(canonical);
  if (!path || /%(?:25|2f|5c|3f|23|00|0d|0a)/i.test(source) || /[\s\p{Cc}<>]/u.test(source)) return {};
  try {
    const file = decodeURIComponent(path[2]);
    if (avoid.test(file.replaceAll("_"," ")) || unsafe.test(file)) return {};
    return { imageUrl: canonical, imageSource: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(file) };
  } catch { return {}; }
}

function article(raw: unknown, label: unknown, meta: Omit<HomeRead, "title" | "url" | "description">,
  extract?: unknown, thumbnail?: unknown): HomeRead[] {
  const title = titleOf(raw);
  const intro = typeof extract === "string" ? extract.slice(0, 320) : "";
  // Screen the subject even if the full opening won't fit and only the label is shown.
  if (!title || avoid.test(intro) ||
      (typeof label === "string" && (label.length > 300 || unsafe.test(label) || avoid.test(label)))) return [];
  const text = opening(intro) ?? label;
  if (typeof text !== "string") return [];
  const description = text.trim().replace(/\s+/g, " ");
  if (description.length < 5 || description.length > 240 || description === title) return [];
  // Rebuild the article and credit links independently of any feed links.
  const url = wikipedia + "/wiki/" + encodeURIComponent(title.replaceAll(" ", "_"));
  return [{ ...meta, title, description, url, ...commonsImage(thumbnail) }];
}

async function json(url: string, limit: number, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Screenless/1.0 (https://screenless.example.com)" },
    signal, redirect: "error", cache: "no-store", credentials: "omit",
  });
  if (!response.ok) throw Error("Feed unavailable");
  const text = await readBody(response, "application/json", limit);
  if (typeof text !== "string") throw Error("Invalid feed");
  return object(JSON.parse(text));
}

// The featured feed includes the previous day's most-read articles and a
// selection of historical events. Keep the measurement date with its rank.
async function daily(date: string, signal: AbortSignal) {
  const feed = await json(wikipedia + "/api/rest_v1/feed/featured/" + datePath(date), 1024 * 1024, signal);
  const featured = object(feed.tfa);
  const top = object(feed.mostread);
  const measured = typeof top.date === "string" ? top.date.replace(/Z$/, "") : "";
  const popular = measured === isoDay(Date.parse(date) - day)
    ? rows(top.articles).flatMap(page => rank(page.rank)
      ? article(page.title, page.description, { kind: "popular", rank: page.rank, date: measured }, page.extract, page.thumbnail) : [])
    : [];
  const events = rows(feed.onthisday).flatMap(event => {
    const year = event.year;
    if (typeof year !== "number" || !Number.isInteger(year) || year <= 0 || year >= Number(date.slice(0, 4))) return [];
    return article(rows(event.pages)[0]?.title, event.text, { kind: "anniversary", date, year });
  });
  return [...article(featured.title, featured.description, { kind: "featured", date }, featured.extract, featured.thumbnail),
    ...events.slice(0, 16), ...popular.slice(0, 36)];
}

// The country list spans projects and languages. Only English Wikipedia
// articles have an in-app reader here. Preserve their original overall rank.
async function regional(country: string, date: string, signal: AbortSignal) {
  const top = await json("https://wikimedia.org/api/rest_v1/metrics/pageviews/top-per-country/" +
    country + "/all-access/" + datePath(date), 320 * 1024, signal);
  const result = rows(top.items)[0];
  const [year, month, day] = date.split("-");
  if (!result || result.country !== country || result.access !== "all-access" ||
      result.year !== year || result.month !== month || result.day !== day) return [];
  const titles = new Map<string, number>();
  let size = 0;
  for (const row of rows(result.articles)) {
    if (row.project !== "en.wikipedia" || !rank(row.rank)) continue;
    const title = titleOf(row.article);
    if (!title || titles.has(title)) continue;
    size += encodeURIComponent(title).length + 3;
    if (size > 1700) break;
    titles.set(title, row.rank);
    // The API orders pages by ID before limiting extracts. Send the top 20
    // only so every regional result has a chance at a useful introduction.
    if (titles.size === regionalLimit) break;
  }
  if (!titles.size) return [];
  // One batch of short labels and intros. No per-article fan-out or search terms.
  const query = new URLSearchParams({ action: "query", format: "json", formatversion: "2",
    prop: "description|extracts|pageimages", pilicense: "free", pithumbsize: "640", pilimit: "20", explaintext: "1", exintro: "1", exlimit: String(regionalLimit), exchars: "360",
    titles: Array.from(titles.keys()).join("|") });
  const data = await json(wikipedia + "/w/api.php?" + query, 128 * 1024, signal);
  return rows(object(data.query).pages).flatMap(page => {
    const rank = titles.get(titleOf(page.title) ?? "");
    if (!rank || page.ns !== 0 || "missing" in page || "invalid" in page) return [];
    return article(page.title, page.description, { kind: "regional", rank, country, date }, page.extract, page.thumbnail);
  }).sort((a, b) => a.rank! - b.rank!).slice(0, regionalLimit);
}

// Cache only public rows, not incoming requests or promises tied to a
// Worker's request context. A failed feed cannot erase the other source.
const cache = new Map<string, { until: number; items: HomeRead[] }>();
async function cached(key: string, signal: AbortSignal, load: () => Promise<HomeRead[]>) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.items;
  const items = await load().catch(() => []);
  if (!signal.aborted) {
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    cache.set(key, { until: Date.now() + (items.length ? 3 * 3600000 : 120000), items });
  }
  return items;
}

export async function homeReads(region: string | null, signal: AbortSignal, now = Date.now()) {
  signal.throwIfAborted();
  const date = isoDay(now);
  const measured = isoDay(now - day);
  const country = region && /^[A-Z]{2}$/.test(region) && region !== "ZZ" && regions.of(region) ? region : undefined;
  const stop = new AbortController();
  const bounded = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(9000)]);
  // Country labels take a second fetch. Give those extra time if the global
  // feed wins, but don't hold up an already useful regional collection.
  let grace: ReturnType<typeof setTimeout> | undefined;
  async function collect(key: string, load: () => Promise<HomeRead[]>) {
    const items = await cached(key, bounded, load);
    if (country && items.length && grace === undefined) {
      const ready = items.length >= 6 && items[0].kind === "regional";
      grace = setTimeout(() => stop.abort(), ready ? 180 : 1500);
    }
    return items;
  }
  const [nearby, worldwide] = await Promise.all([
    country ? collect(country + measured, () => regional(country, measured, bounded)) : [],
    collect(date, () => daily(date, bounded)),
  ]).finally(() => clearTimeout(grace));
  signal.throwIfAborted();
  const seen = new Set<string>();
  return [...nearby, ...worldwide].filter(item => {
    if (seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
}

// Explicit topics are the only strings forwarded to public research services.
// A change of account, calendar title or memory cannot alter these queries.
export async function topicPages(topic: string, date: string, signal: AbortSignal): Promise<HomeRead[]> {
  const query = new URLSearchParams({
    action: "query", generator: "search", gsrsearch: topic, gsrnamespace: "0", gsrlimit: "6",
    format: "json", formatversion: "2", prop: "description|extracts|pageimages",
    pilicense: "free", pithumbsize: "640", pilimit: "6", explaintext: "1",
    exintro: "1", exlimit: "6", exchars: "360",
  });
  const data = await json(wikipedia + "/w/api.php?" + query, 96 * 1024, signal);
  if (data.error) throw Error("Public articles unavailable");
  return rows(object(data.query).pages).filter(p => p.ns === 0 && !("missing" in p || "invalid" in p))
    .sort((a,b) => Number(a.index) - Number(b.index)).flatMap(page =>
      article(page.title, page.description, { kind: "discovery", evidence: "reference", date, topic },
        page.extract, page.thumbnail)).slice(0, 6);
}
