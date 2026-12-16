"use client";

import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, FileText, ListChecks, ListVideo, Music2, RefreshCw } from "lucide-react";
import type { GlanceItem } from "@/server/connections";
import { createConnections } from "./store";
import { AppMark } from "./app-mark";
import css from "./connections.module.css";

export { Accounts } from "./gallery";

export function useConnections(enabled: boolean, owner?: string) {
  const store = useMemo(() => createConnections(enabled, fetch, owner), [enabled, owner]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { ...state, enabled, owner, setHome: store.setHome, refresh: store.refresh, connect: store.connect, cancel: store.cancel, discover: store.discover, browse: store.browse, disconnect: store.disconnect };
}

export type Connections = ReturnType<typeof useConnections>;

function clock(date: Date, hour24?: boolean) {
  return date.toLocaleTimeString([], { hour: hour24 ? "2-digit" : "numeric", minute: "2-digit",
    hourCycle: hour24 === undefined ? undefined : hour24 ? "h23" : "h12" });
}

function Refresh({ connections }: { connections: Connections }) {
  return <button type="button" className={css.refresh} disabled={connections.loading} aria-label="Refresh connected apps"
    title="Refresh connected apps" onClick={() => void connections.refresh()}>
    <RefreshCw size={15} aria-hidden />
  </button>;
}

export function appUrl(toolkit: string, value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return;
    const hosts: Record<string, string[]> = {
      googlecalendar: ["calendar.google.com", "www.google.com"],
      googletasks: ["tasks.google.com"], todoist: ["app.todoist.com"],
      gmail: ["mail.google.com"], spotify: ["open.spotify.com"], youtube: ["www.youtube.com"],
    };
    if (Object.hasOwn(hosts, toolkit) && hosts[toolkit].includes(url.hostname)) return url.href;
  } catch { /* An invalid source link leaves its text readable. */ }
}

function dateLabel(at: string, toolkit: string, hour24?: boolean) {
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(at);
  const date = new Date(allDay ? at + "T00:00:00" : at);
  if (Number.isNaN(date.getTime())) return;
  const today = date.toDateString() === new Date().toDateString();
  const day = today ? "Today" : date.toLocaleDateString([], { day: "numeric", month: "short" });
  if (allDay) return toolkit === "googlecalendar" ? day + " · All day" : day;
  if (toolkit === "youtube" && !today) return day;
  const time = clock(date, hour24);
  return today ? time : day + " · " + time;
}

function Entry({ toolkit, item, hour24 }: { toolkit: string; item: GlanceItem; hour24?: boolean }) {
  const url = appUrl(toolkit, item.url);
  const calendar = toolkit === "googlecalendar";
  const detail = (item.at && dateLabel(item.at, toolkit, hour24)) || item.detail;
  const wrap = (className: string, children: ReactNode) => url ?
    <a href={url} rel="noreferrer noopener" target="_blank" className={className} title={item.label}>{children}</a> :
    <div className={className} title={item.label}>{children}</div>;
  if (toolkit === "gmail") return wrap(css.unread, <>
    <strong>{/^\d+$/.test(item.label) ? Number(item.label).toLocaleString() : item.label}</strong>
    <span>{item.label === "1" ? "unread message" : item.detail}{url && <ArrowUpRight size={15} aria-hidden />}</span>
  </>);
  return wrap(css.entry, <>
    {calendar ? <i aria-hidden /> : toolkit === "spotify" ? <Music2 size={15} aria-hidden /> :
      (toolkit === "googletasks" || toolkit === "todoist") ? <ListChecks size={15} aria-hidden /> :
      toolkit === "youtube" ? <ListVideo size={15} aria-hidden /> : <FileText size={15} aria-hidden />}
    <div className={css.summary}><span>{item.label}</span>{detail && <small>{detail}</small>}</div>
    {url && <ArrowUpRight size={15} className={css.arrow} aria-hidden/>}
  </>);
}

export function Glance({ id, connections: c, onManage, hour24 }: {
  id: string; connections: Connections; onManage?: () => void; hour24?: boolean;
}) {
  const app = c.cards.find(card => card.id === id);
  if (!app) return null;
  const { glance, toolkit, name } = app;
  return <div className={css.card} aria-label={name} role="group">
    <div className={css.header}>
      <AppMark toolkit={toolkit} size={22} />
      <span title={name}>{name}</span>
      {c.error ? <small title={c.error}>Out of date</small> : glance && <small>{glance.title}</small>}
      <Refresh connections={c} />
    </div>
    {app.error ? <div className={css.message}>
      <span>{app.error}</span>
      {onManage && <button type="button" onClick={onManage}>Manage apps</button>}
    </div> : !glance ? <div className={css.message}>Connected</div> :
      !glance.items.length ? <div className={css.message}>{glance.empty || "Nothing to show yet."}</div> :
      <div className={css.items} aria-label={glance.title} role="group">
        {glance.items.map((item, index) => <Entry key={index} item={item} toolkit={toolkit} hour24={hour24}/>)}
      </div>}
  </div>;
}
