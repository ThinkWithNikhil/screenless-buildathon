import { authenticated } from "@/server/api";

export const GET = authenticated("health", async () => Response.json({ ok: true }));
