import { ArrowUpRight } from "lucide-react";
import { clockLabel, type Attention } from "./attention";
import { useHost } from "./context";

const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" });
const month = new Intl.DateTimeFormat("en-US", { month: "short" });
const dayLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full" });

export function WeekStrip({ now }: { now: number }) {
  const { openCalendar } = useHost();
  const today = new Date(now);
  return <div className="sl-weekstrip" role="group" aria-label="Open day">
    {Array.from({ length: 7 }, (_, index) => {
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + index - ((today.getDay() + 6) % 7), 12);
      return <button key={index} type="button" onClick={() => openCalendar(day)}
        aria-current={day.toDateString() === today.toDateString() ? "date" : undefined}
        aria-label={dayLabel.format(day)}><span>{weekday.format(day)}</span>{day.getDate()}</button>;
    })}
  </div>;
}

export function DatePrint({ day }: { day: string }) {
  const { openCalendar } = useHost();
  const date = new Date(day + "T12:00:00");
  return <button className="sl-date-print" type="button" onClick={() => openCalendar(date)}
    aria-label={"Open " + dayLabel.format(date)}>
    <span>{weekday.format(date)} · {month.format(date)}</span>{date.getDate()}
  </button>;
}

function localDay(ms: number) {
  const day = new Date(ms);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

// Show observed intervals on a common scale. Only mark a shared interval
// when both end times are known. Never imply an open slot between events.
type Spans = NonNullable<Attention["spans"]>;
export function Schedule({ spans, now, then }: { spans: Spans; now: number; then?: Spans[number] }) {
  const { openCalendar, settings: { prefs } } = useHost();
  const first = Math.min(...spans.map(row => row.start));
  const last = Math.max(...spans.map(row => row.end));
  const joint = then && then.end - first < 24 * 3600000 ? then : undefined;
  const until = joint?.end ?? last;
  const mins = Math.round((Math.min(...spans.map(row => row.end)) - Math.max(...spans.map(row => row.start))) / 60000);
  const pct = (n: number) => 100 * n / (until - first) + "%";
  const time = (ms: number) => clockLabel(ms, prefs.hour24);
  if (last <= first || last - first >= 24 * 3600000) return <DatePrint day={localDay(first)}/>;
  const all = joint ? [...spans, joint] : spans;
  const range = (point: number) => <time dateTime={new Date(point).toISOString()}>{time(point)}</time>;
  const bar = (row: Spans[number]) => <span style={{ left: pct(row.start - first), width: pct(row.end - row.start) }}/>;
  return <button type="button" className="sl-period" onClick={() => openCalendar(new Date(first))}
    aria-label={"Open calendar for " + all.map(row => row.title + " from " + time(row.start) + " to " + time(row.end)).join(" and ")}>
    <span className="sl-period-times">
      <span>{range(first)} – {range(last)}</span>
      <span>{mins < 1 ? "<1 min" : mins % 60 || mins < 60 ? mins + " min" : mins / 60 + " hr"}{spans.length > 1 ? " overlap" : ""}</span>
    </span>
    <span className="sl-period-tracks">
      {spans.map((row, i) => <span key={i}>{bar(row)}{joint && bar(joint)}</span>)}
      {now > first && now < last && <i style={{ left: pct(now - first) }}/>}
    </span>
    {joint && <span className="sl-period-next">
      <span dir="auto">Then · {joint.title}</span>{range(joint.start)}
    </span>}
  </button>;
}

type Photo = NonNullable<Attention["photo"]>;
export function Cover({ title, photo, failed }: { title: string; photo: Photo; failed(): void }) {
  const { openPhoto } = useHost();
  // Original provider cache headers apply. Reuse the same URL in the
  // preview. A failed load collapses this column with no broken thumbnail.
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img src={photo.src} alt={title} decoding="async" width="320" height="320"
    referrerPolicy="no-referrer" onError={failed}/>;
  return photo.album ?
    <a className="sl-home-album" href={photo.source} target="_blank" data-web-external=""
      rel="noopener noreferrer" aria-label={"Listen to " + title + " on Spotify"}>{image}</a> :
    <figure className="sl-home-photo">
      <button type="button" aria-label={"Open photo of " + title}
        onClick={event => openPhoto({ image: new URL(photo.src), source: new URL(photo.source), alt: title,
          origin: event.currentTarget.querySelector("img") ?? undefined })}>{image}</button>
      <a href={photo.source} target="_blank" data-web-external="" rel="noopener noreferrer"
        aria-label="Photo credits and license">Photo credits<ArrowUpRight size={12}/></a>
    </figure>;
}
