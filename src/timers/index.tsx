"use client";

import { memo, useId, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronDown, Pause, Play, RotateCcw, X } from "lucide-react";
import { createTimerStore, type TimerItem } from "./store";
import styles from "./timers.module.css";

export type { TimerItem } from "./store";
export type TimerController = ReturnType<typeof useTimers>;

export function useTimers(ownerId: string) {
  const store = useMemo(() => createTimerStore(ownerId), [ownerId]);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return useMemo(() => ({ ...state, ...store.actions }), [state, store]);
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

export function formatTimer(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours || null, pad(minutes), pad(seconds % 60)].filter(value => value !== null).join(":");
}

function status(timer: TimerItem, hour24?: boolean) {
  switch (timer.status) {
    case "paused": return "Paused";
    case "finished": return "Finished";
    case "missed": return "Missed";
    case "running":
      return "Ends " + new Date(timer.deadline!).toLocaleTimeString([], {
        hour: hour24 ? "2-digit" : "numeric",
        minute: "2-digit",
        hourCycle: hour24 === undefined ? undefined : hour24 ? "h23" : "h12",
        weekday: timer.remainingSeconds >= 86400 ? "short" : undefined,
      });
  }
}

type TimerProps = { timers: TimerController; className?: string };

function Dial({ timers, timer }: TimerProps & { timer: TimerItem }) {
  const id = useId();
  const running = timer.status === "running";
  const paused = timer.status === "paused";
  const action = running ? "Pause" : paused ? "Resume" : "Restart";
  const handleClick = running ? timers.pause : paused ? timers.resume : timers.restart;
  const Icon = running ? Pause : paused ? Play : RotateCcw;
  const remaining = timer.remainingSeconds / timer.durationSeconds;

  return (
    <button
      type="button"
      className={styles.dial}
      aria-label={`${action} ${timer.name}`}
      title={action}
      onClick={() => handleClick(timer.id)}
    >
      <svg width="48" height="48" viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="currentColor" />
            <stop offset="1" stopColor="var(--dial-end)" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="21" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" />
        {remaining > 0 && (
          <circle
            className={styles.progress}
            cx="24" cy="24" r="21" stroke={`url(#${id})`} strokeWidth="2.5"
            strokeLinecap="round" transform="rotate(-90 24 24)" pathLength="1"
            strokeDasharray="1" strokeDashoffset={1 - remaining}
          />
        )}
      </svg>
      <Icon size={running || paused ? 15 : 18} fill={running || paused ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

const units = [
  { name: "Hours", factor: 3600, count: 100 },
  { name: "Minutes", factor: 60, count: 60 },
  { name: "Seconds", factor: 1, count: 60 },
];
const presets = [5, 15, 25, 60];

// The live timer list updates every second. Keep the native pickers independent.
const DurationPicker = memo(function DurationPicker({ start }: Pick<TimerController, "start">) {
  const [duration, setDuration] = useState(25 * 60);
  const parts = units.map(({ factor, count }) => Math.floor(duration / factor) % count);

  function begin() {
    const label = parts.map((value, i) => value ? value + ["h", "m", "s"][i] : "").filter(Boolean).join(" ");
    start(duration === 25 * 60 ? "Focus" : label + " timer", duration);
  }

  return (
    <div className={styles.picker}>
      <div className={styles.duration} role="group" aria-label="Timer duration">
        {units.map(({ name, factor, count }, index) => (
          <label key={name} className={styles.unit}>
            <span aria-hidden="true" className={styles.digits}>{pad(parts[index])}</span>
            <span aria-hidden="true" className={styles.unitName}>{name}<ChevronDown size={12} /></span>
            <select aria-label={name} value={parts[index]} onChange={event => {
              const change = Number(event.currentTarget.value) - parts[index];
              setDuration(duration + change * factor);
            }}>
              {Array.from({ length: count }, (_, value) =>
                <option key={value} value={value}>{pad(value)}</option>
              )}
            </select>
          </label>
        ))}
      </div>
      <div className={styles.presets} role="group" aria-label="Quick durations">
        {presets.map(minutes => (
          <button type="button" key={minutes}
            aria-pressed={duration === minutes * 60}
            onClick={() => setDuration(minutes * 60)}>
            {minutes === 60 ? "1 hr" : minutes + " min"}
          </button>
        ))}
      </div>
      <button type="button" className={styles.start} disabled={!duration} onClick={begin}>
        <Play size={13} fill="currentColor" aria-hidden="true" />
        Start timer
      </button>
    </div>
  );
});

export function TimersPanel({ timers, hour24, className = "" }: TimerProps & { hour24?: boolean }) {
  return (
    <section aria-label="Timers" className={`${styles.panel} ${className}`}>
      <DurationPicker start={timers.start} />
      {timers.error && <p role="alert" className={styles.error}>{timers.error}</p>}
      <p className={styles.note}>Keep this tab visible for alerts. Timers are saved on this device.</p>
      {timers.items.length > 0 && (
        <ul className={styles.list}>
          {timers.items.map(timer => (
            <li key={timer.id} className={styles.row}>
              <Dial timer={timer} timers={timers} />
              <div className={styles.details}>
                <span className={styles.name} title={timer.name}>{timer.name}</span>
                <span className={styles.caption}>{status(timer, hour24)}</span>
              </div>
              <span className={styles.countdown} role="timer" aria-label={timer.name}>
                {formatTimer(timer.remainingSeconds)}
              </span>
              {timer.remainingSeconds > 0 && (
                <button type="button" className={styles.action}
                  title="Restart" aria-label={`Restart ${timer.name}`} onClick={() => timers.restart(timer.id)}>
                  <RotateCcw size={17} aria-hidden="true" />
                </button>
              )}
              <button type="button" className={styles.action}
                title="Remove" aria-label={`Remove ${timer.name}`} onClick={() => timers.cancel(timer.id)}>
                <X size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
