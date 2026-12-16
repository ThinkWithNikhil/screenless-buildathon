import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";
import { buildSync } from "esbuild";
import { completeConnection, connectionResponse, privateAccountId } from "../src/server/connections.ts";

const owner = "workspace:local-development";
const active = (slug, overrides = {}) => ({
  id: "ca_" + slug, status: "ACTIVE", toolkit: { slug }, user_id: owner,
  ...(slug === "spotify" && { auth_config: { id: "ac_server" } }),
  state: { val: { oauth_token: "hidden" } }, data: { private: "hidden" }, ...overrides,
});
const ok = data => ({ successful: true, log_id: "log_test", data });
const catalog = { listOnly: true };
const glances = { listOnly: false };
const connect = { connect: { toolkit: "googlecalendar" } };

function fixture(replies, toolResults = {}) {
  const calls = [];
  const key = crypto.randomUUID();
  async function fetcher(rawUrl, options) {
    const url = new URL(rawUrl);
    const body = options.body && JSON.parse(options.body);
    calls.push({ url, body, options });
    // Independent Home reads can reach the provider in any order.
    const reply = toolResults[url.pathname.split("/").pop()] ?? replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json(reply);
  }
  const run = (operation, secret = key) =>
    connectionResponse(owner, new AbortController().signal, operation, fetcher, secret);
  return { calls, run, key, fetcher };
}

test("lists only this owner's private accounts and never returns credentials", async () => {
  const f = fixture([{ items: [
    active("gmail", { user_id: "other" }), active("github", { experimental: { account_type: "SHARED" } }),
    active("googledrive", { status: "EXPIRED" }), active("googlecalendar", { is_disabled: true }),
  ], next_cursor: "two" }, { items: [active("other_app"), active("github", { auth_config: { is_disabled: true } })] }]);
  const response = await f.run(catalog);
  assert.equal(response.status, 200);
  const { accounts } = await response.json();
  assert.deepEqual(accounts.map(item => item.toolkit), ["googlecalendar", "spotify", "youtube", "gmail", "other_app", "googledrive", "github"]);
  assert.deepEqual(accounts.filter(a => a.connected).map(a => a.toolkit), ["other_app"]);
  assert.deepEqual(accounts.filter(a => a.error).map(a => a.toolkit).sort(), ["github", "googlecalendar", "googledrive"]);
  assert.doesNotMatch(JSON.stringify(accounts), /hidden|ca_|user_id|auth_config|log_id/);
  assert.equal(f.calls.length, 2);
  for (const { url, options } of f.calls) {
    assert.equal(url.origin, "https://backend.composio.dev");
    assert.equal(url.pathname, "/api/v3.1/connected_accounts");
    assert.equal(url.searchParams.get("user_ids"), owner);
    assert.equal(url.searchParams.get("account_type"), "PRIVATE");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.headers["x-api-key"], f.key);
  }
  assert.equal(f.calls[1].url.searchParams.get("cursor"), "two");
});

test("Home uses private accounts for plans, music and playlists, with no automatic inbox or work reads", async () => {
  const f = fixture([{ items: ["googlecalendar", "gmail", "github", "googledrive", "spotify", "youtube"].map(slug => active(slug)) }], {
    GOOGLECALENDAR_EVENTS_LIST: ok({ items: [
      { status: "cancelled", summary: "hidden" },
      { summary: "Dinner", start: { date: "2027-01-01" }, description: "hidden", htmlLink: "https://calendar.google.com/event" },
      { summary: "Hike", start: { dateTime: "2027-01-02T16:00:00+05:30" }, htmlLink: "https://other.invalid/hidden" },
    ] }),
    SPOTIFY_GET_RECENTLY_PLAYED_TRACKS: ok({ data: { items: [
      { track: { name: "Horizon", artists: [{ name: "Ada" }, { name: "Leo" }], external_urls: { spotify: "https://open.spotify.com/track/1" } } },
      { track: { name: "Other", external_urls: { spotify: "https://open.spotify.com.other.invalid/hidden" } } },
    ] }}),
    YOUTUBE_LIST_USER_PLAYLISTS: ok(JSON.stringify({ items: [
      { id: "PL-abc_1", snippet: { title: "Walks", description: "hidden" }, contentDetails: { itemCount: 1 } },
      { id: "hidden&malformed", snippet: { title: "Films" }, contentDetails: { itemCount: 2 } },
    ] })),
  });
  const result = await (await f.run({ ...glances, spotifyConfig: "ac_server" })).json();
  assert.doesNotMatch(JSON.stringify(result), /hidden|ca_|log_test/);
  const [calendar, music, video] = result.accounts.filter(a => a.glance).map(a => a.glance.items);
  assert.equal(calendar[0].detail, "All day");
  assert.equal(calendar[1].at, "2027-01-02T16:00:00+05:30");
  assert.equal(music[0].detail, "Ada, Leo");
  assert.equal(music[0].url, "https://open.spotify.com/track/1");
  assert.equal(video[0].url, "https://www.youtube.com/playlist?list=PL-abc_1");
  assert.equal(video[0].detail, "1 video");
  assert.equal(video[1].detail, "2 videos");
  assert.equal(result.accounts.find(a=>a.toolkit==="gmail").home, false);
  const reads = f.calls.slice(1).sort((a, b) => a.url.pathname.localeCompare(b.url.pathname));
  assert.deepEqual(reads.map(call => call.url.pathname.split("/").pop()),
    ["GOOGLECALENDAR_EVENTS_LIST", "SPOTIFY_GET_RECENTLY_PLAYED_TRACKS", "YOUTUBE_LIST_USER_PLAYLISTS"]);
  for (const { body } of f.calls.slice(1)) assert.equal(body.user_id, owner);
  assert.equal(reads[0].body.arguments.fields, "items(status,summary,start,end,htmlLink),nextPageToken");
  assert.deepEqual(reads[1].body, { user_id: owner, connected_account_id: "ca_spotify", arguments: { limit: 6 } });
  assert.deepEqual(reads[2].body.arguments, { part: "id,snippet,contentDetails", maxResults: 6 });
});

async function inboxVersion() {
  const f = fixture([{ items: [active("gmail")] }]);
  const { accounts } = await (await f.run(catalog)).json();
  const version = accounts.find(a => a.toolkit === "gmail").accountVersion;
  assert.match(version, /^[0-9a-f]{64}$/);
  return version;
}

test("Gmail Home requires consent matching the current private account even across reloads", async () => {
  const version = await inboxVersion();
  const f = fixture([{ items: [active("gmail")] }, { items: [active("gmail", { id: "ca_replaced" })] }]);
  for (const gmailVersion of [undefined, version]) {
    const { accounts } = await (await f.run({ ...glances, home: "gmail", gmailVersion })).json();
    const inbox = accounts.find(a => a.toolkit === "gmail");
    assert.equal(inbox.home, false);
    assert.equal(inbox.glance, undefined);
    if (gmailVersion) assert.notEqual(inbox.accountVersion, version);
  }
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(c => c.options.method === "GET"));
});

test("empty results remain distinct from failed tools and malformed counts", async () => {
  const f = fixture([{ items: ["googlecalendar", "spotify", "youtube", "gmail"].map(slug => active(slug)) }], {
    GOOGLECALENDAR_EVENTS_LIST: ok({ items: [] }),
    SPOTIFY_GET_RECENTLY_PLAYED_TRACKS: ok({ items: [{ track: {} }] }),
    YOUTUBE_LIST_USER_PLAYLISTS: { successful: true, data: [] },
    GMAIL_GET_LABEL: ok({ messagesUnread: "hidden" }),
  });
  const { accounts } = await (await f.run({ ...glances, spotifyConfig: "ac_server", home: "googlecalendar,spotify,youtube,gmail", gmailVersion: await inboxVersion() })).json();
  assert.match(accounts[0].glance.empty, /No events/);
  assert.deepEqual(accounts[0].glance.items, []);
  for (const account of accounts.slice(1)) {
    assert.equal(account.connected, true);
    assert.ok(account.error);
    assert.equal(account.glance, undefined);
    assert.doesNotMatch(account.error, /hidden/);
  }
});

test("YouTube quota pauses only the affected account until the next Pacific day, including reloads", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync("migrations/0001_auth.sql", "utf8"));
  const quotaStore = {
    prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: key => stmt.get(...args)?.[key] ?? null,
        run: () => stmt.run(...args),
      }) };
    },
  };
  let now = Date.parse("2026-12-16T07:45:00Z");
  t.mock.method(Date, "now", () => now);
  const accounts = { items: [active("youtube")] };
  const problem = { error: { code: 403, message: "hidden", errors: [{ reason: "quotaExceeded", domain: "youtube.quota" }] } };
  const failed = { successful: false, error: JSON.stringify(problem), log_id: "private-log" };
  const operation = { ...glances, home: "youtube", quotaStore };
  const refresh = async f => (await (await f.run(operation)).json()).accounts.find(a => a.toolkit === "youtube");
  const first = await refresh(fixture([accounts, failed]));
  assert.equal(first.connected, true);
  assert.match(first.error, /daily YouTube limit/);
  assert.doesNotMatch(JSON.stringify(first), /hidden|private-log|ca_youtube/);
  now += 5 * 60000;
  const reloaded = fixture([accounts]);
  assert.equal((await refresh(reloaded)).error, first.error);
  assert.equal(reloaded.calls.length, 1);
  const other = fixture([{ items: [active("youtube", { id: "ca_other" })] }, ok({ items: [] })]);
  assert.equal((await refresh(other)).glance.title, "Your playlists");
  now = Date.parse("2026-12-16T08:00:00Z");
  const tomorrow = fixture([accounts, ok({ items: [] })]);
  assert.equal((await refresh(tomorrow)).glance.title, "Your playlists");
  assert.equal(tomorrow.calls.length, 2);
  const denied = await refresh(fixture([accounts, { successful: false, error: "Forbidden" }]));
  assert.match(denied.error, /permissions/);
  assert.equal((await refresh(fixture([accounts, ok({ items: [] })]))).error, undefined);
});

test("hidden Home cards cause no provider reads and custom tool slugs cannot be requested", async () => {
  const f = fixture([{ items: [active("googlecalendar"), active("gmail")] }]);
  assert.equal((await f.run({ ...glances, home: "gmail,GMAIL" })).status, 400);
  assert.equal((await f.run({ ...glances, home: "GMAIL_SEND_EMAIL" })).status, 400);
  assert.equal((await f.run({ ...glances, home: "googlecalendar,googlecalendar".repeat(12) })).status, 400);
  assert.equal(f.calls.length, 0);
  const { accounts } = await (await f.run({ ...glances, home: "" })).json();
  assert.equal(accounts.filter(a => a.home || a.glance).length, 0);
  assert.equal(f.calls.length, 1);
});

test("a fresh request reads changed data and stops reaching an account after revocation", async () => {
  const account = { items: [active("gmail")] };
  const f = fixture([account, ok({ messagesUnread: 12 }), account, ok({ messagesUnread: 1 }),
    { items: [active("gmail", { status: "REVOKED" })] }]);
  const gmailVersion = await inboxVersion();
  const reload = async () => (await (await f.run({ ...glances, home: "gmail", gmailVersion })).json()).accounts.find(item => item.toolkit === "gmail");
  assert.equal((await reload()).glance.items[0].label, "12");
  assert.equal((await reload()).glance.items[0].label, "1");
  const revoked = await reload();
  assert.equal(revoked.connected, false);
  assert.equal(revoked.glance, undefined);
  assert.match(revoked.error, /Reconnect/);
  assert.equal(f.calls.length, 5);
  assert.deepEqual(f.calls[1].body, { user_id: owner, connected_account_id: "ca_gmail", arguments: { id: "INBOX", user_id: "me" } });
});

test("sign-in only creates an owner-scoped link for a supported app and rejects redirect tricks", async () => {
  const session = { session_id: "trs_test" };
  const connectUrl = "https://connect.composio.dev/link/lt_test";
  const f = fixture([{items:[]}, session, { redirect_url: connectUrl, link_token: "hidden" }]);
  for (const input of [{ toolkit: "../unknown" }, { toolkit: "github", user_id: "other" }, {}, "bad"]) {
    assert.equal((await f.run({ connect: input })).status, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await (await f.run(connect)).json(), { connectUrl });
  assert.equal(f.calls[1].body.user_id, owner);
  assert.deepEqual(f.calls[1].body.toolkits, { enable: ["googlecalendar"] });
  assert.deepEqual(f.calls[1].body.tags.enable, ["readOnlyHint"]);
  assert.equal(f.calls[1].body.instant, false);
  assert.deepEqual(f.calls[2].body, { toolkit: "googlecalendar" });
  for (const redirect_url of ["javascript:alert(1)", "https://app.composio.dev.evil.test/link/x", "https://user@app.composio.dev/link/x", "https://app.composio.dev:444/link/x", "http://connect.composio.dev/link/x"]) {
    assert.equal((await fixture([{items:[]}, session, { redirect_url }]).run(connect)).status, 502);
  }
});

test("missing configuration and provider errors never expose raw provider responses", async () => {
  const f = fixture([new Error("hidden"), new Response("hidden", { status: 403 }), { message: "hidden" }]);
  assert.equal((await f.run(catalog, "")).status, 503);
  assert.equal(f.calls.length, 0);
  for (let i = 0; i < 3; i++) {
    const result = await f.run(catalog);
    assert.equal(result.status, 502);
    assert.doesNotMatch(await result.text(), /hidden/);
  }
});

test("authenticated route enforces origin, identity, payload size and no-store without the language model", async () => {
  const { outputFiles } = buildSync({
    entryPoints: ["src/app/api/connections/route.ts"], platform: "node", format: "cjs",
    packages: "external", write: false, bundle: true,
  });
  const compiled = {};
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", COMPOSIO_API_KEY: crypto.randomUUID() };
  const visited = [];
  const fetcher = async url => { visited.push(new URL(url)); return Response.json({ items: [] }); };
  compileFunction(outputFiles[0].text, ["module", "require", "process", "fetch"])(
    compiled, createRequire(import.meta.url), { env }, fetcher);
  const { GET, POST } = compiled.exports;
  const origin = "http://localhost:3000";
  const headers = { host: "localhost:3000", "content-type": "application/json", origin };
  const path = origin + "/api/connections";
  assert.equal((await GET(new Request(path, { headers: { host: "foreign.test" } }))).status, 401);
  assert.equal((await GET(new Request(path + "?user_id=other", { headers }))).status, 400);
  const post = (body, extra) => POST(new Request(path, { method: "POST", headers: { ...headers, ...extra }, body }));
  assert.equal((await post("{}", { origin: "https://other.test" })).status, 403);
  assert.equal((await post("{")).status, 400);
  assert.equal((await post("x".repeat(513))).status, 413);
  assert.equal((await post(JSON.stringify({ disconnect: "../Gmail" }))).status, 400);
  assert.equal((await GET(new Request(path + "?home=github", { headers }))).status, 400);
  for (const query of [
    "list=1&home=gmail", "home=gmail&gmailVersion=bad", "home=gmail&home=gmail", "gmailVersion=" + "a".repeat(64),
    "featured=1", "catalog=1&featured=0", "catalog=1&featured=1&search=notion", "catalog=1&featured=1&cursor=x",
    "catalog=1&featured=1&featured=1", "catalog=1&featured=1&user_id=other", "catalog=1&cursor=",
    "catalog=1&search=" + "s".repeat(151), "catalog=1&cursor=" + "a".repeat(1001),
  ]) {
    assert.equal((await GET(new Request(path + "?" + query, { headers }))).status, 400);
  }
  assert.equal((await GET(new Request(path, { headers: { ...headers, "X-Screenless-Owner": "a-different-browser" } }))).status, 403);
  assert.equal(visited.length, 0);
  const response = await GET(new Request(path + "?list=1", { headers }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(visited[0].searchParams.get("user_ids"), owner);
  const featured = await GET(new Request(path + "?catalog=1&featured=1", { headers }));
  assert.equal(featured.status, 200);
  assert.match(featured.headers.get("cache-control"), /private, no-store/);
  assert.equal(visited[1].pathname, "/api/v3.1/toolkits/multi");
  assert.equal((await post(JSON.stringify({ disconnect: "GMail" }))).status, 200);
  assert.equal(visited[2].searchParams.get("toolkit_slugs"), "gmail");
});

test("catalog pages return only managed sign-in apps and generic connection validates the real slug", async () => {
  const app = { slug: "new_app", name: "New App", type:"native", composio_managed_auth_schemes: ["oauth2"], meta: {description: "Connect", secret: "hidden"} };
  const f = fixture([{items: [app, {...app, slug: "no_auth", no_auth: true}, {...app, slug: "unmanaged", composio_managed_auth_schemes: []}], next_cursor: "page2"}, app, {items:[]}, {session_id:"trs_new"}, {redirect_url:"https://connect.composio.dev/link/one"}]);
  const page = await (await f.run({catalog: "new"})).json();
  assert.deepEqual(page, {apps:[{toolkit:"new_app", name:"New App", description:"Connect"}], nextCursor:"page2"});
  assert.equal(f.calls[0].url.searchParams.get("user_id"), owner);
  assert.equal((await f.run({connect:{toolkit:"new_app"}})).status, 200);
  assert.deepEqual(f.calls[3].body.toolkits, {enable:["new_app"]});
});

const managed = (slug, extra = {}) => ({
  slug, name: slug, type: "native", composio_managed_auth_schemes: ["OAUTH2"], ...extra,
});

test("mixed-case toolkit names agree across discovery, sign-in and callback without changing account IDs", async () => {
  const id = "ca_CaseSensitive";
  const receipt = { connected_account_id: id, toolkit_slug: "GITHUB" };
  const account = active("GitHub", { id });
  const f = fixture([
    { items: [managed("GITHUB"), managed("github")] }, managed("GitHub"), { items: [] },
    { session_id: "trs_MixedCase" }, { redirect_url: "https://connect.composio.dev/link/one" },
    receipt, { items: [account] }, receipt, { items: [{ ...account, id: id.toLowerCase() }] },
  ]);
  const page = await (await f.run({ catalog: "GitHub" })).json();
  assert.deepEqual(page.apps, [{ toolkit: "github", name: "GitHub" }]);
  assert.equal((await f.run({ connect: { toolkit: "GitHub" } })).status, 200);
  assert.equal(f.calls[1].url.pathname, "/api/v3.1/toolkits/github");
  assert.deepEqual(f.calls[3].body.toolkits, { enable: ["github"] });
  assert.equal(f.calls[4].url.pathname, "/api/v3.1/tool_router/session/trs_MixedCase/link");
  assert.deepEqual(f.calls[4].body, { toolkit: "github" });
  const complete = () => completeConnection(owner, "opaque-session", new AbortController().signal, f.fetcher, f.key);
  assert.equal(await complete(), true);
  assert.equal(f.calls[6].url.searchParams.get("toolkit_slugs"), "github");
  assert.equal(await complete(), false);
});

test("private lookups group toolkit variants while preserving exact owners, grants and tool names", async () => {
  const mine = active("GMAIL", { id: "ca_MyInbox" });
  const mixed = { items: [mine, active("gmail", { user_id: owner.toUpperCase() }),
    active("gmail", { account_type: "SHARED" })] };
  const two = { items: [mine, active("gmail", { id: "ca_myinbox" })] };
  const f = fixture([mixed, two, mixed, mixed], { GMAIL_GET_LABEL: ok({ messagesUnread: 7 }) });
  const lookup = () => privateAccountId("Gmail", owner, new AbortController().signal, f.fetcher, f.key);
  assert.equal(await lookup(), mine.id);
  assert.equal(f.calls[0].url.searchParams.get("toolkit_slugs"), "gmail");
  assert.equal(await lookup(), undefined);
  const { accounts } = await (await f.run({ ...glances, home: "Gmail" })).json();
  const gmail = accounts.find(a => a.toolkit === "gmail");
  assert.equal(gmail.accountCount, 1);
  assert.equal(gmail.glance, undefined);
  const { accounts: consented } = await (await f.run({ ...glances, home: "gmail", gmailVersion: gmail.accountVersion })).json();
  assert.equal(consented.find(a => a.toolkit === "gmail").glance.items[0].label, "7");
  assert.equal(f.calls[4].url.pathname, "/api/v3.1/tools/execute/GMAIL_GET_LABEL");
  assert.equal(f.calls[4].body.connected_account_id, mine.id);
});

test("featured gallery uses one verified batch, preserves curation order and returns only safe metadata", async () => {
  const f = fixture([{ items: [
    managed("github", { meta: { description: " Read  issues ", logo: "hidden", secret: "hidden" } }),
    managed("notion"), managed("notion"), managed("googledrive", { no_auth: true }),
    managed("slack", { type: "custom" }), managed("linear", { enabled: false }),
    managed("todoist", { composio_managed_auth_schemes: [] }), managed("figma", { is_local_toolkit: true }),
    managed("asana", { composio_managed_auth_schemes: ["API_KEY"] }), managed("unexpected"),
    managed("SPOTIFY"), managed("spotify"), managed("bad/path"), null,
  ], next_cursor: "hidden" }]);
  const result = await (await f.run({ featured: true })).json();
  assert.deepEqual(result, { apps: [
    { toolkit: "notion", name: "Notion" },
    { toolkit: "github", name: "GitHub", description: "Read issues" },
  ] });
  assert.equal(f.calls.length, 1);
  const { url, body, options } = f.calls[0];
  assert.equal(url.href, "https://backend.composio.dev/api/v3.1/toolkits/multi");
  assert.equal(options.method, "POST");
  assert.equal(body.managed_by, "composio");
  assert.equal(body.limit, new Set(body.toolkits).size);
  for (const slug of ["linear", "github", "googledrive", "notion", "slack", "figma", "todoist", "airtable", "microsoft_teams"]) {
    assert.ok(body.toolkits.includes(slug));
  }
  assert.equal(body.toolkits.includes("spotify"), false);
  const invalid = fixture([{ invalid: "hidden" }]);
  assert.equal((await invalid.run({ featured: true })).status, 502);
});

test("search skips unusable pages, respects cursors and bounds pagination", async () => {
  const f = fixture([
    { items: [managed("private", { type: "custom" }), managed("spotify")], next_cursor: "2=" },
    { items: [managed("notion"), managed("notion")], next_cursor: "3+" },
  ]);
  const filter = { catalog: "notes & ideas", cursor: "1/" };
  assert.deepEqual(await (await f.run(filter)).json(), { apps: [{ toolkit: "notion", name: "Notion" }], nextCursor: "3+" });
  assert.deepEqual(f.calls.map(({ url }) => url.searchParams.get("cursor")), ["1/", "2="]);
  for (const { url } of f.calls) {
    assert.equal(url.searchParams.get("search"), filter.catalog);
    assert.equal(url.searchParams.get("user_id"), owner);
    assert.equal(url.searchParams.get("type"), "native");
    assert.equal(url.searchParams.get("sort_by"), "usage");
  }
  const stalled = fixture([{ items: [], next_cursor: filter.cursor }]);
  assert.equal((await stalled.run(filter)).status, 502);
  const empty = fixture(["a", "b", "c", "d"].map(next_cursor => ({ items: [], next_cursor })));
  assert.deepEqual(await (await empty.run(filter)).json(), { apps: [], nextCursor: "c" });
  assert.equal(empty.calls.length, 3);
});

test("a featured app that lost managed sign-in cannot start a link", async () => {
  const f = fixture([managed("notion", { composio_managed_auth_schemes: ["API_KEY"] })]);
  assert.equal((await f.run({ connect: { toolkit: "notion" } })).status, 400);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url.pathname, "/api/v3.1/toolkits/notion");
});

test("disconnect deletes only the authenticated user's private connections, and reload agrees", async () => {
  const f = fixture([{items:[active("github"), active("github", {id:"ca_other",user_id:"other"}), active("github", {id:"ca_shared",experimental:{account_type:"SHARED"}}),active("gmail")]}, {success:true}, {items:[active("gmail")] }]);
  assert.deepEqual(await (await f.run({disconnect:{toolkit:"github"}})).json(), {disconnected:true});
  assert.equal(f.calls[1].options.method, "DELETE");
  assert.equal(f.calls[1].url.pathname, "/api/v3.1/connected_accounts/ca_github");
  const {accounts} = await (await f.run(catalog)).json();
  assert.equal(accounts.some(a=>a.toolkit==="github"), false);
});

test("OAuth callback redeems only using the authenticated identity and rejects provider failures", async () => {
  const receipt = { connected_account_id: "ca_github", toolkit_slug: "github" };
  const complete = async f => completeConnection(owner, "opaque-session", new AbortController().signal, f.fetcher, f.key);
  for (const items of [[], [active("gmail")], [active("github", { user_id: "other" })],
    [active("github", { status: "PENDING" })], [active("github", { id: "ca_other" })],
    [active("github"), active("github", { id: "ca_second" })]]) {
    assert.equal(await complete(fixture([receipt, { items }])), false);
  }
  const f = fixture([receipt, { items: [active("github")] }]);
  assert.equal(await complete(f), true);
  assert.equal(f.calls[1].url.searchParams.get("toolkit_slugs"), "github");
  assert.deepEqual(JSON.parse(f.calls[0].options.body),{user_id:owner,session_uri:"opaque-session"});
  assert.equal(await completeConnection("other","opaque-session",new AbortController().signal,async()=>new Response("denied",{status:400}),f.key),false);
});

 test("an existing active account blocks duplicate connect before issuing a sign-in link", async () => {
  const f = fixture([{items:[active("googlecalendar")]}]);
  assert.equal((await f.run(connect)).status,409);
  assert.equal(f.calls.length,1);
});

test("callback route requires a session, rejects injected owner, and redeems once with server identity", async () => {
  const { outputFiles } = buildSync({ entryPoints: ["src/app/api/connections/callback/route.ts"], platform: "node", format: "cjs", packages: "external", write: false, bundle: true });
  const compiled = {}, calls = [];
  const env = { NODE_ENV: "development", APP_ID: "workspace", LOCAL_DEV_AUTH: "1", COMPOSIO_API_KEY: "test-key" };
  const fetcher = async (url, options) => {
    if (options.method === "GET") return Response.json({ items: [active("github")] });
    calls.push({ url, body: JSON.parse(options.body) });
    return Response.json({ connected_account_id: "ca_github", toolkit_slug: "github" });
  };
  compileFunction(outputFiles[0].text,["module","require","process","fetch"])(compiled,createRequire(import.meta.url),{env},fetcher);
  const {GET} = compiled.exports;
  const path = "http://localhost:3000/api/connections/callback?session_uri=opaque";
  assert.equal((await GET(new Request(path,{headers:{host:"foreign.test"}}))).status,401);
  assert.equal((await GET(new Request(path+"&user_id=other",{headers:{host:"localhost:3000"}}))).status,400);
  assert.equal(calls.length,0);
  const response = await GET(new Request(path,{headers:{host:"localhost:3000"}}));
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/no-store/);
  assert.equal(response.headers.get("referrer-policy"),"no-referrer");
  assert.deepEqual(calls[0].body,{user_id:owner,session_uri:"opaque"});
});

test("Spotify needs a configured server-side OAuth client, never an ID supplied from the browser", async () => {
  const f = fixture([{ items: [] }, { items: [] }, { session_id: "trs_spotify" }, { redirect_url: "https://connect.composio.dev/link/one" }]);
  const spotify = { toolkit: "spotify" };
  const snapshot = await (await f.run(catalog)).json();
  assert.match(snapshot.accounts.find(a => a.toolkit === "spotify").signInUnavailable, /Spotify sign-in isn’t available/);
  assert.equal((await f.run({ connect: spotify })).status, 503);
  assert.equal((await f.run({ connect: { toolkit: "SpOtIfY" } })).status, 503);
  assert.equal((await f.run({ connect: { ...spotify, spotifyConfig: "ac_injected" } })).status, 400);
  assert.equal(f.calls.length, 1);
  const response = await f.run({ connect: spotify, spotifyConfig: "ac_server" });
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls[2].body.auth_configs, { spotify: "ac_server" });
  assert.deepEqual(f.calls[3].body, spotify);
  assert.doesNotMatch(await response.text(), /ac_server/);
});

test("a linked Spotify account stays removable without granting playlist or track reads", async () => {
  const account = { items: [active("SPOTIFY")] };
  const f = fixture([account, account, { success: true }]);
  const result = await (await f.run({ ...glances, home: "spotify" })).json();
  const linked = result.accounts.find(a => a.toolkit === "spotify");
  assert.equal(linked.connected, true);
  assert.ok(linked.signInUnavailable);
  assert.equal(linked.home, undefined);
  assert.equal(linked.glance, undefined);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.run({ disconnect: { toolkit: "spotify" } })).status, 200);
  assert.equal(f.calls[2].options.method, "DELETE");
  assert.equal(f.calls[2].url.pathname, "/api/v3.1/connected_accounts/ca_SPOTIFY");
});

test("Spotify Home refuses grants made with a different or unknown OAuth client", async () => {
  for (const auth_config of [{ id: "ac_previous" }, undefined]) {
    const f = fixture([{ items: [active("spotify", { auth_config })] }]);
    const { accounts } = await (await f.run({ ...glances, spotifyConfig: "ac_server" })).json();
    const linked = accounts.find(a => a.toolkit === "spotify");
    assert.equal(linked.connected, true);
    assert.match(linked.error, /Disconnect and reconnect/);
    assert.equal(linked.home, undefined);
    assert.equal(f.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(accounts), /ac_previous|ac_server|auth_config/);
  }
});

test("Spotify Home uses safe track links when the provider supplies an ID or URI only", async () => {
  const id = "1AbCdEfGhIjKlMnOpQrStU";
  const f = fixture([{ items: [active("spotify")] }, ok({ items: [
    { track: { id, name: "From ID" } },
    { track: { uri: "spotify:track:" + id, name: "From URI", external_urls: { spotify: "https://example.test/" } } },
    { track: { id: "../../", name: "Bad track", external_urls: { spotify: "https://open.spotify.com/redirect" } } },
  ] })]);
  const { accounts } = await (await f.run({ ...glances, spotifyConfig: "ac_server" })).json();
  const urls = accounts.find(a => a.toolkit === "spotify").glance.items.map(item => item.url);
  const link = "https://open.spotify.com/track/" + id;
  assert.deepEqual(urls, [link, link, undefined]);
});

test("private account lookup rejects ambiguous, shared, disabled, invalid and foreign accounts, even across pages", async () => {
  const find = (...pages) => privateAccountId("googlecalendar", owner, new AbortController().signal, async (rawUrl) => {
    const url = new URL(rawUrl);
    assert.equal(url.searchParams.get("user_ids"), owner);
    assert.equal(url.searchParams.get("toolkit_slugs"), "googlecalendar");
    assert.equal(url.searchParams.get("account_type"), "PRIVATE");
    return Response.json({ items: pages.shift(), next_cursor: pages.length ? "page" : undefined });
  }, "test");
  const others = [
    active("googlecalendar", { user_id: "other" }), active("googlecalendar", { experimental: { account_type: "SHARED" } }),
    active("googlecalendar", { account_type: "SHARED" }), active("googlecalendar", { experimental: { account_type: "unknown" } }),
    active("googlecalendar", { is_disabled: true }), active("googlecalendar", { status: "REVOKED" }), active("gmail"),
  ];
  assert.equal(await find(others), undefined);
  const mine = active("googlecalendar", { id: "ca_owned", experimental: { account_type: "PRIVATE" } });
  assert.equal(await find(others, [mine]), "ca_owned");
  assert.equal(await find([mine], [active("googlecalendar")]), undefined);
  await assert.rejects(find([active("googlecalendar", { id: "../other" })]), /linked account/);
  const f = fixture([{ items: [mine, active("googlecalendar")] }]);
  const { accounts } = await (await f.run(glances)).json();
  assert.match(accounts[0].error, /Multiple/);
  assert.equal(f.calls.length, 1);
});

test("calendar preserves exclusive end dates and exact time zone offsets without inventing durations", async () => {
  const f = fixture([{ items: [active("googlecalendar")] }], {
    GOOGLECALENDAR_EVENTS_LIST: ok({ items: [
      { summary: "Away", start: { date: "2027-01-01" }, end: { date: "2027-01-03" } },
      { summary: "Call", start: { dateTime: "2027-01-03T17:30:00+05:30" }, end: { dateTime: "2027-01-03T12:45:00Z" } },
      { summary: "Unclear duration", start: { dateTime: "2027-01-03T12:00:00Z" }, end: { dateTime: "2027-01-03T11:30:00Z" } },
    ] }),
  });
  const { accounts } = await (await f.run(glances)).json();
  assert.deepEqual(accounts[0].glance.items.map(item => item.endsAt), ["2027-01-03", "2027-01-03T12:45:00Z", undefined]);
});

test("task previews require explicit opt-in for the current single private account, independently per app", async () => {
  const apps = ["googletasks", "todoist"];
  const items = apps.map(slug => active(slug));
  const f = fixture([{ items }, { items }, { items }, { items },
    { items: apps.map(slug => active(slug, { id: "ca_replaced_" + slug })) },
    { items: [...items, ...apps.map(slug => active(slug, { id: "ca_other_" + slug }))] },
    { items: [active("googletasks", { account_type: "SHARED" }), active("todoist", { user_id: "other" })] }]);
  const initial = await (await f.run(glances)).json();
  const version = toolkit => initial.accounts.find(app => app.toolkit === toolkit).accountVersion;
  const versions = { googletasksVersion: version("googletasks"), todoistVersion: version("todoist") };
  const requested = { ...glances, ...versions, home: apps.join(",") };
  const hidden = accounts => assert.ok(accounts.filter(app => apps.includes(app.toolkit)).every(a => a.home === false && !a.glance));
  hidden(initial.accounts);
  for (const input of [
    { ...glances, home: requested.home }, { ...glances, ...versions, home: "" },
    { ...requested, todoistVersion: versions.googletasksVersion, googletasksVersion: versions.todoistVersion },
    requested, requested, requested,
  ]) hidden((await (await f.run(input)).json()).accounts);
  assert.equal(f.calls.length, 7);
  assert.ok(f.calls.every(call => call.options.method === "GET"));
});

test("Home returns only open task titles, dates and safe links, preserving local, fixed and date-only semantics", async () => {
  const items = [active("googletasks"), active("todoist")];
  const f = fixture([{ items }, { items }], {
    GOOGLETASKS_LIST_TASKS: ok({ tasks: [
      { title: "  Check notes  ", status: "needsAction", due: "2027-01-01T00:00:00.000Z", notes: "hidden",
        links: [{ link: "https://mail.google.com/hidden" }], webViewLink: "https://tasks.google.com/task/abc" },
      { title: "Review", status: "needsAction", due: "2027-01-02T00:00:00Z", webViewLink: "https://tasks.google.com.other.invalid/hidden" },
      { title: "hidden", status: "completed", due: "2027-01-01T00:00:00Z" },
      { title: "hidden", status: "needsAction", due: "2027-01-01T00:00:00Z", deleted: true },
      { title: "hidden", status: "needsAction", due: "2027-02-30" },
    ] }),
    TODOIST_FILTER_TASKS: ok({ results: [
      { id: "abc", content: "Plan", due: { date: "2027-01-03T08:15:00.000000", timezone: null }, description: "hidden" },
      { id: "aBc102", content: "Pack", due: { date: "2027-01-02", datetime: "2027-01-02T15:00:00+05:30" } },
      { id: "bad&hidden", content: "Report", deadline: { date: "2027-01-01" }, due: { date: "2027-01-04" } },
      { id: "secret", content: "hidden", due: { date: "2027-01-01" }, checked: true },
    ] }),
  });
  const first = await (await f.run(catalog)).json();
  const version = toolkit => first.accounts.find(app => app.toolkit === toolkit).accountVersion;
  const result = await (await f.run({ ...glances, home: "googletasks,todoist", googletasksVersion: version("googletasks"),
    todoistVersion: version("todoist") })).json();
  assert.doesNotMatch(JSON.stringify(result), /ca_|hidden|description|notes":|secret|log_test/);
  const glance = toolkit => result.accounts.find(app => app.toolkit === toolkit).glance.items;
  assert.deepEqual(glance("googletasks"), [
    { label: "Check notes", detail: "Scheduled", at: "2027-01-01", url: "https://tasks.google.com/task/abc" },
    { label: "Review", detail: "Scheduled", at: "2027-01-02" },
  ]);
  assert.deepEqual(glance("todoist"), [
    { label: "Report", detail: "Deadline", at: "2027-01-01" },
    { label: "Pack", detail: "Scheduled", at: "2027-01-02T15:00:00+05:30", url: "https://app.todoist.com/app/task/aBc102" },
    { label: "Plan", detail: "Scheduled", at: "2027-01-03T08:15:00.000000", url: "https://app.todoist.com/app/task/abc" },
  ]);
  const read = slug => f.calls.find(c => c.url.pathname.endsWith(slug)).body;
  const google = read("GOOGLETASKS_LIST_TASKS");
  assert.equal(google.connected_account_id, "ca_googletasks");
  assert.equal(google.arguments.tasklist_id, "@default");
  assert.equal(google.arguments.showCompleted, false);
  assert.ok(Date.parse(google.arguments.dueMin) < Date.now() && Date.parse(google.arguments.dueMax) > Date.now());
  assert.deepEqual(read("TODOIST_FILTER_TASKS"), { user_id: owner, connected_account_id: "ca_todoist",
    arguments: { query: "overdue | 7 days | deadline before: in 7 days", lang: "en", limit: 50 } });
});

test("calendar keeps today's all-day entry and both timed events behind it in a single read", async t => {
  t.mock.method(Date, "now", () => Date.parse("2027-01-03T10:00:00Z"));
  const f = fixture([{ items: [active("googlecalendar")] }], {
    GOOGLECALENDAR_EVENTS_LIST: ok({ items: [
      { summary: "Festival", start: { date: "2027-01-03" }, end: { date: "2027-01-04" } },
      { summary: "Birthday", start: { date: "2027-01-03" } },
      { summary: "Term begins", start: { date: "2027-01-03" } },
      { summary: "Unknown", start: { date: "bad" } },
      { summary: "Planning", start: { dateTime: "2027-01-03T10:10:00Z" }, end: { dateTime: "2027-01-03T11:00:00Z" } },
      { summary: "Train", start: { dateTime: "2027-01-03T10:40:00Z" }, end: { dateTime: "2027-01-03T12:00:00Z" } },
    ], nextPageToken: "private" }),
  });
  const { accounts } = await (await f.run(glances)).json();
  assert.equal(f.calls.length, 2);
  const entries = accounts[0].glance.items;
  assert.deepEqual(entries.map(row => row.label), ["Festival", "Planning", "Train"]);
  assert.equal(entries[0].endsAt, "2027-01-04");
  assert.equal(entries[1].endsAt, "2027-01-03T11:00:00Z");
  assert.doesNotMatch(JSON.stringify(entries), /private|Unknown/);
});

test("distinct deep links survive missing metadata, repeated plays, empty playlists and tracking parameters", async () => {
  const song = (name, path) => ({ track: { name, artists: [{ name: "Artist" }], external_urls: { spotify: "https://open.spotify.com/" + path } } });
  const playlist = (id, count) => ({ id, snippet: { title: id, description: "private" }, contentDetails: { itemCount: count } });
  const f = fixture([{ items: [active("spotify"), active("youtube")] }], {
    SPOTIFY_GET_RECENTLY_PLAYED_TRACKS: ok({ items: [
      song("First", "intl-in/track/abc?si=private"), song("First", "track/abc/"), { track: null },
      { track: { name: "Local", is_local: true, id: "1AbCdEfGhIjKlMnOpQrStU" } },
      song("Second", "track/def#private"), song("Third", "track/ghi"),
    ] }),
    YOUTUBE_LIST_USER_PLAYLISTS: ok({ items: [
      playlist("Empty", 0), playlist("Bad&id", 8), playlist("Movies", 3),
      playlist("Movies", 3), playlist("Music", 6), playlist("Design", 1),
    ] }),
  });
  const { accounts } = await (await f.run({ ...glances, spotifyConfig: "ac_server" })).json();
  assert.equal(f.calls.length, 3);
  const picks = name => accounts.find(a => a.toolkit === name).glance.items;
  assert.deepEqual(picks("spotify").map(i => i.label), ["First", "Second", "Third"]);
  assert.equal(picks("spotify")[0].detail, "Artist");
  assert.equal(picks("spotify")[0].url, "https://open.spotify.com/track/abc");
  assert.deepEqual(picks("youtube").map(i => i.label), ["Movies", "Music", "Design"]);
  assert.equal(picks("youtube")[2].detail, "1 video");
  assert.doesNotMatch(JSON.stringify(accounts), /private|Empty|Local|Bad&id/);
});

test("native Google Tasks items prioritize this day over tomorrow and preserve empty versus incomplete responses", async t => {
  t.mock.method(Date, "now", () => Date.parse("2027-01-03T21:00:00Z"));
  const items = [active("googletasks")];
  const task = (title, day) => ({ title, due: "2027-01-0" + day + "T00:00:00.000Z", status: "needsAction", notes: "private" });
  const f = fixture([{ items }, { items }, ok({ kind: "tasks#tasks", items: [
    task("A", 4), task("B", 4), task("C", 4), task("Today", 3),
  ] }), { items }, ok({ kind: "tasks#tasks" }), { items }, ok({ kind: "tasks#tasks", nextPageToken: "private" })]);
  const version = (await (await f.run(catalog)).json()).accounts.find(a => a.toolkit === "googletasks").accountVersion;
  const load = async () => (await (await f.run({ ...glances, home: "googletasks", googletasksVersion: version })).json())
    .accounts.find(a => a.toolkit === "googletasks");
  const app = await load();
  assert.deepEqual(app.glance.items.map(row => row.label), ["Today", "A", "B"]);
  assert.equal(app.glance.items[0].at, "2027-01-03");
  assert.doesNotMatch(JSON.stringify(app), /private/);
  assert.deepEqual((await load()).glance.items, []);
  assert.match((await load()).error, /incomplete/);
  assert.equal(f.calls.length, 7);
});

test("Todoist previews keep the next timed task alongside deadline-only and date-only work", async t => {
  t.mock.method(Date, "now", () => Date.parse("2027-01-03T13:00:00Z"));
  const items = [active("todoist")];
  const f = fixture([{ items }, { items }], {
    TODOIST_FILTER_TASKS: ok({ results: [
      { content: "Report", deadline: { date: "2027-01-03" } },
      { content: "Print", due: { date: "2027-01-03" }, deadline: { date: "2027-01-03" } },
      { content: "Notes", due: { date: "2027-01-03" } },
      { content: "Ride", due: { date: "2027-01-03T13:40:00Z" } },
    ] }),
  });
  const { accounts } = await (await f.run(catalog)).json();
  const todoistVersion = accounts.find(a => a.toolkit === "todoist").accountVersion;
  const app = (await (await f.run({ ...glances, home: "todoist", todoistVersion })).json()).accounts
    .find(a => a.toolkit === "todoist");
  assert.deepEqual(app.glance.items.map(row => [row.label, row.detail]), [
    ["Report", "Deadline"], ["Print", "Deadline"], ["Ride", "Scheduled"],
  ]);
  assert.equal(f.calls.length, 3);
});
