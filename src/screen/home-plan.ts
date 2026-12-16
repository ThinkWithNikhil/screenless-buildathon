import type { Connections } from "@/connections";
import type { HomeMemory, RelatedWork } from "./home-memory";
import type { LocalForecast } from "@/lib/tools/get-weather";
import type { TimerItem } from "@/timers";
import type { FrameSize } from "./use-frame-size";
import type { Tile } from "./glances";
import { homeLayout, fit, minimum } from "./glances";

type Source = Connections["cards"][number];
export type Appointment = { label: string; time: number; minutes: number; url?: string };
export type Brief = {
  period: "morning" | "afternoon" | "evening" | "night";
  date: string;
  minutes: 5 | 10 | 15 | 20 | 25;
  next?: Appointment;
  timer?: TimerItem;
  interest?: string;
  related?: RelatedWork;
  inbox?: { count: number; url: string };
  revisit?: { kind: "continue"; space: NonNullable<HomeMemory["resume"]> } |
    { kind: "saved"; collection: NonNullable<HomeMemory["saved"]> };
};

const fresh = (now: number, updated: string | null, error: string | null) => {
  const age = updated ? now - Date.parse(updated) : NaN;
  return !error && age >= -60000 && age <= 10 * 60000;
};

// Only a fresh, explicitly admitted calendar can affect timing. An all-day
// date is a label, not a midnight appointment. A starting time says nothing
// about availability, overlapping events or how long the meeting lasts.
export function nextAppointment(sources: Source[], now: number, updated: string | null, error: string | null) {
  if (!fresh(now, updated, error)) return;
  const calendar = sources.find(s => s.connected && s.home !== false && s.toolkit === "googlecalendar" && !s.error);
  let next: Appointment | undefined;
  for (const item of calendar?.glance?.items ?? []) {
    if (!item.at || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(item.at)) continue;
    const time = Date.parse(item.at);
    const minutes = Math.ceil((time - now) / 60000);
    if (minutes > 0 && minutes <= 90 && (!next || time < next.time))
      next = { time, minutes, label: item.label, url: item.url };
  }
  return next;
}

// Only Gmail's explicitly enabled inbox count is available. Nothing here
// reads a message or guesses whether mail has anything to do with a meeting.
export function inboxBefore(next: Appointment | undefined, sources: Source[], now: Date,
  updated: string | null, error: string | null): Brief["inbox"] {
  if (!next || next.minutes < 15 || next.minutes > 45 || !fresh(+now, updated, error)) return;
  if (now.getDay() % 6 === 0 || now.getHours() < 8 || now.getHours() >= 17) return;
  if (!/\b(email|inbox|stand[ -]?up|kick[ -]?off|team sync|planning meeting|workshop)\b/i.test(next.label)) return;
  const app = sources.find(s => s.connected && s.home === true && s.toolkit === "gmail" && !s.error);
  const item = app?.glance?.items[0];
  if (item?.url !== "https://mail.google.com/" || !/^[1-9]\d*$/.test(item.label)) return;
  const count = Number(item.label);
  if (Number.isSafeInteger(count)) return { count, url: item.url };
}

const outdoor = /\b(cycling|bike|biking|running|jogging|hiking|hike|walking|walk|photography|outdoors|birding|trekking|picnic|gardening|marathon|cricket|tennis)\b/i;
const normalized = (word: string) => " " + word.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim() + " ";
export type WeatherCue = {
  text: string;
  day?: { title: string; label: string; date: string; peaks: [number, number] };
};

// The forecast belongs to the user's saved city. Use its local dates for
// comparisons, and keep daily maxima separate from current conditions.
export function forecastCue(data: LocalForecast | undefined, brief: Brief, now: Date): WeatherCue | undefined {
  if (!data || typeof data.place !== "string" || brief.timer || brief.related || brief.inbox || brief.revisit) return;
  const age = +now - Date.parse(data.time_utc + "Z");
  if (!Number.isFinite(age) || age < -60000 || age > 40 * 60000) return;
  const city = data.place.split(",")[0].trim();
  if (city.length < 2 || city.length > 42) return;
  if (brief.next) {
    const title = brief.next.label;
    if (!outdoor.test(title) || !normalized(title).includes(normalized(city)) ||
        !Number.isFinite(data.temperature_c) || !data.conditions || data.conditions === "unknown") return;
    return { text: city + " now · " + Math.round(data.temperature_c) + "°C, " + data.conditions + "." };
  }
  if (!brief.interest || !outdoor.test(brief.interest) || !Array.isArray(data.forecast)) return;
  const saturday = data.forecast.findIndex(day => new Date(day.date).getUTCDay() === 6);
  // Compare the next complete weekend only. Never recommend a day that
  // has already started in the forecast city or passed on the device.
  if (saturday < 1 || saturday >= 6 || data.forecast[saturday].date <= brief.date) return;
  const sat = data.forecast[saturday], sun = data.forecast[saturday + 1];
  if (!sun || Date.parse(sun.date) - Date.parse(sat.date) !== 86400000) return;
  const a = sat.precipitation_probability_max_pct, b = sun.precipitation_probability_max_pct;
  if (a == null || b == null || !(a >= 0 && b >= 0 && a <= 100 && b <= 100) ||
      Math.abs(a - b) < 20 || Math.min(a, b) > 40) return;
  const [day, label, other, low, high] = a < b ? [sat, "Saturday", "Sunday", a, b] as const :
    [sun, "Sunday", "Saturday", b, a] as const;
  if (!["clear sky", "mainly clear", "partly cloudy", "overcast"].includes(day.conditions)) return;
  return {
    day: { title: brief.interest + " in " + city, label, date: day.date, peaks: [a, b] },
    text: label + " looks drier. The chance of precipitation peaks at " + low + "% versus " + high + "% on " + other + ".",
  };
}

// Give a freshly opened project continuity. Older projects can still be
// reached from Recents. A saved collection takes over after six hours.
function revisit(date: Date, memory: HomeMemory): Brief["revisit"] {
  const { resume, saved } = memory;
  const age = resume ? date.getTime() - resume.updatedAt : Infinity;
  if (resume?.heading && age >= -60000 && age <= (saved ? 6 : 24) * 3600000)
    return { kind: "continue", space: resume };
  if (saved?.items.length) return { kind: "saved", collection: saved };
}

export function briefing(date: Date, next?: Appointment, timer?: TimerItem, interest?: string, memory?: HomeMemory): Brief {
  const hour = date.getHours();
  const period = hour < 5 || hour >= 22 ? "night" : hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  const budget = next ? next.minutes - 5 : period === "night" ? 5 : period === "morning" ? 15 : period === "afternoon" ? 25 : 10;
  const minutes = ([25, 20, 15, 10, 5] as const).find(n => n <= budget) ?? 5;
  return { period, date: day, minutes, next, timer, interest,
    revisit: memory && !timer && !next ? revisit(date, memory) : undefined };
}

export function ideaInput(brief: Brief, personalize: boolean) {
  const { date, period, minutes, interest } = brief;
  return { date, period, minutes, ...(personalize && interest ? { interest } : {}) };
}

// Only the full briefing replaces the event. A timer can mention it without
// providing its details or link, so keep the calendar intact in that case.
function supportingTiles(tiles: Tile[], event?: Appointment) {
  return tiles.flatMap<Tile>(tile => {
    if (tile.kind === "timer") return [];
    if (!event || tile.kind !== "apps") return [tile];
    const apps = tile.apps.flatMap(app => {
      if (app.toolkit !== "googlecalendar" || !app.glance) return [app];
      const items = app.glance.items.filter(item =>
        item.label !== event.label || !item.at || Date.parse(item.at) !== event.time);
      if (items.length === app.glance.items.length) return [app];
      if (!items.length) return [];
      const later = items.every(item => item.at?.includes("T") && Date.parse(item.at) > event.time);
      return [{ ...app, glance: { ...app.glance, items, title: later ? "Later" : "More events" } }];
    });
    return apps.length ? [{ ...tile, apps }] : [];
  });
}

// Local actions keep priority. Refreshes, speech and one-second timer ticks
// never cause a shuffle. Phones retain the app selector in the last slot.
export function composeHome(tiles: Tile[], size: FrameSize, brief: Brief, memory: HomeMemory) {
  const { width, height, gap } = size;
  const rest = supportingTiles(tiles, brief.timer ? undefined : brief.next)
    .filter(tile => tile.kind !== brief.revisit?.kind &&
      !(brief.related?.kind === "continue" && tile.kind === "continue" && brief.related.id === tile.id) &&
      !(brief.related?.kind === "saved" && tile.kind === "saved" && memory.saved?.items.every(i => i.title === brief.related?.title)) &&
      !(brief.inbox && tile.kind === "apps" && tile.apps.length === 1 && tile.apps[0].toolkit === "gmail"));
  const lead: Tile = { kind: "brief", brief };
  const rank = (tile: Tile) => {
    if (tile.kind === "apps") {
      const app = tile.apps[0];
      if (brief.next && app.toolkit === "googlecalendar") return 100;
      if (app.error || !app.glance?.items.length || app.toolkit === "gmail" && app.glance.items[0].label === "0") return 5;
      if (app.toolkit === "googlecalendar") return 85;
      if (app.toolkit === "spotify" && brief.period === "evening") return 75;
      return 50;
    }
    if (tile.kind === "audio") return 82;
    if (tile.kind === "weather") return outdoor.test(brief.next?.label || brief.interest || "") ? 90 :
      brief.period === "night" ? 40 : 72;
    if (tile.kind === "saved") return memory.interest || brief.period === "evening" ? 68 : 46;
    if (tile.kind === "continue") return tile.heading ? 65 : 15;
    return 0;
  };
  rest.sort((a,b) => rank(b) - rank(a));
  const side = width >= 820;
  const firstMin = width < 410 ? 306 : 275;
  const bottomMin = Math.min(...rest.map(minimum));
  // When there is only room for one card, keep priority controls available.
  if (rest.length && !side && height < firstMin + gap + bottomMin)
    return homeLayout(tiles, size);
  const max = side ? (width >= 960 ? 4 : 3) : 2;
  for (let n = Math.min(max, rest.length); n >= 0; n--) {
    const supporting = fit(rest, n);
    const rows = side && n ? [2] : [1];
    const remaining = n - rows[0] + 1;
    if (remaining) rows.push(...(width >= 610 ? [remaining] : Array(remaining).fill(1)));
    const visible = [lead, ...supporting];
    let index = 0;
    const spans: number[] = [];
    const heights = rows.map((length, i) => {
      const row = visible.slice(index, index + length);
      index += length;
      if (!i && length === 2) spans.push(8, 4);
      else spans.push(...row.map(() => 12 / length));
      return Math.max(...row.map(t => t.kind === "brief" ? firstMin : minimum(t)));
    });
    const floor = heights.reduce((a,b) => a + b, gap * (heights.length - 1));
    if (n && floor > height) continue;
    if (!n && rest.length) return homeLayout(tiles, size);
    let extra = Math.max(0, height - floor);
    const actual = heights.map((h,i) => {
      const room = Math.min(extra, Math.max(0, (i ? 200 : n ? 302 : 350) - h));
      extra -= room;
      return Math.min(height, h + room);
    });
    return { tiles: visible, spans, rows: actual, height: actual.reduce((a,b) => a + b, gap * (rows.length - 1)),
      maxWidth: !n ? 770 : side ? 1040 : width >= 610 ? 756 : 488 };
  }
  return null;
}
