import { z } from "zod";
import { browserOwner } from "@/server/access";
import { readBody } from "@/server/input";
import { authOrigin, createCustomerAuth, currentSession, customerMode, database, providers } from "@/server/customer-auth";

const email = z.email().max(254);
const sendCode = z.strictObject({ email, type: z.literal("sign-in") });
const verifyCode = z.strictObject({ email, otp: z.string().regex(/^\d{6}$/) });
const google = z.strictObject({
  provider: z.literal("google"), callbackURL: z.literal("/"),
  errorCallbackURL: z.literal("/?authError=1"), disableRedirect: z.literal(true),
});

function failure(status: number) {
  return Response.json({ error: "Sign-in request failed." }, { status });
}

// Expose only the product's sign-in methods, fixed redirects and sign-out.
// In particular, account changes and raw session tokens stay off the wire.
async function handle(request: Request) {
  if (!customerMode()) return failure(404);
  const { pathname, search } = new URL(request.url);
  const enabled = providers();
  const callback = pathname === "/api/auth/callback/google";
  if (request.method === "GET") {
    if (!callback || !enabled.google) return failure(404);
  } else {
    if (request.method !== "POST" || search || request.headers.get("origin") !== authOrigin()) return failure(403);
    const schema = pathname === "/api/auth/sign-out" ? z.strictObject({}) :
      pathname === "/api/auth/sign-in/social" && enabled.google ? google :
      pathname === "/api/auth/email-otp/send-verification-otp" && enabled.emailOtp ? sendCode :
      pathname === "/api/auth/sign-in/email-otp" && enabled.emailOtp ? verifyCode : null;
    if (!schema) return failure(404);
    const body = await readBody(request, "application/json", 2048);
    if (typeof body === "number") return failure(body);
    let input: unknown;
    try { input = JSON.parse(body); } catch { return failure(400); }
    if (!schema.safeParse(input).success) return failure(400);
    if (pathname === "/api/auth/sign-out") {
      const session = await currentSession(request.headers);
      if (!session) return failure(401);
      if (request.headers.get("x-screenless-owner") !== await browserOwner(session.subject)) return failure(403);
    }
    request = new Request(request.url, { method: "POST", headers: request.headers, body });
  }

  // Better Auth catches mail transport exceptions internally. Report success
  // only when this request's send was accepted by the provider.
  let delivered = false;
  const auth = createCustomerAuth(database(), () => { delivered = true; });
  const response = await auth.handler(request);
  if (callback) {
    // Do not forward provider diagnostics or arbitrary return URLs to the app.
    const target = new URL(response.headers.get("location") || "/?authError=1", authOrigin());
    const success = target.origin === authOrigin() && target.pathname === "/" && !target.search && response.status === 302;
    const headers = new Headers({ Location: success ? "/" : "/?authError=1" });
    for (const cookie of response.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    return new Response(null, { status: 303, headers });
  }
  if (response.status >= 500) return failure(503);
  if (response.ok && pathname === "/api/auth/email-otp/send-verification-otp" && !delivered) return failure(503);
  if (response.ok && pathname === "/api/auth/sign-out") {
    const remaining = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true, disableRefresh: true } });
    if (remaining) return failure(503);
  }
  if (response.ok && pathname === "/api/auth/sign-in/email-otp") {
    const headers = new Headers();
    for (const cookie of response.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
    if (!headers.has("Set-Cookie")) return failure(503);
    return Response.json({ success: true }, { headers });
  }
  return response;
}

async function route(request: Request) {
  let response: Response;
  try { response = await handle(request); } catch { response = failure(503); }
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export { route as GET, route as POST };
