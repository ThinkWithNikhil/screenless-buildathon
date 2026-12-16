import { useLayoutEffect, useState, type ReactNode } from "react";
import { ArrowUpRight, Bookmark, BookOpen, ChevronRight, CloudSun, Compass, Ellipsis, Globe2, History, Layers, LoaderCircle, RefreshCw, TrendingUp, Undo2, X } from "lucide-react";
import { appUrl } from "@/connections";
import { AppMark } from "@/connections/app-mark";
import { useHost } from "./context";
import { Cover, DatePrint, Schedule, WeekStrip } from "./home-visuals";
import { previousStart } from "./home-prepared";
import { useEdition } from "./home-edition";
import { useIdeas } from "./home-ideas";
import { clockLabel, type Attention } from "./attention";
import type { Brief, WeatherCue } from "./home-plan";

function Source({ item, compact }: { item: Attention; compact?: boolean }) {
  if (item.toolkit) return <AppMark toolkit={item.toolkit} size={19}/>;
  if (item.kind === "article") {
    const Icon = compact && item.reading ? { regional: TrendingUp, anniversary: History, popular: Globe2, featured: BookOpen, discovery: BookOpen }[item.reading] : BookOpen;
    return <Icon size={17} aria-hidden/>;
  }
  if (item.kind === "forecast") return <CloudSun size={17} aria-hidden/>;
  const Icon = item.kind === "resume" ? History : item.kind === "saved" ? Bookmark : Compass;
  return <Icon size={17} aria-hidden/>;
}

const monthAndYear = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

function ClockPrint({ time, hour24 }: { time: number; hour24: boolean }) {
  const date = new Date(time);
  const minutes = date.getMinutes();
  return <div className="sl-desk-clock">
    <svg viewBox="0 0 160 160" aria-hidden="true">
      {Array.from({ length: 60 }, (_, i) => <path key={i}
        d={i % 5 ? "M80 7v3" : "M80 7v8"} stroke="currentColor" strokeWidth={i % 5 ? 1 : 2}
        opacity={i % 5 ? .38 : .92} transform={"rotate(" + i * 6 + " 80 80)"}/>)}
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M80 80V42" strokeWidth={5} transform={"rotate(" + ((date.getHours() % 12) * 30 + minutes / 2) + " 80 80)"}/>
        <path d="M80 80V23" strokeWidth={3} transform={"rotate(" + minutes * 6 + " 80 80)"}/>
      </g>
      <circle cx="80" cy="80" r="4" fill="#ffae71"/>
    </svg>
    <time dateTime={date.toISOString()}>{clockLabel(date, hour24)}</time>
  </div>;
}

const actions = {
  article: ["Explain", "What is this about? Explain the background briefly. A reading rank alone doesn't establish why people are reading it."],
  forecast: ["Plan around it", "Based on this daily forecast, suggest one practical adjustment and be clear about what the forecast can't tell me."],
  task: ["Plan next steps", "Break this task into concrete steps, starting with the smallest useful action."],
  conflict: ["Review overlap", "Help me resolve the calendar overlap. Show options without changing any events."],
  meeting: ["Help me prepare", "Prepare a concise agenda for this event, using its title and timing. Flag anything uncertain."],
  interest: ["Explore", "Give me one specific, fresh idea to explore this interest today."],
};

export function AttentionHome({ brief, now, items, supporting, forecast, supportKind }: { brief: Brief; supportKind?: string; forecast?: WeatherCue; now: number; items: Attention[]; supporting?: ReactNode }) {
  const host = useHost();
  const { settings, open, integrations, connections, bindActions, workspace, voice, openSaved, askHome } = host;
  const [failedPhoto, fail] = useState<string>();
  const topic = items.find(item => item.kind === "interest");
  const weekend = topic && topic.title === brief.interest ? forecast?.day : undefined;
  const idea = useIdeas(brief, !!(topic && !topic.localOnly && !weekend && !items.some(row => row.score >= 80) && topic.title === host.homeTopic &&
    host.configured && settings.prefs.homeIdeas !== false && !host.covered));
  // An interest is a signal for ranking, never a card just repeating a preference.
  const candidates = items.flatMap(item => {
    if (item.kind !== "interest") return [item];
    if (weekend && forecast) return [{ ...item, source: "Open-Meteo", title: weekend.title, reason: forecast.text }];
    if (idea.idea) return [{ ...item, title: idea.idea.title, reason: idea.idea.body, source: item.title }];
    return [];
  });
  const { lead, visible, select, dismiss, undo, question, reads, prepared, opened, size } = useEdition(host, candidates, brief.date, brief.period, now);
  const next = visible.filter(item => item !== lead);
  // Give another source a turn before repeating tracks or individual tasks.
  const sources = new Set([lead?.toolkit || lead?.kind]);
  const queue = next.filter(item => {
    const key = item.toolkit || item.kind;
    if (sources.has(key)) return false;
    sources.add(key);
    return true;
  });
  const shortlist = queue.concat(next.filter(item => !queue.includes(item))).slice(0, 3);
  const snapshot = prepared.data?.snapshot;
  const research = lead?.reading === "discovery";
  const photo = settings.prefs.tools.images && lead?.photo && lead.photo.src !== failedPhoto ? lead.photo : undefined;
  const presenting = size ?? (photo || lead?.kind === "conflict" ? "feature" : lead?.kind === "inbox" || lead?.kind === "resume" ? "compact" : "regular");
  const related = lead?.related;
  const resume = related?.kind === "continue" ? () => { voice.cancel(); void workspace.openThread(related.id); } : undefined;
  const saved = related?.kind === "saved" ? () => openSaved(related.title) : undefined;
  const following = lead && visible[(visible.indexOf(lead) + 1) % visible.length];
  const outdoors = lead?.kind === "meeting" && brief.next?.time === lead.at && !lead.related && !forecast?.day && forecast?.text;
  const title = lead?.title ?? "";
  const reason = lead?.reason ?? "";
  const article = lead?.kind === "article" ? lead.url : undefined;
  const url = lead?.toolkit ? appUrl(lead.toolkit, lead.url) : lead?.kind === "forecast" ? lead.url : undefined;
  const task = lead && (lead.kind === "meeting" || lead.kind === "conflict" || lead.kind === "task" ||
    lead.kind === "interest" || lead.kind === "article" || lead.kind === "forecast") ? actions[lead.kind] : undefined;
  const paper = research && article?.startsWith("https://doi.org/") && article.length < 160 ? article : undefined;
  const starts = lead?.at && lead.kind === "meeting" && reason.startsWith("Starts in")
    ? clockLabel(lead.at, settings.prefs.hour24) : undefined;
  const prior = lead && previousStart(host, prepared.data, lead, now);
  const moved = prior && lead.at && clockLabel(prior, settings.prefs.hour24) !== clockLabel(lead.at, settings.prefs.hour24)
    ? "Moved from " + clockLabel(prior, settings.prefs.hour24) : undefined;
  const evidence = lead && [paper ?? lead.source.slice(0, 48), title.slice(0, 180), reason.slice(0, 240), starts, moved, outdoors, lead.context,
    ...(lead.spans?.map(({ start, end }) => clockLabel(start, settings.prefs.hour24) + "–" +
      clockLabel(end, settings.prefs.hour24)) ?? [])]
    .filter(Boolean).join(". ").slice(0, 640);
  function show(item: Attention) {
    select(item.id);
    return item === lead ? evidence : [item.source, item.title, item.reason].join(". ");
  }
  useLayoutEffect(() => bindActions?.("home", JSON.stringify([lead?.id, title, related?.title]), {
    article: article && lead ? () => { if (host.openLink(article, title)) opened(lead.id); } : undefined,
    resume, saved, skipFocus: dismiss, undoFocus: undo, nextIdea: lead?.kind === "interest" ? idea.next : undefined,
    nextFocus: next.length ? () => show(following) : undefined,
    firstFocus: lead ? () => show(visible[0]) : undefined,
  }, evidence));
  const failed = connections.cards.find(app => app.home && app.error);
  const error = !!(connections.error || connections.homeError || failed);
  const linked = connections.accounts.filter(app => app.connected && app.home);
  const [notice, report] = useState("");
  const [hiding, choose] = useState<string>();
  const hideOptions = research && hiding === lead?.id;
  const goPrepare = prepared.data && <button type="button" onClick={() => open("widgets")}>
    {prepared.data.settings?.enabled ? "Manage brief" : "Prepare Home"}</button>;
  if (!lead) {
    const checking = connections.loading && !connections.updatedAt;
    const loading = checking || reads.loading || idea.preparing;
    const names = linked.slice(0, 2).map(app => app.name).join(" and ");
    const status = notice || (checking ? "Checking " + (names || "your apps") : reads.loading ? "Finding today’s reads" :
      idea.preparing ? "Looking into " + topic?.title : error ? (failed?.name || "Connected apps") + " couldn’t refresh" :
      reads.failed ? "Wikipedia couldn’t refresh" : names && !undo ? "No new items from " + names : undefined);
    return <section className="sl-brief-access" aria-label="Your brief" data-quiet={!supporting && !loading}>
      {supporting ? <div className="sl-home-cell">{supporting}</div> : !loading &&
        <div className="sl-week-glance">
          <button onClick={() => open("calendar")}>{monthAndYear.format(now)}
            <ChevronRight size={15}/></button><WeekStrip now={now}/>
        </div>}
      {status && <div role="status">{loading && <LoaderCircle size={16} aria-hidden/>}{status}</div>}
      <div className="sl-access-actions">
        {undo && <button onClick={undo} aria-label="Undo hide"><Undo2 size={15}/>Undo hide</button>}
        {!loading && (reads.failed || notice) && <button onClick={notice ? () => {
          report(""); void prepared.load?.();
        } : reads.retry}><RefreshCw size={15}/>Retry</button>}
        {!loading && (error || !undo) && <button onClick={() => open(integrations ? "accounts" : "tools")}>
          {integrations ? error ? "Check apps" : linked.length ? "Your apps" : "Connect apps" : "Explore tools"}<ChevronRight size={15}/>
        </button>}
        {!loading && !undo && !error && !reads.failed &&
          <button onClick={host.personalize}>{settings.prefs.personalContext ? "About me" : "Add interests"}</button>}
        {!loading && !error && goPrepare}
      </div>
    </section>;
  }
  const openRelated = resume ?? saved;
  const showNext = next.length > 0;
  const ask = host.configured && task && evidence ? () => askHome(paper
    ? "Look up this paper by DOI and explain it briefly. If only the title and publication details are available, say so and avoid claims about the findings."
    : task[1], evidence) : undefined;
  const openSource = url && <a data-web-external={lead.toolkit === "spotify" ? "" : undefined} href={url} target="_blank" rel="noopener noreferrer">
    {lead.kind === "meeting" || lead.kind === "conflict" ? "View event" : lead.kind === "forecast" ? "Open-Meteo" : "Open " + lead.source}<ArrowUpRight size={15}/>
  </a>;
  const side = showNext || !!supporting;
  const timeline = !!lead.spans?.length;
  const datePrint = !lead.at && lead.day;
  const print = !!(photo || datePrint || lead.at || lead.cardCount);
  const wiki = lead.source === "Wikipedia";
  const end = lead.kind === "meeting" && lead.spans?.[0].end;
  const then = end ? next.filter(item => item.kind === "meeting" && item.spans?.length && item.at &&
    item.at >= end && item.at - end <= 30 * 60000).sort((a, b) => a.at! - b.at!)[0]?.spans?.[0] : undefined;
  const context = moved ?? (lead.context?.toLocaleLowerCase() !== title.toLocaleLowerCase() ? lead.context : undefined);
  const preparedAt = lead.preparedAt ?? (research && snapshot ? snapshot.preparedAt : undefined);
  return <section className="sl-desk" aria-label="Your brief" data-shortlist={side} data-extra={!!supporting}
    data-presentation={presenting} data-paired={!!supporting && showNext}>
    <article onFocusCapture={() => select(lead.id)} className="sl-paper sl-tile sl-spot" data-clock={print} data-kind={lead.kind} data-photo={!!photo}>
      <div className="sl-spot-head">
        <Source item={lead}/><span>{lead.source}</span>
        {preparedAt && <button className="sl-prepared-time" type="button" onClick={() => open("widgets")}
          title={new Date(preparedAt).toLocaleString()}>Prepared {clockLabel(preparedAt, settings.prefs.hour24)}</button>}
        {lead.kind === "conflict" && <small>Overlap</small>}
        {article && error && <button title="Check connected apps" onClick={() => open("accounts")} aria-label="Check connected apps"><RefreshCw size={15}/></button>}
        {showNext && <button type="button" className="sl-desk-next" aria-label="Show next priority"
          title="Next item" onClick={() => select(following.id)}><ChevronRight size={18}/></button>}
        {undo && <button type="button" title="Undo hide" aria-label="Undo hide" onClick={undo}><Undo2 size={16}/></button>}
        {research ? <button type="button" aria-expanded={hideOptions} title="Hide options" aria-label="Hide options"
          onClick={() => choose(hideOptions ? undefined : lead.id)}><Ellipsis size={19}/></button> :
          dismiss && <button type="button" title="Hide for today" aria-label="Hide for today" onClick={dismiss}><X size={16}/></button>}
      </div>
      <div className="sl-spot-body" data-visual={print} data-duration={timeline} key={lead.id}>
        <div className="sl-spot-copy" aria-live="polite" data-long={title.length > 30}>
          {context && <div className="sl-spot-context" title={context}>{context}</div>}
          <h1 dir="auto" title={title}>{title}</h1>
          <p dir="auto" title={reason}>{reason}{starts && <span className="sl-starts"> · {starts}</span>}</p>
          {outdoors && <div className="sl-tied"><span>{outdoors}</span></div>}
          {related && lead.kind !== "saved" && lead.kind !== "resume" &&
            <div className="sl-tied" title={related.title}>
              <Layers size={14}/><span dir="auto">{related.title}</span>
            </div>}
        </div>
        {photo ? <Cover title={lead.title} photo={photo} failed={() => fail(photo.src)}/> :
          lead.spans ? <Schedule spans={lead.spans} then={then} now={now}/> :
          lead.at ? <ClockPrint time={lead.at} hour24={settings.prefs.hour24}/> :
          datePrint ? <DatePrint day={datePrint}/> :
          lead.cardCount && resume ? <button type="button" className="sl-home-stack" onClick={resume}
            disabled={workspace.loading || workspace.busy} aria-label={"Resume " + lead.title}>
            {Array.from({ length: Math.min(lead.cardCount, 3) }, (_, i) => <span key={i} aria-hidden/>)}
            <b>{lead.cardCount}</b>
          </button> : null}
      </div>
      {hideOptions && article ? <div className="sl-spot-actions" role="group" aria-label="Hide options">
        <button type="button" disabled={prepared.saving} onClick={() => { choose(undefined); dismiss?.(); }}>Hide for today</button>
        <button type="button" disabled={prepared.saving} onClick={async () => {
          const ok = await prepared.load?.({ dismiss: article });
          choose(undefined);
          report(ok ? "" : "Couldn’t hide this link. Try again.");
        }}>Hide for 30 days</button>
      </div> : <div className="sl-spot-actions">
        {article && <a data-web-external="" href={article} target="_blank" rel="noopener noreferrer"
          onClick={event => {
            opened(lead.id);
            if (!event.metaKey && !event.ctrlKey && host.openLink(article, title)) event.preventDefault();
          }}>{wiki ? "Read article" : "Open source"}<ChevronRight size={15}/></a>}
        {openRelated && <button onClick={openRelated} disabled={workspace.loading || workspace.busy}>
          {resume ? lead.kind === "resume" ? "Resume" : "Open space" : "Open Saved"}<ChevronRight size={15}/></button>}
        {!openRelated && ask && task && <button onClick={ask}>
          {task[0]}<ChevronRight size={15}/></button>}
        {openSource}
        {!openRelated && !ask && !url && lead.toolkit &&
          <button onClick={() => host.openAccounts(lead.toolkit!)}>View app<ChevronRight size={15}/></button>}
        {lead.kind === "interest" && (idea.next && !weekend ?
          <button onClick={idea.next}>Another idea</button> :
          <button onClick={host.personalize}>Interests<ChevronRight size={15}/></button>)}
        {article && wiki && <a className="sl-credits" href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank"
          aria-label="Wikipedia contributors, Creative Commons Attribution-ShareAlike 4.0" rel="noopener noreferrer">CC BY-SA</a>}
      </div>}
      {notice && <button type="button" className="sl-spot-question" onClick={() => report("")}>
        <span role="status">{notice}</span><X size={14}/>
      </button>}
      {!notice && question && evidence && <button className="sl-spot-question" title={question}
        onClick={() => askHome("Answer the question I selected from my Home brief.",
          ("Question: " + question + "\nItem: " + evidence).slice(0, 640))}>
        <span>{question}</span><ChevronRight size={16}/>
      </button>}
    </article>
    {showNext && <aside className="sl-paper sl-tile sl-shortlist" aria-label="More from today">
      <header>{visible.every(item => item.kind === "article") ? "More to read" : "Also today"}
        <button title="Next item" aria-label="Next item" onClick={() => select(following.id)}><ChevronRight size={17}/></button>
      </header>
      {shortlist.map(item => <button key={item.id} onClick={() => select(item.id)} title={item.reason}>
        <Source item={item} compact/>
        <span><strong dir="auto">{item.title}</strong><small dir="auto">{item.context && item.context !== item.title ? item.context : item.reason}</small></span>
        {item.photo && !item.photo.album && settings.prefs.tools.images &&
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.photo.src} alt="" referrerPolicy="no-referrer" loading="lazy" decoding="async" width={52} height={52}
            onError={e => { e.currentTarget.hidden = true; }}/>}
      </button>)}
    </aside>}
    {supporting && <div className="sl-desk-extra sl-home-cell" data-support={supportKind}>{supporting}</div>}
  </section>;
}
