import { z } from "zod";
import { instamartUrl, swiggySearch } from "@/lib/swiggy";
import type { EventData, PickData } from "@/lib/library";

// Model output is a search term, never a destination URL or a payment action.
export function destination({ kind, title, lookup, stops }: PickData) {
  if (kind === "plan" && stops && stops.length >= 2 && stops.length <= 5) {
    if (stops.some(stop => /[\p{Cc}\p{Bidi_Control}|]|:\/\//u.test(stop))) return;
    const route = new URL("https://www.google.com/maps/dir/");
    route.searchParams.set("api", "1");
    route.searchParams.set("origin", stops[0]);
    route.searchParams.set("destination", stops[stops.length - 1]);
    if (stops.length > 2) route.searchParams.set("waypoints", stops.slice(1, -1).join("|"));
    if (route.href.length <= 2048) return { label: "Route in Maps", url: route.href };
    return;
  }
  if (kind === "grocery") return { label: "Open Instamart", url: instamartUrl };
  if (kind === "food") {
    const url = swiggySearch(lookup ?? title);
    return url ? { label: "View on Swiggy", url } : undefined;
  }
  const term = lookup?.trim() || title.trim();
  if (!term || /[\p{Cc}\p{Bidi_Control}]|:\/\//u.test(term)) return;
  const query = encodeURIComponent(term.toWellFormed());
  switch (kind) {
    case "place": return { label: "Google Maps", url: "https://www.google.com/maps/search/?api=1&query=" + query };
    case "music": return { label: "Spotify", url: "https://open.spotify.com/search/" + query };
    case "video": return { label: "YouTube", url: "https://www.youtube.com/results?search_query=" + query };
    case "film": return { label: "IMDb", url: "https://www.imdb.com/find/?q=" + query };
    case "book": return { label: "Goodreads", url: "https://www.goodreads.com/search?q=" + query };
  }
}

const previewSchema = z.object({
  title: z.string(), start: z.iso.datetime(), end: z.iso.datetime(),
  timeZone: z.string(), location: z.string().optional(),
  account: z.string().min(1), proof: z.string().min(1), expiresAt: z.iso.datetime(),
});
const receiptSchema = z.object({
  saved: z.literal(true), eventId: z.string().min(1), url: z.string().optional(),
});

export type CalendarState =
  | { phase: "draft" | "checking" | "saving" | "checking-save" }
  | { phase: "review"; preview: z.infer<typeof previewSchema> }
  | { phase: "saved"; url?: string }
  | { phase: "unknown"; proof: string; message: string }
  | { phase: "expired" }
  | { phase: "error"; message: string; connect?: boolean };

type Step = { action: "preview"; event: EventData; timeZone: string }
  | { action: "confirm" | "status"; proof: string };

export async function calendarStep(owner: string, step: Step, send = fetch): Promise<CalendarState> {
  const payload = step.action === "preview"
    ? { ...step.event, timeZone: step.timeZone, action: "preview" }
    : { action: step.action, proof: step.proof };
  try {
    const response = await send("/api/connections/calendar", {
      method: "POST", cache: "no-store", redirect: "error", credentials: "same-origin",
      signal: AbortSignal.timeout(45000), body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json", "X-Screenless-Owner": owner },
    });
    const data = await response.json();
    if (!response.ok) {
      if (step.action === "status" && data?.code === "expired") return { phase: "expired" };
      if (typeof data?.error !== "string" || data.code === "uncertain" ||
          (step.action !== "preview" && (response.status >= 500 || step.action === "status"))) throw Error();
      return { phase: "error", message: data.error, connect: data.code === "connect" };
    }
    if (step.action === "preview") {
      const preview = previewSchema.parse(data);
      if (preview.title !== step.event.title || preview.location !== step.event.location ||
          preview.timeZone !== step.timeZone || Date.parse(preview.start) !== Date.parse(step.event.start) ||
          Date.parse(preview.end) !== Date.parse(step.event.end) || Date.parse(preview.expiresAt) <= Date.now()) throw Error();
      return { phase: "review", preview };
    }
    const receipt = receiptSchema.parse(data);
    const url = receipt.url && /^https:\/\/(calendar|www)\.google\.com\/calendar\//.test(receipt.url) ? receipt.url : undefined;
    return { phase: "saved", url };
  } catch {
    if (step.action === "preview") return { phase: "error", message: "Couldn’t verify this time. Please try again." };
    return { phase: "unknown", proof: step.proof, message: "Save unconfirmed. Check Calendar before making another plan." };
  }
}

const calendarPrefix = "screenless:calendar:v1:";
const recoverFor = 24 * 60 * 60 * 1000;
const stored = z.union([
  z.strictObject({ phase: z.literal("pending"), proof: z.string().min(1).max(7600), until: z.number().int() }),
  z.strictObject({ phase: z.enum(["saved", "expired"]) }),
]);

// Keep only unconfirmed writes and small receipts in this tab. Drafts and
// reviews always require a fresh availability check after a reload.
export async function calendarReview(owner: string, card: string, event: EventData, storage = sessionStorage, send = fetch) {
  const scope = JSON.stringify([owner, card, event.title, event.start, event.end, event.location]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(scope));
  const key = calendarPrefix + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  function read(name = key): CalendarState {
    const value = storage.getItem(name);
    if (value === null) return { phase: "draft" };
    let parsed;
    try { parsed = stored.parse(JSON.parse(value)); }
    catch { parsed = undefined; }
    if (parsed?.phase === "saved" || parsed?.phase === "expired") return parsed;
    if (parsed?.phase === "pending" && parsed.until > Date.now() && parsed.until <= Date.now() + recoverFor) {
      return { phase: "unknown", proof: parsed.proof, message: "Save unconfirmed. Check whether Calendar added this event." };
    }
    storage.setItem(name, JSON.stringify({ phase: "expired" }));
    return { phase: "expired" };
  }
  // Clean up stale proofs even for cards the person never opens again.
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (name?.startsWith(calendarPrefix)) read(name);
  }

  let reviewedProof: string | undefined;
  async function advance(state: CalendarState, timeZone: string): Promise<CalendarState> {
    const previous = read();
    if (state.phase === "expired" && previous.phase === "expired") {
      storage.removeItem(key);
      return { phase: "draft" };
    }
    if (state.phase === "unknown") {
      if (previous.phase !== "unknown" || previous.proof !== state.proof) return previous;
    } else if (previous.phase !== "draft") return previous;

    if (state.phase !== "review" && state.phase !== "unknown") {
      if (state.phase !== "draft" && state.phase !== "error") return state;
      const preview = await calendarStep(owner, { action: "preview", event, timeZone }, send);
      reviewedProof = preview.phase === "review" ? preview.preview.proof : undefined;
      return preview;
    }

    const step = state.phase === "review" ? { action: "confirm", proof: state.preview.proof } as const :
      { action: "status", proof: state.proof } as const;
    if (state.phase === "review") {
      const expiresAt = Date.parse(state.preview.expiresAt);
      if (reviewedProof !== step.proof || expiresAt <= Date.now()) {
        return { phase: "error", message: "Review the time again before adding it." };
      }
      reviewedProof = undefined;
      // Write first. If the tab closes mid-request we can only check status,
      // and a failed storage write must prevent the external action.
      const until = Math.min(Date.now(), expiresAt - 10 * 60 * 1000) + recoverFor;
      storage.setItem(key, JSON.stringify({ phase: "pending", proof: step.proof, until }));
    }
    const result = await calendarStep(owner, step, send);
    const current = read();
    if (current.phase !== "unknown" || current.proof !== step.proof) return current;
    if (result.phase === "saved" || result.phase === "expired") {
      storage.setItem(key, JSON.stringify({ phase: result.phase }));
    } else if (result.phase === "error" && step.action === "confirm") {
      storage.removeItem(key);
    }
    return result;
  }
  return { initial: read(), advance };
}
