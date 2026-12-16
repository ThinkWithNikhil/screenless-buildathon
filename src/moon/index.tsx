"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { diameter, drawDisc } from "./disc";
import { moonPhase, upcomingPhases } from "./phase";
import styles from "./moon.module.css";

export { moonPhase };

function minute() {
  return Math.floor(Date.now() / 60000) * 60000;
}

function subscribe(update: () => void) {
  const timer = setInterval(update, 60000);
  document.addEventListener("visibilitychange", update);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", update);
  };
}

export function Moon({ date, size }: { date: Date; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const timestamp = Math.floor(date.getTime() / 60000) * 60000;
  useEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context) return;
    const { sunZ, longitude } = moonPhase(new Date(timestamp));
    const surface = context.createImageData(diameter, diameter);
    drawDisc(surface.data, sunZ, longitude < 180);
    context.putImageData(surface, 0, 0);
  }, [timestamp]);

  return (
    <canvas ref={ref} className={styles.moon} width={diameter} height={diameter}
      style={{ width: size }} aria-hidden="true" />
  );
}

export function MoonPanel({ hour24 }: { hour24?: boolean }) {
  const now = useSyncExternalStore(subscribe, minute, () => null);
  const [preview, setPreview] = useState<Date | null>(null);
  if (now === null) return null;
  const selected = preview ?? new Date(now);
  const { name, illumination } = moonPhase(selected);
  const dates = upcomingPhases(new Date(now));
  const shortDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat("en", {
    hour: "numeric", minute: "2-digit", hourCycle: hour24 ? "h23" : "h12",
  });

  function step(days: number) {
    const next = new Date(selected);
    next.setDate(next.getDate() + days);
    setPreview(next.getTime() === now ? null : next);
  }

  return (
    <section className={styles.panel}>
      <div className={styles.stage}>
        <button type="button" aria-label="Previous day" onClick={() => step(-1)}>
          <ChevronLeft size={20} aria-hidden />
        </button>
        <Moon date={selected} size={168} />
        <button type="button" aria-label="Next day" onClick={() => step(1)}>
          <ChevronRight size={20} aria-hidden />
        </button>
      </div>
      <div className={styles.summary} role="status" aria-atomic="true">
        <p>{name}</p>
        <span>
          {preview ? preview.toLocaleDateString("en", { dateStyle: "medium" }) : "Today"}
          {" · "}{illumination}% illuminated
        </span>
      </div>
      <div className={styles.heading}>
        <h3>Upcoming phases</h3>
        {preview && <button type="button" onClick={() => setPreview(null)}>Back to today</button>}
      </div>
      <div className={styles.list}>
        {dates.map(({ name: label, date }) => {
          const active = preview !== null && Math.abs(preview.getTime() - date.getTime()) < 1000;
          return (
            <button key={label} type="button" aria-pressed={active}
              onClick={() => setPreview(active ? null : date)}>
              <Moon date={date} size={23} />
              <span>{label}</span>
              <time dateTime={date.toISOString()}>
                {shortDate.format(date)}
                <span>{time.format(date)}</span>
              </time>
            </button>
          );
        })}
      </div>
      <p className={styles.caption}>Estimated times in your local time zone</p>
    </section>
  );
}
