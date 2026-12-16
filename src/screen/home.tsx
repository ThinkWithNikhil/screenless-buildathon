import { useMemo, useState, useSyncExternalStore } from "react";
import { Bookmark, ChevronDown, ChevronRight, LoaderCircle, Pause, Play } from "lucide-react";
import { Glance, type Connections } from "@/connections";
import { AppMark } from "@/connections/app-mark";
import { Volume } from "@/sounds";
import { formatTimer } from "@/timers";
import { useHost } from "./context";
import { AnimatedTime } from "./animated-time";

function subscribe(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(schedule, 60000 - Date.now() % 60000 + 12);
    refresh();
  }
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}
const minute = () => Math.floor(Date.now() / 60000);
export function useMinute() {
  const now = useSyncExternalStore(subscribe, minute, () => null);
  return useMemo(() => now == null ? null : new Date(), [now]);
}

export function SystemClock() {
  const { settings: { prefs }, open } = useHost();
  const date = useMinute();
  const hour = date?.getHours() ?? 0;
  const face = String(prefs.hour24 ? hour : hour % 12 || 12).padStart(2, "0")
    + ":" + String(date?.getMinutes()).padStart(2, "0");
  return <button className="sl-system-clock" onClick={() => open("calendar")} title="Open calendar">
    {date && <time dateTime={date.toISOString()}>
      <span>{date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</span>
      <AnimatedTime value={face}/>
      {!prefs.hour24 && <small>{hour >= 12 ? "PM" : "AM"}</small>}
    </time>}
  </button>;
}

export function ActiveTimer() {
  const { timers, open } = useHost();
  const active = timers.items.filter(t => t.status === "running" || t.status === "paused");
  const timer = active.find(t => t.status === "running") ?? active[0];
  if (!timer) return null;
  const running = timer.status === "running";
  const { name, remainingSeconds: value } = timer;
  const fraction = value / timer.durationSeconds;
  const action = running ? "Pause" : "Resume";
  const Icon = running ? Pause : Play;
  return <div className="sl-paper sl-tile sl-focus">
    <button className="sl-tile-open" onClick={() => open("timers")} aria-label="Open timers">
      <span className="sl-tile-label">{name}{active.length > 1 ? " +" + (active.length - 1) : ""}</span>
      <span role="timer" className="sl-digits" data-long={value >= 3600}>{formatTimer(value)}</span>
    </button>
    <div className="sl-dial">
      <svg viewBox="0 0 120 120" aria-hidden>
        {Array.from({ length: 60 }, (_, i) =>
          <line key={i} x1={60} x2={60} y1={3} y2={i % 5 ? 9 : 15}
            transform={"rotate(" + i * 6 + " 60 60)"} data-major={i % 5 === 0} data-lit={i < 60 * fraction}/>)}
        <circle cx={60} cy={22} r={2.6} transform={"rotate(" + 360 * fraction + " 60 60)"}/>
      </svg>
      <button className="sl-play" onClick={() => running ? timers.pause(timer.id) : timers.resume(timer.id)} aria-label={action + " " + name} title={action}>
        <Icon size={17} fill="currentColor"/>
      </button>
    </div>
  </div>;
}

export function NowPlaying() {
  const { sounds, open, settings: { prefs } } = useHost();
  const Icon = sounds.busy ? LoaderCircle : sounds.playing ? Pause : Play;
  const end = sounds.endsAt && new Date(sounds.endsAt).toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", hourCycle: prefs.hour24 ? "h23" : "h12",
  });
  return <div className="sl-paper sl-tile sl-audio">
    <div className="sl-player">
      <button className="sl-track" onClick={() => open("sounds")} aria-label={"Ambient sounds, " + sounds.name}>
        <span>{sounds.name} <ChevronDown size={17}/></span>
        <small>{end ? "Ends at " + end : sounds.playing ? "Playing" : "Ambient sounds"}</small>
      </button>
      <button className="sl-play" aria-label={(sounds.playing ? "Pause " : "Play ") + sounds.name}
        disabled={sounds.busy} onClick={() => void sounds.toggle()}>
        <Icon size={17} className={sounds.busy ? "sl-spin" : undefined} fill={sounds.busy ? "none" : "currentColor"}/>
      </button>
    </div>
    <Volume sounds={sounds}/>
  </div>;
}

export function AppGlances({ apps }: { apps: Connections["cards"] }) {
  const { connections, openAccounts, settings } = useHost();
  const [choice, select] = useState<string>();
  const card = apps.find(app => app.id === choice) ?? apps[0];
  return <section className="sl-tile sl-paper sl-account">
    <Glance key={card.id} hour24={settings.prefs.hour24} id={card.id}
      connections={{ ...connections, cards: apps }} onManage={() => openAccounts(card.toolkit)}/>
    {apps.length > 1 && <div className="sl-app-source" role="group" aria-label="Show app">
      {apps.map(app => <button key={app.id} aria-pressed={card === app} aria-label={app.name}
        title={app.name} onClick={() => select(app.id)}>
        <AppMark toolkit={app.toolkit} size={24}/>
      </button>)}
    </div>}
  </section>;
}

export function Resume({ id, updatedAt, heading, count }: {
  id: string; updatedAt: number; heading?: string; count?: number;
}) {
  const { workspace, settings, voice } = useHost();
  const stamp = useMemo(() => Number.isFinite(new Date(updatedAt).getTime()) ? new Date(updatedAt).toLocaleString([], {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    hourCycle: settings.prefs.hour24 ? "h23" : "h12",
  }) : "", [updatedAt, settings.prefs.hour24]);
  return <button className="sl-tile sl-paper sl-continue" disabled={workspace.loading || workspace.busy}
    onClick={() => { voice.cancel(); void workspace.openThread(id); }}>
    <span className="sl-glance-top">
      {workspace.loading ? "Restoring…" : "Continue"}
      {count ? <span aria-hidden className="sl-space-map" data-count={count}>
        {Array.from({ length: count }, (_, i) => <i key={i}/>)}
      </span> : <ChevronRight size={17} aria-hidden/>}
    </span>
    <span className="sl-return-title" dir="auto">{heading || "Last space"}</span>
    <span className="sl-return-meta">
      {stamp}{count ? (stamp ? " · " : "") + count + (count === 1 ? " card" : " cards") : ""}
    </span>
  </button>;
}

export function SavedGlance({ selection }: { selection: NonNullable<import("./home-memory").HomeMemory["saved"]> }) {
  const { open } = useHost();
  const { items, label, total } = selection;
  return <button className="sl-tile sl-paper sl-saved-glance" onClick={() => open("saved")}>
    <span className="sl-glance-top">
      <Bookmark size={16} aria-hidden/>{label}
      <span>{total.toLocaleString()} <ChevronRight size={16} aria-hidden/></span>
    </span>
    <span className="sl-saved-preview">
      {items.map((item, index) => <span key={index}>
        <bdi>{item.title}</bdi>
        {items.length === 1 && item.detail ? <small dir="auto">{item.detail}</small> :
          item.kind && <small dir="auto">{item.kind}</small>}
      </span>)}
    </span>
  </button>;
}

export function Welcome() {
  const { open, integrations, connections } = useHost();
  const linked = connections.accounts.some(app => app.connected);
  const action = !integrations ? "Explore tools" : connections.error ? "Check your apps" :
    linked ? "Your apps" : "Explore apps";
  return <div className="sl-brief-access">
    <button onClick={() => open(integrations ? "accounts" : "tools")}>
      {action}<ChevronRight aria-hidden size={15}/>
    </button>
  </div>;
}
