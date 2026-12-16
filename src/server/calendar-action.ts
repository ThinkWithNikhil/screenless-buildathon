import { EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import { privateAccountId } from "./connections";

// This route, never the agent's tool session, can insert a single private event.
// Native events.insert supports a caller-supplied ID for safe reconciliation.
const proxy = "https://backend.composio.dev/api/v3.1/tools/execute/proxy";
const google = "https://www.googleapis.com/calendar/v3";
const audience = "screenless:calendar:v1";
const previewLifetime = 10 * 60 * 1000;
const encoder = new TextEncoder();
const readable = z.string().trim().min(1).refine(value => !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value));
const instant = z.string().max(40)
  .transform(value => value.replace(/(T\d\d:\d\d)(Z|[+-]\d\d:\d\d)$/, "$1:00$2"))
  .pipe(z.iso.datetime({ offset: true }))
  .refine(value => Number.isFinite(Date.parse(value)))
  .transform(value => new Date(value).toISOString());
const eventDetails = z.strictObject({
  title: readable.max(180),
  location: readable.max(320).optional(),
  start: instant,
  end: instant,
  timeZone: z.string().max(80).regex(/^(?:UTC|[A-Za-z_]+\/[A-Za-z0-9_+/-]+)$/).refine(timeZone => {
    try { new Intl.DateTimeFormat("en", { timeZone }); return true; }
    catch { return false; }
  }),
});
const requestSchema = z.union([
  eventDetails.extend({ action: z.literal("preview") }),
  z.strictObject({ action: z.enum(["confirm", "status"]), proof: z.string().min(1).max(7600) }),
]);
const proposalSchema = z.object({
  details: eventDetails, account: readable.max(320), connection: z.string(),
  jti: z.string().regex(/^[a-f0-9]{32}$/), expires: z.number(),
});
type Details = z.infer<typeof eventDetails>;
type Proposal = z.infer<typeof proposalSchema>;
type Json = Record<string, unknown>;

class CalendarError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function expired() {
  return new CalendarError(409, "expired", "Review the event again before adding it.");
}

function uncertain() {
  return new CalendarError(502, "uncertain", "Couldn’t verify the save. Check Google Calendar before trying again.");
}

function unavailable() {
  return new CalendarError(502, "unavailable", "Couldn’t check Google Calendar. Try again.");
}

// Derive a purpose-specific key. The opaque proposal can survive a Worker
// restart without persisting any calendar data or disclosing the account ID.
async function proofKey(secret: string) {
  const seed = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt: encoder.encode(audience), info: encoder.encode("event-confirmation"),
  }, seed, 256));
}

async function readProposal(proof: string, userId: string, key: Uint8Array) {
  try {
    const { payload } = await jwtDecrypt(proof, key, {
      audience, subject: userId, requiredClaims: ["exp", "jti"],
      keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
    });
    return proposalSchema.parse(payload);
  } catch { throw expired(); }
}

function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
}

function receipt(data: Json, proposal: Proposal) {
  if (data.id !== proposal.jti || data.status !== "confirmed" ||
      data.summary !== proposal.details.title || (data.location ?? "") !== (proposal.details.location ?? "") ||
      Date.parse(String(record(data.start).dateTime)) !== Date.parse(proposal.details.start) ||
      Date.parse(String(record(data.end).dateTime)) !== Date.parse(proposal.details.end)) throw uncertain();
  const url = typeof data.htmlLink === "string" && URL.canParse(data.htmlLink) ? new URL(data.htmlLink) : null;
  const safe = url && !url.username && !url.password && ["https://calendar.google.com", "https://www.google.com"].includes(url.origin)
    && url.pathname.startsWith("/calendar/");
  return Response.json({ saved: true, eventId: proposal.jti, ...(safe && { url: url.href }) });
}

function calendar(userId: string, connection: string, key: string, signal: AbortSignal, fetcher: typeof fetch) {
  // All paths and request fields are selected here, never forwarded from the client.
  async function call(path: string, body?: Json) {
    const response = await fetcher(proxy, {
      method: "POST", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { "x-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        user_id: userId, connected_account_id: connection,
        endpoint: google + path, method: body ? "POST" : "GET", body,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if ([401, 403].includes(response.status)) {
        throw new CalendarError(502, "permission", "Check the Composio project’s Proxy execute permission.");
      }
      throw unavailable();
    }
    const result = record(await response.json());
    if (result.status === 401) throw new CalendarError(409, "connect", "Reconnect Google Calendar in Connected apps.");
    if (result.status === 403) throw new CalendarError(403, "permission", "Google Calendar denied access. Check calendar permissions.");
    return { status: result.status, data: record(result.data) };
  }

  const primary = "/calendars/primary";
  const events = primary + "/events";
  return {
    async primaryId() {
      const { status, data } = await call(primary);
      const id = readable.max(320).safeParse(data.id);
      if (status !== 200 || !id.success) throw unavailable();
      return id.data;
    },
    async isBusy(account: string, details: Details) {
      const { status, data } = await call("/freeBusy", {
        timeMin: details.start, timeMax: details.end, items: [{ id: account }],
      });
      const result = record(record(data.calendars)[account]);
      if (status !== 200 || !Array.isArray(result.busy) ||
          (result.errors !== undefined && (!Array.isArray(result.errors) || result.errors.length))) throw unavailable();
      return result.busy.length > 0;
    },
    async check(proposal: Proposal) {
      const { status, data } = await call(events + "/" + proposal.jti);
      if (status === 404) return null;
      if (status !== 200) throw uncertain();
      return receipt(data, proposal);
    },
    async insert(proposal: Proposal) {
      const { title, location, start, end, timeZone } = proposal.details;
      try {
        const { status, data } = await call(events, {
          id: proposal.jti, summary: title, location, visibility: "private",
          start: { dateTime: start, timeZone }, end: { dateTime: end, timeZone },
        });
        if (status === 200 || status === 201) return receipt(data, proposal);
        if (status === 400) throw new CalendarError(400, "invalid", "Google Calendar rejected these event details.");
      } catch (error) {
        if (error instanceof CalendarError && ["connect", "permission", "invalid"].includes(error.code)) throw error;
      }
      // A duplicate ID, timeout or malformed reply may follow a committed
      // write. Reconcile by ID and never automatically submit another insert.
      const saved = await this.check(proposal).catch(() => null);
      if (saved) return saved;
      throw uncertain();
    },
  };
}

export async function calendarAction(userId: string, input: unknown, requestSignal: AbortSignal,
  fetcher: typeof fetch = fetch, key = process.env.COMPOSIO_API_KEY) {
  try {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) throw new CalendarError(400, "invalid", "Check the event title, date, time and time zone.");
    if (!key) throw new CalendarError(503, "configuration", "Connected apps are unavailable on this server.");
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(30_000)]);
    const encryptionKey = await proofKey(key);
    const request = parsed.data;
    let proposal: Proposal | undefined;
    let details: Details;
    if (request.action === "preview") {
      const { title, location, start, end, timeZone } = request;
      details = { title, location, start, end, timeZone };
    } else {
      proposal = await readProposal(request.proof, userId, encryptionKey);
      details = proposal.details;
    }
    if (request.action !== "status") {
      if (proposal && proposal.expires <= Date.now()) throw expired();
      if (Date.parse(details.start) <= Date.now() || Date.parse(details.end) <= Date.parse(details.start)) {
        throw new CalendarError(400, "invalid", "Choose a future start time and an end time after it.");
      }
    }
    const connection = await privateAccountId("googlecalendar", userId, signal, fetcher, key);
    if (!connection) throw new CalendarError(409, "connect", "Connect one Google Calendar account in Connected apps.");
    if (proposal && proposal.connection !== connection) throw expired();
    const provider = calendar(userId, connection, key, signal, fetcher);
    const account = await provider.primaryId();
    if (proposal && proposal.account !== account) throw expired();
    if (proposal && request.action === "status") {
      const saved = await provider.check(proposal);
      if (saved) return saved;
      throw uncertain();
    }
    if (await provider.isBusy(account, details)) {
      // If the first reply was lost, the new conflict may be our own event.
      if (proposal) {
        const saved = await provider.check(proposal);
        if (saved) return saved;
      }
      throw new CalendarError(409, "conflict", "This time is already busy on your primary calendar. Choose another time.");
    }
    if (proposal) {
      if (Date.now() >= proposal.expires) throw expired();
      return await provider.insert(proposal);
    }
    const expires = Math.min(Date.now() + previewLifetime, Date.parse(details.start));
    if (expires <= Date.now()) throw expired();
    const proof = await new EncryptJWT({ details, account, connection, expires })
      .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
      .setAudience(audience).setSubject(userId).setJti(crypto.randomUUID().replaceAll("-", ""))
      .setIssuedAt().setExpirationTime("24h").encrypt(encryptionKey);
    return Response.json({ ...details, account, proof, expiresAt: new Date(expires).toISOString() });
  } catch (error) {
    const failure = error instanceof CalendarError ? error : unavailable();
    return Response.json({ error: failure.message, code: failure.code }, { status: failure.status });
  }
}
