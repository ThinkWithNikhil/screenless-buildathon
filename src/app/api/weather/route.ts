import { cityName, weather } from "@/lib/tools/get-weather";
import { authenticated, problem } from "@/server/api";

export const GET = authenticated("weather", async (request) => {
  const query = new URL(request.url).searchParams;
  const city = cityName.safeParse(query.get("city"));
  if (query.size !== 1 || !city.success) return problem(400, "Choose a city for weather.");
  const result = await weather(city.data, true, request.signal);
  return result.error ? problem(result.status, result.error) : Response.json(result);
});
