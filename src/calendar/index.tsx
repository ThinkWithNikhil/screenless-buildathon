"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import styles from "./calendar.module.css";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const fullDate = new Intl.DateTimeFormat("en", { dateStyle: "full" });
const monthName = new Intl.DateTimeFormat("en", { month: "long" });
const displayDate = new Intl.DateTimeFormat("en", { weekday: "long", month: "short", day: "numeric" });
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

// Local noon remains in the chosen day across daylight-saving transitions.
function localDate(year: number, month: number, day: number) {
  return new Date(year, month, day, 12);
}

function dayStamp(date: Date) {
  return localDate(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function todayStamp() {
  return dayStamp(new Date());
}

function watchToday(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function schedule() {
    clearTimeout(timer);
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    timer = setTimeout(schedule, midnight.getTime() - Date.now());
    refresh();
  }
  schedule();
  document.addEventListener("visibilitychange", schedule);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}

export function CalendarPanel({ initialDay, onPlan }: { initialDay?: Date; onPlan: (date: Date) => void }) {
  const today = useSyncExternalStore(watchToday, todayStamp, () => null);
  const [picked, setPicked] = useState<number | null>(() =>
    initialDay && Number.isFinite(initialDay.getTime()) ? dayStamp(initialDay) : null);
  const selection = picked ?? today;
  const activeDay = useRef<HTMLButtonElement>(null);
  const moving = useRef(false);
  useLayoutEffect(() => {
    if (moving.current) activeDay.current?.focus();
    moving.current = false;
  }, [selection]);

  if (selection === null) return null;
  const date = new Date(selection);
  const year = date.getFullYear();
  const month = date.getMonth();
  const first = localDate(year, month, 1).getDay();
  const monthLabel = monthName.format(date);
  const distance = today === null ? "" : relative.format(Math.round((selection - today) / 86_400_000), "day");

  function shiftMonth(step: number) {
    const lastDay = localDate(year, month + step + 1, 0).getDate();
    return localDate(year, month + step, Math.min(date.getDate(), lastDay));
  }

  function selectDay(next: Date) {
    moving.current = next.getTime() !== selection;
    setPicked(next.getTime());
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const jumps: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -date.getDay(), End: 6 - date.getDay(),
    };
    if (event.key === "PageUp" || event.key === "PageDown") {
      selectDay(shiftMonth((event.key === "PageUp" ? -1 : 1) * (event.shiftKey ? 12 : 1)));
    } else if (Object.hasOwn(jumps, event.key)) {
      selectDay(localDate(year, month, date.getDate() + jumps[event.key]));
    } else return;
    event.preventDefault();
  }

  return (
    <div className={styles.calendar}>
      <div className={styles.controls}>
        <p>{monthLabel} <span>{year}</span></p>
        <button type="button" aria-label="Previous month" onClick={() => setPicked(shiftMonth(-1).getTime())}>
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <button type="button" className={styles.today} onClick={() => setPicked(null)}>Today</button>
        <button type="button" aria-label="Next month" onClick={() => setPicked(shiftMonth(1).getTime())}>
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>
      <table role="grid" aria-label={monthLabel + " " + year} className={styles.month}>
        <thead>
          <tr>{weekdays.map(day => <th key={day} scope="col" abbr={day}>{day.slice(0, 3)}</th>)}</tr>
        </thead>
        <tbody>
          {Array.from({ length: 6 }, (_, week) => (
            <tr key={week}>
              {weekdays.map((name, index) => {
                const day = localDate(year, month, week * 7 + index + 1 - first);
                const active = day.getTime() === selection;
                return (
                  <td key={name} aria-selected={active}>
                    <button
                      type="button" ref={active ? activeDay : null}
                      tabIndex={active ? 0 : -1} aria-label={fullDate.format(day)}
                      aria-current={day.getTime() === today ? "date" : undefined}
                      className={day.getMonth() !== month ? styles.adjacent : undefined}
                      onKeyDown={navigate} onClick={() => selectDay(day)}
                    >
                      <span>{day.getDate()}</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className={styles.summary}>
        <p role="status" aria-atomic="true">
          {displayDate.format(date)}
          {distance && <span>{distance.charAt(0).toUpperCase() + distance.slice(1)}</span>}
        </p>
        <button type="button" onClick={() => onPlan(date)}>
          Plan day <ArrowUpRight size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
