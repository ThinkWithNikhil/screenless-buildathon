import { useEffect, useState } from "react";
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSnow, CloudSun, Sun, Thermometer } from "lucide-react";
import type { LocalForecast } from "@/lib/tools/get-weather";
import css from "./local-weather.module.css";

const interval = 20 * 60 * 1000;
const weekday = new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "short" });
const dateLabel = new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });

function weatherIcon(conditions: string) {
  if (conditions === "overcast") return Cloud;
  if (conditions === "partly cloudy") return CloudSun;
  if (conditions === "thunderstorm") return CloudLightning;
  if (conditions === "fog") return CloudFog;
  if (conditions.startsWith("snow")) return CloudSnow;
  if (conditions.includes("rain") || conditions.includes("drizzle")) return CloudRain;
  if (conditions === "unknown") return Thermometer;
  return Sun;
}

const degrees = (value: number) => Math.round(value) + "°";

function Week({ data }: { data: LocalForecast }) {
  const [date, select] = useState<string>();
  const day = data.forecast.find(item => item.date === date);
  const chance = day?.precipitation_probability_max_pct;
  return <>
    <div className={css.conditions} role="status">
      <div>
        <strong title={data.place}>{data.place}</strong>
        <span>{day ? dateLabel.format(Date.parse(day.date)) : data.conditions === "unknown" ? "Current temperature" : data.conditions}</span>
      </div>
      <b>{day ? degrees(day.low_c) + " – " + degrees(day.high_c) : degrees(data.temperature_c) + "C"}</b>
    </div>
    <div className={css.week} role="group" aria-label="Seven-day forecast in Celsius">
      {data.forecast.map(item => {
        const Icon = weatherIcon(item.conditions);
        const label = dateLabel.format(Date.parse(item.date)) + ", " + item.conditions + ", low " + degrees(item.low_c) + ", high " + degrees(item.high_c);
        return <button key={item.date} type="button" aria-pressed={item === day} aria-label={label} title={label}
          onClick={() => select(item === day ? undefined : item.date)}>
          <span>{weekday.format(Date.parse(item.date))}</span>
          <Icon size={17} aria-hidden/>
          {degrees(item.high_c)}
        </button>;
      })}
    </div>
    <div className={css.source}>
      <span>{day ? <>{day.conditions}{chance != null && <span title="Peak precipitation probability"> · {chance}% precip.</span>}</> :
        <time dateTime={data.time_utc + "Z"} title={data.timezone}>{data.time_local.slice(11, 16)} local</time>}</span>
      <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>
    </div>
  </>;
}

type Snapshot = { key: string; data?: LocalForecast; error?: string };

// The overview and its weather tile share a single request. The caller
// only supplies a city for a visible card. Drop old owners synchronously.
export function useLocalWeather(owner: string, city?: string) {
  const key = JSON.stringify([owner, city]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [retry, setRetry] = useState(0);
  if (snapshot && snapshot.key !== key) setSnapshot(undefined);

  useEffect(() => {
    if (!city) return;
    const query = new URLSearchParams({ city });
    const controller = new AbortController();
    const { signal } = controller;
    let next = 0;
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function refresh() {
      clearTimeout(timer);
      if (document.hidden || signal.aborted || loading) return;
      if (Date.now() < next) {
        timer = setTimeout(refresh, next - Date.now());
        return;
      }
      loading = true;
      try {
        const response = await fetch("/api/weather?" + query, {
          headers: { "X-Screenless-Owner": owner }, cache: "no-store", signal, redirect: "error",
        });
        const result = await response.json();
        if (signal.aborted) return;
        if (response.status === 401 || response.status === 403)
          setSnapshot({ key, error: "Reload Screenless to check your account." });
        else if (response.status === 404) setSnapshot({ key, error: "City not found. Check your saved city." });
        else if (!response.ok || !Array.isArray(result?.forecast) || result.forecast.length !== 7 || !result.time_local ||
          typeof result.place !== "string" || typeof result.conditions !== "string" || !Number.isFinite(result.temperature_c)) throw new Error();
        else setSnapshot({ key, data: result });
      } catch {
        if (!signal.aborted) setSnapshot({ key, error: "Couldn’t load the weather." });
      }
      loading = false;
      next = Date.now() + interval;
      if (!signal.aborted && !document.hidden) timer = setTimeout(refresh, interval);
    }
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [city, key, owner, retry]);

  const current = snapshot?.key === key ? snapshot : undefined;
  return { key, error: current?.error, data: current?.data,
    retry: () => { setSnapshot(undefined); setRetry(n => n + 1); } };
}

export function LocalWeather({ weather }: { weather: ReturnType<typeof useLocalWeather> }) {
  const { key, error, data, retry } = weather;
  return <section className={"sl-tile sl-paper " + css.tile} aria-label="Local weather">
    {error ? <div className={css.message} role="status">
      {error}
      <button type="button" onClick={retry}>Retry</button>
    </div> : data ? <Week key={key} data={data}/> : <div role="status" className={css.message}>Checking weather…</div>}
  </section>;
}
