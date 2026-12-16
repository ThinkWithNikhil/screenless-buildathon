"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { cardPoints } from "./particle-layout";
import styles from "./stardust.module.css";

const revealMs = 265;

function ease(value: number) {
  const p = Math.min(1, Math.max(0, value));
  return p*p*(3 - 2*p);
}

// Store the last painted positions so an interrupted gathering, resize or
// correction can redirect the same grains without a second entrance.
type Field = { xy: Float32Array; width: number; height: number; painted: boolean; subtle: boolean };
type Props = { ready: boolean; revising: boolean };

export function Stardust({ ready, revising }: Props) {
  const surface = useRef<HTMLCanvasElement>(null);
  const field = useRef<Field | null>(null);
  const [settled, setSettled] = useState(ready);
  if (settled && !ready) setSettled(false);

  useLayoutEffect(() => {
    const canvas = surface.current;
    if (!canvas) {
      field.current = null;
      return;
    }
    const ctx = canvas.getContext("2d");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    let frame = 0, last = -Infinity, since = start;
    let from: Float32Array | undefined;
    let targets = new Float32Array(0);

    function draw(now: number) {
      const progress = ready ? Math.max(0, (now - start)/revealMs) : 0;
      if (ready && (progress >= 1 || reduced.matches || !ctx || !field.current)) {
        setSettled(true);
        return;
      }
      const active = field.current;
      if (!ctx || !active || document.hidden) return;
      if (!reduced.matches) frame = requestAnimationFrame(draw);
      if (!ready && now - last < 30) return;
      last = now;
      active.painted = true;
      const { width, height, xy, subtle } = active;
      const t = reduced.matches ? 0 : (now - start)/1000;
      const gathering = reduced.matches ? 0 : 1 - ease((now - since)/235);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#fffaf3";
      for (let i = 0; i < xy.length; i += 2) {
        const tx = targets[i], ty = targets[i+1];
        const u = tx/width, v = ty/height;
        // One quiet glimmer travels around the surface. Most grains stay
        // near their anchors so the rounded corners remain visible throughout.
        const radius = Math.hypot(u - .5, v - .5);
        // Hash the index independently of the two sampling strides. A
        // matching stride would make brightness track the x coordinate.
        const hash = Math.imul(i + 1, 0x9e3779b1);
        const depth = ((hash ^ (hash >>> 16)) & 0xffff) / 65536;
        const phase = i * 2.39996;
        const drift = t * (.8 + depth) + phase;
        const ripple = Math.max(0, Math.cos(t*1.92 - u*4.4 - v*1.5 - radius*3.2)) ** 6;
        const spread = .55 + depth * 1.35 + depth**7 * (4 + ripple * 5);
        const front = ready ? ease((progress - radius*.34 - depth*.06)/.7) : 0;
        const mix = ready ? 1 - front : gathering;
        const startX = from ? from[i] : tx + Math.cos(phase)*26*depth;
        const startY = from ? from[i+1] : ty + Math.sin(phase)*26*depth;
        const sway = ready ? front*(1-front)*18 : spread;
        const x = xy[i] = tx + (startX-tx)*mix + Math.cos(drift)*sway;
        const y = xy[i+1] = ty + (startY-ty)*mix + Math.sin(drift*1.41)*sway;
        const peak = Math.max(0, Math.sin(phase*2 + t*3.5)) ** 14;
        const shine = peak * (.24 + ripple*.76);
        const grain = subtle ? 1 : .8 + .79*(1-depth) + shine;
        ctx.globalAlpha = (1 - front) * (subtle ? .19 + .48*ripple : 1) *
          Math.min(1, .12 + (1-depth)*.41 + ripple*.19 + shine*.74);
        ctx.fillRect(x, y, grain, grain);
        if (shine > .72) {
          const r = 1 + (shine - .72) * (subtle ? 4 : 13);
          ctx.globalAlpha *= .55;
          ctx.fillRect(x + 1-r, y + .65, 2*r, .7);
          ctx.fillRect(x + .65, y + 1-r, .7, 2*r);
          ctx.globalAlpha *= .13;
          ctx.beginPath();
          ctx.arc(x + 1, y + 1, r*1.8, 0, Math.PI*2);
          ctx.fill();
        }
      }
    }

    function measure() {
      if (!canvas || !ctx) return;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return;
      const prev = field.current;
      const scale = Math.min(devicePixelRatio, 2, Math.sqrt(1_400_000 / (width * height)));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      const count = prev ? prev.xy.length / 2 :
        Math.min(revising ? 2200 : 6400, Math.max(1000, Math.round(width * height / 29)));
      targets = cardPoints(width, height, count);
      from = prev?.painted ? prev.xy : undefined;
      if (prev && from) {
        // Keep the cloud centered when the final card is taller than its ghost.
        for (let i = 0; i < from.length; i += 2) {
          from[i] += (width-prev.width)*.5;
          from[i+1] += (height-prev.height)*.5;
        }
      }
      // Keep an edit quiet through its fade, even after the pending flag clears.
      const subtle = ready ? !!prev?.subtle : revising;
      field.current = { xy: new Float32Array(count * 2), width, height, painted: false, subtle };
      since = performance.now();
      refresh();
    }
    function refresh() {
      cancelAnimationFrame(frame);
      last = -Infinity;
      frame = requestAnimationFrame(draw);
    }
    const observer = new ResizeObserver(() => {
      if (field.current?.width !== canvas.clientWidth || field.current?.height !== canvas.clientHeight) measure();
    });
    observer.observe(canvas);
    measure();
    if (ready && (!ctx || !field.current)) refresh();
    reduced.addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reduced.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [settled, ready, revising]);
  return settled ? null : <canvas ref={surface} className={styles.field} aria-hidden="true" data-ready={ready}/>;
}
