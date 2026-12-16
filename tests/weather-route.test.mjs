import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";

test("home weather requires sign-in and validates the city before contacting Open-Meteo", async () => {
  const { outputFiles } = buildSync({
    entryPoints: ["src/app/api/weather/route.ts"], platform: "node", format: "cjs",
    packages: "external", write: false, bundle: true,
  });
  const compiled = {};
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1" };
  const visited = [];
  const fetcher = async (url, init) => {
    visited.push(url);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    if (url.pathname.endsWith("/search")) {
      return Response.json({ results: url.searchParams.get("name") === "Pune" ? [
        { name: "Pune", country: "India", latitude: 18.52, longitude: 73.86 },
      ] : [] });
    }
    return Response.json({
      current: { time: "2026-01-01T07:00", weather_code: 0, temperature_2m: 20, wind_speed_10m: 0 },
      utc_offset_seconds: 19800, timezone: "Asia/Kolkata",
      daily: {
        time: Array.from({ length: 7 }, (_, i) => "2026-01-0" + (i + 1)),
        weather_code: Array(7).fill(0), temperature_2m_min: Array(7).fill(18),
        temperature_2m_max: Array(7).fill(25), precipitation_probability_max: Array(7).fill(0),
      },
    });
  };
  compileFunction(outputFiles[0].text, ["module", "require", "process", "fetch"])(
    compiled, createRequire(import.meta.url), { env }, fetcher);
  const get = (query, host = "localhost:3000", extra = {}) =>
    compiled.exports.GET(new Request("http://localhost:3000/api/weather" + query, { headers: { host, ...extra } }));
  assert.equal((await get("?city=Pune", "foreign.test")).status, 401);
  assert.equal((await get("?city=Pune", "localhost:3000", { "X-Screenless-Owner": "previous-account" })).status, 403);
  for (const query of ["", "?city=", "?city=Pune&city=Paris", "?city=Pune&user=other", "?city=" + "a".repeat(121)]) {
    assert.equal((await get(query)).status, 400);
  }
  assert.equal(visited.length, 0);
  assert.equal((await get("?city=unknown")).status, 404);
  assert.equal(visited.length, 1);
  const response = await get("?city=Pune");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const result = await response.json();
  assert.equal(result.forecast.length, 7);
  assert.equal(result.place, "Pune, India");
  assert.equal(result.latitude, undefined);
  assert.equal(visited[1].hostname, "geocoding-api.open-meteo.com");
  assert.equal(visited[2].hostname, "api.open-meteo.com");
  env.OPEN_METEO_API_KEY = crypto.randomUUID();
  const commercial = await get("?city=Pune");
  assert.equal(visited[3].hostname, "customer-geocoding-api.open-meteo.com");
  assert.equal(visited[4].hostname, "customer-api.open-meteo.com");
  assert.deepEqual(await commercial.json(), result);
});
