import { z } from "zod";

const places = z.object({
  results: z.array(z.object({
    name: z.string().trim().min(1),
    country: z.string().optional(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })).optional(),
});

const observation = z.object({
  current: z.object({
    temperature_2m: z.number(),
    weather_code: z.number().int(),
    wind_speed_10m: z.number().nonnegative(),
    time: z.iso.datetime({ local: true }).refine(time => !time.endsWith("Z")),
  }),
});

const week = z.object({
  timezone: z.string().min(1),
  utc_offset_seconds: z.number().int().min(-43200).max(50400),
  daily: z.object({
    time: z.array(z.iso.date()).length(7),
    weather_code: z.array(z.number().int()).length(7),
    temperature_2m_max: z.array(z.number()).length(7),
    temperature_2m_min: z.array(z.number()).length(7),
    precipitation_probability_max: z.array(z.number().min(0).max(100).nullable()).length(7),
  }),
});

export const cityName = z.string().trim().min(2).max(120).regex(/^[^\p{Cc}]+$/u);

async function requestData(url: URL, signal: AbortSignal) {
  if (process.env.OPEN_METEO_API_KEY) {
    url.hostname = "customer-" + url.hostname;
    url.searchParams.set("apikey", process.env.OPEN_METEO_API_KEY);
  }
  const response = await fetch(url, { signal, cache: "no-store", redirect: "error" });
  if (!response.ok) throw new Error("Weather service unavailable");
  return response.json();
}

export const getWeatherTool = {
  type: "function" as const,
  name: "get_weather",
  description:
    "Get current conditions in a city. Set forecast to true for seven daily forecasts starting today in that city. Cite Open-Meteo. Daily precipitation probabilities are maxima, not hourly forecasts.",
  parameters: {
    type: "object",
    properties: {
      location: {
        type: "string",
        description: "City or place name, e.g. 'Berlin' or 'San Francisco'.",
      },
      forecast: { type: "boolean", description: "Include seven local calendar days." },
    },
    required: ["location"],
    additionalProperties: false,
  },
  strict: false,
};

// WMO weather codes (https://open-meteo.com/en/docs), collapsed to families.
function describeWeather(code: number): string {
  if (code === 0) return "clear sky";
  if (code === 1) return "mainly clear";
  if (code === 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if ([45, 48].includes(code)) return "fog";
  if ([51, 53, 55].includes(code)) return "drizzle";
  if ([56, 57].includes(code)) return "freezing drizzle";
  if ([61, 63, 65].includes(code)) return "rain";
  if ([66, 67].includes(code)) return "freezing rain";
  if ([71, 73, 75, 77].includes(code)) return "snow";
  if ([80, 81, 82].includes(code)) return "rain showers";
  if ([85, 86].includes(code)) return "snow showers";
  if ([95, 96, 99].includes(code)) return "thunderstorm";
  return "unknown";
}

function dailyForecast(data: unknown, observed: string) {
  const { timezone, utc_offset_seconds, daily } = week.parse(data);
  // Open-Meteo local ISO strings use the offset at request time. Convert the
  // current reading only. Forecast dates are city calendar labels, not instants.
  const utc = new Date(Date.parse(observed + "Z") - utc_offset_seconds * 1000);
  const local = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(utc);
  const { year, month, day } = Object.fromEntries(local.map(part => [part.type, part.value]));
  if ([year, month, day].join("-") !== observed.slice(0, 10)) throw new Error("Invalid time zone");
  const forecast = daily.time.map((date, i) => {
    if ((i === 0 ? date !== observed.slice(0, 10) : Date.parse(date) - Date.parse(daily.time[i - 1]) !== 86400000) ||
        daily.temperature_2m_min[i] > daily.temperature_2m_max[i]) throw new Error("Invalid forecast");
    return {
      date,
      conditions: describeWeather(daily.weather_code[i]),
      high_c: daily.temperature_2m_max[i],
      low_c: daily.temperature_2m_min[i],
      precipitation_probability_max_pct: daily.precipitation_probability_max[i],
    };
  });
  return { timezone, time_local: observed, time_utc: utc.toISOString().slice(0, 16), forecast };
}

export type LocalForecast = ReturnType<typeof dailyForecast> & {
  source: string;
  place: string;
  temperature_c: number;
  conditions: string;
  wind_kmh: number;
};

export async function weather(location: string, forecast: boolean, signal?: AbortSignal) {
  try {
    const timeout = AbortSignal.timeout(10000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const geoUrl = new URL("https://geocoding-api.open-meteo.com/v1/search");
    geoUrl.searchParams.set("name", location);
    geoUrl.searchParams.set("count", "1");
    const geo = places.parse(await requestData(geoUrl, deadline));
    const place = geo.results?.[0];
    if (!place) return { error: "City not found. Check the name or add a country.", status: 404 };

    const wxUrl = new URL("https://api.open-meteo.com/v1/forecast");
    wxUrl.searchParams.set("latitude", String(place.latitude));
    wxUrl.searchParams.set("longitude", String(place.longitude));
    wxUrl.searchParams.set("current", "temperature_2m,weather_code,wind_speed_10m");
    wxUrl.searchParams.set("timezone", forecast ? "auto" : "GMT");
    if (forecast) {
      wxUrl.searchParams.set("forecast_days", "7");
      wxUrl.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max");
    }
    const data = await requestData(wxUrl, deadline);
    const wx = observation.parse(data);

    return {
      source: "Open-Meteo",
      ...(forecast ? dailyForecast(data, wx.current.time) : { time_utc: wx.current.time }),
      place: `${place.name}${place.country ? `, ${place.country}` : ""}`,
      temperature_c: wx.current.temperature_2m,
      conditions: describeWeather(wx.current.weather_code),
      wind_kmh: wx.current.wind_speed_10m,
    };
  } catch {
    signal?.throwIfAborted();
    return { error: "Weather is unavailable. Try again later.", status: 502 };
  }
}

export async function executeGetWeather(
  argsJson: string,
  ctx: { signal?: AbortSignal } = {},
): Promise<string> {
  let args: unknown;
  try {
    args = JSON.parse(argsJson);
  } catch {
    return JSON.stringify({ error: "invalid JSON arguments" });
  }
  const parsed = z.object({ location: cityName, forecast: z.boolean().default(false) }).safeParse(args);
  if (!parsed.success) return JSON.stringify({ error: "Specify a city and optionally a boolean forecast." });
  return JSON.stringify(await weather(parsed.data.location, parsed.data.forecast, ctx.signal));
}
