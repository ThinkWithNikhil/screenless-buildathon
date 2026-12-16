"use client";

import { ArrowUpRight, FileMusic } from "lucide-react";
import { useRef, useState } from "react";
import { readListeningHistory, spotifyLink, type ListeningRecap } from "./listening-history";
import css from "./spotify-history.module.css";

function amount(count: number, label: string) {
  return count.toLocaleString() + " " + label + (count === 1 ? "" : "s");
}

export function SpotifyHistory() {
  const input = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const [recap, setRecap] = useState<ListeningRecap>();
  const [view, setView] = useState<"tracks" | "artists">("tracks");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function read(file: File) {
    setBusy(true);
    setRecap(undefined);
    setError("");
    setView("tracks");
    try { setRecap(await readListeningHistory(file)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t read your history."); }
    finally { setBusy(false); }
  }

  return <div className={css.history}>
    <input type="file" hidden accept=".json,application/json" aria-label="Spotify listening history" ref={input}
      onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void read(file);
      }}/>
    <div className={css.actions}>
      <button type="button" className={css.choose} disabled={busy} ref={choose} onClick={() => input.current?.click()}>
        <FileMusic size={16} aria-hidden/>
        {busy ? "Reading history…" : recap ? "Change file" : "Choose history file"}
      </button>
      {recap && <button type="button" className={css.clear} onClick={() => {
        setRecap(undefined);
        choose.current?.focus();
      }}>Clear recap</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    <p role="status">{recap ? amount(recap.songs, "song") + " · " + amount(recap.plays, "play") :
      "See your top tracks and artists from a Spotify listening history JSON file."}</p>
    {recap && <>
      <div className={css.views} role="group" aria-label="Most played">
        <button type="button" aria-pressed={view === "tracks"} onClick={() => setView("tracks")}>Top tracks</button>
        <button type="button" aria-pressed={view === "artists"} onClick={() => setView("artists")}>Top artists</button>
      </div>
      <ol className={css.list} aria-label={view === "tracks" ? "Top tracks" : "Top artists"}>
        {recap[view].map((row, i) => <li key={view + i}>
          <a href={spotifyLink(row)} target="_blank" rel="noopener noreferrer">
            <span aria-hidden>{i + 1}</span>
            <span className={css.names}>
              <bdi>{row.name}</bdi>
              {row.artist && <bdi>{row.artist}</bdi>}
            </span>
            <span>{amount(row.plays, "play")}</span>
            <ArrowUpRight size={14} aria-hidden/><span className="sl-sr">Open in Spotify</span>
          </a>
        </li>)}
      </ol>
    </>}
    <p>Your file stays on this device. Closing this view clears the recap.</p>
  </div>;
}
