import { z } from "zod";

export const capacity = 2000;
const line = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[\p{Cc}\p{Bidi_Control}]/u.test(s));

export const savedItemSchema = z.object({
  title: line(160),
  detail: line(300).optional(),
  url: line(500).refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  }).optional(),
  kind: line(40).optional(),
}).strict();
export type SavedItem = z.infer<typeof savedItemSchema>;
export function itemKey(item: SavedItem) {
  return JSON.stringify([item.title, item.detail, item.kind, item.url]);
}

const groups = [
  ["food", "dish", "dishes", "meal", "meals", "swiggy"],
  ["grocery", "groceries", "instamart"],
  ["place", "places", "maps", "restaurant", "restaurants", "cafe", "cafes", "spot", "spots"],
  ["film", "films", "movie", "movies", "shows", "watched", "netflix"],
  ["book", "books", "goodreads", "read", "reading"],
  ["music", "song", "songs", "track", "tracks", "spotify", "played", "listened"],
  ["idea", "ideas"], ["video", "videos", "youtube"], ["plan", "plans"],
  ["trip", "trips", "ride", "rides", "uber"], ["post", "posts", "instagram"],
  ["photo", "photos"], ["activity", "activities", "strava", "workouts"],
];
const filler = new Set(("the a an is are be been of from for me us my our what which when where was did do does " +
  "have had i we you should next at to in on and or by it this that those these with can could would please any all find " +
  "show tell recommend suggest search look up give want list some recently last recent before saved save " +
  "bookmarked bookmarks imported library history items viewing listening previously few weeks days months ago week weekend tonight tomorrow saturday sunday").split(" "));

function words(text: string): string[] {
  return text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
}

// Sharing requires a reference to this collection. A generic question such as
// "Where is Goa?" must not silently include private travel history.
export function matches(items: SavedItem[], query: string, count = 4): SavedItem[] {
  const tokens = new Set(words(query.slice(0, 1200)));
  if (["without", "ignore", "exclude", "not", "don", "dont", "never"].some(t => tokens.has(t))) return [];
  const named = ["saved", "bookmarked", "bookmarks", "imported", "library"].some(t => tokens.has(t)) ||
    (tokens.has("save") && tokens.has("did"));
  const history = ["netflix", "spotify", "goodreads", "instagram", "uber", "strava", "watched", "listened"].some(t => tokens.has(t));
  if (!named && !(history && (tokens.has("my") || tokens.has("i")))) return [];
  const categories = groups.filter(group => group.some(token => tokens.has(token)));
  const terms = [...tokens].filter(t => !filler.has(t) && !categories.some(g => g.includes(t)));
  if (!terms.length && !categories.length) return [];
  const found = [];
  for (const { title, detail, kind } of items) {
    const tags = words(kind ?? "");
    const text = new Set(words(title + " " + (detail ?? "")));
    if (categories.length && !categories.some(group => group.some(t => tags.includes(t) || text.has(t)))) continue;
    const score = terms.filter(t => tags.includes(t) || text.has(t)).length;
    if (terms.length && !score) continue;
    found.push({ item: { title, detail, kind }, score });
  }
  // Keep provider links, location URLs and their query parameters local.
  return found.sort((a, b) => b.score - a.score).slice(0, Math.max(0, Math.min(count, 5))).map(r => r.item);
}
