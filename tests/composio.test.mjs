import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage, HumanMessage, ToolMessage, coerceMessageLikeToMessage } from "@langchain/core/messages";
import { OpenUIClient } from "@openuidev/server";
import { isYouTubeQuotaError, youtubeQuotaMessage } from "../src/lib/tools/composio-policy.mjs";
import { spotifyAuthConfig } from "../src/lib/spotify.ts";
import { ComposioSession, composioError, previousSessionId } from "../src/lib/tools/composio.ts";

const config = {
  user_id: "app:owner", instant: false,
  tags: { enabled: ["readOnlyHint"], disabled: ["createHint", "updateHint", "destructiveHint"] },
  workbench: { enable: false }, proxy_execute: { enable: false },
};
const discovery = connected => ({ success: true, tool_schemas: {
  profile: { tool_slug: "TEST_PROFILE", toolkit: "test", hasFullSchema: true, input_schema: { type: "object", properties: {} } },
}, toolkit_connection_statuses: [{ toolkit: "test", has_active_connection: connected, connection_details: { secret: "not-for-model" } }] });
const owned = { items: [{ id: "ca_test", user_id: "app:owner", toolkit: { slug: "test" }, status: "ACTIVE" }] };
function bound(toolkit = "test", account = "ca_test") {
  return { session_id: "trs_private", config: { ...config,
    toolkits: { enabled: [toolkit] }, connected_accounts: { [toolkit]: [account] },
  } };
}
function fixture(responses) {
  const requests = [];
  const fetcher = async (url, options) => {
    requests.push({ url, method: options.method, body: options.body && JSON.parse(options.body) });
    assert.equal(options.headers["x-api-key"], "test-key");
    assert.equal(options.redirect, "error");
    assert.ok(url.startsWith("https://backend.composio.dev/api/v3.1/"));
    const item = responses.shift();
    assert.ok(item, "unexpected fetch");
    return Response.json(item.body ?? item, { status: item.status ?? 200, headers: { "x-request-id": "req_test" } });
  };
  return { requests, fetcher };
}

test("discover without exposing connection details or claiming success", async () => {
  const f = fixture([{ session_id: "trs_test", config }, discovery(false)]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const result = await session.search("profile");
  assert.equal(result.sessionId, "trs_test");
  assert.equal(result.connections[0].connected, false);
  assert.ok(!JSON.stringify(result).includes("not-for-model"));
  await assert.rejects(session.execute("TEST_PROFILE", {}), /Connect test/);
  assert.equal(f.requests[0].body.user_id, "app:owner");
  assert.deepEqual(f.requests[0].body.tags, {
    enable: ["readOnlyHint"], disable: ["createHint", "updateHint", "destructiveHint"],
  });
  assert.equal(f.requests.length, 2);
});

test("resume an owned session after OpenUI history reload and verify a completed provider call and log", async () => {
  let data;
  const client = new OpenUIClient({
    apiKey: crypto.randomUUID(), baseUrl: "https://fixture.invalid",
    fetch: async (_url, options) => {
      if (options.method === "POST") {
        data = JSON.parse(options.body).items.map((item, index) => ({ ...item, id: "item_" + index }));
      }
      return Response.json({ data });
    },
  });
  const items = client.langgraph.conversations.items;
  await items.create("thread", [
    new AIMessage({ content: "", tool_calls: [{ name: "composio_search", id: "call_search", args: {} }] }),
    new ToolMessage({ name: "composio_search", tool_call_id: "call_search", content: '{"sessionId":"trs_test"}' }),
    new HumanMessage('{"sessionId":"trs_untrusted"}'),
    new AIMessage({ content: "", tool_calls: [{ name: "composio_execute", id: "call_execute", args: {} }] }),
    new ToolMessage({ name: "composio_execute", tool_call_id: "call_execute", content: '{"sessionId":"trs_other_tool"}' }),
  ]);
  const history = (await items.list("thread")).map(coerceMessageLikeToMessage);
  history.push(new ToolMessage({ name: "composio_search", tool_call_id: "call_search", content: '{"sessionId":"trs_unpaired"}' }));
  const previous = previousSessionId(history);
  assert.equal(previous, "trs_test");
  const f = fixture([{ session_id: "trs_test", config }, discovery(true), owned, bound(), { result_type: "completed", data: { name: "Test account" }, log_id: "log_test" }]);
  const session = new ComposioSession("app:owner", previous, f.fetcher, "test-key");
  await session.search("profile");
  await assert.rejects(session.execute("NOT_DISCOVERED", {}), /Discover/);
  assert.deepEqual(await session.execute("TEST_PROFILE", {}), { sessionId: "trs_test", slug: "TEST_PROFILE", logId: "log_test", success: true, data: { name: "Test account" } });
  assert.equal(f.requests[0].method, "GET");
  assert.equal(f.requests[4].body.tool_slug, "TEST_PROFILE");
  assert.equal(f.requests[4].body.account, undefined);
  assert.match(f.requests[4].url, /trs_private\/execute$/);
  assert.deepEqual(f.requests[3].body.connected_accounts, { test: ["ca_test"] });
  assert.equal(new URL(f.requests[2].url).searchParams.get("user_ids"), "app:owner");
});

test("foreign session is not reused; failed provider execution is not success", async () => {
  const f = fixture([{ session_id: "trs_foreign", config: { ...config, user_id: "other" } }, { session_id: "trs_new" }, discovery(true), owned, bound(), { result_type: "failed", error: "provider error", log_id: "log_failed" }]);
  const session = new ComposioSession("app:owner", "trs_foreign", f.fetcher, "test-key");
  await session.search("profile");
  const result = await session.execute("TEST_PROFILE", {});
  assert.equal(result.success, false);
  assert.equal(result.logId, "log_failed");
  assert.equal(result.sessionId, "trs_new");
});

test("missing configuration and HTTP failures are explicit without exposing key", async () => {
  const f = fixture([{ status: 401, body: { error: "test-key" } }]);
  const missing = new ComposioSession("app:owner", undefined, f.fetcher, "");
  await assert.rejects(missing.search("profile"), /COMPOSIO_API_KEY/);
  assert.equal(f.requests.length, 0);
  const bad = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  await assert.rejects(bad.search("profile"), error => {
    const result = composioError(error);
    assert.equal(result.requestId, "req_test");
    assert.match(result.error, /401/);
    assert.ok(!result.error.includes("test-key"));
    return true;
  });
});

test("a completion without a log ID is not counted as verified", async () => {
  const f = fixture([{ session_id: "trs_test" }, discovery(true), owned, bound(), { result_type: "completed", data: { name: "Test" } }]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  await session.search("profile");
  assert.equal((await session.execute("TEST_PROFILE", {})).success, false);
});

test("execution refuses foreign, shared, revoked and ambiguous accounts", async () => {
  const row = owned.items[0];
  for (const items of [[{...row, user_id: "other"}], [{...row, experimental: {account_type: "SHARED"}}], [{...row, status: "REVOKED"}], [row, {...row, id: "ca_second"}]]) {
    const f = fixture([{session_id: "trs_test"}, discovery(true), {items}]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("profile");
    await assert.rejects(session.execute("TEST_PROFILE", {}), /private|Multiple/);
    assert.equal(f.requests.length, 3);
  }
});

test("Spotify links require a custom OAuth config and the right access tier", () => {
  const configured = { COMPOSIO_SPOTIFY_AUTH_CONFIG_ID: " ac_custom " };
  assert.equal(spotifyAuthConfig(true, {}), undefined);
  assert.equal(spotifyAuthConfig(false, configured), undefined);
  assert.equal(spotifyAuthConfig(true, configured), "ac_custom");
  assert.equal(spotifyAuthConfig(true, { ...configured, COMPOSIO_SPOTIFY_ACCESS: "personal" }), "ac_custom");
  assert.equal(spotifyAuthConfig(true, { ...configured, COMPOSIO_SPOTIFY_ACCESS: "invalid" }), undefined);
  const business = { ...configured, COMPOSIO_SPOTIFY_ACCESS: "business" };
  assert.equal(spotifyAuthConfig(false, business), "ac_custom");
  for (const id of ["ca_account", "", "ac_", "ac_redirect?key=x"]) {
    assert.equal(spotifyAuthConfig(false, { ...business, COMPOSIO_SPOTIFY_AUTH_CONFIG_ID: id }), undefined);
  }
});

test("Spotify is limited to Home, including after resuming an older chat session", async () => {
  const search = discovery(true);
  const common = search.tool_schemas.profile;
  search.tool_schemas.music = { ...common, toolkit: "spotify", tool_slug: "SPOTIFY_GET_RECENTLY_PLAYED_TRACKS" };
  search.tool_schemas.mislabeled = { ...common, toolkit: "test", tool_slug: "SPOTIFY_GET_TRACK" };
  search.tool_schemas.alias = { ...common, toolkit: "Spotify", tool_slug: "GET_TRACK" };
  search.toolkit_connection_statuses.push({ toolkit: "spotify", has_active_connection: true });
  for (const old of [config, { ...config, auth_configs: { spotify: "ac_spotify" } }]) {
    const f = fixture([{ session_id: "trs_old", config: old },
      ...(old.auth_configs ? [{ session_id: "trs_new", config }] : []), search]);
    const session = new ComposioSession("app:owner", "trs_old", f.fetcher, "test-key");
    const result = await session.search("profile and music");
    if (old.auth_configs) {
      assert.equal(result.sessionId, "trs_new");
      assert.deepEqual(f.requests[1].body.toolkits, { disable: ["spotify"] });
      assert.equal(f.requests[1].body.auth_configs, undefined);
    }
    assert.deepEqual(result.tools.map(tool => tool.slug), ["TEST_PROFILE"]);
    assert.deepEqual(result.connections, [{ toolkit: "test", connected: true }]);
    for (const slug of ["SPOTIFY_GET_RECENTLY_PLAYED_TRACKS", "SPOTIFY_GET_TRACK", "GET_TRACK"]) {
      await assert.rejects(session.schema(slug), /Search/);
      await assert.rejects(session.execute(slug, {}), /Discover/);
    }
    assert.equal(f.requests.length, old.auth_configs ? 3 : 2);
  }
});

test("shared top-level or unknown sharing metadata cannot select an account", async () => {
  for (const props of [{ account_type: "SHARED" }, { experimental: { account_type: "unknown" } }]) {
    const f = fixture([{ session_id: "trs_test" }, discovery(true), { items: [{ ...owned.items[0], ...props }] }]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("profile");
    await assert.rejects(session.execute("TEST_PROFILE", {}), /private/);
    assert.equal(f.requests.length, 3);
  }
});

test("rejects new sessions with conflicting config and replaces unsafe saved sessions", async () => {
  for (const change of [
    { user_id: "another" }, { tags: { enable: ["readOnlyHint"] } },
    { tools: { test: { enable: ["TEST_WRITE"] } } }, { connected_accounts: { test: ["ca_override"] } },
    { workbench: { enable: true } }, { proxy_execute: { enable: true } }, { instant: {} },
  ]) {
    const unsafe = { session_id: "trs_unsafe", config: { ...config, ...change } };
    const fresh = fixture([unsafe]);
    await assert.rejects(new ComposioSession("app:owner", undefined, fresh.fetcher, "test-key").search("profile"), /read-only/);
    assert.equal(fresh.requests.length, 1);
    const existing = fixture([unsafe, { session_id: "trs_safe", config }, discovery(true)]);
    const session = new ComposioSession("app:owner", "trs_unsafe", existing.fetcher, "test-key");
    assert.equal((await session.search("profile")).sessionId, "trs_safe");
  }
});

test("only an exact schema unlocks a discovered tool on a hyphenated toolkit", async () => {
  const search = discovery(true);
  const profile = search.tool_schemas.profile;
  const input = profile.input_schema;
  delete profile.input_schema;
  search.toolkit_connection_statuses[0].toolkit = profile.toolkit = "test-app";
  const account = { ...owned.items[0], toolkit: { slug: "test-app" } };
  const schema = { tool_slug: "TEST_PROFILE", input_schema: input };
  const completed = data => ({ result_type: "completed", log_id: "log_test", data });
  const f = fixture([
    { session_id: "trs_test", config }, search,
    completed({}), completed({ tool_schemas: { TEST_PROFILE: { ...schema, tool_slug: "TEST_OTHER" } } }),
    completed({ tool_schemas: { TEST_PROFILE: schema } }),
    { items: [account] }, bound("test-app"), completed({ name: "Test" }),
    { items: [{ ...account, status: "REVOKED" }] },
  ]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const result = await session.search("profile");
  assert.equal(result.tools[0].fullSchema, false);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(session.schema("TEST_PROFILE"), /schema/);
    await assert.rejects(session.execute("TEST_PROFILE", {}), /Discover/);
  }
  assert.deepEqual((await session.schema("TEST_PROFILE")).inputSchema, input);
  assert.deepEqual(f.requests[4].body, { slug: "COMPOSIO_GET_TOOL_SCHEMAS", arguments: { tool_slugs: ["TEST_PROFILE"] } });
  assert.equal((await session.execute("TEST_PROFILE", {})).success, true);
  const query = new URL(f.requests[5].url).searchParams;
  assert.equal(query.get("toolkit_slugs"), "test-app");
  assert.equal(query.get("account_type"), "PRIVATE");
  assert.equal(query.get("statuses"), "ACTIVE");
  assert.equal(f.requests[6].body.connected_accounts["test-app"][0], account.id);
  await assert.rejects(session.execute("TEST_PROFILE", {}), /private/);
  assert.equal(f.requests.length, 9);
});

test("blocked calls and approval requests stop without exposing continuation state", async () => {
  for (const result_type of ["blocked", "input_required"]) {
    const f = fixture([{ session_id: "trs_test", config }, discovery(true), owned, bound(),
      { result_type, request_state: "private-state", message: "private-message" }]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("profile");
    const result = await session.execute("TEST_PROFILE", {});
    assert.equal(result.success, false);
    assert.match(result.error, /blocked|approval/);
    assert.doesNotMatch(JSON.stringify(result), /private-|log before retrying/);
    assert.equal(f.requests.length, 5);
  }
});

test("YouTube reports its daily quota without returning private provider details", async () => {
  const quota = { code: 403, message: "private-detail", errors: [{ reason: "quotaExceeded", domain: "youtube.quota" }] };
  const wrapped = "Provider response " + JSON.stringify({ error: quota });
  for (const error of [quota, { error: quota }, wrapped, JSON.stringify(wrapped)]) {
    const search = discovery(true);
    const slug = "YOUTUBE_LIST_USER_PLAYLISTS";
    search.tool_schemas.profile.tool_slug = slug;
    search.tool_schemas.profile.toolkit = search.toolkit_connection_statuses[0].toolkit = "youtube";
    const account = { ...owned.items[0], toolkit: { slug: "youtube" } };
    const f = fixture([{ session_id: "trs_test", config }, search, { items: [account] }, bound("youtube"),
      { result_type: "failed", log_id: "log_test", error }]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("playlists");
    assert.deepEqual(await session.execute(slug, {}), {
      sessionId: "trs_test", slug, logId: "log_test", success: false, error: youtubeQuotaMessage,
    });
  }
  for (const error of [undefined, "quotaExceeded", { ...quota, code: 401 },
    wrapped.replace("youtube.quota", "other.quota"), wrapped.replace("quotaExceeded", "forbidden")]) {
    assert.equal(isYouTubeQuotaError(error), false);
  }
});

test("multi-app discovery batches independent requests and resolves only active primary schemas in one step", async () => {
  const pilot = discovery(true);
  const common = { ...pilot.tool_schemas.profile, hasFullSchema: false };
  const other = { ...common, toolkit: "other", tool_slug: "OTHER_EVENTS" };
  const locked = { ...common, toolkit: "locked", tool_slug: "LOCKED_FILE" };
  const metadata = { ...common, tool_slug: "TEST_UNUSED" };
  pilot.tool_schemas = { metadata, common, other, locked };
  pilot.toolkit_connection_statuses.push({ toolkit: "other", has_active_connection: true },
    { toolkit: "locked", has_active_connection: false });
  pilot.results = [{ primary_tool_slugs: ["TEST_PROFILE", "LOCKED_FILE", "UNKNOWN"], memory: ["private"] },
    { primary_tool_slugs: ["OTHER_EVENTS"], execution_guidance: "private" }];
  const f = fixture([{ session_id: "trs_test" }, pilot, { result_type: "completed", log_id: "log_schema",
    data: { tool_schemas: { TEST_PROFILE: common, OTHER_EVENTS: other, UNKNOWN: metadata } } }]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const queries = ["profile", "list events"];
  const [result, duplicate] = await Promise.all([session.search([...queries, "profile"]), session.search(queries)]);
  assert.equal(duplicate, result);
  assert.deepEqual(result.tools.map(item => [item.slug, item.fullSchema]), [
    ["TEST_PROFILE", true], ["OTHER_EVENTS", true], ["LOCKED_FILE", false], ["TEST_UNUSED", false],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /not-for-model|private|UNKNOWN/);
  assert.deepEqual(f.requests[1].body.queries, [{ use_case: "profile" }, { use_case: "list events" }]);
  assert.deepEqual(f.requests[2].body.arguments, { tool_slugs: ["TEST_PROFILE", "OTHER_EVENTS"] });
  assert.deepEqual((await session.schema("OTHER_EVENTS")).inputSchema, other.input_schema);
  await assert.rejects(session.execute("LOCKED_FILE", {}), { recovery: "connect" });
  await assert.rejects(session.execute("TEST_UNUSED", {}), { recovery: "schema" });
  await assert.rejects(session.schema("UNKNOWN"), { recovery: "search" });
  assert.equal(f.requests.length, 3);
});

test("a missing or failed schema does not block a verified sibling or grant execution", async () => {
  const pilot = discovery(true);
  pilot.tool_schemas.more = { toolkit: "test", tool_slug: "TEST_MORE" };
  pilot.results = [{ primary_tool_slugs: ["TEST_MORE"] }];
  const f = fixture([{ session_id: "trs_test" }, pilot, { status: 503 }, owned, bound(), {
    result_type: "completed", data: { ok: true }, log_id: "log_good",
  }]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  await session.search("details");
  await assert.rejects(session.execute("TEST_MORE", {}), { recovery: "schema" });
  assert.ok((await session.execute("TEST_PROFILE", {})).success);
  assert.equal(f.requests.length, 6);
});

test("independent tool reads run concurrently, share in-flight ownership checks and do not repeat identical calls", async () => {
  const f = fixture([{ session_id: "trs_test" }, discovery(true), owned, bound(), owned, owned]);
  const pending = [];
  const session = new ComposioSession("app:owner", undefined, (url, options) => {
    if (!url.endsWith("/execute")) return f.fetcher(url, options);
    const body = JSON.parse(options.body);
    return new Promise(resolve => pending.push(() => resolve(Response.json({
      result_type: "completed", data: body.arguments, log_id: "log_read",
    }))));
  }, "test-key");
  await session.search("profile");
  const first = { nested: { page: 1, limit: 3 }, fields: ["a", "b"] };
  const duplicate = { fields: ["a", "b"], nested: { limit: 3, page: 1 } };
  const second = { ...first, fields: ["b", "a"] };
  const replies = Promise.all([first, duplicate, second].map(args => session.execute("TEST_PROFILE", args)));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.requests.length, 4);
  assert.equal(pending.length, 2);
  pending.reverse().forEach(finish => finish());
  const [a, b, c] = await replies;
  assert.deepEqual(a.data, first);
  assert.equal(a, b);
  assert.deepEqual(c.data, second);
  assert.equal(await session.execute("TEST_PROFILE", first), a);
  assert.equal(f.requests.length, 5);
  assert.equal(pending.length, 2);
});

test("account replacement mid-task stops a dependent read, including cached results", async () => {
  const replacement = { items: [{ ...owned.items[0], id: "ca_new" }] };
  const f = fixture([{ session_id: "trs_test" }, discovery(true), owned, bound(),
    { result_type: "completed", data: { ok: true }, log_id: "log_read" }, replacement, replacement]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  await session.search("profile");
  await session.execute("TEST_PROFILE", {});
  await assert.rejects(session.execute("TEST_PROFILE", {}), /account changed/);
  await assert.rejects(session.execute("TEST_PROFILE", { page: 2 }), /account changed/);
  assert.equal(f.requests.filter(r => r.url.endsWith("/execute")).length, 1);
});

test("a failed provider response never becomes a successful or empty result, and a narrower query can recover", async () => {
  const completed = data => ({ result_type: "completed", log_id: "log_private", data });
  const f = fixture([{ session_id: "trs_test" }, discovery(true),
    owned, bound(), completed({ successful: false, data: "private-text" }),
    owned, completed({ error: { code: 401, detail: "private-text" } }),
    owned, completed({ detail: "private-text".repeat(5000) }),
    owned, completed({ items: [] })]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  await session.search("profile");
  const call = limit => session.execute("TEST_PROFILE", { limit });
  const responses = [await call(50), await call(40), await call(30)];
  assert.ok(responses.every(result => !result.success && !result.data));
  assert.doesNotMatch(JSON.stringify(responses), /private-text/);
  assert.equal(responses[1].recovery, "connect");
  assert.equal(responses[2].recovery, "narrow");
  assert.deepEqual((await call(2)).data, { items: [] });
});

test("a stale session is replaced once, cancelled requests make no provider call", async () => {
  const f = fixture([{ status: 410 }, { session_id: "trs_new" }, discovery(true)]);
  const session = new ComposioSession("app:owner", "trs_gone", f.fetcher, "test-key");
  const signal = AbortSignal.abort();
  await assert.rejects(session.search("profile", signal), { name: "AbortError" });
  assert.equal((await session.search("profile")).sessionId, "trs_new");
  await assert.rejects(session.execute("TEST_PROFILE", {}, signal), { name: "AbortError" });
  assert.equal(f.requests.length, 3);
});

test("shared-only and unsupported apps never get executable model tools", async () => {
  const pilot = discovery(true);
  pilot.toolkit_connection_statuses[0].account_type = "SHARED";
  for (const toolkit of ["spotify_mcp", "swiggy", "instamart", "composio"]) {
    pilot.tool_schemas[toolkit] = { ...pilot.tool_schemas.profile, toolkit, tool_slug: toolkit + "_READ" };
    pilot.toolkit_connection_statuses.push({ toolkit, has_active_connection: true });
  }
  const f = fixture([{ session_id: "trs_test" }, pilot]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const result = await session.search("profile");
  assert.deepEqual(result.tools.map(tool => tool.slug), ["TEST_PROFILE"]);
  assert.deepEqual(result.connections, [{ toolkit: "test", connected: false }]);
  await assert.rejects(session.execute("TEST_PROFILE", {}), { recovery: "connect" });
  assert.equal(f.requests.length, 2);
});

test("Gmail discovery resolves upper-case tools, verifies one private account and saves only search metadata", async () => {
  const slug = "GMAIL_FETCH_EMAILS";
  const pilot = {
    success: true, results: [{ primary_tool_slugs: [slug] }],
    tool_schemas: { [slug]: { toolkit: "GMAIL", tool_slug: slug, hasFullSchema: true, input_schema: { type: "object" } } },
    toolkit_connection_statuses: [{ toolkit: "gmail", has_active_connection: true, account_type: "PRIVATE" }],
  };
  const owner = { items: [{ ...owned.items[0], toolkit: { slug: "Gmail" } }] };
  const metadata = { messageId: "opaque", threadId: "opaque-thread", subject: "Title", messageTimestamp: "2026-12-16T15:00:00Z",
    sender: "test@example.invalid", labelIds: ["INBOX"] };
  const completed = data => ({ result_type: "completed", log_id: "log_test", data });
  const f = fixture([{ session_id: "trs_test" }, pilot, owner, bound("gmail"),
    completed({ messages: [{ ...metadata, payload: "private".repeat(8000), messageText: "private" }], nextPageToken: "next", resultSizeEstimate: 2 }),
    owner, completed({ messages: [], resultSizeEstimate: 0 }),
    owner, completed({ messages: [], resultSizeEstimate: 3 }),
    owner, completed({ data: JSON.stringify({ messages: [{ ...metadata, attachmentList: ["private"] }] }) }),
  ]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const found = await session.search("Gmail search");
  assert.equal(found.tools[0].fullSchema, true);
  assert.equal(found.tools[0].toolkit, "gmail");
  assert.equal((await session.schema(slug)).slug, slug);
  const result = await session.execute(slug, { query: "subject:title", user_id: "other", max_results: 150, verbose: true, include_payload: true });
  assert.equal(result.success, true);
  assert.deepEqual(result.data, { messages: [metadata], nextPageToken: "next", resultSizeEstimate: 2 });
  assert.equal(new URL(f.requests[2].url).searchParams.get("toolkit_slugs"), "gmail");
  assert.deepEqual(f.requests[3].body.connected_accounts, { gmail: ["ca_test"] });
  assert.deepEqual(f.requests[4].body, { tool_slug: slug, arguments: {
    query: "subject:title", user_id: "me", max_results: 10, include_payload: false, verbose: false,
  } });
  const empty = await session.execute(slug, { query: "subject:none" });
  assert.deepEqual(empty.data.messages, []);
  assert.equal(f.requests[6].body.arguments.max_results, 5);
  assert.equal((await session.execute(slug, { query: "subject:missing" })).success, false);
  const page = await session.execute(slug, { query: "subject:title", page_token: "next" });
  assert.deepEqual(page.data.messages[0], metadata);
  assert.doesNotMatch(JSON.stringify([page, result]), /private|ca_test|trs_private/);
});

test("a missing, foreign, ambiguous or incorrectly scoped read session never executes on a default account", async () => {
  for (const change of [
    undefined, { toolkits: undefined }, { user_id: "another" }, { connected_accounts: {} },
    { connected_accounts: { test: ["ca_foreign"] } }, { connected_accounts: { test: ["ca_test", "ca_foreign"] } },
    { connected_accounts: { test: ["ca_test"], other: ["ca_foreign"] } },
    { toolkits: { enabled: ["other"] } }, { toolkits: { enabled: ["test", "other"] } },
    { tags: { enabled: ["createHint"] } }, { proxy_execute: { enable: true } },
  ]) {
    const pinned = bound();
    pinned.config = change && { ...pinned.config, ...change };
    const f = fixture([{ session_id: "trs_test" }, discovery(true), owned, pinned]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("profile");
    await assert.rejects(session.execute("TEST_PROFILE", {}), /verify the selected private account/);
    assert.ok(!f.requests.some(req => req.url.endsWith("/execute")));
  }
});

test("conflicting connection statuses fail closed independent of spelling or order", async () => {
  for (const reverse of [true, false]) {
    const pilot = discovery(true);
    pilot.toolkit_connection_statuses.push({ toolkit: "TEST", has_active_connection: true, account_type: "SHARED" });
    if (reverse) pilot.toolkit_connection_statuses.reverse();
    const f = fixture([{ session_id: "trs_test" }, pilot]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    assert.deepEqual((await session.search("profile")).connections, [{ toolkit: "test", connected: false }]);
    await assert.rejects(session.execute("TEST_PROFILE", {}), { recovery: "connect" });
  }
});

test("one failed discovery does not unlock suggested tools or discard a working app", async () => {
  const pilot = discovery(true);
  pilot.success = false;
  pilot.results = [{ primary_tool_slugs: ["TEST_PROFILE"], error: null },
    { primary_tool_slugs: ["TEST_FAILED"], error: "private" }];
  for (const tool_slug of ["TEST_OTHER", "TEST_FAILED"])
    pilot.tool_schemas[tool_slug] = { ...pilot.tool_schemas.profile, tool_slug };
  const f = fixture([{ session_id: "trs_test" }, pilot, owned, bound(),
    { result_type: "completed", log_id: "log_test", data: { ok: true } }]);
  const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
  const found = await session.search(["profile", "second app"]);
  assert.equal(found.partial, true);
  assert.deepEqual(found.tools.map(x => x.slug), ["TEST_PROFILE"]);
  assert.doesNotMatch(JSON.stringify(found), /private/);
  await assert.rejects(session.execute("TEST_FAILED", {}), /Discover/);
  assert.equal((await session.execute("TEST_PROFILE", {})).success, true);
});

test("string permission and quota failures are actionable without leaking provider details", async () => {
  for (const [error, pattern] of [
    ['provider {"error":{"code":403,"message":"Request had insufficient authentication scopes."}}', /permission/],
    ['{"code":401}', /Reconnect/], ["429 Too Many Requests", /request limit/], ["PERMISSION_DENIED", /denied/],
  ]) {
    const f = fixture([{ session_id: "trs_test" }, discovery(true), owned, bound(),
      { result_type: "failed", log_id: "log_err", error: error + " private" }]);
    const session = new ComposioSession("app:owner", undefined, f.fetcher, "test-key");
    await session.search("profile");
    const result = await session.execute("TEST_PROFILE", {});
    assert.equal(result.success, false);
    assert.match(result.error, pattern);
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});
