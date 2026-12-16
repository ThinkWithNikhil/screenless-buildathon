import { library as base } from "@openuidev/intelligent-ui-library";
import { defineComponent, useIsStreaming, useStateField, type ComponentRenderProps } from "@openuidev/react-lang";
import {
  ArrowUpRight, Award, BedDouble, BookOpen, CalendarDays, Camera, ChevronDown, CircleDot,
  Clock3, Coffee, Film, Flag, Footprints, Landmark, Mail, MapPin, Maximize2, Music2, Plane, Route,
  Ruler, Store, Tag, Thermometer, Ticket, TrainFront, Trees, UserRound, UsersRound,
  Utensils, Weight,
} from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { z } from "zod";
import { destination } from "@/screen/plan";
import { HostContext, type PhotoPreview } from "@/screen/context";
import { publicLink, publicPhoto } from "./tools/visual-search";
import { photoVisibility, visualEvent } from "./visual-events";
import { photoChoice, photoField } from "./choice-state";

const line = (max: number) => z.string().trim().min(1).max(max);
// A closed vocabulary keeps glyphs consistent and never loads code or assets
// from a model-supplied name. Text remains the accessible source of meaning.
const symbols = {
  time: Clock3, date: CalendarDays, place: MapPin, start: CircleDot, finish: Flag,
  route: Route, walk: Footprints, train: TrainFront, flight: Plane, stay: BedDouble,
  shop: Store, food: Utensils, coffee: Coffee, park: Trees, landmark: Landmark,
  photo: Camera, person: UserRound, meeting: UsersRound, mail: Mail, music: Music2,
  book: BookOpen, film: Film, award: Award, price: Tag, ticket: Ticket,
  size: Ruler, weight: Weight, temperature: Thermometer,
};
type SymbolName = keyof typeof symbols;
const icon = z.enum(Object.keys(symbols) as SymbolName[]).optional();
// Existing answers may predate the icon field. Only translate an exact
// label, never infer an event from an arbitrary title or the user's data.
const labels = new Map<string, SymbolName>([
  ["start", "start"], ["finish", "finish"], ["duration", "time"], ["time", "time"],
  ["allow", "time"], ["runtime", "time"], ["date", "date"], ["year", "date"],
  ["location", "place"], ["address", "place"], ["distance", "route"], ["route", "route"],
  ["cost", "price"], ["price", "price"], ["author", "person"], ["director", "person"],
  ["weight", "weight"], ["height", "size"], ["temperature", "temperature"],
]);
function symbol(name: unknown, label?: string) {
  const key = typeof name === "string" && Object.hasOwn(symbols, name) ? name as SymbolName :
    label && labels.get(label.toLowerCase());
  return key ? symbols[key] : undefined;
}
// Parse the required text separately. A partly streamed optional icon must
// never make a complete fact or event blink out of existence.
const fact = z.object({ label: line(40), value: line(110) });
const step = z.object({ label: line(40), title: line(120), detail: line(300).optional() });

// Preserve the library's own aspect ratios, loading treatment and support
// for inline artwork. Wait for the next argument before using a URL, so
// a slow stream doesn't send a request for every fragment of the address.
const Photo = base.components.Image.component;
export const galleryImage = {
  ...base.components.Image,
  component: function GalleryImage(input: ComponentRenderProps) {
    const { src, alt } = input.props;
    const inline = typeof src === "string" && /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)[;,]/i.test(src);
    if (typeof alt !== "string" || !alt.trim() || (!inline && !publicPhoto(src))) return null;
    return <Photo {...input}/>;
  },
};

function Photograph({ image, source, alt, thumbnail }: PhotoPreview & { thumbnail?: URL }) {
  const host = useContext(HostContext);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const original = useRef<HTMLImageElement>(null);
  const [retry, setRetry] = useState(false);
  const shown = retry && thumbnail ? thumbnail : image;
  function unavailable() {
    if (!retry && thumbnail && thumbnail.href !== image.href) {
      visualEvent("thumbnail");
      setRetry(true);
    } else {
      visualEvent("unavailable");
      setState("failed");
    }
  }
  const name = source.hostname.replace(/^www\./, "");
  return <figure className="sl-photograph" data-state={state}>
    {state !== "failed" && <>
      {/* The source can be any public host. Never send the workspace URL to it. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={original} src={shown.href} alt={alt} loading="lazy" referrerPolicy="no-referrer" decoding="async"
        onLoad={({ currentTarget }) => {
          if (Math.min(currentTarget.naturalWidth, currentTarget.naturalHeight) < 32) return unavailable();
          setState("ready");
          photoVisibility(currentTarget);
        }} onError={unavailable}/>
      <button className="sl-photo-open" type="button" aria-label={"Expand photo · " + alt}
        aria-haspopup="dialog" disabled={state !== "ready" || !host}
        onClick={() => {
          visualEvent("expanded");
          host?.openPhoto({ image: shown, source, alt, origin: original.current ?? undefined });
        }}>
        <Maximize2 size={15} aria-hidden/>
      </button>
    </>}
    <figcaption>
      <a href={source.href} target="_blank" rel="noopener noreferrer"
        aria-label={"Photo source · " + name} title={name}>
        <span>{state === "failed" ? "View image at " + name : name}</span>
        <ArrowUpRight aria-hidden size={13}/>
      </a>
    </figcaption>
  </figure>;
}

export const photoFields = {
  imageUrl: line(4096).optional(),
  pageUrl: line(4096).optional(),
  alt: line(180).optional(),
  thumbnailUrl: line(4096).optional(),
};

// Text and actions survive a missing or unsafe optional photograph.
export function sourcedPhoto(data: { imageUrl?: unknown; pageUrl?: unknown; alt?: unknown; thumbnailUrl?: unknown }) {
  const image = publicPhoto(data.imageUrl);
  const source = publicLink(data.pageUrl);
  const alt = typeof data.alt === "string" && data.alt.trim();
  return image && source && alt && alt.length <= 180
    ? <Photograph key={image.href} image={image} source={source} alt={alt} thumbnail={publicPhoto(data.thumbnailUrl)}/> : null;
}

// One image occupies the stage. Thumbnails are a direct, local choice,
// never a reason to ask the model for a fresh card or a new URL.
const frameSchema = z.object({
  ...photoFields, imageUrl: line(4096), alt: line(180), caption: line(180).optional(),
});
export const PhotoStory = defineComponent({
  name: "PhotoStory",
  description: "A single public image or up to five selectable photographs. Supply each imageUrl reference and descriptive alt from search. Optional caption explains a detail. Screenless restores the source page and thumbnail.",
  props: z.object({ images: z.array(frameSchema).min(1).max(5) }),
  component: function Gallery({ props }) {
    const streaming = useIsStreaming();
    const seen = new Set<string>();
    const frames = Array.isArray(props.images) ? props.images.slice(0, 5).flatMap(value => {
      const data = frameSchema.safeParse(value).data;
      if (!data || seen.has(data.imageUrl)) return [];
      const photo = sourcedPhoto(data);
      if (!photo) return [];
      seen.add(data.imageUrl);
      return [{ ...data, photo, preview: publicPhoto(data.thumbnailUrl) }];
    }) : [];
    // Persist a short semantic choice for follow-ups, never a signed URL.
    const field = frames.length > 1 ? photoField(frames[0].alt) : "";
    const { value, setValue } = useStateField(field, "");
    if (streaming) return null;
    if (!frames.length) return <p role="status" data-photo-rejected="">No verified photo was available.</p>;
    const selected = frames.findIndex((frame, i) => photoChoice(i, frame.alt) === value);
    const current = Math.max(0, selected);
    const active = frames[current];
    return <div className="sl-story">
      {active.photo}
      {active.caption && <p dir="auto" aria-live="polite">{active.caption}</p>}
      {frames.length > 1 && <div className="sl-filmstrip" role="group" aria-label="Choose a photo"
        onKeyDown={event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const offset = event.key === "ArrowRight" ? 1 : -1;
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          if (index < 0) return;
          event.stopPropagation();
          event.preventDefault();
          const button = buttons[(index + offset + frames.length) % frames.length];
          button.focus({ preventScroll: true });
          button.click();
        }}>
        {frames.map(({ preview, alt, imageUrl }, i) =>
          <button type="button" aria-pressed={i === current} key={imageUrl} aria-label={photoChoice(i, alt)}
            onClick={() => {
              visualEvent("selected");
              setValue(photoChoice(i, alt));
            }}>
            <span aria-hidden>{i+1}</span>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {preview && <img src={preview.href} loading="lazy" decoding="async" alt="" referrerPolicy="no-referrer"
              onError={event => { event.currentTarget.hidden = true; }}/>}
          </button>)}
      </div>}
    </div>;
  },
});

const resultValue = z.union([line(120), z.number().finite()]);
const caption = line(180);
export const Readout = defineComponent({
  name: "Readout",
  description: "One fact below Title. Use a number or short formatted value with units. Caption adds context or a calculation, never a restatement.",
  props: z.object({ value: resultValue, caption: caption.nullish(), icon }),
  component: function SingleFact({ props }) {
    const result = resultValue.safeParse(props.value);
    const note = caption.safeParse(props.caption).data;
    const Glyph = symbol(props.icon);
    if (!result.success) return null;
    const text = String(result.data);
    const size = text.length <= 10 ? "large" : text.length <= 24 ? "medium" : "small";
    return <figure className="sl-value" data-size={size}>
      <strong><bdi>{text}</bdi>{!note && Glyph && <Glyph size={20} aria-hidden/>}</strong>
      {note && <figcaption>{Glyph && <Glyph size={16} aria-hidden/>}<bdi>{note}</bdi></figcaption>}
    </figure>;
  },
});

export const Spotlight = defineComponent({
  name: "Spotlight",
  description: "One-sentence answer with up to four short label/value facts. Use below Title. For a public visual subject pair imageUrl and pageUrl from the same web_search or image_search result and include alt.",
  props: z.object({
    summary: line(360),
    facts: z.array(fact.extend({ icon })).max(4),
    ...photoFields,
  }),
  component: function Profile({ props }) {
    const streaming = useIsStreaming();
    const summary = typeof props.summary === "string" && props.summary.trim();
    const facts = Array.isArray(props.facts) ? props.facts.slice(0, 4).flatMap(row => {
      const parsed = fact.safeParse(row);
      return parsed.success ? [{ ...parsed.data, Glyph: symbol(row.icon, parsed.data.label) }] : [];
    }) : [];
    const compact = facts.length > 1 && facts.every(({ label, value }) => label.length <= 14 && value.length <= 18);
    return <div className="sl-spotlight">
      <div className="sl-profile">
        {!streaming && sourcedPhoto(props)}
        <div className="sl-profile-copy">
          {summary && <p>{summary}</p>}
          {!!facts.length && <dl data-compact={compact ? facts.length : undefined}>
            {facts.map(({ label, value, Glyph }, i) => <div key={i}>
              <dt>{Glyph && <Glyph aria-hidden size={15} strokeWidth={1.7}/>}{label}</dt>
              <dd>{value}</dd>
            </div>)}
          </dl>}
        </div>
      </div>
    </div>;
  },
});

// Let the app construct a Maps search from a public place and its locality.
// Neither a model-generated URL nor a contact or a coordinate is a stop name.
function publicPlace(value: unknown) {
  if (typeof value !== "string" || value.length > 100 ||
      /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}|:@/\\]|\bwww\.|\w\.\p{L}{2,}\b|(?:\d[\s()-]*){10}/iu.test(value)) return;
  const parts = value.split(/[,，]/);
  if (parts.length < 2 || !parts.every(part => /\p{L}/u.test(part))) return;
  return value.trim();
}

export const Sequence = defineComponent({
  name: "Sequence",
  description: "Two to six ordered events. Use a short time, date or stage as label. Title must stand alone. Detail opens on tap. For a public route give 2 to 5 steps, each with place set to the verified venue name and city, separated by a comma.",
  props: z.object({ steps: z.array(step.extend({ icon, place: line(100).optional(), ...photoFields })).min(2).max(6) }),
  component: function Timeline({ props }) {
    const streaming = useIsStreaming();
    const group = useId();
    if (!Array.isArray(props.steps)) return null;
    const events = props.steps.slice(0, 6).flatMap((value, index) => {
      const row = step.safeParse(value);
      if (!row.success) return [];
      const place = !streaming && publicPlace(value.place);
      const photo = streaming ? null : sourcedPhoto(value);
      const map = place && destination({ kind: "place", title: place, detail: row.data.title });
      return [{ ...row.data, index, place, photo, map, Glyph: symbol(value.icon) ?? (map ? MapPin : undefined) }];
    });
    const stops = events.flatMap(event => event.place ? [event.place] : []);
    // Reveal the first real image immediately. Opening a different stop
    // moves the preview without stacking multiple tall images in one card.
    const preview = events.find(event => event.photo);
    // Never silently omit a malformed or not-yet-streamed stop from directions.
    const route = stops.length === props.steps.length && stops.length >= 2 && stops.length <= 5 &&
      destination({ kind: "plan", title: "Route", detail: "", stops });
    return <>
      <ol className="sl-sequence">{events.map(({ label, title, detail, index, map, photo, Glyph }) => {
        const heading = <><span>{label}</span><strong>{title}</strong></>;
        return <li key={index}>
          {Glyph && <Glyph className="sl-step-symbol" aria-hidden size={17} strokeWidth={1.7}/>}
          {detail || photo || map ? <details name={preview ? group : undefined} open={preview?.index === index}>
            <summary>{heading}<ChevronDown aria-hidden size={16}/></summary>
            {detail && <p>{detail}</p>}
            {photo}
            {map && <a className="sl-map-stop" href={map.url} target="_blank" rel="noopener noreferrer"
              aria-label={"Find " + title + " on Google Maps"}>Google Maps<ArrowUpRight size={14} aria-hidden/></a>}
          </details> : <div>{heading}</div>}
        </li>;
      })}</ol>
      {route && <a className="sl-map-route" href={route.url} target="_blank" rel="noopener noreferrer">
        <Route size={17} aria-hidden/>{route.label}<ArrowUpRight size={14} aria-hidden/>
      </a>}
    </>;
  },
});

const observation = z.object({ label: line(32), value: z.number().finite() });
const series = z.array(observation).min(3).max(24);
const numberFormat = new Intl.NumberFormat("en", { maximumSignificantDigits: 12 });

export const Trend = defineComponent({
  name: "Trend",
  description: "Scrubbable readout for one measured series. Use equally spaced observations in chronological order. Unit follows the value.",
  props: z.object({ unit: line(20), points: series }),
  component: function TrendReadout({ props }) {
    const parsed = series.safeParse(props.points);
    if (!parsed.success || typeof props.unit !== "string") return null;
    return <Plot key={JSON.stringify(parsed.data)} points={parsed.data} unit={props.unit}/>;
  },
});

function Plot({ points, unit }: { points: z.infer<typeof series>; unit: string }) {
  const last = points.length - 1;
  const [selected, select] = useState(last);
  const gradient = useId();
  const current = points[selected];
  const values = points.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  const span = high - low;
  if (!Number.isFinite(span)) return null;
  const coords = values.map((v, i) => ({
    x: 100 * i / last, y: span ? 88 - 76 * ((v - low) / span) : 50,
  }));
  const path = coords.map(({ x, y }, i) => (i ? "L" : "M") + x + " " + y).join(" ");
  const { x, y } = coords[selected];
  const readout = numberFormat.format(current.value);
  return <figure className="sl-trend">
    <figcaption><strong>{readout} <small>{unit}</small></strong><span>{current.label}</span></figcaption>
    <div className="sl-trace">
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><linearGradient id={gradient} x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".21"/>
          <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
        </linearGradient></defs>
        {[12,50,88].map(pos => <path key={pos} d={"M0 " + pos + "h100"} stroke="currentColor"
          opacity=".18" strokeDasharray="2 4" vectorEffect="non-scaling-stroke"/>)}
        <path d={path + " V100 H0 Z"} fill={"url(#" + gradient + ")"}/>
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        <path d={"M" + x + " 0v100"} stroke="currentColor" opacity=".45" vectorEffect="non-scaling-stroke"/>
      </svg>
      <i aria-hidden style={{ left: x + "%", top: y + "%" }}/>
      <input type="range" min={0} max={last} value={selected} aria-label={"Explore trend in " + unit}
        aria-valuetext={current.label + ", " + readout + " " + unit}
        onChange={event => select(event.currentTarget.valueAsNumber)}/>
    </div>
    <div className="sl-period"><span>{points[0].label}</span><span>{points[last].label}</span></div>
  </figure>;
}
