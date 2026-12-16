const idPattern = /^[A-Za-z0-9_-]{11}$/;
const playerOrigin = "https://www.youtube-nocookie.com";
const watchHosts = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);

export type YouTubeVideo = { id: string; start: number; url: string };

function offset(time: string) {
  const parts = /^(?:(\d{1,3})h)?(?:(\d{1,5})m)?(?:(\d{1,7})s?)?$/i.exec(time);
  return parts ? Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0) : 0;
}

// Reduce a public watch URL to its video identity and start time. Never pass
// through playlist, tracking, autoplay, origin, or iframe configuration.
export function youtubeVideo(input: unknown): YouTubeVideo | undefined {
  if (typeof input !== "string" || input.length > 2048) return;
  const value = input.trim();
  let id = value, start = 0;
  if (!idPattern.test(value)) {
    if (!/^https:\/\//i.test(value) || /[\s\p{Cc}\\]/u.test(value)) return;
    let link: URL;
    try { link = new URL(value); } catch { return; }
    if (link.username || link.password || link.port) return;
    const { hostname, pathname, searchParams, hash } = link;
    if (hostname === "youtu.be" || hostname === "www.youtu.be") {
      id = /^\/([^/]+)\/?$/.exec(pathname)?.[1] ?? "";
    } else if (watchHosts.has(hostname)) {
      if (/^\/watch\/?$/.test(pathname) && searchParams.getAll("v").length === 1) {
        id = searchParams.get("v") ?? "";
      } else {
        id = /^\/(?:shorts|live|embed|v)\/([^/]+)\/?$/.exec(pathname)?.[1] ?? "";
      }
    } else if (hostname === "youtube-nocookie.com" || hostname === "www.youtube-nocookie.com") {
      id = /^\/embed\/([^/]+)\/?$/.exec(pathname)?.[1] ?? "";
    } else return;
    if (!idPattern.test(id)) return;
    start = offset(searchParams.get("t") ?? searchParams.get("start") ??
      new URLSearchParams(hash.slice(1)).get("t") ?? "");
  }
  return { id, start, url: "https://www.youtube.com/watch?v=" + id + (start ? "&t=" + start + "s" : "") };
}

export function embedUrl({ id, start }: YouTubeVideo, origin: string) {
  const url = new URL("/embed/" + id, playerOrigin);
  url.searchParams.set("autoplay", "0");
  url.searchParams.set("playsinline", "1");
  url.searchParams.set("enablejsapi", "1");
  url.searchParams.set("origin", origin);
  if (start) url.searchParams.set("start", String(start));
  return url.href;
}

export function playerError(code?: number) {
  if (code === 101 || code === 150) return "This video only plays on YouTube.";
  if (code === 100) return "This video is private or unavailable.";
  return "The player couldn’t open here.";
}

// Use the iframe's own event channel. No page-wide YouTube script or
// model-defined message handlers. The player remains native if
// the browser or the provider does not deliver optional status messages.
export function observePlayer(frame: HTMLIFrameElement, onFailure: (reason: string) => void) {
  const page = frame.ownerDocument.defaultView!;
  let retries = 0;
  const timer = page.setTimeout(fail, 20000);
  let ping: number | undefined;

  function fail() {
    onFailure(playerError());
  }
  // Keep the iframe and its playback position across tab switches. Never
  // resume automatically or reload the player when focus comes back.
  function pauseIfHidden() {
    if (frame.ownerDocument.hidden) frame.contentWindow?.postMessage(JSON.stringify({
      id: frame.id, channel: "widget", event: "command", func: "pauseVideo", args: [],
    }), playerOrigin);
  }
  function listen() {
    if (++retries > 10) page.clearInterval(ping);
    const target = frame.contentWindow;
    const channel = { id: frame.id, channel: "widget" };
    target?.postMessage(JSON.stringify({ ...channel, event: "listening" }), playerOrigin);
    target?.postMessage(JSON.stringify({ ...channel, event: "command", func: "addEventListener", args: ["onError"] }), playerOrigin);
  }
  function loaded() {
    page.clearTimeout(timer);
    page.clearInterval(ping);
    ping = page.setInterval(listen, 500);
    listen();
  }
  function blocked(event: SecurityPolicyViolationEvent) {
    if (event.disposition === "enforce" && event.effectiveDirective === "frame-src" &&
        (event.blockedURI === frame.src || event.blockedURI === playerOrigin)) fail();
  }
  function receive(event: MessageEvent) {
    if (event.origin !== playerOrigin || !frame.contentWindow || event.source !== frame.contentWindow) return;
    let data = event.data;
    if (typeof data === "string") {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (data?.event === "onError") {
      onFailure(playerError(data.info));
    } else if (data?.event === "onReady" || data?.event === "initialDelivery" || data?.event === "infoDelivery") {
      page.clearInterval(ping);
      page.clearTimeout(timer);
    }
  }
  page.addEventListener("message", receive);
  frame.ownerDocument.addEventListener("visibilitychange", pauseIfHidden);
  page.addEventListener("securitypolicyviolation", blocked);
  frame.addEventListener("load", loaded);
  frame.addEventListener("error", fail);
  return () => {
    page.clearTimeout(timer);
    page.clearInterval(ping);
    page.removeEventListener("message", receive);
    frame.ownerDocument.removeEventListener("visibilitychange", pauseIfHidden);
    page.removeEventListener("securitypolicyviolation", blocked);
    frame.removeEventListener("load", loaded);
    frame.removeEventListener("error", fail);
  };
}
