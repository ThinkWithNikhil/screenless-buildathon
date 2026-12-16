// Keep OpenNext's routing, identity checks and request-local bindings. Next
// cannot return a 101, so only the final WebSocket upgrade happens here.
import app from "./.open-next/worker.js";
export * from "./.open-next/worker.js";

const worker = {
  async scheduled(_controller, env, ctx) {
    if (!env.AUTH_DB || env.SCREENLESS_AUTH !== "customer") return;
    // Stay inside OpenNext's request-local environment so the same budget,
    // credentials and provider restrictions apply. Nothing crosses HTTP.
    const request = new Request("https://screenless.example.com/api/home/background/tick", {
      method: "POST", headers: { host: "screenless.example.com" },
    });
    const response = await app.fetch(request, { ...env, HOME_CRON: Symbol.for("screenless.home.cron") }, ctx);
    if (response.status !== 204) throw Error("Home schedule unavailable");
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname !== "/api/voice/speech" || request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return app.fetch(request, env, ctx);
    const protocol = request.headers.get("sec-websocket-protocol");
    if (request.method !== "GET" || request.headers.get("origin") !== url.origin ||
        !/^screenless\.[0-9a-f]{64}$/.test(protocol)) return new Response(null, { status: 403 });
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (name.startsWith("sec-websocket-") || ["connection", "upgrade", "content-length"].includes(name))
        headers.delete(name);
    }
    headers.set("x-screenless-owner", protocol.slice("screenless.".length));
    const [client, server] = Object.values(new WebSocketPair());
    const authorize = new Request(url.href, { method: "POST", headers });
    const response = await app.fetch(authorize, { ...env, SPEECH_CHANNEL: server }, ctx);
    if (response.status !== 204) return response;
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": protocol } });
  },
};

export default worker;
