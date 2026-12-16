import assert from "node:assert/strict";
import test from "node:test";
import { executeGetWeather } from "../src/lib/tools/get-weather.ts";

const query = JSON.stringify({ location: "Pune" });
const geo = { results: [{ name: "Pune", country: "India", latitude: 18.52, longitude: 73.86 }] };
const current = { time: "2026-01-01T12:00", weather_code: 3, temperature_2m: 0, wind_speed_10m: 0 };

test("current weather reports the matched place, source and time, preserving zero values", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async (url) =>
    Response.json(url.pathname.endsWith("/search") ? geo : { current }));
  assert.deepEqual(JSON.parse(await executeGetWeather(query)), {
    place: "Pune, India", source: "Open-Meteo", time_utc: current.time,
    temperature_c: 0, wind_kmh: 0, conditions: "overcast",
  });
  assert.equal(fetch.mock.calls[1].arguments[0].searchParams.get("latitude"), "18.52");
});

test("failed and incomplete lookups never produce invented readings", async (t) => {
  let response;
  t.mock.method(globalThis, "fetch", async (url) =>
    url.pathname.endsWith("/search") ? Response.json(geo) : response);
  for (response of [
    Response.json({ current }, { status: 503 }),
    Response.json({ current: { ...current, weather_code: null } }),
    Response.json({ current: { ...current, temperature_2m: "missing" } }),
    new Response("bad response"),
  ]) {
    const result = JSON.parse(await executeGetWeather(query));
    assert.ok(result.error);
    assert.equal(result.conditions, undefined);
  }
  response = Response.json({ current: { ...current, weather_code: 999 } });
  assert.equal(JSON.parse(await executeGetWeather(query)).conditions, "unknown");
});

test("weather cancellation propagates to the caller", async (t) => {
  t.mock.method(globalThis, "fetch", async (_, { signal }) => signal.throwIfAborted());
  await assert.rejects(executeGetWeather(query, { signal: AbortSignal.abort() }), { name: "AbortError" });
});

const localForecast = {
  current: { ...current, time: "2026-01-02T00:15" },
  timezone: "Asia/Kolkata", utc_offset_seconds: 19800,
  daily: {
    time: Array.from({length: 7}, (_, i) => "2026-01-0" + (i + 2)),
    weather_code: [1, 45, 65, 80, 71, 0, 95],
    temperature_2m_max: [15, 14, 12, 10, 3, 5, 10],
    temperature_2m_min: [-2, 0, 1, 2, 3, 0, 1],
    precipitation_probability_max: [0, 10, 80, 60, 90, null, 100],
  },
};

test("seven-day forecast keeps local dates across UTC midnight and handles null precipitation", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async url =>
    Response.json(url.pathname.endsWith("/search") ? geo : localForecast));
  const forecast = JSON.parse(await executeGetWeather(JSON.stringify({ location: "Pune", forecast: true })));
  assert.equal(forecast.time_utc, "2026-01-01T18:45");
  assert.equal(forecast.time_local, "2026-01-02T00:15");
  assert.equal(forecast.timezone, "Asia/Kolkata");
  assert.equal(forecast.forecast.length, 7);
  assert.deepEqual(forecast.forecast[0], {
    date: "2026-01-02", conditions: "mainly clear", low_c: -2, high_c: 15, precipitation_probability_max_pct: 0,
  });
  assert.equal(forecast.forecast[5].precipitation_probability_max_pct, null);
  assert.equal(forecast.forecast[6].conditions, "thunderstorm");
  const params = fetch.mock.calls[1].arguments[0].searchParams;
  assert.equal(params.get("timezone"), "auto");
  assert.equal(params.get("forecast_days"), "7");
  assert.match(params.get("daily"), /precipitation_probability_max/);
});

test("invalid requests stay local and missing, truncated or inconsistent forecasts fail clearly", async (t) => {
  let response;
  const fetch = t.mock.method(globalThis, "fetch", async url =>
    Response.json(url.pathname.endsWith("/search") ? geo : response));
  for (const args of [{ location: "Pune", forecast: "yes" }, { location: "x".repeat(121) }, { location: "   " }]) {
    assert.ok(JSON.parse(await executeGetWeather(JSON.stringify(args))).error);
  }
  assert.equal(fetch.mock.calls.length, 0);
  const { daily } = localForecast;
  for (response of [
    { current },
    { ...localForecast, timezone: "not-a-zone" },
    { ...localForecast, daily: { ...daily, weather_code: [1] } },
    { ...localForecast, daily: { ...daily, time: [...daily.time].reverse() } },
    { ...localForecast, daily: { ...daily, temperature_2m_max: Array(7).fill(-20) } },
  ]) {
    const result = JSON.parse(await executeGetWeather(JSON.stringify({ location: "Pune", forecast: true })));
    assert.ok(result.error);
    assert.equal(result.forecast, undefined);
  }
});
