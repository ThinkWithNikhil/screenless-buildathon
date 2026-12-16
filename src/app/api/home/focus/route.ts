import { authenticated, problem } from "@/server/api";
import { focusRequest, planFocus } from "@/server/home-focus";
import { readBody } from "@/server/input";

export const POST = authenticated("home", async (request, userId) => {
  const body = await readBody(request, "application/json", 12 * 1024);
  if (typeof body === "number") return problem(body, "Invalid briefing request");
  let json: unknown;
  try { json = JSON.parse(body); }
  catch { return problem(400, "Invalid briefing request"); }
  const input = focusRequest.safeParse(json);
  if (!input.success) return problem(400, "Invalid briefing request");
  return planFocus(input.data, request.signal, userId);
});
