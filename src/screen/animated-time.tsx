"use client";

import { useLayoutEffect, useRef } from "react";
import styles from "./animated-time.module.css";

const timing = { duration: 280, easing: "cubic-bezier(.23,.8,.28,1)" };

export function AnimatedTime({ value }: { value: string }) {
  const row = useRef<HTMLSpanElement>(null);
  const previous = useRef(value);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = value;
    const face = row.current;
    if (!face?.firstElementChild || !before || before === value || !face.animate || document.hidden ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const animations: Animation[] = [];
    // Match places from the right so adding an hour digit never renumbers minutes.
    const shift = value.length - before.length;
    if (shift) {
      const offset = face.firstElementChild.getBoundingClientRect().width * shift / 2;
      animations.push(face.animate([{ transform: `translateX(${-offset}px)` }, { transform: "none" }], timing));
    }
    Array.from(face.children).forEach((slot, index) => {
      const old = before[index - shift];
      if (value[index] === old || value[index] === ":") return;
      const [incoming, outgoing] = slot.children;
      if (old) {
        outgoing.textContent = old;
        animations.push(outgoing.animate([
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "translateY(-.16em)" },
        ], { ...timing, duration: 200 }));
      }
      animations.push(incoming.animate([
        { opacity: 0, transform: "translateY(.16em)" },
        { opacity: 1, transform: "none" },
      ], timing));
    });
    return () => animations.forEach(animation => animation.cancel());
  }, [value]);

  return (
    <>
      <span className={styles.accessible}>{value}</span>
      <span aria-hidden="true" ref={row} className={styles.face}>
        {Array.from(value, (digit, i) => digit === ":" ? (
          <span className={styles.colon} key={value.length - i}>:</span>
        ) : (
          <span className={styles.place} key={value.length - i}>
            <span>{digit}</span><span className={styles.previous} />
          </span>
        ))}
      </span>
    </>
  );
}
