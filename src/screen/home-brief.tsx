import { useId, useLayoutEffect, useMemo, useState } from "react";
import { ArrowUpRight, Bookmark, CalendarDays, ChevronRight, CircleAlert, CloudSun, Layers, MoonStar, Pause, Play, RefreshCw, Timer, Sparkles, Sun, SunMoon, Undo2, X } from "lucide-react";
import { appUrl } from "@/connections";
import { Moon } from "@/moon";
import { moonPhase, upcomingPhases } from "@/moon/phase";
import { formatTimer } from "@/timers";
import { useHost } from "./context";
import { useIdeas, type Idea } from "./home-ideas";
import type { Brief, WeatherCue } from "./home-plan";

function clock(time: number, hour24: boolean) {
  return new Date(time).toLocaleTimeString("en-US", {
    hour: hour24 ? "2-digit" : "numeric", minute: "2-digit", hourCycle: hour24 ? "h23" : "h12",
  });
}

function until(minutes: number) {
  if (minutes <= 1) return "a minute";
  if (minutes < 60) return minutes + " min";
  return "1 hr" + (minutes > 60 ? " " + (minutes - 60) + " min" : "");
}

function memoryStory(revisit: Brief["revisit"], now: Date, hour24: boolean) {
  if (revisit?.kind === "continue") {
    const { updatedAt, heading, count, id } = revisit.space;
    const day = new Date(updatedAt).toDateString() === now.toDateString() ? "Today" : "Yesterday";
    return { label: "Pick up where you left off", icon: Layers, title: heading, space: id,
      text: day + " at " + clock(updatedAt, hour24) + (count ? " · " + count + (count === 1 ? " card" : " cards") : "") };
  }
  if (revisit?.kind === "saved") {
    const { items } = revisit.collection;
    const [item] = items;
    return { label: "From Saved" + (item.kind ? " · " + item.kind : ""), icon: Bookmark,
      title: item.title, url: item.url, text: item.detail || (item.url ? new URL(item.url).hostname :
        items.length > 1 ? "Also saved · " + items.slice(1).map(i => i.title).join(" and ") : "") };
  }
}

function eventStory(brief: Brief, hour24: boolean, session?: Idea, weather?: WeatherCue) {
  const { timer, next, minutes, related, inbox } = brief;
  if (timer) {
    let text = session?.body ?? (timer.deadline ? "Ends at " + clock(timer.deadline, hour24) + "." :
      "Paused with " + formatTimer(timer.remainingSeconds) + " left.");
    if (next && !session) {
      const gap = timer.deadline && Math.floor((next.time - timer.deadline) / 60000);
      text = gap != null && gap > 0 ? "Ends " + gap + " min before " + next.label + "." :
        next.label + " starts at " + clock(next.time, hour24) + ".";
    }
    return { label: timer.status === "paused" ? "Paused" : "In progress", icon: Timer, title: timer.name, text };
  }
  if (next) {
    const text = related ? (related.kind === "continue" ? "Related space · " : "From Saved · ") + related.title :
      inbox ? inbox.count.toLocaleString("en-US") + " unread in Gmail. A 10 min inbox check leaves " +
        (next.minutes - 10) + " min before it starts." :
      weather?.text ?? (next.minutes >= 10 ? "A " + minutes + " min focus session leaves " +
        (next.minutes - minutes) + " min before it starts." : "Starting soon on Google Calendar.");
    return { label: "In " + until(next.minutes) + " · " + clock(next.time, hour24),
      icon: CalendarDays, title: next.label, text };
  }
}

function IdeaError({ message }: { message: string }) {
  const id = useId();
  return <>
    <button type="button" className="sl-brief-alert" popoverTarget={id} title={message}
      aria-label="Home ideas unavailable. View details"><CircleAlert size={16}/></button>
    <div className="sl-brief-error" popover="auto" id={id}>
      <button type="button" popoverTarget={id} popoverTargetAction="hide" aria-label="Close details"><X size={16}/></button>
      <strong>Home ideas unavailable</strong>
      <p dir="auto">{message}</p>
    </div>
  </>;
}

export function HomeBrief({ brief, now, alone, weather }: { brief: Brief; now: Date; alone: boolean; weather?: WeatherCue }) {
  const { configured, settings, timers, open, voice, personalize, integrations, connections,
    homeCache, workspace, openCalendar, openSaved, homeTopic, bindActions } = useHost();
  const { prefs } = settings;
  const { next, timer, period, minutes, interest, revisit, related, inbox } = brief;
  const enabled = !!homeTopic && configured && settings.ready && prefs.homeIdeas !== false && !next && !timer;
  const { preparing, idea: suggestion, next: change, error } = useIdeas(brief, enabled);
  // Once someone reaches a local action, keep it in place. The fresh idea
  // becomes an explicit choice instead of moving a target under their hand.
  const [choice, choose] = useState<"local" | "idea">();
  const hasLocal = !!revisit || !!weather?.day;
  const local = choice === "local" || (choice !== "idea" && hasLocal);
  const idea = local ? undefined : suggestion;
  const keep = () => { if (enabled) choose(idea ? "idea" : "local"); };
  const [revealed, reveal] = useState<Idea>();
  const answer = idea && revealed === idea ? idea.reveal : undefined;
  const memory = idea ? undefined : memoryStory(revisit, now, prefs.hour24);
  const weekend = !idea && weather?.day;
  const moon = !timer && !next && !memory && !idea && !weekend && (period === "night" || period === "evening");
  const lunar = useMemo(() => {
    if (!moon) return;
    const phase = moonPhase(now);
    const upcoming = upcomingPhases(now)[0];
    return {
      title: phase.name, text: phase.illumination + "% illuminated. " + upcoming.name + " on " +
        upcoming.date.toLocaleDateString("en-US", { month: "long", day: "numeric" }) + ".",
    };
  }, [now, moon]);
  const dated = now.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const url = appUrl("googlecalendar", next?.url);
  const duration = idea?.minutes ?? minutes;
  const session = timer && homeCache.batch?.ideas.find(v => v.title === timer.name && v.minutes * 60 === timer.durationSeconds);
  const end = clock(now.getTime() + duration * 60000, prefs.hour24);
  const story = eventStory(brief, prefs.hour24, session, weather) ?? memory ?? (weekend ? {
    icon: CloudSun, label: "Weekend · Open-Meteo", title: weekend.title, text: weather.text,
  } : idea ? {
    icon: Sparkles, label: homeTopic ?? (period === "night" ? "For tonight" : "For this " + period),
    title: idea.title, text: answer ?? idea.body,
  } : {
    icon: moon ? MoonStar : period === "morning" ? Sun : SunMoon, label: dated,
    title: lunar?.title ?? (interest ? "Time for " + interest : minutes + " minutes of focus"),
    text: lunar?.text ?? "Start now and finish at " + end + ".",
  });
  const { icon: Label, label, title, text } = story;

  function start() {
    voice.cancel();
    if (next && Date.now() + duration * 60000 >= next.time) return open("timers");
    const started = timers.start(idea?.title || (!next && interest ? interest : "Focus"), duration * 60);
    if (started && !prefs.widgets.timers) open("timers");
  }
  const space = related?.kind === "continue" ? related.id : memory?.space;
  const saved = related?.kind === "saved" ? related.title : memory?.title;
  const resume = () => { if (space) { voice.cancel(); void workspace.openThread(space); } };
  const calendar = () => { if (weekend) openCalendar(new Date(weekend.date + "T12:00:00")); };
  const another = () => { reveal(undefined); change?.(); };
  const canStart = !timer && !idea?.reveal && !space && !inbox && !weekend && !memory?.url && !saved &&
    !moon && (!next || next.minutes >= 10);
  useLayoutEffect(() => bindActions?.("home", JSON.stringify([title, space, saved, duration, weekend && weekend.date]), {
    nextIdea: idea && change ? another : undefined,
    showIdea: suggestion && local ? () => choose("idea") : undefined,
    items: idea && hasLocal ? () => choose("local") : undefined,
    reveal: idea?.reveal && !answer ? () => reveal(idea) : undefined,
    question: answer ? () => reveal(undefined) : undefined,
    resume: space && !workspace.loading && !workspace.busy ? resume : undefined,
    saved: saved && !memory?.url ? () => openSaved(saved) : undefined,
    saturday: weekend && weekend.label === "Saturday" ? calendar : undefined,
    sunday: weekend && weekend.label === "Sunday" ? calendar : undefined,
    start: canStart ? start : undefined,
  }));
  function primaryAction() {
    if (timer) {
      const running = timer.status === "running";
      const Activity = running ? Pause : Play;
      return <>
        <button className="sl-brief-cta" aria-label={(running ? "Pause " : "Resume ") + timer.name}
          onClick={() => running ? timers.pause(timer.id) : timers.resume(timer.id)}>
          <Activity size={14} fill="currentColor"/><span role="timer">{formatTimer(timer.remainingSeconds)}</span>
        </button>
        <button onClick={() => open("timers")}>Timers<ChevronRight size={15}/></button>
      </>;
    }
    if (idea?.reveal) return <button className="sl-brief-cta" aria-expanded={!!answer} onClick={() => reveal(answer ? undefined : idea)}>
      {answer ? "Question" : "Reveal answer"}{answer ? <Undo2 size={15}/> : <ChevronRight size={15}/>}
    </button>;
    if (space) return <button className="sl-brief-cta" disabled={workspace.busy || workspace.loading}
      onClick={resume}>
      {workspace.loading ? "Restoring…" : related ? "Open space" : "Resume"}<ChevronRight size={15}/>
    </button>;
    if (inbox) return <a className="sl-brief-cta" href={inbox.url} target="_blank" rel="noopener noreferrer">
      Open Gmail<ArrowUpRight size={15}/>
    </a>;
    if (weekend) return <button className="sl-brief-cta" onClick={calendar}>
      View {weekend.label}<ChevronRight size={15}/>
    </button>;
    if (memory?.url) return <a className="sl-brief-cta" href={memory.url} target="_blank" rel="noopener noreferrer">
      Open link<ArrowUpRight size={15}/>
    </a>;
    if (saved) return <button className="sl-brief-cta" onClick={() => openSaved(saved)}>Open Saved<ChevronRight size={15}/></button>;
    if (moon) return <button className="sl-brief-cta" onClick={() => open("moon")}>See phases<ChevronRight size={15}/></button>;
    if (next && next.minutes < 10) return null;
    return <button className="sl-brief-cta" onClick={start}>
      <Play size={13} aria-hidden fill="currentColor"/>Start {duration} min
    </button>;
  }
  const showSetup = alone && !timer && !next && !hasLocal;
  return <section className="sl-paper sl-tile sl-brief" aria-label={label} data-standalone={alone}
    onFocusCapture={keep} onPointerDownCapture={keep}>
    {moon && <div className="sl-brief-moon"><Moon size={212} date={now}/></div>}
    <div className="sl-brief-main">
      <div className="sl-brief-label">
        <Label aria-hidden size={16}/><span dir="auto">{label}</span>
        {error && <IdeaError message={error}/>}
        {preparing && <span className="sl-preparing" role="status" aria-label="Preparing a Home idea" title="Preparing a Home idea">
          <i/><i/><i/>
        </span>}
      </div>
      <div className="sl-brief-text" aria-live={next && !timer ? "off" : "polite"} aria-atomic="true" data-long={(title?.length ?? 0) > 28 || undefined}>
        <div key={(answer ? "answer" : "title") + title}>
          <h1 dir="auto" title={title}>{title}</h1>
          {weekend ? <div className="sl-brief-forecast" role="img" aria-label={weather.text} title={weather.text}>
            <p>Peak chance of precipitation</p>
            {weekend.peaks.map((peak, i) => <div key={i}>
              <span>{i ? "Sun" : "Sat"}</span>
              <span className="sl-brief-gauge"><i style={{ width: peak + "%" }}/></span>
              <span>{peak}%</span>
            </div>)}
          </div> : text && <p dir="auto" title={text}>{text}</p>}
        </div>
      </div>
      <div className="sl-brief-actions" onPointerEnter={keep}>
        {primaryAction()}
        {!timer && next && (url ? <a href={url} target="_blank" rel="noopener noreferrer">View event<ArrowUpRight size={15}/></a> :
          <button onClick={() => open("accounts")}>Your apps<ChevronRight size={15}/></button>)}
        {suggestion && local && <button onClick={() => choose("idea")}><Sparkles size={15}/>Show idea</button>}
        {idea && change && <button onClick={another} aria-label="Another idea" title="Another idea"><RefreshCw size={16}/></button>}
        {idea && hasLocal && <button onClick={() => choose("local")} aria-label="Back to your items" title="Back to your items"><Undo2 size={16}/></button>}
      </div>
    </div>
    {showSetup && <div className="sl-brief-setup">
      <button onClick={personalize}>{prefs.personalContext ? "About me" : "Add interests"}<ChevronRight size={14}/></button>
      <button onClick={() => open(integrations ? "accounts" : "tools")}>
        {integrations ? connections.error ? "Check apps" : "Explore apps" : "Explore tools"}<ChevronRight size={14}/>
      </button>
    </div>}
  </section>;
}
