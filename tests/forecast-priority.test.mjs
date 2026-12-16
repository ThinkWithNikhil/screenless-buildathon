import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";

const { outputFiles } = buildSync({
  entryPoints: ["src/screen/forecast-priority.ts"], bundle: true, write: false, format: "esm",
});
const { forecastPriority } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const now = Date.parse("2026-12-16T19:00Z"); // Thursday in Pune, Wednesday in UTC.
function forecast(chances = [20, 70, 70], highs = [27, 28, 27]) {
  return {
    place: "Pune, India", timezone: "Asia/Kolkata", time_utc: "2026-12-16T18:55",
    forecast: highs.map((high_c, i) => ({
      date: "2026-12-" + (17 + i), high_c, precipitation_probability_max_pct: chances[i],
    })),
  };
}

test("a large probability change uses the forecast city's weekdays and describes daily peaks only", () => {
  const pick = forecastPriority(forecast(), now);
  assert.equal(pick.kind, "forecast");
  assert.equal(pick.source, "Pune · Open-Meteo");
  assert.equal(pick.url, "https://open-meteo.com/");
  assert.equal(pick.title, "Precipitation more likely on Friday");
  assert.equal(pick.reason, "Peak chance of 20% on Thursday and 70% on Friday.");
  assert.equal(pick.at, undefined);
  assert.equal(forecastPriority(forecast([85, 85, 10]), now).title, "Precipitation less likely on Saturday");
});

test("the nearest substantial change wins and missing probability is never interpreted as zero", () => {
  const pick = forecastPriority(forecast([null, 80, 10], [29.1, 23.8, 24]), now);
  assert.equal(pick.title, "Friday’s high drops 5°C");
  assert.equal(pick.reason, "Forecast highs of 29°C on Thursday and 24°C on Friday.");
  assert.equal(forecastPriority(forecast([], [-5, -2, 4]), now).title, "Saturday’s high rises 6°C");
  for (const chances of [[null, 80, null], [10, 49, 10], [45, 90, 45], [-1, 95, 120], [10, 10, 10]]) {
    assert.equal(forecastPriority(forecast(chances), now), undefined);
  }
});

test("same-day forecast revisions respect dismissal and different places stay distinct", () => {
  const pick = forecastPriority(forecast(), now);
  assert.match(pick.id, /^[a-z0-9]{1,16}$/);
  assert.equal(forecastPriority(forecast([], [30, 20, 22]), now).id, pick.id);
  assert.notEqual(forecastPriority({ ...forecast(), place: "Mumbai, India" }, now).id, pick.id);
});

test("no card from stale, future, incomplete or wrong-day data, including local midnight", () => {
  for (const input of [undefined, {}, { ...forecast(), place: "" }, { ...forecast(), timezone: "invalid" },
    { ...forecast(), timezone: "Europe/London" }, { ...forecast(), time_utc: "2026-12-16T18:19" },
    { ...forecast(), time_utc: "2026-12-16T19:02" }, { ...forecast(), time_utc: "invalid" },
    { ...forecast(), forecast: forecast().forecast.slice(0, 1) }]) {
    assert.equal(forecastPriority(input, now), undefined);
  }
  const gap = forecast();
  gap.forecast.splice(1, 1);
  assert.equal(forecastPriority(gap, now), undefined);
  const midnight = forecast();
  midnight.time_utc = "2026-12-17T18:25";
  assert.equal(forecastPriority(midnight, Date.parse("2026-12-17T18:30Z")), undefined);
});
