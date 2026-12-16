import { useContext, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Bookmark, BookOpen, CalendarPlus, Check, Clapperboard, Lightbulb, MapPin, Music2, Play, Plug, ShoppingBasket, Utensils } from "lucide-react";
import type { EventData, PickData } from "@/lib/library";
import { instamartUrl, swiggySearch, swiggyService } from "@/lib/swiggy";
import { AppMark } from "@/connections/app-mark";
import { itemKey } from "@/saved/data";
import { AnswerContext, useHost } from "./context";
import { calendarReview, destination, type CalendarState } from "./plan";
import css from "./personal.module.css";

const icons = { food: Utensils, grocery: ShoppingBasket, music: Music2, place: MapPin, film: Clapperboard, video: Play, book: BookOpen, idea: Lightbulb, plan: CalendarPlus };

export function Pick(data: PickData) {
  const { saved, open } = useHost();
  const [failed, setFailed] = useState(false);
  const Icon = icons[data.kind];
  const link = destination(data);
  const food = data.kind === "food";
  const shopping = food || data.kind === "grocery";
  const item = { title: data.title, detail: data.detail, kind: data.kind,
    ...(link && link.url.length <= 500 && { url: link.url }) };
  const key = itemKey(item);
  const kept = saved.items.some(entry => itemKey(entry) === key);
  return <section className={css.pick}>
    <Icon aria-hidden size={19}/>
    <div>
      <strong>{data.title}</strong>
      <p>{data.detail}</p>
      {food && !link && <small role="status">Use a dish or restaurant name to search Swiggy.</small>}
      {food && link && data.lookup && data.lookup !== data.title &&
        <small className={css.term}>Search for “<bdi>{data.lookup}</bdi>”</small>}
      <div className={css.actions}>
        {link && <a className={shopping ? css.delivery : undefined} href={link.url} target="_blank" rel="noopener noreferrer">
          {shopping && <AppMark toolkit="swiggy" size={20}/>}{link.label}<ArrowUpRight size={14} aria-hidden/>
        </a>}
        <button type="button" onClick={() => kept ? open("saved") : setFailed(!saved.save(item))}>
          {kept ? <Check size={15}/> : <Bookmark size={15}/>}{kept ? "Saved" : "Save"}
        </button>
      </div>
      {failed && !kept && <small role="alert">{saved.error || "Couldn’t save this item."}</small>}
    </div>
  </section>;
}

const normalized = (value: string) => value.toLowerCase().replace(/[ _-]/g, "");

export function AppRequest({ app, retry = true }: { app: string; retry?: boolean }) {
  const { open, openAccounts, connections, workspace, send, integrations } = useHost();
  const source = useContext(AnswerContext);
  const service = swiggyService(app);
  if (service) return <a className="sl-action" href={service === "food" ? swiggySearch() : instamartUrl}
    target="_blank" rel="noopener noreferrer">
    <AppMark toolkit="swiggy" size={21}/>{service === "food" ? "Search Swiggy" : "Open Instamart"}<ArrowUpRight size={14} aria-hidden/>
  </a>;
  const match = connections.accounts.find(a => [a.name, a.toolkit].some(value => normalized(value) === normalized(app)));
  if (!integrations) return <p className="sl-note">Connected apps are unavailable on this server.</p>;
  if (!connections.enabled) return <button className="sl-action" onClick={() => open("tools")}>Enable connected apps</button>;
  if (match?.toolkit === "spotify") return <button className="sl-action" onClick={() => openAccounts("Spotify")}>
    <Music2 size={16}/>Open Spotify in App gallery
  </button>;
  if (match?.connected && match.accountCount === 1 && retry && source) {
    return <button className="sl-action" disabled={workspace.busy} onClick={() => send(source.question, source)}>
      <Check size={16}/>Continue with {match.name}
    </button>;
  }
  if (match?.signInUnavailable) return <p className="sl-note">{match.name} sign-in is unavailable here.</p>;
  return <button className="sl-action" onClick={() => openAccounts(app)}>
    <Plug size={16}/>{match?.connected ? "Manage" : "Connect"} {match?.name ?? app}
  </button>;
}

export function EventProposal(event: EventData) {
  const { connections, workspace, owner } = useHost();
  const source = useContext(AnswerContext);
  const linked = connections.accounts.find(a => a.toolkit === "googlecalendar");
  if (!connections.enabled || !linked?.connected || linked.accountCount !== 1) {
    return <AppRequest app="Google Calendar" retry={false}/>;
  }
  return <Review key={JSON.stringify([owner, source?.id, event])} event={event} card={source?.id}
    disabled={!source || workspace.busy || workspace.loading}/>;
}

function Review({ event, card, disabled }: { event: EventData; card?: string; disabled: boolean }) {
  const { owner, connections, settings: { prefs } } = useHost();
  const [state, update] = useState<CalendarState>({ phase: "draft" });
  const [review, setReview] = useState<Awaited<ReturnType<typeof calendarReview>>>();
  const { title, start, end, location } = event;
  useEffect(() => {
    if (!card) return;
    let active = true;
    calendarReview(owner, card, { title, start, end, location }).then(record => {
      if (!active) return;
      setReview(record);
      update(record.initial);
    }).catch(() => {
      if (active) update({ phase: "error", message: "Allow tab storage to safely recover calendar saves." });
    });
    return () => { active = false; };
  }, [owner, card, title, start, end, location]);
  const inFlight = useRef(false);
  const timeZone = state.phase === "review" ? state.preview.timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const from = new Date(event.start), to = new Date(event.end);
  if (!Number.isFinite(from.getTime()) || !(to > from)) return <p role="alert">Choose a valid time range.</p>;
  const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone,
    timeStyle: from.getSeconds() || to.getSeconds() ? "medium" : "short", hourCycle: prefs.hour24 ? "h23" : "h12" });
  async function run() {
    if (disabled || !review || inFlight.current || state.phase === "saved") return;
    inFlight.current = true;
    update({ phase: state.phase === "review" ? "saving" : state.phase === "unknown" ? "checking-save" : "checking" });
    try {
      const result = await review.advance(state, timeZone);
      update(result);
      if (result.phase === "saved") void connections.refresh();
    } catch {
      update({ phase: "error", message: "Couldn’t access this tab’s save status. Check Google Calendar before retrying." });
    } finally { inFlight.current = false; }
  }
  const busy = state.phase === "checking" || state.phase === "saving" || state.phase === "checking-save";
  return <section className={css.event} aria-label="Calendar plan">
    <strong>{event.title}</strong>
    <time dateTime={from.toISOString()}>{when.formatRange(from, to)} · {timeZone}</time>
    {event.location && <p>{event.location}</p>}
    {state.phase === "review" && <small>Private event · {state.preview.account} · No guests</small>}
    {state.phase === "expired" && <small role="alert">Save status expired. Check Google Calendar before starting again.</small>}
    {(state.phase === "error" || state.phase === "unknown") && <small role="alert">{state.message}</small>}
    {state.phase === "saved" ? <div className={css.actions} role="status">
      <Check size={16}/>Added to Calendar
      {state.url && <a href={state.url} target="_blank" rel="noreferrer">View event<ArrowUpRight size={14}/></a>}
    </div> : state.phase === "error" && state.connect ? <AppRequest app="Google Calendar" retry={false}/> :
      <div className={css.actions}>
        <button type="button" className={css.primary} onClick={run} disabled={!review || disabled || busy}>
          <CalendarPlus size={16}/>
          {state.phase === "review" ? "Confirm and add" : state.phase === "unknown" ? "Check save status" :
            state.phase === "expired" ? "Start over" : state.phase === "saving" ? "Adding…" : busy ? "Checking…" : "Review in Calendar"}
        </button>
        {state.phase === "review" && <button type="button" onClick={() => update({ phase: "draft" })}>Cancel</button>}
      </div>}
  </section>;
}
