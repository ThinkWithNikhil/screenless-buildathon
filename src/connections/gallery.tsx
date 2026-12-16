"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowUpRight, Check, ChevronDown, CircleAlert, CodeXml, Compass, GalleryVerticalEnd,
  House, LayoutGrid, Link2, ListChecks, MessageCircle, Music2, RefreshCw, Search, ShoppingBasket, Users, X,
} from "lucide-react";
import { instamartUrl, isSwiggyName, swiggySearch } from "@/lib/swiggy";
import type { Connections } from "./index";
import { AppMark } from "./app-mark";
import { appDirectory, categories, matches, type GalleryApp } from "./directory";
import { SpotifyHistory } from "./spotify-history";
import css from "./gallery.module.css";

const views = ["Discover", "Connected", "Browse all", ...categories] as const;
type View = typeof views[number];
const icons = {
  Discover: Compass, Connected: Link2, "Browse all": LayoutGrid,
  Productivity: ListChecks, Communication: MessageCircle, Development: CodeXml,
  "Files & design": GalleryVerticalEnd, "Music & video": Music2, Social: Users,
};
type Props = {
  connections: Connections;
  requestedApp?: string;
  onEnable?: () => void;
  onAsk?: (question: string) => void;
  busy?: boolean;
};

// These links work without a provider account. Keep the shortcut separate from
// the authenticated catalog, even if a future catalog page includes the name.
const swiggy: GalleryApp = {
  toolkit: "swiggy", name: "Swiggy", rank: 4,
  hint: "Find food or browse groceries on Instamart.",
};

function SwiggyLinks({ searchable = true }: { searchable?: boolean }) {
  const [term, setTerm] = useState("");
  const food = useRef<HTMLAnchorElement>(null);
  const query = term.trim();
  const url = swiggySearch(query || undefined);
  return <div className={css.shortcuts}>
    {searchable && <div className={css.search}>
      <Search size={18} aria-hidden/>
      <input aria-label="Dish or restaurant on Swiggy" type="search" placeholder="Dish or restaurant"
        autoComplete="off" spellCheck={false} maxLength={160} value={term} aria-invalid={!url}
        onChange={event => setTerm(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            food.current?.click();
          }
        }}/>
    </div>}
    {url ? <a href={url} ref={food} target="_blank" rel="noopener noreferrer">
      <AppMark toolkit="swiggy" size={26}/>
      {query ? "Search Swiggy" : "Open Swiggy Food"}<ArrowUpRight size={17} aria-hidden/>
    </a> : <p role="alert">Enter a dish or restaurant name.</p>}
    <a href={instamartUrl} target="_blank" rel="noopener noreferrer">
      <ShoppingBasket size={21} aria-hidden/>Open Instamart<ArrowUpRight size={17} aria-hidden/>
    </a>
  </div>;
}

export function Accounts(props: Props) {
  if (!props.connections.enabled) return <div className={css.detail}>
    <h4>Quick links</h4>
    <SwiggyLinks searchable={isSwiggyName(props.requestedApp ?? "")}/>
    <div className={css.empty}>
      <p>Enable connected apps to browse the full gallery and link your accounts.</p>
      <button type="button" className={css.primary} onClick={props.onEnable}>Enable connected apps</button>
    </div>
  </div>;
  return <Gallery key={JSON.stringify([props.connections.owner, props.requestedApp])} {...props}/>;
}

function Connect({ app, c }: { app: GalleryApp; c: Connections }) {
  const label = app.error ? "Reconnect" : "Connect";
  const signingIn = c.authorization?.toolkit === app.toolkit;
  return <button type="button" className={css.connect} aria-label={label + " " + app.name}
    disabled={!!c.authorization || !!c.disconnecting} onClick={() => void c.connect(app.toolkit)}>
    {signingIn ? "Waiting…" : label}
  </button>;
}

function Tile({ app, c, open }: { app: GalleryApp; c: Connections; open: () => void }) {
  const available = app !== swiggy && !app.connected && !app.signInUnavailable && !app.error;
  return <div className={css.tile}>
    <button type="button" className={css.info} onClick={open} data-app={app.toolkit}
      aria-label={(app.connected ? "Manage " : "Explore ") + app.name}>
      <AppMark toolkit={app.toolkit} size={40}/>
      <span className={css.text}>
        <strong>{app.name}</strong>
        <span>{app.toolkit === "spotify" && app.signInUnavailable ? "Explore your listening history from a file." : app.hint}</span>
      </span>
      {!available && <span className={css.status} data-warning={!!app.error}>
        {app === swiggy ? "Quick link" : app.error ? <><CircleAlert size={14} aria-hidden/>Review</> :
          app.connected ? <><Check size={15} aria-hidden/>Linked</> : "Explore"}
      </span>}
    </button>
    {available && <Connect app={app} c={c}/>}
  </div>;
}

function Details({ app, connections: c, busy, onAsk }: Props & { app: GalleryApp }) {
  const [confirm, setConfirm] = useState(false);
  const { toolkit, name, connected, question, signInUnavailable } = app;
  if (app === swiggy) return <div className={css.detail}>
    <div className={css.identity}>
      <AppMark toolkit={toolkit} size={60}/>
      <div><h4>{name}</h4><span>Food delivery &amp; groceries</span></div>
    </div>
    <p>Open Swiggy to check local availability, prices and delivery times. You’ll finish checkout there.</p>
    <SwiggyLinks/>
  </div>;
  const single = connected && (app.accountCount ?? 1) === 1;
  const pending = !!c.disconnecting || !!c.authorization;
  return <div className={css.detail}>
    <div className={css.identity}>
      <AppMark toolkit={toolkit} size={60}/>
      <div><h4>{name}</h4><span>{connected ? "Connected" : app.category ?? "App"}</span></div>
      {!connected && !signInUnavailable && <Connect app={app} c={c}/>}
    </div>
    <p>{app.hint}</p>
    {signInUnavailable && <p>{signInUnavailable}</p>}
    {app.error && <p role="alert">{app.error}</p>}
    {single && app.home !== undefined && <button type="button" className={css.home}
      disabled={!!c.disconnecting} aria-pressed={app.home} onClick={() => c.setHome(toolkit, !app.home)}>
      <House size={17} aria-hidden/>Show on Home<span aria-hidden/>
    </button>}
    {toolkit === "spotify" ? <section className={css.recap}>
      <h4>Listening recap</h4>
      <SpotifyHistory/>
      <a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener noreferrer">
        Get your data from Spotify <ArrowUpRight size={14} aria-hidden/>
      </a>
    </section> : question && <div className={css.suggestion}>
      {single && !app.error && onAsk ? <>
        <h4>Ask Screenless</h4>
        <button type="button" onClick={() => onAsk(question)} disabled={busy}>
          {question}<ArrowUpRight size={17} aria-hidden/>
        </button>
      </> : <><h4>Try saying</h4><p>“{question}”</p></>}
    </div>}
    {(connected || app.error) && <div className={css.remove}>
      {confirm ? <>
        <p>Disconnect {name} from Screenless? This removes all linked {name} accounts. Saved answers will stay.</p>
        <button type="button" disabled={pending} onClick={() => setConfirm(false)}>Cancel</button>
        <button type="button" className={css.danger} disabled={pending} onClick={() => {
          setConfirm(false);
          void c.disconnect(toolkit);
        }}>Confirm disconnect</button>
      </> : <button type="button" disabled={pending} onClick={() => setConfirm(true)}>
        {c.disconnecting === toolkit ? "Disconnecting…" : "Disconnect " + name}
      </button>}
    </div>}
  </div>;
}

function Notices({ c }: { c: Connections }) {
  const auth = c.authorization;
  const error = c.authError || c.error || c.homeError;
  return <>
    {error && <div className={css.notice} role="alert">{error}
      {c.error && <button type="button" onClick={() => void c.refresh()} disabled={c.loading}>Retry</button>}
    </div>}
    {auth && <div className={css.notice} role="status">
      {auth.stage === "opening" ? "Starting sign-in…" : "Finish signing in to connect your account."}
      {auth.link && <a href={auth.link} target="_blank" rel="noopener noreferrer">Sign in <ArrowUpRight size={14} aria-hidden/></a>}
      <button type="button" onClick={c.cancel}>Stop waiting</button>
    </div>}
  </>;
}

function Gallery(props: Props) {
  const { connections: c, requestedApp } = props;
  const [view, setView] = useState<View>("Discover");
  const [search, setSearch] = useState(requestedApp ?? "");
  const [selected, select] = useState<string | undefined>(isSwiggyName(requestedApp ?? "") ? swiggy.toolkit : undefined);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const restore = useRef<{ toolkit: string; top: number } | null>(null);
  const query = search.trim();
  const connected = c.accounts.filter(app => app.connected && !isSwiggyName(app.toolkit));
  const CollectionIcon = view === "Connected" ? Compass : icons[view];
  const ready = !!c.updatedAt;
  const { discover, browse, featured, featuredError, featuredLoading, catalogSearch } = c;
  const fallback = !!featuredError || (featured && !featured.apps.length);
  const shortcutOnly = isSwiggyName(query);
  const remote = !shortcutOnly && view !== "Connected" && (!!query || view === "Browse all" || !!fallback);
  const current = remote && catalogSearch === query;
  const results = current ? c.catalog : null;
  const directory = appDirectory(c.accounts, featured?.apps, results?.apps)
    .filter(app => !isSwiggyName(app.toolkit) && !isSwiggyName(app.name));
  directory.splice(swiggy.rank, 0, swiggy);
  const selectedApp = selected && directory.find(app => app.toolkit === selected);
  const showingDetails = !!selectedApp;
  const visible = directory.filter(app => {
    if (view === "Connected" && !(app.connected || app.error)) return false;
    if (shortcutOnly) return app === swiggy;
    if (view !== "Discover" && view !== "Connected" && view !== "Browse all" && view !== app.category) return false;
    return matches(app, query) || results?.apps.some(hit => hit.toolkit === app.toolkit);
  });
  const loading = !shortcutOnly && ((!ready && !c.error) || (ready && remote && (!current || c.catalogLoading)) ||
    (view !== "Connected" && featuredLoading));

  useEffect(() => {
    if (ready && !shortcutOnly && !featured && !featuredError && !featuredLoading) void discover();
  }, [ready, shortcutOnly, featured, featuredError, featuredLoading, discover]);

  useEffect(() => {
    if (!ready || !remote || current || selectedApp) return;
    const timer = setTimeout(() => void browse(query), query ? 350 : 0);
    return () => clearTimeout(timer);
  }, [ready, remote, current, selectedApp, query, browse]);

  useLayoutEffect(() => {
    if (showingDetails) {
      back.current?.focus({ preventScroll: true });
      return;
    }
    const saved = restore.current;
    const list = scroller.current;
    if (!list) return;
    list.scrollTop = saved?.top ?? 0;
    if (saved) {
      const tile = list.querySelector<HTMLButtonElement>('[data-app="' + saved.toolkit + '"]');
      (tile ?? input.current)?.focus({ preventScroll: true });
      restore.current = null;
    }
  }, [showingDetails, view, query]);

  function changeView(next: View) {
    restore.current = null;
    select(undefined);
    setView(next);
    setSearch("");
  }

  return <div className={css.gallery} data-app-gallery="" onKeyDown={event => {
    if (event.key !== "Escape" || (!selectedApp && !search)) return;
    event.preventDefault();
    event.stopPropagation();
    if (selectedApp) select(undefined);
    else setSearch("");
  }}>
    <div className={css.layout}>
      <nav className={css.nav} aria-label="App collections">
        <label className={css.picker} data-active={view !== "Connected"}>
          <CollectionIcon size={17} aria-hidden/>
          <select aria-label="Browse app collections" value={view} onChange={event => changeView(event.target.value as View)}>
            {views.map(label => label === "Connected" ?
              <option key={label} value={label} disabled hidden>Browse apps</option> :
              <option key={label} value={label}>{label}</option>)}
          </select>
          <ChevronDown size={15} aria-hidden/>
        </label>
        {views.map((label, i) => {
          const Icon = icons[label];
          return <button key={label} type="button" aria-pressed={view === label}
            data-linked={label === "Connected"} data-category={i === 3} onClick={() => changeView(label)}>
            <Icon size={17} aria-hidden/>{label}
            {label === "Connected" && <span>{connected.length}</span>}
          </button>;
        })}
      </nav>
      <div className={css.main}>
        {selectedApp ? <button type="button" className={css.back} ref={back} onClick={() => select(undefined)}>
          <ArrowLeft size={17} aria-hidden/>Back to {query ? "results" : view}
        </button> : <div className={css.toolbar}>
          <div className={css.search}>
            <Search size={18} aria-hidden/>
            <input ref={input} aria-label="Search integrations" type="search" placeholder="Search apps or tasks"
              spellCheck={false} autoComplete="off" maxLength={150} value={search} onChange={e => {
                setSearch(e.target.value);
                if (view !== "Connected" && view !== "Browse all") setView("Discover");
              }}/>
            {search && <button type="button" aria-label="Clear search" onClick={() => { setSearch(""); input.current?.focus(); }}><X size={16}/></button>}
          </div>
          <button type="button" aria-label="Refresh apps" title="Refresh apps" className={css.refresh}
            disabled={c.loading || featuredLoading || c.catalogLoading} onClick={() => {
              void c.refresh();
              if (ready) void discover();
              if (ready && remote) void browse(query);
            }}><RefreshCw size={16} aria-hidden/></button>
        </div>}
        <Notices c={c}/>
        {selectedApp ? <div className={css.scroll}><Details key={selectedApp.toolkit} {...props} app={selectedApp}/></div> :
          <div className={css.scroll} ref={scroller}>
            {featuredError && !shortcutOnly && view !== "Connected" && <div role="alert" className={css.notice}>
              {featuredError}<button type="button" onClick={() => void discover()}>Retry featured apps</button>
            </div>}
            {visible.length === 1 && visible[0].signInUnavailable && <p className={css.notice}>{visible[0].signInUnavailable}</p>}
            <div className={css.grid} aria-label={query ? "Search results" : view} role="group">
              {visible.map(app => <Tile key={app.toolkit} app={app} c={c} open={() => {
                restore.current = { toolkit: app.toolkit, top: scroller.current?.scrollTop ?? 0 };
                select(app.toolkit);
              }}/>)}
              {loading && !visible.length && Array.from({ length: 6 }, (_, i) =>
                <span key={i} className={css.skeleton} aria-hidden/>)}
            </div>
            {current && c.catalogError ? <div className={css.notice} role="alert">
              {c.catalogError}<button type="button" onClick={() => void browse(query, results?.nextCursor)}>Retry search</button>
            </div> : loading ? <p className={css.progress} role="status">Looking for apps…</p> :
              !visible.length && !c.error && <div className={css.empty} role="status">
                <Search size={24} aria-hidden/>
                <p>{query ? "No matching apps. Try another name or task." :
                  view === "Connected" ? "You haven’t connected any apps yet." : "No apps available in this collection yet."}</p>
                <button type="button" className={css.primary} onClick={() => changeView("Browse all")}>Browse all apps</button>
              </div>}
            {results?.nextCursor && !c.catalogError && !loading && <button className={css.more}
              type="button" onClick={() => void browse(query, results.nextCursor)}>Load more apps</button>}
          </div>}
        <p className={css.note}>{selectedApp === swiggy || shortcutOnly
          ? "Quick links open in a new tab. Your Swiggy account stays separate."
          : "Review permissions before connecting. You can disconnect at any time."}</p>
      </div>
    </div>
  </div>;
}
