import { z } from "zod";
import { capacity, itemKey, matches, savedItemSchema, type SavedItem } from "./data";

const schema = z.object({ sharing: z.boolean(), items: z.array(savedItemSchema).max(capacity) });
type Collection = z.infer<typeof schema>;
const empty = { items: [] as SavedItem[], sharing: false, error: "" };

export function createSavedStore(owner: string) {
  const key = "screenless:saved:v1:" + owner;
  let state = empty;
  const listeners = new Set<() => void>();

  function publish(data: Collection, error = "") {
    state = { ...data, error };
    listeners.forEach(listener => listener());
  }
  function read() {
    try {
      const value = localStorage.getItem(key);
      return value === null ? empty : schema.parse(JSON.parse(value));
    } catch {
      publish(empty, "Couldn’t read this library. Allow site storage or clear the library to start over.");
      return null;
    }
  }
  function sync() {
    const current = read();
    if (current) publish(current);
  }
  function write(data: Collection) {
    try {
      localStorage.setItem(key, JSON.stringify({ items: data.items, sharing: data.sharing }));
      publish(data);
      return true;
    } catch {
      publish(state, "Couldn’t save changes. Check storage space and try again.");
      return false;
    }
  }
  function add(entries: SavedItem[]) {
    const current = read();
    if (!current) return false;
    const incoming = schema.shape.items.safeParse(entries);
    if (!incoming.success) {
      publish(current, "Check the title, length and HTTPS link before saving.");
      return false;
    }
    const keys = new Set(current.items.map(itemKey));
    const next = incoming.data.filter(item => {
      const id = itemKey(item);
      if (keys.has(id)) return false;
      keys.add(id);
      return true;
    });
    if (keys.size > capacity) {
      publish(current, "This library holds 2,000 items. Remove some items or import a smaller list.");
      return false;
    }
    return write({ ...current, items: [...next, ...current.items] });
  }
  function remove(item: SavedItem) {
    const current = read();
    if (!current) return false;
    const items = current.items.filter(other => itemKey(other) !== itemKey(item));
    return write({ items, sharing: items.length > 0 && current.sharing });
  }
  function clear() {
    try {
      localStorage.removeItem(key);
      publish(empty);
      return true;
    } catch {
      publish(state, "Couldn’t clear saved items. Allow site storage and try again.");
      return false;
    }
  }
  function setSharing(sharing: boolean) {
    const current = read();
    return !!current && !!current.items.length && write({ ...current, sharing });
  }
  function find(query: string, limit?: number) {
    // Check permission again, even if another tab disabled it milliseconds ago.
    if (!state.sharing) return [];
    const current = read();
    return current?.sharing ? matches(current.items, query, limit) : [];
  }
  function subscribe(fn: () => void) {
    listeners.add(fn);
    sync();
    function changed(e: StorageEvent) {
      if (e.key === key || e.key === null) sync();
    }
    window.addEventListener("storage", changed);
    return () => { listeners.delete(fn); window.removeEventListener("storage", changed); };
  }
  return {
    subscribe, getSnapshot: () => state, getServerSnapshot: () => empty,
    actions: { add, save: (item: SavedItem) => add([item]), remove, clear, setSharing, find },
  };
}
