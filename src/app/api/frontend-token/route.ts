import { authenticated } from "@/server/api";

export const POST = authenticated("frontend-token", async (_, userId) => {
  const { openui } = await import("@/lib/openui");
  const { token, expires_at } = await openui.createFrontendToken({ userId });
  return Response.json({ token, expires_at });
});
