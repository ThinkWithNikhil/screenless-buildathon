import { useEffect, useMemo, useRef, useState } from "react";
import { Check, History, Link2, LoaderCircle, RefreshCw, Trash2, X } from "lucide-react";
import { useStore } from "zustand";
import type { Workspace } from "@/workspace/use-workspace";
import { useHost } from "./context";
import { createSpaceIndex, groupSpaces } from "./space-index";

export function useSpaceIndex(owner: string, { board }: Workspace) {
  const index = useMemo(() => createSpaceIndex(owner), [owner]);
  const { entries, issue } = useStore(index.store);
  useEffect(() => {
    index.load();
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === index.key) index.load();
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [index]);
  useEffect(() => index.remember(board), [board, index]);
  return { entries, issue, forget: index.forget };
}

function CardMap({ count, minutes }: { count?: number; minutes?: number }) {
  return <span aria-hidden className="sl-space-map" data-count={count}>
    {count ? Array.from({ length: count }, (_, i) => <i key={i}/>) :
      minutes === undefined ? <History size={18}/> :
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round">
        <circle cx="12" cy="12" r="10" opacity=".65"/>
        <path d="M12 12V7.7" strokeWidth="2" transform={"rotate(" + minutes / 2 + " 12 12)"}/>
        <path d="M12 12V4.7" strokeWidth="1.45" transform={"rotate(" + minutes % 60 * 6 + " 12 12)"}/>
      </svg>}
  </span>;
}

export function SpaceReference() {
  const { workspace: { reference, linkSpace } } = useHost();
  if (!reference) return null;
  const description = "Next question uses the latest answer from " + reference.name;
  return <button type="button" className="sl-space-reference" title={description + " · Remove"}
    aria-label={"Remove reference. " + description} onClick={() => linkSpace(null)}>
    <Link2 size={16} aria-hidden/>
    <span><small>Latest answer for next question</small><bdi className="sl-truncate">{reference.name}</bdi></span>
    <X size={15} aria-hidden/>
  </button>;
}

export function RecentSpaces() {
  const { workspace: w, spaces, close, voice, settings: { prefs }, focus } = useHost();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const previousRow = useRef<HTMLElement | null>(null);
  const pending = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => groupSpaces(w.threads, prefs.hour24), [w.threads, prefs.hour24]);
  const { refreshThreads } = w;
  useEffect(() => {
    const dialog = list.current?.closest("dialog");
    const abort = () => pending.current?.abort();
    dialog?.addEventListener("close", abort);
    void refreshThreads();
    return () => {
      dialog?.removeEventListener("close", abort);
      abort();
    };
  }, [refreshThreads]);
  useEffect(() => {
    if (confirm) cancel.current?.focus({ preventScroll: true });
    else if (previousRow.current) {
      const row = previousRow.current;
      previousRow.current = null;
      (row.isConnected ? row : list.current)?.querySelector<HTMLButtonElement>("button.sl-icon:last-child")?.focus();
    }
  }, [confirm]);
  useEffect(() => {
    if (w.error) list.current?.closest("dialog")?.querySelector(".sl-notice")?.scrollIntoView({ block: "nearest" });
  }, [w.error]);

  async function restore(id: string) {
    voice.cancel();
    setConfirm(null);
    setOpening(id);
    pending.current?.abort();
    const request = pending.current = new AbortController();
    const restored = await w.openThread(id, request.signal);
    if (pending.current !== request) return;
    pending.current = null;
    setOpening(null);
    if (restored && !request.signal.aborted) {
      focus(null);
      close();
    }
  }
  async function remove(id: string) {
    setDeleting(true);
    if (await w.deleteThread(id)) {
      spaces.forget(id);
      setConfirm(null);
    }
    setDeleting(false);
  }

  const disabled = deleting || (opening !== null && w.loading);
  return <div className="sl-spaces" ref={list} onKeyDown={event => {
    if (confirm && !deleting && event.key === "Escape") {
      event.preventDefault();
      setConfirm(null);
    }
  }}>
    <button className="sl-icon sl-space-refresh" onClick={() => { setConfirm(null); void refreshThreads(); }}
      aria-label="Refresh spaces" disabled={w.listing || disabled}>
      <RefreshCw size={16} className={w.listing ? "sl-spin" : ""}/>
    </button>
    {!groups.length && <div className="sl-space-empty" role="status">
      {w.listing ? "Loading spaces…" : w.error ? "Refresh to try again." : "No saved spaces yet."}
    </div>}
    {groups.map(([label, slots]) => <section key={label} aria-label={label}>
      <h3>{label}</h3>
      <div className="sl-group">{slots.map(({ id, time, iso, minutes }) => {
        const entry = spaces?.entries.find(item => item.id === id);
        const active = w.threadId === id;
        const name = [entry?.heading, label, time].filter(Boolean).join(", ");
        const timestamp = time ? <time dateTime={iso}>{time}</time> : "Saved space";
        return <div key={id} className="sl-history-row">
          {confirm === id ? <div className="sl-item sl-deletion">
            <span>{deleting ? "Deleting…" : "Delete this space?"}</span>
            {/* A second tap at the original trash icon should only cancel. */}
            <button className="sl-delete-space" disabled={deleting} onClick={() => void remove(id)}>Delete</button>
            <button ref={cancel} disabled={deleting} onClick={() => setConfirm(null)}>Cancel</button>
          </div> : <>
            <button className="sl-item" onClick={() => void restore(id)} disabled={disabled}
              aria-current={active || undefined} aria-busy={opening === id && w.loading}>
              <CardMap count={entry?.count} minutes={minutes}/>
              <span className="sl-space-name">
                <span className="sl-truncate" dir="auto">{entry?.heading || timestamp}</span>
                {entry && <small>{entry.heading && <>{timestamp} · </>}{entry.count} {entry.count === 1 ? "card" : "cards"}</small>}
              </span>
              {opening === id && w.loading ? <LoaderCircle className="sl-spin" size={16} aria-label="Restoring"/> :
                active && <Check size={16} aria-label="Current space"/>}
            </button>
            {!active && <button type="button" className="sl-icon" disabled={disabled || w.loading || w.busy}
              title="Use latest answer for your next question" aria-pressed={w.reference?.id === id}
              aria-label={"Use latest answer for your next question, " + name} onClick={() => {
                voice.cancel();
                w.linkSpace(w.reference?.id === id ? null : { id, name: entry?.heading || name });
                close();
              }}><Link2 size={17}/></button>}
            <button className="sl-icon" disabled={disabled} onClick={event => {
              if (!event.detail) previousRow.current = event.currentTarget.parentElement;
              setConfirm(id);
            }}
              aria-label={"Delete space, " + name}><Trash2 size={16}/></button>
          </>}
        </div>;
      })}</div>
    </section>)}
    {spaces?.issue && <p className="sl-note" role="status">This browser couldn’t save recent card titles.</p>}
  </div>;
}
