import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { isYouTubeQuotaError, readOnlyPolicy, toolkitKey, validReadSession, validSessionConfig, youtubeQuotaMessage } from "./composio-policy.mjs";

// Composio Platform Sessions REST v3.1. Keep project credentials on the server.
const origin = "https://backend.composio.dev/api/v3.1";
const endpoint = "/tool_router/session";
const sessionIdPattern = /^trs_[A-Za-z0-9_-]+$/;
const slugPattern = /^[a-zA-Z0-9_]{1,200}$/;
// Spotify stays on Home. Food delivery is a public link, never a model tool.
const excluded = /^(?:spotify|swiggy|instamart|composio)(?:[_-]|$)/i;
const encoder = new TextEncoder();
const resultBudget = 32 * 1024;
type Recovery = "search" | "schema" | "connect" | "narrow";

type Json = Record<string, unknown>;
function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function object(value: unknown): Json {
  return isObject(value) ? value : {};
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
export class ComposioFailure extends Error {
  readonly status?: number;
  readonly requestId?: string;
  readonly recovery?: Recovery;
  constructor(message: string, status?: number, requestId?: string, recovery?: Recovery) {
    super(message); this.status = status; this.requestId = requestId; this.recovery = recovery;
  }
}

function recover(message: string, action: Recovery) {
  return new ComposioFailure(message, undefined, undefined, action);
}

// OpenUI preserves the call ID across reloads but drops ToolMessage.name.
// Only a result paired with a server-owned search call may suggest a session.
export function previousSessionId(history: BaseMessage[]) {
  const searches = new Set<string>();
  let previous: string | undefined;
  for (const message of history) {
    if (!ToolMessage.isInstance(message)) {
      searches.clear();
      if (AIMessage.isInstance(message)) {
        for (const call of message.tool_calls ?? []) {
          if (call.name === "composio_search" && call.id) searches.add(call.id);
        }
      }
      continue;
    }
    if (!searches.delete(message.tool_call_id) || typeof message.content !== "string") continue;
    try {
      const id = JSON.parse(message.content)?.sessionId;
      if (typeof id === "string" && sessionIdPattern.test(id)) previous = id;
    } catch { /* Ignore incomplete search results. */ }
  }
  return previous;
}

function isInputSchema(value: unknown) {
  const schema = object(value);
  return schema.type === "object" || (schema.type === undefined && isObject(schema.properties));
}

function matchingSchema(data: unknown, slug: string) {
  // A successful lookup can contain suggestions instead of the requested tool.
  const response = object(data);
  const schemas = response.tool_schemas ?? response.schemas ?? response.results ?? data;
  const entry = Array.isArray(schemas)
    ? schemas.find(item => object(item).tool_slug === slug)
    : object(schemas)[slug] ?? (response.tool_slug === slug ? response : undefined);
  const schema = object(entry);
  if (schema.tool_slug !== undefined && schema.tool_slug !== slug) return;
  if (isInputSchema(schema.input_schema)) return schema.input_schema;
}

// JSON argument order has no meaning for objects, but does for arrays.
function readKey(slug: string, args: Json) {
  return JSON.stringify([slug, args], (_, value) => isObject(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value);
}

// Search should return a short index. The provider defaults include complete
// MIME payloads, which can exceed the turn budget even for a single match.
function mailSearchArgs(args: Json) {
  const limit = typeof args.max_results === "number" && Number.isInteger(args.max_results) && args.max_results > 0
    ? Math.min(10, args.max_results) : 5;
  return { ...args, user_id: "me", max_results: limit, verbose: false, include_payload: false };
}

function mailIndex(input: unknown) {
  let raw = object(input).data ?? input;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return; }
  }
  const page = object(raw);
  if (page.error || page.success === false || page.successful === false || !Array.isArray(page.messages)) return;
  const messages = page.messages.map(value => {
    const { messageId, threadId, subject, sender, messageTimestamp, labelIds } = object(value);
    return { messageId: text(messageId), threadId: text(threadId), subject: text(subject),
      sender: text(sender), messageTimestamp: text(messageTimestamp),
      labelIds: Array.isArray(labelIds) ? labelIds.filter(label => typeof label === "string") : undefined };
  });
  const nextPageToken = text(page.nextPageToken);
  const resultSizeEstimate = typeof page.resultSizeEstimate === "number" ? page.resultSizeEstimate : undefined;
  if (messages.some(item => !item.messageId) ||
      (!messages.length && (nextPageToken || Number(page.resultSizeEstimate) > 0))) return;
  return { messages, nextPageToken, resultSizeEstimate };
}

function providerError(error: unknown, toolkit: string) {
  if (toolkit === "youtube" && isYouTubeQuotaError(error)) return { error: youtubeQuotaMessage };
  // Errors can be objects, strings or escaped provider JSON. Never persist
  // provider text, which can contain request parameters or private records.
  const detail = JSON.stringify(error ?? "").replaceAll("\\", "");
  if (/\b429\b|rateLimitExceeded|too many requests/i.test(detail))
    return { error: "The app reached its request limit. Try again later." };
  if (/insufficient (?:authentication )?scopes?|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|gmail\.metadata/i.test(detail))
    return { recovery: "connect", error: `The current ${toolkit} grant lacks permission for this read. Review access in Connected Apps.` };
  if (/\b401\b|invalid_grant|invalid credentials|token has been expired or revoked/i.test(detail))
    return { recovery: "connect", error: `Reconnect ${toolkit} to restore access.` };
  if (/\b403\b|permission_denied/i.test(detail))
    return { error: `${toolkit} denied this read. Check the app’s permissions.` };
  return { error: "Could not verify the app result. Do not treat this as an empty list." };
}

export class ComposioSession {
  private session?: Promise<string>;
  private readonly discovered = new Map<string, { toolkit: string; inputSchema?: unknown }>();
  private readonly connections = new Map<string, boolean>();
  // Discovery may be resumed. Account bindings and reads never cross turns.
  private readonly searches = new Map<string, ReturnType<ComposioSession["discover"]>>();
  private readonly checking = new Map<string, Promise<string[]>>();
  private readonly pinned = new Map<string, { account: string; session: Promise<string> }>();
  private readonly reads = new Map<string, ReturnType<ComposioSession["read"]>>();
  private readonly userId: string;
  private readonly previousId?: string;
  private readonly fetcher: typeof fetch;
  private readonly key?: string;
  constructor(userId: string, previousId?: string, fetcher: typeof fetch = fetch, key = process.env.COMPOSIO_API_KEY) {
    this.userId = userId; this.previousId = previousId; this.fetcher = fetcher; this.key = key;
  }

  private async request(path: string, body?: Json, signal?: AbortSignal, accounts = false): Promise<Json> {
    signal?.throwIfAborted();
    if (!this.key) throw new ComposioFailure("Composio is not configured. Set COMPOSIO_API_KEY on the server.");
    let response: Response;
    try {
      response = await this.fetcher(origin + (accounts ? "" : endpoint) + path, {
        method: body ? "POST" : "GET", redirect: "error", cache: "no-store",
        headers: { "x-api-key": this.key, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000),
      });
    } catch {
      signal?.throwIfAborted();
      throw new ComposioFailure("Could not reach Composio. Check network connectivity and retry.");
    }
    const requestId = response.headers.get("x-request-id") ?? undefined;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ComposioFailure(
      `Composio returned HTTP ${response.status}. ${response.status === 401 || response.status === 403 ? "Check project key permissions in Composio Platform." : "Check Composio logs and retry if appropriate."}`,
      response.status, requestId);
    }
    try {
      const result = object(await response.json());
      signal?.throwIfAborted();
      return result;
    } catch {
      signal?.throwIfAborted();
      throw new ComposioFailure("Composio returned an unreadable response.", response.status, requestId);
    }
  }

  private async resolveSession(signal?: AbortSignal): Promise<string> {
    if (this.previousId && sessionIdPattern.test(this.previousId)) {
      try {
        const previous = await this.request(`/${this.previousId}`, undefined, signal);
        if (previous.session_id === this.previousId && validSessionConfig(previous.config, this.userId)) {
          return this.previousId;
        }
      } catch (error) {
        if (!(error instanceof ComposioFailure) || (error.status !== 404 && error.status !== 410)) throw error;
      }
    }
    const result = await this.request("", { user_id: this.userId, ...readOnlyPolicy,
      // Spotify metadata stays on the dedicated Home surface, outside the model and saved chat.
      toolkits: { disable: ["spotify"] },
    }, signal);
    const id = text(result.session_id);
    if (!id || !sessionIdPattern.test(id)) throw new ComposioFailure("Composio did not return a valid session ID.");
    if (result.config !== undefined && !validSessionConfig(result.config, this.userId)) {
      throw new ComposioFailure("Composio did not confirm the read-only settings for this account.");
    }
    return id;
  }

  private async id(signal?: AbortSignal) {
    this.session ??= this.resolveSession(signal);
    try { return await this.session; }
    catch (error) { this.session = undefined; throw error; }
  }

  async search(query: string | string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const queries = [...new Set((Array.isArray(query) ? query : [query]).map(q => q.trim()))];
    if (!queries.length || queries.length > 4 || queries.some(q => !q || q.length > 500))
      throw recover("Use up to four short app lookups.", "narrow");
    const key = JSON.stringify(queries);
    const previous = this.searches.get(key);
    if (previous) return previous;
    const pending = this.discover(queries, signal);
    this.searches.set(key, pending);
    return pending;
  }

  private async discover(queries: string[], signal?: AbortSignal) {
    const sessionId = await this.id(signal);
    // v3.1 runs queries in parallel and returns a shared dictionary of schemas.
    const result = await this.request(`/${sessionId}/search`, { queries: queries.map(use_case => ({ use_case })) }, signal);
    // One failed query marks the whole batch unsuccessful. Keep only slugs
    // explicitly returned by its successful siblings, never a failed plan.
    const rows = Array.isArray(result.results) ? result.results.map(object) : [];
    const usable = rows.filter(row => !row.error && row.success !== false);
    const partial = usable.length < rows.length;
    const usableBatch = partial && usable.length > 0 && queries.length > 1 && result.success === false;
    if ((result.success !== true && !usableBatch) || (partial && !usable.length))
      throw recover("Could not discover tools. Try a narrower app lookup.", "search");
    const primary = new Set<string>(), related = new Set<string>();
    for (const row of usable) {
      if (Array.isArray(row.primary_tool_slugs))
        for (const slug of row.primary_tool_slugs) if (typeof slug === "string") primary.add(slug);
      if (Array.isArray(row.related_tool_slugs))
        for (const slug of row.related_tool_slugs) if (typeof slug === "string") related.add(slug);
    }
    const statuses = new Map<string, boolean>();
    for (const value of Array.isArray(result.toolkit_connection_statuses) ? result.toolkit_connection_statuses : []) {
      const status = object(value), toolkit = toolkitKey(status.toolkit);
      if (!toolkit || excluded.test(toolkit) || typeof status.has_active_connection !== "boolean") continue;
      const connected = status.has_active_connection &&
        (status.account_type === undefined || status.account_type === "PRIVATE");
      // Conflicting statuses for one app must never unlock an account.
      statuses.set(toolkit, connected && statuses.get(toolkit) !== false);
    }
    const connections = Array.from(statuses, ([toolkit, connected]) => {
      this.connections.set(toolkit, connected);
      // Never forward provider profiles, credentials or connection details.
      return { toolkit, connected };
    });
    // Expose only ranked slugs, never provider-generated plans or snippets.
    const candidates = Object.values(object(result.tool_schemas)).flatMap(value => {
      const schema = object(value);
      const slug = text(schema.tool_slug), toolkit = toolkitKey(schema.toolkit);
      if (!slug || !toolkit || !slugPattern.test(slug) ||
        excluded.test(slug) || excluded.test(toolkit)) return [];
      if (partial && !primary.has(slug) && !related.has(slug)) return [];
      const rank = Number(primary.has(slug)) * 2 + Number(this.connections.get(toolkit) === true);
      const previous = this.discovered.get(slug);
      if (previous && previous.toolkit !== toolkit) throw new ComposioFailure("The app for a discovered tool changed.");
      const inputSchema = schema.hasFullSchema === true && isInputSchema(schema.input_schema)
        ? schema.input_schema : previous?.inputSchema;
      return [{ slug, toolkit, rank, description: text(schema.description)?.slice(0, 360), inputSchema }];
    }).sort((a, b) => b.rank - a.rank);

    // One metadata round trip can save a complete model round trip. Do not
    // prefetch unused alternatives, disconnected apps or suggested slugs.
    const selected = candidates.slice(0, 12);
    const missing = selected.filter(tool => tool.rank === 3 && !tool.inputSchema).slice(0, 4);
    if (missing.length) {
      try {
        const timeout = AbortSignal.timeout(2500);
        const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
        const schemas = await this.fetchSchemas(sessionId, missing.map(tool => tool.slug), deadline);
        for (const tool of missing) tool.inputSchema = matchingSchema(schemas.data, tool.slug);
      } catch {
        signal?.throwIfAborted();
        // An optional lookup can fail. Leave those tools locked until an
        // explicit schema call returns the exact requested slug.
      }
    }
    let remaining = resultBudget - 8192;
    const tools = selected.map(({ slug, toolkit, description, inputSchema }) => {
      const size = inputSchema ? encoder.encode(JSON.stringify(inputSchema)).byteLength : 0;
      const fullSchema = size > 0 && size <= remaining && this.connections.get(toolkit) === true;
      if (fullSchema) remaining -= size;
      const previous = this.discovered.get(slug);
      if (previous && previous.toolkit !== toolkit) throw new ComposioFailure("The app for a discovered tool changed.");
      this.discovered.set(slug, { toolkit, inputSchema: fullSchema ? inputSchema : previous?.inputSchema });
      return { slug, toolkit, description, inputSchema: fullSchema ? inputSchema : undefined, fullSchema };
    });
    return { sessionId, tools, connections, ...(candidates.length > tools.length && { truncated: true }),
      ...(partial && { partial: true, failedLookups: rows.length - usable.length, guidance: "Use the available tools. Look up only missing apps separately." }),
      ...(!tools.length && { success: false, recovery: "search", error: "No matching supported tools. Try a narrower app use case." }) };
  }

  private async fetchSchemas(sessionId: string, slugs: string[], signal?: AbortSignal) {
    const result = await this.request(`/${sessionId}/execute_meta`, {
      slug: "COMPOSIO_GET_TOOL_SCHEMAS", arguments: { tool_slugs: slugs },
    }, signal);
    if (result.result_type !== "completed" || result.error || !text(result.log_id))
      throw new ComposioFailure("Could not verify the requested tool schema.", undefined, text(result.log_id));
    return result;
  }

  private connectedTool(slug: string) {
    const tool = this.discovered.get(slug);
    if (!tool) throw recover("Search first. Discover the tool and its input schema.", "search");
    const connected = this.connections.get(tool.toolkit);
    if (connected === undefined) throw recover("Could not verify the app’s connection status.", "search");
    if (!connected) throw recover(`Connect ${tool.toolkit} first.`, "connect");
    return tool;
  }

  async schema(slug: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const tool = this.connectedTool(slug);
    const sessionId = await this.id(signal);
    if (!tool.inputSchema) {
      const result = await this.fetchSchemas(sessionId, [slug], signal);
      const inputSchema = matchingSchema(result.data, slug);
      if (!inputSchema || encoder.encode(JSON.stringify(inputSchema)).byteLength > resultBudget)
        throw new ComposioFailure("Could not verify a usable input schema. Try another tool.", undefined, text(result.log_id), "search");
      tool.inputSchema = inputSchema;
    }
    return { sessionId, slug, inputSchema: tool.inputSchema };
  }

  private async privateAccounts(toolkit: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ user_ids: this.userId, toolkit_slugs: toolkit, account_type: "PRIVATE", statuses: "ACTIVE", limit: "100" });
    const ids = new Set<string>();
    for (let page = 0; page < 5; page++) {
      const result = await this.request("/connected_accounts?" + query, undefined, signal, true);
      if (!Array.isArray(result.items)) throw new ComposioFailure("Could not verify your private connected accounts.");
      for (const value of result.items) {
        const account = object(value);
        if (account.user_id === this.userId && toolkitKey(object(account.toolkit).slug) === toolkit && account.status === "ACTIVE" &&
          !account.is_disabled && !object(account.auth_config).is_disabled &&
          (account.account_type === undefined || account.account_type === "PRIVATE") &&
          (object(account.experimental).account_type === undefined || object(account.experimental).account_type === "PRIVATE") &&
          typeof account.id === "string" && /^ca_[A-Za-z0-9_-]+$/.test(account.id)) ids.add(account.id);
      }
      if (!result.next_cursor) return [...ids];
      if (typeof result.next_cursor !== "string") break;
      query.set("cursor", result.next_cursor);
    }
    throw new ComposioFailure("Composio returned an incomplete account list.");
  }

  // Single-account projects reject the per-call "account" parameter (4300).
  // Pin at session creation. Never fall back to a provider-selected default.
  private async bindAccount(toolkit: string, account: string, signal?: AbortSignal) {
    const result = await this.request("", {
      user_id: this.userId, ...readOnlyPolicy,
      toolkits: { enable: [toolkit] }, connected_accounts: { [toolkit]: [account] },
    }, signal);
    const id = text(result.session_id);
    if (!id || !sessionIdPattern.test(id) || !validReadSession(result.config, this.userId, toolkit, account)) {
      throw new ComposioFailure("Could not verify the selected private account for this read.");
    }
    return id;
  }

  private async verifyAccount(toolkit: string, signal?: AbortSignal) {
    // Independent reads in the same graph step can share an in-flight check.
    // A later step must verify ownership and revocation again, even on a hit.
    let checking = this.checking.get(toolkit);
    if (!checking) {
      checking = this.privateAccounts(toolkit, signal).finally(() => this.checking.delete(toolkit));
      this.checking.set(toolkit, checking);
    }
    const accounts = await checking;
    signal?.throwIfAborted();
    if (!accounts.length) throw recover(`No active private ${toolkit} account. Connect or reconnect it in Connected Apps.`, "connect");
    if (accounts.length > 1) throw new ComposioFailure(`Multiple ${toolkit} accounts are linked. This read requires a single private account.`);
    const account = accounts[0];
    const bound = this.pinned.get(toolkit);
    if (bound && bound.account !== account)
      throw new ComposioFailure("The connected account changed during this request. Start a new request.");
    if (bound) return bound.session;
    const session = this.bindAccount(toolkit, account, signal);
    this.pinned.set(toolkit, { account, session });
    return session;
  }

  async execute(slug: string, args: Json, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const tool = this.connectedTool(slug);
    if (!tool.inputSchema) throw recover("Discover the full input schema before executing this tool.", "schema");
    if (tool.toolkit === "gmail" && slug === "GMAIL_FETCH_EMAILS") args = mailSearchArgs(args);
    const readSession = await this.verifyAccount(tool.toolkit, signal);
    const key = readKey(slug, args);
    const previous = this.reads.get(key);
    if (previous) return previous;
    // Reuse the result of a repeated read, including an uncertain outcome.
    // A different filter or page is a new read, independent of its siblings.
    const pending = this.read(slug, args, tool.toolkit, readSession, signal);
    this.reads.set(key, pending);
    return pending;
  }

  private async read(slug: string, args: Json, toolkit: string, readSession: string, signal?: AbortSignal) {
    // Only the discovery session may appear in the saved conversation.
    const sessionId = await this.id(signal);
    const result = await this.request(`/${readSession}/execute`, { tool_slug: slug, arguments: args }, signal);
    const logId = text(result.log_id);
    if (result.result_type === "blocked" || result.result_type === "input_required") {
      const error = result.result_type === "blocked"
        ? "Composio blocked this action. Check the app’s permissions before trying again."
        : "This tool requires additional input or approval that Screenless cannot collect.";
      return { sessionId, slug, logId, success: false, error };
    }
    const provider = object(result.data);
    if (result.result_type !== "completed" || result.error || !logId || result.data == null ||
        provider.successful === false || provider.success === false || provider.error) {
      return { sessionId, slug, logId, success: false, ...providerError(result.error ?? provider.error, toolkit) };
    }
    const data = toolkit === "gmail" && slug === "GMAIL_FETCH_EMAILS" ? mailIndex(result.data) : result.data;
    if (data === undefined)
      return { sessionId, slug, logId, success: false, recovery: "narrow", error: "Gmail returned incomplete search results. Try a narrower query." };
    if (encoder.encode(JSON.stringify(data)).byteLength > resultBudget) {
      return { sessionId, slug, logId, success: false, recovery: "narrow", error: "Too much data. Select fewer fields, a shorter time range or a smaller page." };
    }
    return { sessionId, slug, logId, success: true, data };
  }
}

export function composioError(error: unknown) {
  if (error instanceof ComposioFailure)
    return { success: false, error: error.message, requestId: error.requestId, recovery: error.recovery };
  return { success: false, error: "Composio request failed." };
}
