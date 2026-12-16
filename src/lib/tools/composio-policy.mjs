// Tool schemas use e.g. GMAIL while connection status and accounts use gmail.
// Only toolkit names are case-insensitive. Keep tool slugs and IDs exact.
export function toolkitKey(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,90}$/.test(value) ? value.toLowerCase() : undefined;
}

// v3.1 accepts enable/disable on creation and returns enabled/disabled on read.
// The human-reviewed calendar action uses a separate endpoint.
export const readOnlyPolicy = {
  instant: false,
  tags: { enable: ["readOnlyHint"], disable: ["createHint", "updateHint", "destructiveHint"] },
  workbench: { enable: false },
  proxy_execute: { enable: false },
  manage_connections: { enable_connection_removal: false },
};

export const youtubeQuotaMessage = "The app’s daily YouTube limit has been reached. Try again after midnight Pacific time.";

// Composio can embed Google's structured error in a prefixed or escaped string.
export function isYouTubeQuotaError(error) {
  const detail = error?.error ?? error;
  if (Array.isArray(detail?.errors)) {
    return detail.code === 403 && detail.errors.some(item =>
      item?.reason === "quotaExceeded" && item.domain === "youtube.quota");
  }
  const wrapped = typeof detail === "string" ? detail : detail?.message;
  if (typeof wrapped !== "string") return false;
  const value = wrapped.replaceAll("\\", "");
  return /["']code["']\s*:\s*403\b/.test(value) &&
    /["']reason["']\s*:\s*["']quotaExceeded["']/.test(value) &&
    /["']domain["']\s*:\s*["']youtube\.quota["']/.test(value);
}

function noOverrides(value) {
  return value === undefined || (value !== null && typeof value === "object" &&
    !Array.isArray(value) && Object.keys(value).length === 0);
}

function readOnlySession(config, userId) {
  const tags = config?.tags;
  return config?.user_id === userId && config.instant === false &&
    !Object.keys(config.auth_configs ?? {}).some(key => toolkitKey(key) === "spotify") &&
    Array.isArray(tags?.enabled) && tags.enabled.length === 1 && tags.enabled[0] === "readOnlyHint" &&
    Array.isArray(tags.disabled) && readOnlyPolicy.tags.disable.every(tag => tags.disabled.includes(tag)) &&
    config.workbench?.enable === false && config.proxy_execute?.enable === false &&
    config.manage_connections?.enable_connection_removal !== true &&
    noOverrides(config.tools);
}

export function validSessionConfig(config, userId) {
  return readOnlySession(config, userId) && noOverrides(config.connected_accounts);
}

// These sessions are never resumed from history. Require an exact echo of
// the one private account selected by the server before sending any query.
export function validReadSession(config, userId, toolkit, account) {
  const allowed = config?.toolkits?.enabled;
  const bindings = Object.entries(config?.connected_accounts ?? {});
  const [name, ids] = bindings[0] ?? [];
  return readOnlySession(config, userId) && Array.isArray(allowed) &&
    allowed.length === 1 && toolkitKey(allowed[0]) === toolkit &&
    bindings.length === 1 && toolkitKey(name) === toolkit &&
    Array.isArray(ids) && ids.length === 1 && ids[0] === account;
}
