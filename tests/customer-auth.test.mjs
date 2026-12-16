import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { generateKeyPair, SignJWT, exportJWK } from "jose";

const origin = "https://screenless.example.com";
const { outputFiles } = buildSync({
  stdin: { resolveDir: process.cwd(), contents: `
    export { GET, POST } from "./src/app/api/auth/[...all]/route";
    export { currentSession, providers, OwnerLinkRequired } from "./src/server/customer-auth";
    export { browserOwner } from "./src/server/access";
    export { GET as health } from "./src/app/api/health/route";
    export { GET as connections } from "./src/app/api/connections/route";
  ` },
  platform: "node", format: "cjs", packages: "external", bundle: true, write: false,
});
const load = compileFunction(outputFiles[0].text, ["module", "require", "process", "fetch"]);
const require = createRequire(import.meta.url);

// Exercise the installed Better Auth D1 dialect with real SQLite statements.
// Only the Worker binding and outbound identity/email services are simulated.
function setup(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(readFileSync("migrations/0001_auth.sql", "utf8"));
  const db = {
    exec: query => sql.exec(query),
    batch: statements => Promise.all(statements.map(s => s.all())),
    prepare(query) {
      const stmt = sql.prepare(query);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first(key) { const row = stmt.get(...args); return row ? row[key] : null; },
        async run() { return stmt.run(...args); },
        async all() {
          const results = stmt.all(...args);
          return { results, meta: sql.prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").get() };
        },
      };
    },
  };
  const env = {
    NODE_ENV: "production", SCREENLESS_AUTH: "customer", APP_ID: "test", THESYS_API_KEY: crypto.randomUUID(),
    ACCESS_EMAIL: "owner@example.test", ACCESS_AUD: "app", ACCESS_ISSUER: "https://auth-test.cloudflareaccess.com",
    BETTER_AUTH_SECRET: crypto.randomUUID(), RESEND_API_KEY: crypto.randomUUID(), AUTH_EMAIL_FROM: "test@example.test",
    GOOGLE_CLIENT_ID: crypto.randomUUID(), GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
  };
  const codes = new Map();
  const send = async (url, init) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(init.headers.Authorization, "Bearer " + env.RESEND_API_KEY);
    const { to, text } = JSON.parse(init.body);
    if (to[0] === "fail@example.test") return new Response("private details", {status: 500});
    codes.set(to[0], text.match(/\b\d{6}\b/)[0]);
    return Response.json({ id: crypto.randomUUID() });
  };
  function boot() {
    const mod = {};
    load(mod, spec => spec === "@opennextjs/cloudflare" ? { getCloudflareContext: () => ({env:{ AUTH_DB: db }}) } : require(spec), { env }, send);
    return mod.exports;
  }
  const api = boot();
  const post = (path, data, headers = {}) => api.POST(new Request(origin + "/api/auth/" + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.1", ...Object.fromEntries(new Headers(headers)) },
  }));
  const sendCode = email => post("email-otp/send-verification-otp", { email, type: "sign-in" });
  async function login(email) {
    const sent = await sendCode(email);
    assert.equal(sent.status, 200);
    const otp = codes.get(email);
    assert.match(otp, /^\d{6}$/);
    assert.ok(!sql.prepare('SELECT value FROM verification').all().some(row => row.value.includes(otp)));
    const signed = await post("sign-in/email-otp", { email, otp });
    assert.equal(signed.status, 200);
    assert.deepEqual(await signed.json(), { success: true });
    const cookies = signed.headers.getSetCookie();
    const session = cookies.find(value => value.includes("screenless.session_token="));
    assert.match(session, /HttpOnly/i);
    assert.match(session, /Secure/i);
    assert.match(session, /SameSite=Lax/i);
    return new Headers({ cookie: session.split(";")[0] });
  }
  return { api, boot, sql, env, post, login, sendCode, codes };
}

test("verified customers survive reload, stay isolated, and lose access after sign-out or expiry", async t => {
  const { api, login, post, boot, sql, codes } = setup(t);
  const email = "alice@example.test";
  const a = await login(email);
  const alice = await api.currentSession(a);
  assert.equal(alice.account.email, email);
  assert.equal(alice.linkedOwner, false);
  assert.deepEqual(await boot().currentSession(a), alice);
  assert.notEqual((await post("sign-in/email-otp", { email, otp: codes.get(email) })).status, 200);
  const b = await login("bob@example.test");
  const bob = await api.currentSession(b);
  assert.notEqual(bob.subject, alice.subject);
  const owner = await api.browserOwner(alice.subject);
  const status = (headers, route = api.health) => route(new Request(origin + "/api/health", { headers }));
  assert.equal((await status(a)).status, 200);
  assert.equal((await status(a, api.connections)).status, 503);
  b.set("x-screenless-owner", owner);
  assert.equal((await status(b)).status, 403);
  assert.equal((await post("sign-out", {}, b)).status, 403);
  a.set("x-screenless-owner", owner);
  const signedOut = await post("sign-out", {}, a);
  assert.equal(signedOut.status, 200);
  assert.match(signedOut.headers.get("set-cookie"), /Max-Age=0/i);
  assert.equal(await api.currentSession(a), null);
  assert.equal((await status(a)).status, 401);
  assert.equal((await api.currentSession(b)).subject, bob.subject);
  assert.equal((await api.currentSession(await login(email))).subject, alice.subject);
  assert.equal(sql.prepare("SELECT count(*) n FROM user").get().n, 2);
  sql.exec("UPDATE session SET expiresAt = '2000-01-01T00:00:00.000Z'");
  assert.equal(await api.currentSession(b), null);
});

test("the owner must prove both identities once to retain the old workspace", async t => {
  const { api, login, env, boot } = setup(t);
  const headers = await login(env.ACCESS_EMAIL);
  headers.set("cf-access-authenticated-user-email", env.ACCESS_EMAIL);
  await assert.rejects(api.currentSession(headers), api.OwnerLinkRequired);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  t.mock.method(globalThis, "fetch", async input => {
    assert.equal(String(input), env.ACCESS_ISSUER + "/cdn-cgi/access/certs");
    return Response.json({ keys: [{...jwk, kid:"test"}] });
  });
  const jwt = await new SignJWT({ type: "app", email: env.ACCESS_EMAIL, sub: "original-subject" })
    .setIssuedAt().setExpirationTime("5m").setIssuer(env.ACCESS_ISSUER).setAudience(env.ACCESS_AUD)
    .setProtectedHeader({ alg: "RS256", kid: "test" }).sign(privateKey);
  headers.set("cf-access-jwt-assertion", jwt);
  assert.equal((await api.currentSession(headers)).subject, "original-subject");
  headers.delete("cf-access-jwt-assertion");
  assert.equal((await boot().currentSession(headers)).subject, "original-subject");
  assert.equal((await api.currentSession(headers)).integrations, false);
  env.COMPOSIO_API_KEY = crypto.randomUUID();
  const guest = await login("guest@example.test");
  assert.equal((await boot().currentSession(headers)).integrations, true);
  assert.equal((await boot().currentSession(headers)).linkedOwner, true);
  assert.equal((await boot().currentSession(guest)).integrations, false);
  env.COMPOSIO_CALLBACK_VERIFIED = "0";
  assert.equal((await api.currentSession(headers)).integrations, false);
  env.COMPOSIO_CALLBACK_VERIFIED = "1";
  assert.equal((await api.currentSession(guest)).integrations, true);
  assert.equal((await api.currentSession(guest)).linkedOwner, false);
  assert.notEqual((await api.currentSession(guest)).subject, "original-subject");
});

test("only approved operations and same-origin requests run, and malformed or unavailable auth fails closed", async t => {
  const { api, env, post, sendCode, codes } = setup(t);
  const email = "person@example.test";
  assert.equal((await post("update-user", {})).status, 404);
  assert.equal((await post("email-otp/send-verification-otp", { email, type:"forget-password" })).status, 400);
  assert.equal((await post("email-otp/send-verification-otp", { email, type:"sign-in" }, { origin:"https://other.test" })).status, 403);
  assert.equal((await post("sign-in/email-otp", { email, otp:"123456", userId:"someone" })).status, 400);
  assert.equal(codes.size, 0);
  const unavailable = await sendCode("fail@example.test");
  assert.equal(unavailable.status, 503);
  assert.doesNotMatch(await unavailable.text(), /private details/);
  assert.equal((await sendCode(email)).status, 200);
  const wrong = codes.get(email) === "000000" ? "111111" : "000000";
  assert.equal((await post("sign-in/email-otp", { email, otp:wrong })).status, 400);
  assert.equal((await sendCode(email)).status, 200);
  assert.equal((await sendCode(email)).status, 429);
  env.NODE_ENV = "development";
  env.LOCAL_DEV_AUTH = "1";
  assert.equal(await api.currentSession(new Headers({host:"127.0.0.1:3000"})), null);
  env.NODE_ENV = "production";
  delete env.BETTER_AUTH_SECRET;
  assert.deepEqual(api.providers(), { google:false, emailOtp:false });
  assert.equal((await sendCode(email)).status, 404);
  delete env.SCREENLESS_AUTH;
  assert.equal((await post("sign-out", {})).status, 404);
});

test("Google uses the registered callback and a cancelled login never grants a session", async t => {
  const { api, post } = setup(t);
  const options = { provider: "google", callbackURL: "/", errorCallbackURL: "/?authError=1", disableRedirect: true };
  assert.equal((await post("sign-in/social", { ...options, callbackURL: "https://elsewhere.test" })).status, 400);
  const response = await post("sign-in/social", options);
  assert.equal(response.status, 200);
  const auth = new URL((await response.json()).url);
  assert.equal(auth.origin, "https://accounts.google.com");
  assert.equal(auth.searchParams.get("redirect_uri"), origin + "/api/auth/callback/google");
  const result = await api.GET(new Request(origin + "/api/auth/callback/google?error=access_denied"));
  assert.equal(result.headers.get("location"), "/?authError=1");
  assert.match(result.headers.get("cache-control"), /no-store/);
});

test("Google callbacks restore the same customer workspace and reject unverified or unmanaged addresses", async t => {
  const { api, boot, env, post, sql } = setup(t);
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid: "test-google", alg: "RS256", use: "sig" };
  const exchanges = [];
  let idToken;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const request = new Request(input, init);
    if (request.url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] });
    assert.equal(request.url, "https://oauth2.googleapis.com/token");
    assert.equal(request.method, "POST");
    exchanges.push(new URLSearchParams(await request.text()));
    return Response.json({
      access_token: crypto.randomUUID(), expires_in: 3600, token_type: "Bearer", id_token: idToken,
    });
  });

  async function callback(email, verified = true) {
    const start = await post("sign-in/social", {
      provider: "google", callbackURL: "/", errorCallbackURL: "/?authError=1", disableRedirect: true,
    });
    assert.equal(start.status, 200);
    const auth = new URL((await start.json()).url).searchParams;
    const cookie = start.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const code = crypto.randomUUID();
    idToken = await new SignJWT({ email, email_verified: verified, name: "Test Customer" })
      .setSubject("google-" + email).setIssuedAt().setExpirationTime("5m")
      .setAudience(env.GOOGLE_CLIENT_ID).setIssuer("https://accounts.google.com")
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).sign(privateKey);
    const url = new URL(auth.get("redirect_uri"));
    url.search = new URLSearchParams({ code, state: auth.get("state") });
    const response = await api.GET(new Request(url, { headers: { cookie, "cf-connecting-ip": "192.0.2.1" } }));
    assert.equal(response.status, 303);
    const exchange = exchanges.shift();
    assert.equal(exchange?.get("code"), code);
    assert.equal(exchange.get("redirect_uri"), auth.get("redirect_uri"));
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(exchange.get("code_verifier")));
    assert.equal(Buffer.from(hash).toString("base64url"), auth.get("code_challenge"));
    const session = response.headers.getSetCookie().find(value => value.includes("screenless.session_token="));
    return { location: response.headers.get("location"), session };
  }

  const email = "screenless.test.user@gmail.com";
  const first = await callback(email);
  assert.equal(first.location, "/");
  assert.match(first.session, /HttpOnly/i);
  const headers = new Headers({ cookie: first.session.split(";")[0] });
  const user = await api.currentSession(headers);
  assert.equal(user.account.email, email);
  assert.deepEqual(await boot().currentSession(headers), user);
  const second = await callback(email);
  assert.equal(second.location, "/");
  const next = await boot().currentSession(new Headers({ cookie: second.session.split(";")[0] }));
  assert.equal(next.subject, user.subject);
  assert.equal(await api.browserOwner(next.subject), await api.browserOwner(user.subject));
  for (const attempt of [await callback("unverified@gmail.com", false), await callback("unmanaged@example.test")]) {
    assert.equal(attempt.location, "/?authError=1");
    assert.equal(attempt.session, undefined);
  }
  assert.equal(sql.prepare("SELECT count(*) n FROM user").get().n, 1);
  assert.equal(sql.prepare("SELECT count(*) n FROM account WHERE providerId='google'").get().n, 1);
});

test("customer request limits span Worker restarts, reset after a minute and fail closed", async t => {
  const { api, login, boot, sql } = setup(t);
  const alice = await login("alice@example.test");
  const bob = await login("bob@example.test");
  const status = (worker, headers) => worker.health(new Request(origin + "/api/health", { headers }));
  assert.equal((await status(api, alice)).status, 200);
  sql.exec("UPDATE usage_window SET count = 30");
  assert.equal((await status(boot(), alice)).status, 429);
  assert.equal((await status(boot(), bob)).status, 200);
  sql.exec("UPDATE usage_window SET started = started - 60001");
  assert.equal((await status(api, alice)).status, 200);
  assert.equal(sql.prepare("SELECT max(count) AS n FROM usage_window").get().n, 1);
  sql.exec("DROP TABLE usage_window");
  assert.equal((await status(api, alice)).status, 502);
});
