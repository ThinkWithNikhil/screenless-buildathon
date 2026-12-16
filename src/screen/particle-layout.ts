// Estimate only the board slot. The finished program chooses its own size.
export function reservation(question?: string | null) {
  const request = question?.split("\n", 1)[0] ?? "";
  if (/\b(youtube|videos?|gallery|photo album|web ?page)\b/i.test(request)) return "wide";
  if (/\b(compare|comparison|versus|vs)\b/i.test(request)) return "medium";
  if (/\b(timer|countdown|convert|calculate|how (much|many)|what time|time in|temperature|checklist)\b/i.test(request))
    return "small";
  return "medium";
}

// A slightly denser dusting near the perimeter makes the whole card legible
// against the horizon. There is no underlying fill, stroke or content mask.
export function cardPoints(width: number, height: number, count: number) {
  const points = new Float32Array(count * 2);
  if (!count || width <= 0 || height <= 0) return points;
  const inset = Math.min(8, width / 8, height / 8);
  const w = width - inset * 2, h = height - inset * 2;
  const radius = Math.min(24, w / 2, h / 2);
  let seed = 1937;
  const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const jitter = Math.min(6, Math.sqrt(w * h / count)) * .85;
  // Jitter a low-discrepancy sequence to avoid both large holes and a grid.
  // Pull a few grains toward the edge with a continuous falloff.
  function coordinate(t: number, length: number) {
    const value = (t % 1) * length + (noise() - .5) * Math.min(jitter, length);
    const p = length - Math.abs(length - Math.abs(value));
    const d = Math.min(p, length - p);
    const pull = .73 * d * Math.exp(-d / Math.min(16, length / 10));
    return p < length / 2 ? p - pull : p + pull;
  }
  for (let i = 0, n = 1; i < points.length; n++) {
    const x = coordinate(n * .754877666, w);
    const y = coordinate(n * .569840291, h);
    const dx = Math.max(0, radius - Math.min(x, w - x));
    const dy = Math.max(0, radius - Math.min(y, h - y));
    // Fold overshoot back around the corner. Dropping a point here would
    // shift every later index as the card grows, scattering the cloud.
    const distance = Math.hypot(dx, dy);
    const fold = distance > radius ? 2 * (distance - radius) / distance : 0;
    points[i++] = x + inset + (x < w/2 ? dx : -dx) * fold;
    points[i++] = y + inset + (y < h/2 ? dy : -dy) * fold;
  }
  return points;
}
