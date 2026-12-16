import type { Search, SearchTool } from "@openuidev/server";

// Shared by the search projection and the renderer. A model may also emit
// an incomplete URL while it streams, so check each end of the pair twice.
export function publicLink(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 4096 || !/^https:\/\//i.test(value) ||
      /[\p{Cc}\\]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
        /\.(localhost|internal|local|home|lan|arpa|onion|invalid)$/i.test(url.hostname)) return;
    return url;
  } catch { return; }
}

export type PhotoResult = { title: string; imageUrl: string; pageUrl: string; thumbnailUrl?: string };
export type VisualSearchEvent = {
  source: "web" | "images";
  status: "started" | "finished" | "timeout" | "cancelled" | "failed" | "blocked";
  received?: number; rejected?: number; elapsedMs?: number;
};
type Report = (event: VisualSearchEvent) => number | void;
type Reference = (photo: PhotoResult) => Pick<PhotoResult, "imageUrl" | "pageUrl">;

function searchSignal(context: unknown) {
  const call = context as { abortSignal?: unknown; signal?: unknown } | undefined;
  const signal = call?.abortSignal ?? call?.signal;
  return signal instanceof AbortSignal ? signal : undefined;
}

// Filter known tracking pixels, favicons, downloads and unsupported formats
// before offering an image to inference. Omitted metadata is common on web leads.
export function publicPhoto(value: unknown): URL | undefined {
  const url = publicLink(value);
  if (!url || /(?:^|\/)(?:favicon(?:\.[^/]+)?|pixel\.gif|beacon|tracking\.gif)$/i.test(url.pathname) ||
      /\.(?:svgz?|ico|zip|pdf|html?|mp[34]|webm|exe|js)$/i.test(url.pathname)) return;
  return url;
}

function queryAllowed(query: string) {
  // A search subject must never be a pasted record, URL, access token or
  // contact coordinate. Keep the model instruction as an additional layer.
  return query.length <= 180 && !/[\p{Cc}\p{Bidi_Control}<>@{}]|https?:|www\.|(?:\d[ ()+-]*){10}|(?:sk-|Bearer )[a-z0-9_-]{12}/iu.test(query);
}

// The stock web tool strips the optional lead photograph. Keep its schema,
// error handling for missing queries and text format. Never fetch a source
// page or a photograph here. Both URLs must come from one web result.
export function visualWebSearch(search: Pick<Search, "web">, base: SearchTool, reference?: Reference, report?: Report): SearchTool {
  return {
    ...base,
    description: base.description + " A result may include imageUrl and pageUrl. Reuse that pair for a relevant public photo.",
    async execute(input, context) {
      const query = typeof input.query === "string" && input.query.trim();
      if (!query) return base.execute(input, context);
      const start = Date.now(), signal = searchSignal(context);
      report?.({ source: "web", status: "started" });
      let received = 0, rejected = 0;
      try {
        const { results } = await search.web({ query }, { signal });
        const hits = results.map(({ title, url, text, image }) => {
          if (image) received++;
          if (!image || !publicPhoto(image) || !publicLink(url)) {
            if (image) rejected++;
            return { title, url, text };
          }
          const photo = reference?.({ title, imageUrl: image, pageUrl: url }) ?? { imageUrl: image, pageUrl: url };
          return { title, url, text, ...photo };
        });
        report?.({ source: "web", status: "finished", elapsedMs: Date.now() - start, received, rejected });
        return JSON.stringify(hits);
      } catch (error) {
        report?.({ source: "web", status: signal?.aborted ? "cancelled" : "failed", elapsedMs: Date.now() - start });
        throw error;
      }
    },
  };
}

// At most one image request per turn. Duplicate requests share the first
// promise, including late callers in subsequent tool rounds in this turn.
export function visualImageSearch(search: Pick<Search, "images">, base: SearchTool, reference: Reference, report?: Report): SearchTool {
  let asked = "", pending: Promise<string> | undefined;
  async function lookup(query: string, parent?: AbortSignal) {
    const start = Date.now();
    const available = report?.({ source: "images", status: "started" });
    // A fresh search can take longer than 3.5s even when all hits are valid.
    // Keep the shorter deadline when a web lead is already in hand.
    const deadline = AbortSignal.timeout(available ? 3500 : 12000);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
    try {
      const { results } = await search.images({ query }, { signal });
      signal.throwIfAborted();
      const seen = new Set<string>();
      const hits = results.slice(0, 10).flatMap(({ title, imageUrl, thumbnailUrl, pageUrl, width, height, mimeType }) => {
        if ((width && width < 96) || (height && height < 96) ||
            (width && height && Math.max(width / height, height / width) > 6)) return [];
        const supported = !mimeType || /^image\/(?:png|webp|avif|gif|jpe?g)$/i.test(mimeType);
        const image = supported && publicPhoto(imageUrl) ? imageUrl : thumbnailUrl;
        if (!image || !publicPhoto(image) || !publicLink(pageUrl) || seen.has(image)) return [];
        seen.add(image);
        const backup = thumbnailUrl !== image && publicPhoto(thumbnailUrl) ? thumbnailUrl : undefined;
        return [{ title, ...reference({ title, imageUrl: image, pageUrl, thumbnailUrl: backup }) }];
      });
      report?.({ source: "images", status: "finished", elapsedMs: Date.now() - start, received: results.length,
        rejected: results.length - hits.length });
      return JSON.stringify(hits);
    } catch (error) {
      report?.({ source: "images", status: parent?.aborted ? "cancelled" : deadline.aborted ? "timeout" : "failed",
        elapsedMs: Date.now() - start });
      parent?.throwIfAborted();
      if (deadline.aborted) return "[]";
      throw error;
    }
  }
  return {
    ...base,
    description: "Find photos of one public subject. Use these imageUrl references directly in PhotoStory, Spotlight, Recipe or Compare. No private data.",
    async execute(input, context) {
      const query = typeof input.query === "string" && input.query.trim();
      if (!query) return base.execute(input, context);
      if (!queryAllowed(query)) {
        report?.({ source: "images", status: "blocked" });
        return "[]";
      }
      const key = query.toLowerCase().replace(/\s+/g, " ");
      if (pending) return asked === key ? pending : "[]";
      asked = key;
      pending = lookup(query, searchSignal(context));
      return pending;
    },
  };
}
