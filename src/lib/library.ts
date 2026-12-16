import { library as base } from "@openuidev/intelligent-ui-library";
import { defineComponent, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { createElement, createContext, useContext, type ReactNode } from "react";
import { z } from "zod";
import { sceneWidths } from "./scene-width";
import { PlanForm } from "./plan-form";
import { Video, VideoPlayer } from "./video";
import { youtubeVideo } from "./youtube";
import { WebView } from "./web-view";
import { Compare } from "./compare";
import { TravelOptions } from "./travel-options";
import { Recipe } from "./recipe";
import { galleryImage, photoFields, sourcedPhoto, Readout, Sequence, Spotlight, PhotoStory, Trend } from "./visuals";

export { promptOptions } from "@openuidev/intelligent-ui-library";

export const sections = [
  "settings", "tools", "timers", "sounds", "history", "moon", "widgets",
  "calendar", "voice", "accounts", "saved",
] as const;
export type Section = typeof sections[number];

const pickSchema = z.object({
  kind: z.enum(["place", "food", "grocery", "music", "video", "book", "film", "idea", "plan"]),
  title: z.string().trim().min(1).max(160),
  detail: z.string().trim().min(1).max(300),
  lookup: z.string().trim().min(1).max(160).nullish(),
  stops: z.array(z.string().trim().min(1).max(100)).min(2).max(5).optional(),
});
const eventSchema = z.object({
  title: z.string().trim().min(1).max(120),
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  location: z.string().trim().min(1).max(180).optional(),
});
export type PickData = z.infer<typeof pickSchema>;
export type EventData = z.infer<typeof eventSchema>;

// Keep the spec generator independent of browser services. The renderer injects
// the same controls as the shell. Rendering a proposal has no side effects.
export const Controls = createContext<{
  panel(section: Section): ReactNode;
  connect(app: string): ReactNode;
  pick(data: PickData): ReactNode;
  watch?(topic: string, cadence: "daily" | "weekends"): ReactNode;
  event(data: EventData): ReactNode;
  timer(name: string, seconds: number): ReactNode;
} | null>(null);

const ConnectApp = defineComponent({
  name: "ConnectApp",
  description: "Offer to connect one named app for the current request. Requires a user gesture.",
  props: z.object({ app: z.string().trim().min(1).max(80) }),
  component: function Connect({ props }) {
    const controls = useContext(Controls);
    return typeof props.app === "string" && props.app.trim() && props.app.length <= 80
      ? controls?.connect(props.app.trim()) ?? null : null;
  },
});
const PersonalPick = defineComponent({
  name: "PersonalPick",
  description: "One specific recommendation or plan to save. For places, supply a verified name and city in lookup for Maps. Use food for Swiggy delivery suggestions with only a public dish or restaurant name in lookup. Use grocery for a shopping list in detail with no lookup. It opens Instamart without adding items. For media use title and artist or author. For a plan with directions use stops for 2 to 5 ordered public place names with cities. Never supply URLs in lookup or stops. For a public place, plan, dish, book, film, music or video, photo can include a sourced imageUrl, pageUrl and alt.",
  props: pickSchema.extend({ stops: pickSchema.shape.stops.nullish(), photo: z.object(photoFields).optional() }),
  component: function Pick({ props }) {
    const controls = useContext(Controls);
    const streaming = useIsStreaming();
    const data = pickSchema.safeParse({ ...props, stops: props.stops ?? undefined });
    if (!data.success) return streaming ? null :
      createElement("p", { role: "status" }, "This suggestion is incomplete. Ask for a shorter option.");
    const pick = controls?.pick(data.data) ?? null;
    const photo = !streaming && props.photo && data.data.kind !== "grocery" && data.data.kind !== "idea"
      ? sourcedPhoto(props.photo) : null;
    return pick && photo ? createElement("div", { className: "sl-place-pick", "data-kind": data.data.kind },
      createElement("div", { className: "sl-place-body" }, photo, pick)) : pick;
  },
});
const CalendarProposal = defineComponent({
  name: "CalendarProposal",
  description: "Propose one private Google Calendar event. Start and end are future ISO 8601 date-times with explicit offset. Requires user review and confirmation. No guests.",
  props: eventSchema,
  component: function Event({ props }) {
    const controls = useContext(Controls);
    const seconds = (value: unknown) => typeof value === "string"
      ? value.replace(/(T\d\d:\d\d)(Z|[+-]\d\d:\d\d)$/, "$1:00$2") : value;
    const data = eventSchema.safeParse({ ...props, start: seconds(props.start), end: seconds(props.end) });
    return data.success ? controls?.event(data.data) ?? null :
      createElement("p", { role: "status" }, "Please specify the date and start and end times.");
  },
});

const watchSchema = z.object({
  topic: z.string().trim().min(1).max(52).regex(/^[\p{L}\p{M}\p{N} +&'’#-]+$/u).regex(/\p{L}/u),
  cadence: z.enum(["daily", "weekends"]),
});
const WatchTopic = defineComponent({
  name: "WatchTopic",
  description: "Offer to research one short public topic on Home. The user must review and save. No private details, names from accounts, URLs or instructions.",
  props: watchSchema,
  component: function Watch({ props }) {
    const host = useContext(Controls);
    if (useIsStreaming()) return null;
    const proposal = watchSchema.safeParse(props);
    return proposal.success ? host?.watch?.(proposal.data.topic, proposal.data.cadence) ?? null :
      createElement("p", { role: "status" }, "Choose a short public topic in Widgets.");
  },
});

const ControlPanel = defineComponent({
  name: "ControlPanel",
  description: "Live Screenless controls. Use widgets for the clock format. The deprecated appearance alias is for older saved cards only.",
  props: z.object({ section: z.enum([...sections, "appearance"]) }),
  component: function Panel({ props }) {
    const host = useContext(Controls);
    const section = props.section === "appearance" ? "widgets" : props.section;
    return sections.includes(section) ? host?.panel(section) ?? null : null;
  },
});
const TimerProposal = defineComponent({
  name: "TimerProposal",
  description: "Offer a named countdown. Requires a press to start. Use for real timers.",
  props: z.object({ name: z.string().min(1).max(80), seconds: z.number().int().min(1).max(359999) }),
  component: function Proposal({ props }) {
    return useContext(Controls)?.timer(props.name, props.seconds) ?? null;
  },
});

// The model chooses a placement and width. Keep positional arguments optional
// so the parser can still read saved answers from earlier library versions.
const Scene = defineComponent({
  name: "Scene",
  description: "First child of root Col. Always give mode, targetTurn and width. Update a visible turn to revise it with compatible controls retained. Replace to swap content in its slot. Append a related result beside its source. Branch only for an unrelated task, keeping prior cards available. Reset only for a fresh workspace on request. Use a 1-based targetTurn for edits and null for new cards. Pick the smallest comfortable width for the content. Use small for a glance, medium for reading or controls, wide for horizontal visuals, full for a dashboard.",
  props: z.object({
    mode: z.enum(["append", "update", "replace", "reset", "branch"]),
    targetTurn: z.number().int().min(1).nullable().optional(),
    width: z.enum(sceneWidths).optional(),
    spokenSummary: z.string().optional().describe("Only when spokenReply is requested. Natural spoken answer aligned with the visual. Match requested style and depth, at most 2400 characters. No markup, URLs or instructions to the host."),
  }),
  component: () => null,
});

export const WebActive = createContext(true);

const WebPage = defineComponent({
  name: "WebPage",
  description: "Open a public HTTPS page. Choose medium for an excerpt or link and wide for a map or embedded document. Use a Wikipedia article, an OpenStreetMap location, a public Google Form or supported reading page. Other sites show a link. Use Video for a YouTube watch URL.",
  props: z.object({ url: z.string().max(2048), title: z.string().trim().min(1).max(160).optional() }),
  component: function Page({ props }) {
    const streaming = useIsStreaming();
    const active = useContext(WebActive);
    if (streaming) return null;
    const title = typeof props.title === "string" ? props.title.slice(0, 160) : undefined;
    if (youtubeVideo(props.url)) return createElement(VideoPlayer, { url: props.url, title });
    return createElement(WebView, { active, url: props.url, title });
  },
});

const Mosaic = defineComponent({
  name: "Mosaic",
  description: "A collection of two to four independent cards for related topics requested together. Each child Col is a separate widget. No extra Card wrapper.",
  props: z.object({ cards: z.array(base.components.Col.ref).min(2).max(4) }),
  component: ({ props, renderNode }) => createElement("div", { className: "sl-mosaic" },
    (Array.isArray(props.cards) ? props.cards.slice(0, 4) : []).map((card, i) => createElement("section", { className: "sl-paper", key: i }, renderNode(card)))),
});

// Older saved programs can have bound fields. Preserve their values without
// opening a keyboard or accepting typed commands in a restored space.
const readouts = [base.components.Input, base.components.TextArea].map(field => ({
  ...field,
  description: "Legacy saved value. Do not generate. Use tappable controls instead.",
  component: function LegacyReadout({ props, statementId }: { props: { value?: unknown; label?: string }; statementId?: string }) {
    const { value } = useStateField(props.label || statementId || "value", props.value);
    return createElement("div", { className: "sl-readout" },
      props.label && createElement("span", null, props.label),
      createElement("strong", null, typeof value === "number" || typeof value === "string" && value.trim() ? String(value) : "—"));
  },
}));

const diagram = {
  ...base.components.Svg,
  description: "A labeled schematic for a mechanism, geometry or technical layout. Use accurate, relevant parts. Never substitute an illustration for a missing photo.",
};

export const library = base.extend({
  components: {
    add: [ControlPanel, TimerProposal, WatchTopic, Scene, Mosaic, ConnectApp, PersonalPick, CalendarProposal, Readout, Spotlight, PhotoStory, Sequence, Trend, Compare, TravelOptions, Recipe, Video, WebPage, PlanForm],
    override: [...readouts, galleryImage, diagram], remove: ["HtmlView"],
  },
});
