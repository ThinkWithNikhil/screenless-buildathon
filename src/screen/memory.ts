import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { PersonalContext } from "../lib/tools/preferences";
import { preferenceKey, readPreferences } from "./preferences";

export const memoryLimit = 40;
export const memoryLength = 160;
const note = z.string().trim().min(1).max(memoryLength)
  .regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]+$/u);
const item = z.strictObject({ id: z.uuid(), text: note, updatedAt: z.number().int().nonnegative() });
const collection = z.strictObject({
  items: z.array(item).max(memoryLimit), sharing: z.boolean(), shareHome: z.boolean(),
});
export type MemoryItem = z.infer<typeof item>;
type Collection = z.infer<typeof collection>;
type Command = { kind: "add"; text: string } | { kind: "forget"; text: string } |
  { kind: "list" } | { kind: "clear" };
type Pending = { kind: "add"; text: string } | { kind: "remove"; item: MemoryItem } |
  { kind: "choose"; items: MemoryItem[] } | { kind: "clear" };
type State = Collection & { pending?: Pending; error: string };
const empty: State = { items: [], sharing: false, shareHome: false, error: "" };

// Parse only an explicit memory command. Its contents stay in a local draft
// until the user confirms. Ordinary statements never become memories.
export function memoryCommand(text: string): Command | undefined {
  const command = text.trim().replace(/\s+/gu, " ").replace(/[.!?,。？！]+$/u, "")
    .replace(/^(?:hey[, ]+)?screenless[, ]+/i, "").replace(/^please[, ]+/i, "")
    .replace(/,? please$/i, "").replace(/^(?:can|could|would) you (?:please )?/i, "").trim();
  if (/^(?:(?:open|show|review|manage|list)(?: me)?(?: my| the)? (?:saved )?memor(?:y|ies)|what (?:do you remember|have you (?:remembered|memorized))(?: about me)?|what(?:’s|'s| is) in (?:your|my) memory)$/i.test(command))
    return { kind: "list" };
  if (/^(?:forget (?:everything|all)(?: (?:you know )?about me)?|(?:clear|delete|forget|erase|remove) (?:all )?(?:my |your |the )?(?:saved )?memor(?:y|ies))$/i.test(command))
    return { kind: "clear" };
  const remove = command.match(/^(?:forget(?: about| that)?|(?:delete|remove) (?:the )?memory(?: about)?)[,: ]+(.+)$/i);
  if (remove) return { kind: "forget", text: remove[1].trim() };
  const add = command.match(/^(?:remember(?:[, ]+that| this(?=[:,]))?|(?:save|add)(?: this)? (?:in|to) (?:my |your )?memory)[,: ]+(.+)$/i)
    ?? command.match(/^save (.+) (?:in|to) (?:my |your )?memory$/i);
  if (add) return { kind: "add", text: add[1].trim() };
  if (/^(?:remember|forget|memories|memory)$/i.test(command)) return { kind: "list" };
}

const normalized = (value: string) => value.normalize("NFKC").toLowerCase().trim()
  .replace(/\s+/gu, " ").replace(/[.!?。？！]+$/u, "");
const likes = /^i (?:like|love|enjoy) |^i(?: am|['’]m) (?:interested in|into) /i;

// An explicit, short interest can influence Home. Never use a project,
// free-form constraint, link, address, or the whole memory as a topic.
export function memoryInterests(items: MemoryItem[]) {
  const phrases = new Map<string, string>();
  for (const { text } of items) {
    if (!likes.test(text)) continue;
    const phrase = text.replace(likes, "").replace(/[.!。]+$/u, "").trim();
    if (phrase.length > 52 || phrase.split(/\s+/u).length > 6 ||
        !/^[\p{L}\p{M} +&'’#-]+$/u.test(phrase) || !/\p{L}/u.test(phrase) ||
        /\b(?:my|i|we|me|our|with|at|but|because|if|when|while)\b/i.test(phrase)) continue;
    if (!phrases.has(normalized(phrase))) phrases.set(normalized(phrase), phrase);
  }
  return Array.from(phrases.values());
}

const common = new Set(("a about all an and any are as at be by can could did do does for from give had has have " +
  "help her his how i in into is it know like love enjoy prefer make me my of on or our please recommend " +
  "remember should show some suggest tell that the their them they this to using us want was we what when where " +
  "which who with would you your tomorrow today tonight weekend next best good new find plan something").split(" "));
function terms(text: string) {
  const tokens = normalized(text).match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? [];
  return new Set(tokens.filter(t => t.length > 1 && !common.has(t) && /\p{L}/u.test(t)));
}

// Topic bridges are limited to explicitly stated tastes. A flight reservation
// or dinner with a friend should never accompany a generic recommendation.
const subjects = [
  "film films movie movies cinema watch", "book books reading read novel novels",
  "music song songs track tracks playlist playlists listen", "photographs photos photography camera photowalk",
  "food restaurant restaurants vegetarian vegan lunch dinner breakfast recipes meals",
  "travel trip trips holiday vacation itinerary",
].map(group => group.split(" "));
const broad = new Set(subjects.flat());
const exclusion = /\b(?:ignore|without|exclude|never|forget|don['’]?t|do not)\b/i;

// A profile is optional even when saved. Read it again at dispatch in case
// another tab just revoked sharing. A location-only request, for example,
// never needs to disclose interests, dietary constraints or other limits.
export function relevantProfile(owner: string, profile: PersonalContext | undefined, question: string) {
  if (!profile || exclusion.test(question)) return;
  try {
    const latest = readPreferences(localStorage.getItem(preferenceKey(owner))).personalContext;
    if (!latest || latest.city !== profile.city || latest.likes !== profile.likes ||
        latest.preferences !== profile.preferences) return;
  } catch { return; }
  const text = normalized(question.slice(0, 1200));
  const query = terms(text);
  const match = (value: string) => [...terms(value)].some(word => query.has(word));
  const local = /\b(?:near me|around me|nearby|here|local|my city|my area|where i live)\b/.test(text) ||
    /\b(?:weather|forecast)\b/.test(text) && !/\b(?:in|for|at)\s+\p{L}/u.test(text.replace(/\bfor (?:tonight|tomorrow|today)\b/g, ""));
  const personal = /\b(?:for me|my interests|what i like|my preferences|about me|recommend|suggest|ideas|itinerary)\b/.test(text);
  const city = local || match(profile.city) ? profile.city : "";
  const likes = personal ? profile.likes : profile.likes.split(/[,;、،，]/u).filter(match).join(",").trim();
  const limits = terms(profile.preferences);
  const related = subjects.some(group => group.some(t => query.has(t)) && group.some(t => limits.has(t)));
  const preferences = personal || match(profile.preferences) || related
    ? profile.preferences : "";
  return city || likes || preferences ? { city, likes, preferences } : undefined;
}

export function matchMemories(items: MemoryItem[], text: string): MemoryItem[] {
  if (memoryCommand(text) || exclusion.test(text)) return [];
  const query = terms(text.slice(0, 1200));
  const groups = subjects.filter(group => group.some(t => query.has(t)));
  const interests = /\b(?:my (?:hobbies|interests)|based on what you know about me)\b/i.test(text);
  return items.map(item => {
    const keys = terms(item.text);
    const preference = likes.test(item.text) || /^i (?:prefer|avoid) /i.test(item.text);
    // “Restaurant” alone cannot surface someone's reservation. A match
    // on the person or place can. Rank specific overlaps above broad tastes.
    const hits = [...keys].filter(t => query.has(t) && (preference || !broad.has(t))).length;
    const score = hits ? 2 * hits + hits / keys.size : 0;
    const topic = (interests && likes.test(item.text)) ||
      (preference && groups.some(group => group.some(t => keys.has(t))));
    return { item, score: score + Number(topic) };
  }).filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || b.item.updatedAt - a.item.updatedAt)
    .slice(0, 3).map(row => row.item);
}

function forget(items: MemoryItem[], text: string): MemoryItem[] {
  const exact = items.find(item => normalized(item.text) === normalized(text));
  if (exact) return [exact];
  const query = terms(text);
  if (!query.size) return [];
  return items.filter(item => {
    const keys = terms(item.text);
    return [...query].every(t => keys.has(t));
  });
}

const memoryKey = (owner: string) => "screenless:memory:v1:" + owner;

// Check at dispatch time too. A second tab can withdraw consent after the
// Home render but before the queued fetch. Never hand raw notes to Home.
export function sharedMemoryTopics(owner: string): string[] {
  if (!owner) return [];
  try {
    const value = localStorage.getItem(memoryKey(owner));
    if (!value) return [];
    const data = collection.parse(JSON.parse(value));
    return data.shareHome ? memoryInterests(data.items) : [];
  } catch { return []; }
}

export function createMemoryStore(owner: string) {
  const key = memoryKey(owner);
  const listeners = new Set<() => void>();
  let state = empty;
  let snapshot: string | null = null;
  let damaged = false;
  const blocked = new Set<"sharing" | "shareHome">();
  function publish(next: State) {
    state = next;
    for (const listener of listeners) listener();
  }
  function fail(error: string) {
    publish({ ...state, error });
    return false;
  }
  function sync() {
    try {
      snapshot = localStorage.getItem(key);
      const current = snapshot === null ? empty : collection.parse(JSON.parse(snapshot));
      damaged = false;
      publish({ ...current, error: "",
        sharing: !!current.items.length && current.sharing && !blocked.has("sharing"),
        shareHome: !!current.items.length && current.shareHome && !blocked.has("shareHome") });
    } catch {
      damaged = true;
      publish({ ...empty, error: "Couldn’t load memories. Check site storage or say “Clear my memories” to reset them." });
    }
  }
  // A storage event might still be queued. Recheck before every write and
  // again immediately before using either sharing permission.
  function current() {
    try { return !!owner && localStorage.getItem(key) === snapshot; }
    catch { return false; }
  }
  function commit(items: MemoryItem[], toggle?: "sharing" | "shareHome", enabled?: boolean) {
    if (damaged && items.length) return fail("Couldn’t read your memories. Say “Clear my memories” to reset them.");
    if (!current()) {
      if (toggle && !enabled) blocked.add(toggle);
      sync();
      return fail("Memories changed or storage is unavailable. Review them before trying again.");
    }
    const next: Collection = { items, sharing: !!items.length && state.sharing, shareHome: !!items.length && state.shareHome };
    if (toggle) next[toggle] = !!enabled;
    try {
      const raw = items.length ? JSON.stringify(next) : null;
      if (raw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, raw);
      snapshot = raw;
      damaged = false;
      blocked.clear();
      publish({ ...next, error: "" });
      return true;
    } catch {
      if (!enabled) {
        if (toggle) blocked.add(toggle);
        else { blocked.add("sharing"); blocked.add("shareHome"); }
        publish({ ...state, sharing: state.sharing && !blocked.has("sharing"),
          shareHome: state.shareHome && !blocked.has("shareHome"),
          error: "Couldn’t save. Sharing is paused in this tab. Allow storage and try again." });
        return false;
      }
      return fail("Couldn’t save changes. Check site storage and try again.");
    }
  }
  function put(text: string, previous?: MemoryItem) {
    const parsed = note.safeParse(text);
    if (!parsed.success) return fail("Use 1 to " + memoryLength + " characters on a single line.");
    if (state.items.some(i => i.id !== previous?.id && normalized(i.text) === normalized(parsed.data)))
      return fail("You’ve already saved this memory.");
    if (!previous && state.items.length >= memoryLimit) return fail("Remove a memory to make room for this one.");
    if (!previous && !globalThis.crypto?.randomUUID) return fail("Use a secure browser to save memories.");
    const record = { id: previous?.id ?? crypto.randomUUID(), text: parsed.data, updatedAt: Date.now() };
    return commit([record, ...state.items.filter(i => i.id !== record.id)]);
  }
  function matches(original: MemoryItem) {
    return state.items.some(i => i.id === original.id && i.text === original.text && i.updatedAt === original.updatedAt);
  }
  function remove(original: MemoryItem) {
    if (!matches(original)) return fail("This memory has changed. Review it and try again.");
    return commit(state.items.filter(i => i.id !== original.id));
  }
  function cancel() {
    if (state.pending || state.error && !damaged) publish({ ...state, pending: undefined, error: "" });
  }
  function command(text: string) {
    const intent = memoryCommand(text);
    if (!intent) return false;
    if (!current()) sync();
    cancel();
    if (intent.kind === "list") return true;
    if (intent.kind === "forget") {
      const found = forget(state.items, intent.text);
      if (found.length === 1) publish({ ...state, error: "", pending: { kind: "remove", item: found[0] } });
      else if (found.length) publish({ ...state, error: "", pending: { kind: "choose", items: found } });
      else fail("No matching memory. Choose one below or try a different phrase.");
    } else if (intent.kind === "clear") {
      if (state.items.length || damaged) publish({ ...state, error: "", pending: { kind: "clear" } });
    } else {
      publish({ ...state, error: "", pending: { kind: "add", text: intent.text } });
    }
    return true;
  }
  function confirm(text?: string) {
    const { pending } = state;
    if (pending?.kind === "add") return put(text ?? pending.text);
    if (pending?.kind === "remove") return remove(pending.item);
    if (pending?.kind === "clear") return commit([]);
    return false;
  }
  function toggle(field: "sharing" | "shareHome", enabled: boolean) {
    return !!state.items.length && commit(state.items, field, enabled);
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    function changed(event: StorageEvent) { if (event.key === key || event.key === null) sync(); }
    window.addEventListener("storage", changed);
    sync();
    return () => { listeners.delete(listener); window.removeEventListener("storage", changed); };
  }
  return {
    subscribe, getSnapshot: () => state, getServerSnapshot: () => empty,
    actions: {
      command, confirm, cancel, remove, clear: () => commit([]),
      edit: (original: MemoryItem, text: string) => matches(original) ? put(text, original) :
        fail("This memory has changed. Review it and try again."),
      setSharing: (enabled: boolean) => toggle("sharing", enabled),
      setShareHome: (enabled: boolean) => toggle("shareHome", enabled),
      recall: (text: string) => state.sharing && current() ? matchMemories(state.items, text).map(i => i.text) : [],
    },
  };
}

export function useMemory(owner: string) {
  const store = useMemo(() => createMemoryStore(owner), [owner]);
  const data = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { owner, ...data, ...store.actions };
}
export type Memory = ReturnType<typeof useMemory>;
