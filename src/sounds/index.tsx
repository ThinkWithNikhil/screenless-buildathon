"use client";

import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { CloudRain, LoaderCircle, Pause, Play, Trees, Volume2, VolumeX, Waves } from "lucide-react";
import { createPlayer, tracks, type Track } from "./player";
import { createSynth } from "./synth";
import css from "./sounds.module.css";

export type { Track } from "./player";

export function useSounds(owner: string) {
  const player = useMemo(() => createPlayer(owner, createSynth), [owner]);
  const state = useSyncExternalStore(player.subscribe, player.getSnapshot, player.getServerSnapshot);
  return { ...player.actions, ...state, name: tracks[state.track] };
}

export type SoundController = ReturnType<typeof useSounds>;
const icons = { ocean: Waves, rain: CloudRain, forest: Trees };

export function Volume({ sounds }: { sounds: SoundController }) {
  const percent = Math.round(sounds.volume * 100);
  const level = percent + "%";
  const Speaker = percent ? Volume2 : VolumeX;
  return (
    <label className={css.volume}>
      <Speaker size={18} strokeWidth={1.65} aria-hidden />
      <span className={css.scale} style={{ "--level": level } as CSSProperties}>
        <input type="range" min="0" max="100" value={percent}
          aria-label="Ambient volume" aria-valuetext={level}
          onPointerUp={event => event.currentTarget.blur()}
          onChange={e => sounds.setVolume(e.currentTarget.valueAsNumber / 100)} />
      </span>
      <span className={css.value} aria-hidden>{level}</span>
    </label>
  );
}

export function SoundsPanel({ sounds }: { sounds: SoundController }) {
  const { playing, track, endsAt, stopAfter } = sounds;
  const durations = [0, 15, 30, 60];
  if (!durations.includes(stopAfter)) durations.push(stopAfter);

  function play(id: Track) {
    sounds.select(id);
    if (!playing || id === track) void sounds.toggle();
  }

  return (
    <div className={css.panel}>
      <div className={css.list}>
        {(Object.keys(tracks) as Track[]).map(id => {
          const active = id === track && playing;
          const Icon = icons[id];
          return (
            <button
              key={id} type="button" disabled={sounds.busy}
              aria-label={`${active ? "Pause" : "Play"} ${tracks[id]}`}
              className={css.row} aria-current={id === track}
              onClick={() => play(id)}
            >
              <Icon size={21} strokeWidth={1.7} aria-hidden />
              {tracks[id]}
              <span className={css.control} aria-hidden>
                {id === track && sounds.busy ? <LoaderCircle className={css.spinner} size={17} />
                  : active ? <Pause size={15} fill="currentColor" />
                  : <Play size={15} fill="currentColor" />}
              </span>
            </button>
          );
        })}
      </div>
      <Volume sounds={sounds} />
      <div className={css.label}>
        Stop after
        {endsAt && <span role="status">Ends at {new Date(endsAt).toLocaleTimeString([], {
          hour: "numeric", minute: "2-digit",
        })}</span>}
      </div>
      <div className={css.choices} role="group" aria-label="Stop after">
        {durations.map(minutes => (
          <button type="button" key={minutes} aria-pressed={stopAfter === minutes}
            onClick={() => sounds.setStopAfter(minutes)}>
            {minutes ? `${minutes} min` : "Off"}
          </button>
        ))}
      </div>
    </div>
  );
}
