import { authenticated, problem } from "@/server/api";
import { calendarAction } from "@/server/calendar-action";
import { readBody } from "@/server/input";

export const POST = authenticated("connections", async (request, userId) => {
  if (new URL(request.url).search) return problem(400, "Unexpected calendar parameters.");
  const body = await readBody(request, "application/json", 8192);
  if (typeof body === "number") return problem(body, "Invalid calendar request.");
  let operation: unknown;
  try { operation = JSON.parse(body); }
  catch { return problem(400, "Invalid calendar request."); }
  return calendarAction(userId, operation, request.signal);
});
