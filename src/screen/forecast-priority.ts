import type { LocalForecast } from "@/lib/tools/get-weather";
import { attentionKey, type Attention } from "./attention";

const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });

// A day is a calendar label in the forecast city, even when the device is
// elsewhere. Discard yesterday's forecast as soon as that city crosses midnight.
function cityDate(now: number, timeZone: string) {
  if (!timeZone) return;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(now);
    const { year, month, day } = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return [year, month, day].join("-");
  } catch { return; }
}

export function forecastPriority(data: LocalForecast | undefined, now: number): Attention | undefined {
  if (!data || !Array.isArray(data.forecast) || typeof data.place !== "string") return;
  const city = data.place.split(",")[0].trim();
  const age = now - Date.parse(data.time_utc + "Z");
  if (!city || !Number.isFinite(age) || age < -60000 || age > 40 * 60000) return;
  const today = cityDate(now, data.timezone);
  if (!today || data.forecast[0]?.date !== today) return;
  const base = {
    id: attentionKey(["forecast", data.place, today].join("\n")),
    kind: "forecast" as const, source: city + " · Open-Meteo", url: "https://open-meteo.com/",
  };

  // Compare adjacent daily maxima, starting with the nearest change. They
  // cannot tell us which hours are dry or how much precipitation will fall.
  for (let i = 1; i <= 2; i++) {
    const before = data.forecast[i - 1], after = data.forecast[i];
    const time = Date.parse(today) + i * 86400000;
    if (!after || after.date !== new Date(time).toISOString().slice(0, 10)) return;
    const from = weekday.format(time - 86400000), to = weekday.format(time);
    const p = before.precipitation_probability_max_pct, q = after.precipitation_probability_max_pct;
    if (typeof p === "number" && typeof q === "number" && p >= 0 && p <= 100 && q >= 0 && q <= 100 &&
        Math.abs(p - q) >= 40 && Math.max(p, q) >= 60 && Math.min(p, q) <= 30) {
      return { ...base, score: i === 1 ? 29 : 26,
        title: "Precipitation " + (q > p ? "more" : "less") + " likely on " + to,
        reason: "Peak chance of " + Math.round(p) + "% on " + from + " and " + Math.round(q) + "% on " + to + ".",
      };
    }
    if (Number.isFinite(before.high_c) && Number.isFinite(after.high_c) &&
        Math.abs(after.high_c - before.high_c) >= 5) {
      const a = Math.round(before.high_c), b = Math.round(after.high_c);
      return { ...base, score: i === 1 ? 28 : 25,
        title: to + "’s high " + (b > a ? "rises " : "drops ") + Math.abs(b - a) + "°C",
        reason: "Forecast highs of " + a + "°C on " + from + " and " + b + "°C on " + to + ".",
      };
    }
  }
}
