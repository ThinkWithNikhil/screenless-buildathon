import { authenticated, problem } from "@/server/api";
import { customerMode, database } from "@/server/customer-auth";
import { readBody } from "@/server/input";
import { backgroundAction, dismissRead, readBackground, removeBackground, saveBackground } from "@/server/background";

export const GET = authenticated("background", async (request, owner, integrations) => {
  if (!customerMode()) return problem(503, "Background preparation requires a signed-in account.");
  if (new URL(request.url).search) return problem(400, "Unexpected Home parameters.");
  return Response.json(await readBackground(database(), owner, integrations));
});

export const POST = authenticated("background", async (request, owner, integrations, linked) => {
  if (!customerMode()) return problem(503, "Background preparation requires a signed-in account.");
  const raw = await readBody(request, "application/json", 6144);
  if (typeof raw === "number") return problem(raw, "Invalid Home request.");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return problem(400, "Invalid Home request."); }
  const parsed = backgroundAction.safeParse(data);
  if (!parsed.success) return problem(400, "Check your sources, topics and time zone.");
  const action = parsed.data;
  const db = database();
  if ("remove" in action) await removeBackground(db, owner);
  else if ("dismiss" in action) {
    if (!await dismissRead(db, owner, action.dismiss)) return problem(409, "This item has changed. Refresh Home.");
  } else {
    if (action.enabled && !integrations && Object.keys(action.sources).length)
      return problem(403, "Connected apps are unavailable for this account.");
    if (!await saveBackground(db, owner, linked, action)) return problem(409, "Your account changed. Refresh Home.");
  }
  return Response.json(await readBackground(db, owner, integrations));
});
