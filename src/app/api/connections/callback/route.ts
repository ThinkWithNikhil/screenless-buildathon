import { authenticated } from "@/server/api";
import { completeConnection } from "@/server/connections";

// Register this public HTTPS URL in Composio's project callback verifier.
// The current authenticated account, never a query-supplied identity,
// must redeem the single-use URI before Composio activates the connection.
export const GET = authenticated("connections", async (request, userId) => {
  const query = new URL(request.url).searchParams;
  const sessionUri = query.get("session_uri");
  const success = query.size === 1 && !!sessionUri && await completeConnection(userId, sessionUri, request.signal);
  const body = success ? "Account connected. Return to Screenless and refresh your apps." :
    "Couldn’t verify this connection. Return to Screenless and start a new sign-in.";
  return new Response(body, { status: success ? 200 : 400, headers: {
    "Content-Type": "text/plain; charset=utf-8", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  } });
});
