import { homeMemory } from "./home-memory";
import type { Connections } from "@/connections";
import type { Host } from "./context";
import type { FrameSize } from "./use-frame-size";

type App = Connections["cards"][number];
export type Tile =
  | { kind: "brief"; brief: import("./home-plan").Brief }
  | { kind: "timer" | "audio" | "saved" }
  | { kind: "weather"; city: string }
  | { kind: "continue"; id: string; updatedAt: number; heading?: string; count?: number }
  | { kind: "apps"; apps: App[] };

// Pick from data already admitted by the current owner's stores. In particular,
// the catalog can include connected apps that are explicitly hidden from Home.
export function glances(host: Host, memory = homeMemory(host)) {
  const { settings: { prefs }, connections, timers, sounds } = host;
  const tiles: Tile[] = [];
  const apps = connections.enabled && prefs.tools.composio
    ? connections.cards.filter(app => app.connected && app.home !== false && (app.glance || app.error))
    : [];
  // A day with no events still carries information. Let populated cards take
  // precedence without promoting an empty calendar over active work.
  const populated = apps.filter(app => app.glance?.items.length);
  const quiet = apps.filter(app => !app.glance?.items.length);
  const appTile = (app: App): Tile => ({ kind: "apps", apps: [app] });
  if (populated[0]) tiles.push(appTile(populated[0]));
  if (prefs.widgets.timers && timers.items.some(t => t.status === "running" || t.status === "paused"))
    tiles.push({ kind: "timer" });
  if (prefs.widgets.sounds && sounds.playing) tiles.push({ kind: "audio" });

  const city = prefs.personalContext?.city.trim();
  if (prefs.tools.weather && city) tiles.push({ kind: "weather", city });
  if (populated[1]) tiles.push(appTile(populated[1]));

  if (memory.resume) tiles.push({ kind: "continue", ...memory.resume });
  if (memory.saved) tiles.push({ kind: "saved" });
  return [...tiles, ...populated.slice(2).map(appTile), ...quiet.map(appTile)];
}

// Keep every selected provider reachable without paging the canvas. On a
// short display the last available app surface can switch sources in place.
export function fit(tiles: Tile[], count: number) {
  if (!count) return [];
  const visible = tiles.slice(0, count);
  const extra = tiles.slice(count).flatMap(tile => tile.kind === "apps" ? tile.apps : []);
  if (extra.length) {
    const slot = visible.findLastIndex(tile => tile.kind === "apps");
    const last = visible[slot];
    if (last?.kind === "apps") visible[slot] = { kind: "apps", apps: [...last.apps, ...extra] };
    else visible[count - 1] = { kind: "apps", apps: extra };
  }
  return visible;
}

export function minimum(tile: Tile) {
  if (tile.kind === "weather") return 184;
  if (tile.kind !== "apps") return 148;
  // Glance reserves 66px for the heading and padding, then 43 per row.
  const rows = Math.max(...tile.apps.map(app => app.glance?.items.length ?? 0));
  return Math.max(172, 68 + 43 * rows) + (tile.apps.length > 1 ? 44 : 0);
}

function arrangement(columns: number, count: number) {
  if (columns === 1) return Array(count).fill(1) as number[];
  if (count <= columns) return [count];
  if (count === 3) return [1, 2];
  return count === 4 ? [2, 2] : [count - 3, 3];
}

function wide(tile: Tile) {
  return tile.kind === "weather" || tile.kind === "apps" && tile.apps[0].id !== "gmail";
}

export function homeLayout(tiles: Tile[], { width, height, gap }: FrameSize) {
  const columns = width >= 960 ? 3 : width >= 604 ? 2 : 1;
  const limit = columns === 1 ? 3 : columns * 2;
  for (let n = Math.min(limit, tiles.length); n > 0; n--) {
    const visible = fit(tiles, n);
    const rows = arrangement(columns, n);
    const maxWidth = [0, 462, 846, 1060][Math.max(...rows)];
    const spans = [];
    const heights = [];
    for (const length of rows) {
      const row = visible.slice(spans.length, spans.length + length);
      heights.push(Math.max(...row.map(minimum)));
      if (length === 2 && width >= 760 && wide(row[0]) !== wide(row[1])) {
        spans.push(...(wide(row[0]) ? [7, 5] : [5, 7]));
      } else {
        spans.push(...row.map(() => 12 / length));
      }
    }
    const floor = heights.reduce((sum, h) => sum + h, gap * (rows.length - 1));
    if (floor > height && n > 1) continue;
    const target = columns === 1 ? 198 : 218;
    const room = heights.reduce((sum, h) => sum + Math.max(target, h), gap * (rows.length - 1));
    return {
      tiles: visible, spans, maxWidth, height: Math.min(height, room),
      rows: heights.map(h => Math.min(h, height)),
    };
  }
  return null;
}
