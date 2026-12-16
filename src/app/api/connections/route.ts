import { authenticated, problem } from "@/server/api";
import { spotifyAuthConfig } from "@/lib/spotify";
import { toolkitKey } from "@/lib/tools/composio-policy.mjs";
import { connectionResponse } from "@/server/connections";
import { customerMode, database } from "@/server/customer-auth";
import { revokeBackgroundSource } from "@/server/background";
import { readBody } from "@/server/input";

export const GET = authenticated("connections", async (request, userId, _integrations, linkedOwner) => {
  const query = new URL(request.url).searchParams;
  if (query.get("catalog") === "1") {
    if (query.get("featured") === "1" && query.size === 2) {
      return connectionResponse(userId, request.signal, { featured: true });
    }
    const search = query.get("search") ?? "", cursor = query.get("cursor") ?? undefined;
    if ([...query.keys()].some(key => !["catalog", "search", "cursor"].includes(key)) ||
        search.length > 150 || (cursor !== undefined && (!cursor || cursor.length > 1000)) ||
        new Set(query.keys()).size !== query.size) return problem(400, "Invalid catalog query.");
    return connectionResponse(userId, request.signal, { catalog: search.trim(), cursor });
  }
  const versions: { gmailVersion?: string; googletasksVersion?: string; todoistVersion?: string } = {};
  for (const key of ["gmailVersion", "googletasksVersion", "todoistVersion"] as const) {
    const value = query.get(key);
    if (value === null) continue;
    if (!/^[a-f0-9]{64}$/.test(value)) return problem(400, "Invalid account query.");
    versions[key] = value;
  }
  const listOnly = query.get("list") === "1" && query.size === 1;
  if (query.size && !listOnly && (!query.has("home") || query.size !== 1 + Object.keys(versions).length)) {
    return problem(400, "Invalid account query.");
  }
  return connectionResponse(userId, request.signal, {
    quotaStore: customerMode() ? database() : undefined,
    listOnly, ...versions, home: query.get("home") ?? undefined, spotifyConfig: spotifyAuthConfig(linkedOwner),
  });
});

export const POST = authenticated("connections", async (request, userId, _integrations, linkedOwner) => {
  const body = await readBody(request, "application/json", 512);
  if (typeof body === "number") return problem(body, "Invalid connection request.");
  let connect: unknown;
  try { connect = JSON.parse(body); }
  catch { return problem(400, "Invalid connection request."); }
  if (connect && typeof connect === "object" && Object.hasOwn(connect, "disconnect")) {
    const input = connect as Record<string, unknown>;
    if (Object.keys(input).length !== 1) return problem(400, "Invalid disconnect request.");
    const toolkit = toolkitKey(input.disconnect);
    if (!toolkit) return problem(400, "Choose an app to disconnect.");
    if (customerMode()) await revokeBackgroundSource(database(), userId, toolkit);
    return connectionResponse(userId, request.signal, { disconnect: { toolkit } });
  }
  return connectionResponse(userId, request.signal, { connect, spotifyConfig: spotifyAuthConfig(linkedOwner) });
});
