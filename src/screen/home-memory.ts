import type { SavedItem } from "@/saved/data";
type Input = {
  owner: string;
  settings: { prefs: { personalContext?: { likes?: string } } };
  saved: { owner?: string; items: SavedItem[] };
  workspace: { recent: { id: string; updatedAt: number }[] };
  spaces: { entries: { id: string; heading?: string; count?: number }[] };
};

export type HomeMemory = {
  resume?: { id: string; updatedAt: number; heading?: string; count?: number };
  saved?: { label: string; items: SavedItem[]; total: number };
  interest?: string;
};

const collections = new Map(Object.entries({
  place: "places", idea: "ideas", film: "films", book: "books", music: "tracks",
  video: "videos", plan: "plans", activity: "activities", trip: "trips",
  post: "posts", photo: "photos", grocery: "groceries", food: "food",
}));

// Use the local calendar day, including on days with a daylight-saving change.
// Refreshing, speaking or a timer ticking should not reshuffle the collection.
function dayNumber(date: Date) {
  return Math.abs(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000) || 0;
}

export function dailyTopic(likes: string, date = new Date()) {
  // Callers supply only explicitly chosen interests. Free-form constraints,
  // voice transcripts and connected account records are never interests.
  const phrases = likes.split(/[,;、،，]/u).map(part => part.trim())
    .filter(part => part.length <= 52 && /\p{L}/u.test(part) &&
      /^[\p{L}\p{N}\p{M} +&'’#-]+$/u.test(part));
  return phrases.length ? phrases[dayNumber(date) % phrases.length] : undefined;
}

const words = (value: string) => value.normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{M}\p{N}+#]+/gu, " ").trim();

export type RelatedWork =
  | { kind: "continue"; title: string; id: string }
  | { kind: "saved"; title: string };

const generic = new Set(("and the that this for with from our your team work event meeting plan plans planning " +
  "call chat sync review check notes agenda project catch weekly monthly daily update kickoff discussion " +
  "today tomorrow next week monday tuesday wednesday thursday friday saturday sunday").split(" "));
const terms = (title: string) => new Set(words(title).split(" ").filter(term =>
  term.length >= 3 && /\p{L}/u.test(term) && !generic.has(term)));

// Only compare visible titles. A shared personal name, weekday or broad
// meeting label is insufficient. A tie goes to the most recent space.
export function relatedWork(event: string, { owner, saved, workspace, spaces }: Omit<Input, "settings">): RelatedWork | undefined {
  const subject = terms(event);
  if (subject.size < 2) return;
  let best: RelatedWork | undefined;
  let bestScore = 0;
  function consider(item: RelatedWork) {
    const candidate = terms(item.title);
    let hits = 0;
    for (const term of candidate) if (subject.has(term)) hits++;
    if (hits < 2) return;
    const score = 2 * hits / (subject.size + candidate.size);
    if (score >= .6 && score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  const headings = new Map(spaces.entries.map(entry => [entry.id, entry.heading]));
  for (const { id } of workspace.recent) {
    const title = headings.get(id);
    if (title) consider({ kind: "continue", id, title });
  }
  if (saved.owner === owner) {
    for (const { title } of saved.items) consider({ kind: "saved", title });
  }
  return best;
}

function savedSelection(library: SavedItem[], hour: number, day: number, interest?: string) {
  const timely = hour < 5 || hour >= 21 ? ["book", "film", "music"] :
    hour < 11 ? ["activity", "plan", "music"] :
    hour < 15 ? ["food", "place", "grocery"] :
    hour < 18 ? ["place", "idea", "plan"] : ["food", "film", "music"];
  const match = interest && " " + words(interest) + " ";
  const groups = new Map<string, { relevant: SavedItem[]; rest: SavedItem[] }>();
  const seen = new Set<string>();
  for (const item of library) {
    const kind = item.kind?.toLowerCase() ?? "";
    // Imports can contain a row for every play or trip. A single title
    // shouldn't occupy all the slots or skew the collection weighting.
    const key = kind + "\n" + item.title.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const group = groups.get(kind) ?? { relevant: [], rest: [] };
    const relevant = match && (" " + words([kind, collections.get(kind), item.title, item.detail].join(" ")) + " ").includes(match);
    (relevant ? group.relevant : group.rest).push(item);
    groups.set(kind, group);
  }

  // Choose one coherent collection when possible. An explicit match takes
  // priority over the hour. Cap frequency so a large import can't dominate.
  const ranked = Array.from(groups, ([kind, { relevant, rest }]) => ({
    relevant, rest,
    score: (relevant.length ? 8 : 0) + (timely.includes(kind) ? 4 : 0) +
      Math.min(3, relevant.length + rest.length),
  })).sort((a, b) => b.score - a.score);
  const items: SavedItem[] = [];
  for (const group of ranked) {
    for (const bucket of [group.relevant, group.rest]) {
      const n = Math.min(3 - items.length, bucket.length);
      const start = bucket.length > n ? day % bucket.length : 0;
      for (let i = 0; i < n; i++) items.push(bucket[(start + i) % bucket.length]);
    }
    if (items.length === 3) break;
  }
  const kind = items[0]?.kind?.toLowerCase();
  const name = kind && collections.get(kind);
  const same = items.length > 1 && items.every(item => item.kind?.toLowerCase() === kind);
  return { label: name && same ? "Saved " + name : "From Saved", items, total: library.length };
}

// This is a local projection, never model context. Saved links and private
// notes stay on the device. Clearing the inputs clears the projection too.
export function homeMemory({ owner, settings, saved, workspace, spaces }: Input, now = new Date()): HomeMemory {
  const result: HomeMemory = {};
  const day = dayNumber(now);
  const interest = dailyTopic(settings.prefs.personalContext?.likes ?? "", now);
  if (interest) result.interest = interest;
  if (saved.items.length && (saved.owner === undefined || owner === saved.owner)) {
    result.saved = savedSelection(saved.items, now.getHours(), day, interest);
  }
  // The workspace confirms which threads still exist. Never use a cloud
  // title here, since it may contain the user's spoken prompt.
  const newest = workspace.recent[0];
  if (newest) {
    const { id, updatedAt } = newest;
    const preview = spaces.entries.find(entry => entry.id === id);
    result.resume = { id, updatedAt, heading: preview?.heading, count: preview?.count };
  }
  return result;
}
