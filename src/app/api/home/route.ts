import { authenticated, problem } from "@/server/api";
import { homeStreamType } from "@/lib/home-idea";
import { generateIdeas, homeRequest } from "@/server/home";
import { readBody } from "@/server/input";

export const POST = authenticated("home", async (request, userId) => {
  const body = await readBody(request, "application/json", 1024);
  if (typeof body === "number") return problem(body, "Invalid Home request");
  let json: unknown;
  try { json = JSON.parse(body); }
  catch { return problem(400, "Invalid Home request"); }
  const input = homeRequest.safeParse(json);
  if (!input.success) return problem(400, "Invalid Home request");
  return generateIdeas(input.data, request.signal, request.headers.get("accept") === homeStreamType, userId);
});
