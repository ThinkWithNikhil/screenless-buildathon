// Jean Meeus, Astronomical Algorithms, 2nd ed., chapters 25, 47 and 48.
// Truncated to the largest periodic corrections for a contemporary calendar.
const day = 86_400_000;
const epoch = Date.UTC(2000, 0, 1, 12);
const radians = Math.PI / 180;
const wrap = (degrees: number) => ((degrees % 360) + 360) % 360;

// Multipliers for elongation, solar anomaly, lunar anomaly and latitude
// argument, then the amplitude of the longitude correction in millionths of a degree.
const terms = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314],
  [0, 0, 2, 0, 213618], [0, 1, 0, 0, -185116], [0, 0, 0, 2, -114332],
  [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066], [2, 0, 1, 0, 53322],
  [2, -1, 0, 0, 45758], [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528],
  [0, 0, 1, -2, 10980], [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034],
  [4, 0, -2, 0, 8548], [2, 1, -1, 0, -7888], [2, 1, 0, 0, -6766],
  [1, 0, -1, 0, -5163], [1, 1, 0, 0, 4987], [2, -1, 1, 0, 4036],
  [2, 0, 2, 0, 3994], [4, 0, 0, 0, 3861], [2, 0, -3, 0, 3665],
  [0, 1, -2, 0, -2689], [2, 0, -1, 2, -2602], [2, -1, -2, 0, 2390],
];

const major = ["New moon", "First quarter", "Full moon", "Last quarter"];
const between = ["Waxing crescent", "Waxing gibbous", "Waning gibbous", "Waning crescent"];

export function moonPhase(date: Date) {
  if (!Number.isFinite(date.getTime())) throw new RangeError("Invalid lunar date");
  // Approximate TT − UTC for modern dates. All angles in the series use radians.
  const t = (date.getTime() - epoch + 69_184) / (day * 36525);
  const d = (297.850192 + t * (445267.111403 - 0.001882 * t)) * radians;
  const m = (357.529109 + t * (35999.050291 - 0.000154 * t)) * radians;
  const l = (134.963396 + t * (477198.867506 + 0.008741 * t)) * radians;
  const f = (93.272095 + t * (483202.017523 - 0.003654 * t)) * radians;
  const meanMoon = 218.316448 + t * (481267.881234 - 0.001579 * t);
  const e = 1 - t * (0.002516 + 0.0000074 * t);
  const { sin, cos } = Math;
  let correction = 3958 * sin((119.75 + 131.849 * t) * radians) +
    1962 * sin(meanMoon * radians - f) + 318 * sin((53.09 + 479264.29 * t) * radians);
  for (const [a, b, c, h, amplitude] of terms) {
    correction += amplitude * (b ? e : 1) * sin(a * d + b * m + c * l + h * f);
  }
  const sun = 280.46646 + t * (36000.76983 + 0.0003032 * t) - 0.00569 +
    (1.914602 - 0.004817 * t) * sin(m) + 0.019993 * sin(2 * m) + 0.000289 * sin(3 * m);
  const longitude = wrap(meanMoon + correction / 1e6 - sun);
  const latitude = radians * (5.128122 * sin(f) + 0.280602 * sin(l + f) +
    0.277693 * sin(l - f) + 0.173237 * sin(2 * d - f) + 0.055413 * sin(2 * d - l + f) +
    0.046271 * sin(2 * d - l - f) + 0.032573 * sin(2 * d + f));
  const distance = 385001 - 20905 * cos(l) - 3699 * cos(2 * d - l) - 2956 * cos(2 * d);
  const cosine = cos(longitude * radians) * cos(latitude);
  // Include the Sun's finite distance, so the quarter phases can exceed 50%.
  const offset = distance / (149_598_000 * (1 - 0.0167 * cos(m)));
  const sunZ = (offset - cosine) / Math.sqrt(1 + offset * offset - 2 * offset * cosine);
  const quadrant = Math.floor(longitude / 90);
  const nearest = Math.round(longitude / 90);
  // Display the major phase for roughly one day, centered on the event.
  const name = Math.abs(longitude - 90 * nearest) <= 6.1 ? major[nearest % 4] : between[quadrant];
  return { name, illumination: Math.round(50 * (1 + sunZ)), longitude, sunZ };
}

/** Next four quarter crossings. Use UTC for the orbit and format only at display time. */
export function upcomingPhases(now: Date) {
  const { longitude } = moonPhase(now);
  const msPerDegree = day * 29.530589 / 360;
  return Array.from({ length: 4 }, (_, i) => {
    const quarter = Math.floor(longitude / 90) + i + 1;
    const target = 90 * quarter;
    let time = now.getTime() + (target - longitude) * msPerDegree;
    for (let step = 0; step < 7; step++) {
      const error = wrap(target - moonPhase(new Date(time)).longitude + 180) - 180;
      time += error * msPerDegree;
    }
    return { name: major[quarter % 4], date: new Date(time) };
  });
}
