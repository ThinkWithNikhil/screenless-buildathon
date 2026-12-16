import { DurableObject } from "cloudflare:workers";
import migration from "./auth.sql";
import backgroundMigration from "./background.sql";
import worker from "./worker.js";

// Run the D1 adapter's SQL against a fresh SQLite database in Wrangler's smoke directory.
export class TestDatabase extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec(migration);
    ctx.storage.sql.exec(backgroundMigration);
  }
  query(sql, args) {
    const cursor = this.ctx.storage.sql.exec(sql, ...args);
    return { results: cursor.toArray(), meta: { changes: cursor.rowsWritten } };
  }
}

const pilotSubject = "original-subject";
const connectUrl = "https://app.composio.dev/link/lt_smoke";

function composioFixture(bindings) {
  const owner = bindings.APP_ID + ":" + pilotSubject;
  const account = {
    id: "ca_private", status: "ACTIVE", user_id: owner, toolkit: { slug: "googlecalendar" },
    experimental: { account_type: "PRIVATE" }, state: { val: { oauth_token: "private-token" } },
  };
  let items = [];
  let reads = 0;
  const redeemed = new Set();
  return async (request, url) => {
    if (request.redirect === "follow" || request.headers.has("cookie") ||
        request.headers.get("x-api-key") !== bindings.COMPOSIO_API_KEY) throw new Error("Unsafe Composio request");
    if (request.method === "GET" && url.pathname === "/api/v3.1/connected_accounts" &&
        url.searchParams.get("user_ids") === owner && url.searchParams.get("account_type") === "PRIVATE") {
      return Response.json({ items });
    }
    const body = await request.json();
    if (request.method === "POST" && url.pathname === "/api/v3.1/tool_router/session/trs_smoke/link" &&
        body.toolkit === account.toolkit.slug) {
      return Response.json({ redirect_url: connectUrl, connected_account_id: account.id }, { status: 201 });
    }
    if (request.method !== "POST" || body.user_id !== owner) throw new Error("Unexpected Composio owner");
    if (url.pathname === "/api/v3.1/tool_router/session" && body.toolkits.enable[0] === account.toolkit.slug &&
        body.tags.enable[0] === "readOnlyHint" && body.tags.disable.includes("destructiveHint") && body.instant === false) {
      return Response.json({ session_id: "trs_smoke" });
    }
    if (url.pathname === "/api/v3.1/connected_accounts/complete_auth") {
      const uri = body.session_uri;
      if (redeemed.has(uri) || uri === "invalid") return new Response("Expired", { status: 404 });
      redeemed.add(uri);
      // Even a successful redemption must match a single active private account.
      items = {
        foreign: [{ ...account, user_id: "other" }],
        shared: [{ ...account, experimental: { account_type: "SHARED" } }],
        pending: [{ ...account, status: "INITIALIZING" }],
        mismatch: [{ ...account, id: "ca_other" }],
        duplicate: [account, { ...account, id: "ca_other" }],
        valid: [account],
      }[uri];
      return Response.json({ connected_account_id: account.id, toolkit_slug: account.toolkit.slug });
    }
    if (url.pathname === "/api/v3.1/tools/execute/GOOGLECALENDAR_EVENTS_LIST" && body.connected_account_id === account.id) {
      const event = { summary: "Meeting " + ++reads, start: { dateTime: new Date().toISOString() } };
      return Response.json({ successful: true, log_id: "log_test", data: { items: [event] } });
    }
    throw new Error("Unexpected Composio request");
  };
}

const smoke = {
  async test(_, env, ctx) {
    const email = "participant@example.test";
    const codes = new Map();
    let readings = 0;
    globalThis.fetch = async (input, init) => {
      // Let workerd validate the real request options before stubbing the transport.
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === "https://api.openai.com" && url.pathname === "/v1/realtime") {
        if (request.headers.has("cookie") || request.headers.get("authorization") !== "Bearer " + bindings.OPENAI_API_KEY)
          throw Error("Unexpected speech headers");
        const [client, service] = Object.values(new WebSocketPair());
        service.accept();
        service.addEventListener("message", () => {
          readings++;
          service.send(JSON.stringify({ type: "response.output_audio.delta", delta: "AQI=" }));
          service.send(JSON.stringify({ type: "response.done", response: { status: "completed",
            usage: { input_tokens: 0, output_tokens: 8, output_token_details: { audio_tokens: 5 } } } }));
        });
        service.send(JSON.stringify({ type: "session.created" }));
        return new Response(null, { status: 101, webSocket: client });
      }
      if (url.origin === "https://backend.composio.dev") return composio(request, url);
      if (request.url !== "https://api.resend.com/emails" || request.headers.has("cookie") ||
          request.headers.get("authorization") !== "Bearer " + bindings.RESEND_API_KEY) {
        throw new Error("Unexpected outbound request");
      }
      const message = await request.json();
      codes.set(message.to[0], message.text.match(/\b\d{6}\b/)[0]);
      return Response.json({ id: crypto.randomUUID() });
    };
    const db = env.DB.get(env.DB.newUniqueId());
    const origin = "https://screenless.example.com";
    const bindings = {
      SCREENLESS_AUTH: "customer", APP_ID: "test", OPENAI_API_KEY: crypto.randomUUID(), BETTER_AUTH_SECRET: crypto.randomUUID(),
      ACCESS_EMAIL: "pilot@example.test", COMPOSIO_API_KEY: crypto.randomUUID(),
      GOOGLE_CLIENT_ID: crypto.randomUUID(), GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
      RESEND_API_KEY: crypto.randomUUID(), AUTH_EMAIL_FROM: "login@example.test", THESYS_API_KEY: crypto.randomUUID(),
      AUTH_DB: {
        exec: sql => db.query(sql, []),
        batch: statements => Promise.all(statements.map(s => s.all())),
        prepare: sql => ({ bind: (...args) => ({
          all: () => db.query(sql, args), run: () => db.query(sql, args),
          first: async name => (await db.query(sql, args)).results[0]?.[name] ?? null,
        }) }),
      },
    };
    const composio = composioFixture(bindings);
    let sessionCookie;
    async function check(path, expected, data, site = origin, extraHeaders = {}) {
      const request = new Request(origin + path, {
        method: data ? "POST" : "GET", body: JSON.stringify(data),
        headers: { ...extraHeaders, host: "screenless.example.com", origin: site, "content-type": "application/json",
          "cf-connecting-ip": "192.0.2.1", "cf-access-authenticated-user-email": "unverified@example.test" },
      });
      const response = await worker.fetch(request, bindings, ctx);
      const text = await response.text();
      if (path === "/api/auth/sign-in/email-otp") {
        sessionCookie = response.headers.getSetCookie().find(value => value.includes("screenless.session_token="))?.split(";")[0];
      }
      if (response.status !== expected) throw new Error(path + " returned " + response.status + ", expected " + expected);
      if ([bindings.BETTER_AUTH_SECRET, bindings.GOOGLE_CLIENT_SECRET, bindings.RESEND_API_KEY, bindings.THESYS_API_KEY,
        bindings.COMPOSIO_API_KEY, "unverified@example.test", "private-token", "ca_private"].some(s => text.includes(s))) {
        throw new Error("Sensitive data appeared in " + path);
      }
      return text;
    }

    const page = await check("/", 200);
    if (!page.includes("Sign in to Screenless") || !page.includes("Continue with Google") || !page.includes("Email me a code")) {
      throw new Error("Incorrect signed-out page");
    }
    await check("/api/health", 401);
    await check("/api/connections", 401);
    await check("/api/frontend-token", 401, {});
    await check("/api/chat", 401, {});
    await check("/api/auth/update-user", 404, {});
    await check("/api/auth/sign-in/email", 404, {});
    const options = { provider: "google", callbackURL: "/", errorCallbackURL: "/?authError=1", disableRedirect: true };
    await check("/api/auth/sign-in/social", 403, options, "https://other.example");
    const google = new URL(JSON.parse(await check("/api/auth/sign-in/social", 200, options)).url);
    if (google.origin !== "https://accounts.google.com" || !google.searchParams.get("state") ||
        google.searchParams.get("redirect_uri") !== origin + "/api/auth/callback/google") {
      throw new Error("Unexpected Google authorization URL");
    }

    async function login(address) {
      await check("/api/auth/email-otp/send-verification-otp", 200, { email: address, type: "sign-in" });
      const otp = codes.get(address);
      if (!otp) throw new Error("Email delivery was skipped");
      await check("/api/auth/sign-in/email-otp", 200, { email: address, otp });
      if (!sessionCookie) throw new Error("No session cookie");
      return sessionCookie;
    }
    const cookie = await login(email);
    await check("/api/health", 200, undefined, origin, { cookie });
    const workspace = await check("/", 200, undefined, origin, { cookie });
    if (!workspace.includes(email) || workspace.includes("Sign in to Screenless")) throw new Error("Missing workspace");
    const userId = (await db.query("SELECT id FROM user WHERE email = ?", [email])).results[0].id;
    const scope = new TextEncoder().encode(JSON.stringify([bindings.APP_ID, "user_" + userId]));
    const digest = await crypto.subtle.digest("SHA-256", scope);
    const owner = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    await check("/api/connections", 503, undefined, origin, { cookie });

    const pilot = { cookie: await login(bindings.ACCESS_EMAIL) };
    await db.query("INSERT INTO workspace_owner (userId, subject) SELECT id, ? FROM user WHERE email = ?",
      [pilotSubject, bindings.ACCESS_EMAIL]);
    const apps = (query, expected = 200, data) => check("/api/connections" + query, expected, data, origin, pilot);
    const list = JSON.parse(await apps("?list=1"));
    if (list.accounts.some(a => a.connected)) throw new Error("Unexpected account before linking");
    const link = JSON.parse(await apps("", 200, { toolkit: "googlecalendar" }));
    if (link.connectUrl !== connectUrl) throw new Error("Missing Connect Link");
    const callback = "/callback?session_uri=";
    await check("/api/connections" + callback + "valid", 503, undefined, origin, { cookie });
    await apps(callback + "valid&user_id=other", 400);
    for (const uri of ["invalid", "foreign", "shared", "pending", "mismatch", "duplicate"]) {
      await apps(callback + uri, 400);
    }
    await apps(callback + "valid");
    await apps(callback + "valid", 400);
    for (const n of [1, 2]) {
      await check("/", 200, undefined, origin, pilot);
      const { accounts } = JSON.parse(await apps("?home=googlecalendar"));
      const calendar = accounts.find(a => a.toolkit === "googlecalendar");
      if (!calendar?.connected || calendar.glance?.items[0]?.label !== "Meeting " + n) {
        throw new Error("Missing fresh calendar data after reload");
      }
    }
    await check("/api/connections", 503, undefined, origin, { cookie });
    // Invoke the real scheduled entry point. The only upstream here is
    // the scoped, read-only Composio fixture. No tab, cookie or user request
    // enters the worker during preparation.
    const endpoint = "/api/home/background";
    await check(endpoint + "/tick", 404, {}, origin, { ...pilot, "x-screenless-cron": "true" });
    await check(endpoint, 403, undefined, origin, pilot);
    await check(endpoint, 403, undefined, origin, { ...pilot, "x-screenless-owner": owner });
    const pilotKey = new TextEncoder().encode(JSON.stringify([bindings.APP_ID, pilotSubject]));
    const pilotDigest = await crypto.subtle.digest("SHA-256", pilotKey);
    const homeHeaders = { ...pilot, "x-screenless-owner": Array.from(new Uint8Array(pilotDigest),
      n => n.toString(16).padStart(2, "0")).join("") };
    const prepare = async data => JSON.parse(await check(endpoint, 200, data, origin, homeHeaders));
    if ((await prepare()).settings) throw Error("Found a default grant");
    const calendar = JSON.parse(await apps("?list=1")).accounts.find(a => a.toolkit === "googlecalendar");
    const utc = new Date().getUTCHours();
    const timezone = utc < 7 ? "Etc/GMT-10" : utc > 19 ? "Etc/GMT+10" : "UTC";
    const plan = { enabled: true, timezone, cadence: "daily", topics: [], sources: { googlecalendar: calendar.accountVersion } };
    await check(endpoint, 403, plan, "https://unrelated.example", homeHeaders);
    const enrolled = await prepare(plan);
    if (!enrolled.revision || enrolled.snapshot) throw Error("Write did not establish a scoped enrollment");
    await worker.scheduled({}, bindings, ctx);
    await worker.scheduled({}, bindings, ctx);
    const snapshot = (await prepare()).snapshot;
    if (snapshot?.accounts[0]?.glance?.items[0]?.label !== "Meeting 3" || snapshot.accounts.length !== 1)
      throw Error("Scheduled Home didn't save exactly one scoped update");
    const unrelated = JSON.parse(await check(endpoint, 200, undefined, origin, { cookie, "x-screenless-owner": owner }));
    if (unrelated.settings || unrelated.snapshot) throw Error("Home crossed an account boundary");
    if ((await prepare({ ...plan, revision: enrolled.revision, enabled: false })).snapshot) throw Error("Pause retained the preview");
    await check(endpoint, 409, { ...plan, revision: enrolled.revision }, origin, homeHeaders);
    if ((await prepare({ remove: true })).settings) throw Error("Home deletion failed");

    // A warm channel must re-check the original cookie before every reading.
    const upgrade = await worker.fetch(new Request(origin + "/api/voice/speech", {
      headers: { cookie, origin, host: "screenless.example.com", upgrade: "websocket",
        "sec-websocket-protocol": "screenless." + owner },
    }), bindings, ctx);
    const channel = upgrade.webSocket;
    if (!channel) throw Error("Customer speech upgrade " + upgrade.status);
    const next = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Customer speech timeout")), 3000);
      channel.onmessage = ({ data }) => {
        if (typeof data === "string") { clearTimeout(timer); resolve(data); }
      };
      channel.onclose = () => { clearTimeout(timer); resolve("closed"); };
    });
    const ready = next();
    channel.accept();
    if (await ready !== "ready") throw Error("Customer voice unavailable");
    const done = next();
    channel.send("Morning");
    if (await done !== "done" || readings !== 1) throw Error("Missing customer reading");
    await check("/api/auth/sign-out", 200, {}, origin, { cookie, "x-screenless-owner": owner });
    const closed = next();
    channel.send("After sign out");
    if (await closed !== "closed" || readings !== 1) throw Error("Sign-out did not protect the open channel");
    await check("/api/health", 401, undefined, origin, { cookie });
  },
};
export default smoke;
