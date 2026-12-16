// The browser emits only closed outcome codes. Keep the page, prompt, URL,
// tool arguments, rendered text and even the host name out of diagnostics.
type Outcome = "visible" | "hidden" | "offscreen" | "obscured" | "thumbnail" | "unavailable" |
  "expanded" | "selected" | "rejected" | "schema-error" | "render-error";
export function visualEvent(outcome: Outcome) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  window.dispatchEvent(new CustomEvent("screenless:visual", { detail: outcome }));
  if (process.env.NODE_ENV === "development") console.debug("[visual]", outcome);
}

// Check the committed frame, since the ready class removes a loading style.
// A folded or offscreen image is a layout observation, not a broken download.
export function photoVisibility(image: HTMLImageElement) {
  requestAnimationFrame(() => {
    if (!image.isConnected) return;
    const box = image.getBoundingClientRect();
    if (!box.width || !box.height || image.closest("[hidden],details:not([open])")) return visualEvent("hidden");
    const frame = image.closest(".sl-output")?.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    if (frame && (x < frame.left || x >= frame.right || y < frame.top || y >= frame.bottom))
      return visualEvent("offscreen");
    const top = document.elementFromPoint(x, y);
    visualEvent(!top ? "offscreen" : top.closest(".sl-photograph") === image.closest(".sl-photograph")
      ? "visible" : "obscured");
  });
}
