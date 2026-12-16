// A spoken ordinal refers to what was visible when the user let go. Keep
// unsupported URLs in the count, so "second" can never open the third link.
const positions = ["first", "second", "third", "fourth", "fifth", "sixth"] as const;
export function previewCommand(text: string) {
  const command = text.toLowerCase().trim().replace(/[.!?,]+$/, "").replace(/^please,? /, "").replace(/\s+/g, " ");
  const match = /^(open|view|preview|read|explore|close|expand|enlarge) (?:(?:the|this|that) )?(?:(first|second|third|fourth|fifth|sixth|last|[1-6]) )?(link|source|article|map|page|preview|video|image|photo|picture)$/.exec(command);
  if (!match) return;
  const [, verb, position, kind] = match;
  const photo = ["image", "picture", "photo"].includes(kind);
  if ((verb === "expand" || verb === "enlarge") && !photo) return;
  if (verb === "read" && kind !== "article") return;
  if (verb === "explore" && kind !== "map") return;
  if (verb === "close" && kind !== "preview") return;
  const index = position === "last" ? -1 : !position ? undefined :
    /^\d$/.test(position) ? Number(position) - 1 : positions.findIndex(value => value === position);
  return { kind: photo ? "photo" : kind, index, close: verb === "close" };
}

export function captureLinks(stage: HTMLElement | null, cardId: string | undefined) {
  if (!stage || !cardId) return;
  const card = Array.from(stage.querySelectorAll<HTMLElement>("[data-card]:not([hidden])"))
    .find(node => node.dataset.card === cardId);
  if (!card) return;
  const anchors = Array.from(card.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(link =>
    link.offsetWidth && !link.closest("[inert], [hidden], [download], .sl-video-fallback") &&
    (!link.hasAttribute("data-web-external") || link.closest(".sl-web-bar")));
  if (!anchors.length) return;
  return anchors.map(link => ({
    link, href: link.href, cardId,
    toggle: link.closest(".sl-web-bar")?.querySelector<HTMLButtonElement>("[data-inline-preview]"),
    photo: link.closest(".sl-photograph")?.querySelector<HTMLButtonElement>(".sl-photo-open"),
  }));
}

export type CapturedLinks = ReturnType<typeof captureLinks>;
