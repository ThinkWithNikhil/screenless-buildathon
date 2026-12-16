"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, FileUp, Search, Trash2 } from "lucide-react";
import { useHost } from "@/screen/context";
import { itemKey, type SavedItem } from "./data";
import { createSavedStore } from "./store";
import { previewImport, type Preview } from "./import";
import css from "./saved.module.css";

export type { SavedItem } from "./data";
export type Saved = ReturnType<typeof useSaved>;

export function useSaved(owner: string) {
  const store = useMemo(() => createSavedStore(owner), [owner]);
  const data = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { owner, ...data, ...store.actions };
}

export function SavedPanel({ initialQuery = "" }: { initialQuery?: string } = {}) {
  const { saved } = useHost();
  return <Library key={saved.owner} saved={saved} initialQuery={initialQuery}/>;
}

function Library({ saved, initialQuery }: { saved: Saved; initialQuery: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirm, setConfirm] = useState("");
  const [query, setQuery] = useState(initialQuery);
  const [limit, setLimit] = useState(20);
  const { items, sharing, error } = saved;
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? items.filter(item => [item.title, item.kind, item.detail]
      .some(part => part?.toLowerCase().includes(term))) : items;
  }, [items, query]);

  async function choose(file: File) {
    setMessage("");
    setBusy(true);
    setConfirm("");
    try {
      setPreview(await previewImport(file, items));
    } catch (error) {
      setMessage(error instanceof SyntaxError ? "Couldn’t read the JSON. Check the file and try again." :
        error instanceof Error && error.name === "Error" ? error.message : "Couldn’t read that file. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function deletion(item?: SavedItem) {
    const key = item ? itemKey(item) : "all";
    const label = item ? "Remove " + item.title : "Clear library";
    if (confirm !== key) return <button aria-label={label} className={item ? "sl-icon" : css.clear}
      onClick={() => { setMessage(""); setConfirm(key); }}>
      {item ? <Trash2 size={15} aria-hidden/> : label}
    </button>;
    return <div className={css.confirm}>
      <button onClick={() => setConfirm("")}>Cancel</button>
      <button className={css.clear} onClick={() => {
        if (item ? saved.remove(item) : saved.clear()) {
          if (!item) { setQuery(""); setPreview(undefined); }
          setConfirm("");
        }
      }}>{item ? "Remove" : "Clear all items"}</button>
    </div>;
  }

  return <>
    <p className="sl-note">Saved in this browser. Import a list or save something from an answer.</p>
    <input aria-label="Import saved items" type="file" hidden ref={input} accept=".csv,.json,.geojson"
      onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void choose(file);
      }}/>
    {preview ? <div className={css.preview}>
      <strong>{preview.format}</strong>
      <p>{preview.items.slice(0, 3).map(i => i.title).join(" · ")}{preview.items.length > 3 && " …"}</p>
      {preview.skipped > 0 && <p>{preview.skipped} skipped due to duplicates, invalid entries or the 2,000 item limit.</p>}
      {sharing && <p>New items can match your requests while sharing is on.</p>}
      <div className={css.confirm}>
        <button onClick={() => setPreview(undefined)}>Cancel</button>
        <button onClick={() => {
          if (!saved.add(preview.items)) return;
          setMessage("Import complete.");
          setPreview(undefined); setQuery(""); setLimit(20);
        }}>Add {preview.items.length} {preview.items.length === 1 ? "item" : "items"}</button>
      </div>
    </div> : <div className="sl-group">
      <button className="sl-item" disabled={busy} onClick={() => input.current?.click()}>
        <FileUp className="sl-badge" size={19} aria-hidden/>
        <span className="sl-item-label">{busy ? "Reading file…" : "Import a file"}<small>CSV or JSON · up to 5 MB</small></span>
      </button>
      <details className={css.formats}>
        <summary>Supported exports</summary>
        <p>CSV from Google Maps saved lists, Netflix viewing history, Goodreads books, Strava activities or Uber trips.</p>
        <p>Google Maps saved places GeoJSON, a Google Photos metadata JSON, Instagram saved posts JSON or Spotify listening history JSON.</p>
        <p>For your own CSV, use a Title column. Add Kind, Detail and URL (HTTPS) if useful. Use English column names.</p>
        <p>Unzip the export first. Review new items before adding them. The library holds up to 2,000 items.</p>
      </details>
    </div>}
    {error && <p className="sl-note" role="alert">{error}</p>}
    {message && <p className="sl-note" role="status">{message}</p>}
    {items.length > 0 && <>
      <div className="sl-group">
        <button className="sl-item" role="switch" aria-checked={sharing} onClick={() => saved.setSharing(!sharing)}>
          <span className="sl-item-label">Use saved items in answers</span>
          <span className="sl-switch" aria-hidden/>
        </button>
      </div>
      <p className="sl-note">When you ask about your library, share up to five matching titles, categories and notes with the AI. Answers may stay in your history after you clear this library.</p>
      <label className={css.search}>
        <Search size={16} aria-hidden/>
        <input aria-label="Search saved items" type="search" placeholder="Search saved items" value={query} maxLength={160}
          onChange={e => { setQuery(e.target.value); setLimit(20); setConfirm(""); }}/>
      </label>
      <div className={css.rows}>
        {filtered.slice(0, limit).map(item => <div className={css.row} key={itemKey(item)}>
          <div>
            {item.url ? <a href={item.url} target="_blank" rel="noreferrer noopener">
              {item.title} <ArrowUpRight size={13} aria-hidden/>
            </a> : <span>{item.title}</span>}
            <small>{[item.kind, item.detail, item.url && new URL(item.url).hostname].filter(Boolean).join(" · ")}</small>
          </div>
          {deletion(item)}
        </div>)}
        {!filtered.length && <p className="sl-note">No saved items match.</p>}
      </div>
      {filtered.length > limit && <button className="sl-action" onClick={() => setLimit(limit + 20)}>Show more</button>}
    </>}
    {(items.length > 0 || error) && <div className={css.actions}>
      <span>{items.length} {items.length === 1 ? "item" : "items"}</span>{deletion()}
    </div>}
  </>;
}
