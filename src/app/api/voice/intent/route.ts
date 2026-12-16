import { authenticated, problem } from "@/server/api";
import { readBody } from "@/server/input";
import { decideVoice } from "@/server/voice-decision";
import { voiceInput } from "@/voice/decision";

export const POST = authenticated("intent", async (request, owner) => {
  const body = await readBody(request, "application/json", 18 * 1024);
  if (typeof body === "number") return problem(body, "Invalid voice request");
  let data: unknown;
  try { data = JSON.parse(body); } catch { return problem(400, "Invalid voice request"); }
  const input = voiceInput.safeParse(data);
  if (!input.success) return problem(400, "Invalid voice request");
  return decideVoice(input.data, owner, request.signal);
});
