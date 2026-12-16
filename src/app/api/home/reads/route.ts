import { authenticated, problem } from "@/server/api";
import { homeReads } from "@/server/home-reads";

export const GET = authenticated("reads", async request => {
  if (new URL(request.url).search) return problem(400, "This feed takes no search parameters.");
  const items = await homeReads(request.headers.get("cf-ipcountry"), request.signal);
  return items.length ? Response.json({ items }) : problem(503, "Public reading is unavailable right now.");
});
