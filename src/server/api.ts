import { OpenUIApiError } from "@openuidev/server";
import { browserOwner, localOrigin } from "./access";
import { currentSession, customerMode, authOrigin, database, OwnerLinkRequired } from "./customer-auth";

export function problem(status: number, error: string) {
  return Response.json({ error }, { status });
}

// The private preview keeps its original per-isolate counters.
const windows = new Map<string, { until: number; count: number }>();

async function requestCount(key: string) {
  const now = Date.now();
  if (customerMode()) {
    // Count atomically even when requests arrive on different Workers.
    const count = await database().prepare(`
      INSERT INTO usage_window (key, started, count) VALUES (?1, ?2, 1)
      ON CONFLICT(key) DO UPDATE SET
        started = CASE WHEN started <= ?3 THEN excluded.started ELSE started END,
        count = CASE WHEN started <= ?3 THEN 1 ELSE count + 1 END
      RETURNING count
    `).bind(key, now, now - 60000).first<number>("count");
    if (count === null) throw new Error("Request counter unavailable");
    return count;
  }
  let window = windows.get(key);
  if (!window || now >= window.until) {
    window = { until: now + 60000, count: 0 };
    windows.set(key, window);
  }
  return ++window.count;
}

export function authenticated(
  route: "chat" | "frontend-token" | "health" | "voice" | "speech-channel" | "speech" | "transcribe" | "connections" | "weather" | "home" | "reads" | "intent" | "background",
  run: (request: Request, userId: string, integrations: boolean, linkedOwner: boolean) => Promise<Response>,
) {
  return async (request: Request) => {
    let response: Response;
    try {
      const session = await currentSession(request.headers);
      const subject = session?.subject;
      const origin = request.headers.get("origin");
      const expected = customerMode() ? authOrigin() : localOrigin(request.headers) ?? new URL(request.url).origin;
      // A tab can outlive the login that supplied its local profile.
      // This header can only veto a request. It never establishes identity.
      const owner = request.headers.get("x-screenless-owner");
      if (!subject) {
        response = problem(401, "Authentication required");
      } else if ((owner !== null || ["transcribe", "voice", "speech", "speech-channel", "home", "reads", "intent", "background"].includes(route)) && owner !== await browserOwner(subject)) {
        response = problem(403, "Your account changed. Reload Screenless to continue.");
      } else if (request.method === "POST" && (!origin || origin !== expected)) {
        response = problem(403, "Invalid request origin");
      } else if (customerMode() && route === "connections" && !session.integrations) {
        response = problem(503, "Connected apps are unavailable until account verification is configured.");
      } else if (!process.env.APP_ID || (["chat", "frontend-token", "health", "home", "intent"].includes(route) && !process.env.THESYS_API_KEY)) {
        response = problem(503, "Service not configured");
      } else {
        const count = await requestCount(route + ":" + subject);
        response = count > (route === "intent" ? 20 : route === "voice" || route === "speech-channel" || route === "home" ? 3 : ["chat", "transcribe", "speech"].includes(route) ? 10 : 30)
          ? problem(429, "Too many requests")
          : await run(request, process.env.APP_ID + ":" + subject, session.integrations, session.linkedOwner);
      }
    } catch (error) {
      if (error instanceof OwnerLinkRequired) {
        response = problem(403, "Sign in through Cloudflare Access to link your existing workspace.");
      } else if (error instanceof OpenUIApiError && error.status && error.status >= 400 && error.status < 500) {
        response = problem(error.status, error.message);
      } else {
        response = problem(502, "Upstream service unavailable");
      }
    }
    response.headers.set("Cache-Control", "private, no-store, no-transform");
    console.info(JSON.stringify({ route, status: response.status }));
    return response;
  };
}
