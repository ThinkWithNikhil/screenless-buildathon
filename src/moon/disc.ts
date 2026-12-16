// Orthographic lunar illustration. Approximate mare basins in selenographic
// longitude, latitude and angular radius. The small surface features are procedural.
const seas = [
  [-16, 33, 18], [-29, 42, 10], [-32, 18, 10], [-51, 22, 17],
  [-44, 6, 15], [-57, -5, 16], [-36, -11, 10], [-20, -21, 11],
  [-39, -24, 7], [-6, 13, 7], [18, 28, 12], [31, 8, 13],
  [52, -7, 10], [59, 17, 8], [35, -15, 6], [8, 57, 5], [-10, 57, 6],
  [25, 17, 8], [43, -2, 6], [-21, 19, 7], [-59, 38, 12], [-9, -18, 5],
].map(([lon, lat, radius]) => {
  const r = Math.PI / 180;
  return [
    Math.sin(lon * r) * Math.cos(lat * r),
    -Math.sin(lat * r),
    Math.cos(lon * r) * Math.cos(lat * r),
    1 / (1 - Math.cos(radius * r)),
  ];
});

function clamp(n: number) {
  return Math.min(1, Math.max(0, n));
}

function makeTerrain(size: number) {
  // The same seed keeps the terrain steady as the terminator moves.
  let seed = 2927;
  function random() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }

  const values = Float32Array.from({ length: 256 * 256 }, () => random() - 0.5);
  function noise(x: number, y: number, frequency: number) {
    const u = x * frequency + 128;
    const v = y * frequency + 128;
    const i = (Math.floor(u) + Math.floor(v) * 256) & 65535;
    const a = u - Math.floor(u);
    const b = v - Math.floor(v);
    return (1 - b) * ((1 - a) * values[i] + a * values[(i + 1) & 65535]) +
      b * ((1 - a) * values[(i + 256) & 65535] + a * values[(i + 257) & 65535]);
  }

  const albedo = new Float32Array(size * size);
  const relief = new Float32Array(size * size);
  const r = size / 2;
  for (let i = 0; i < albedo.length; i++) {
    const x = (i % size + 0.5) / r - 1;
    const y = (Math.floor(i / size) + 0.5) / r - 1;
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    if (!z) continue;
    const warpX = x + noise(x, y, 11) * 0.13 + noise(x, y, 52) * 0.046;
    const warpY = y + noise(y, x, 13) * 0.13 + noise(y, x, 45) * 0.038;
    const scale = 1 / Math.sqrt(warpX ** 2 + warpY ** 2 + z ** 2);
    let basin = Infinity;
    for (let j = 0; j < seas.length; j++) {
      const s = seas[j];
      basin = Math.min(basin, (1 - scale * (warpX * s[0] + warpY * s[1] + z * s[2])) * s[3]);
    }
    const broad = noise(x, y, 8) + 0.6 * noise(x, y, 16);
    const fine = noise(x, y, 38) + 0.7 * noise(x, y, 84) + 0.6 * (random() - 0.5);
    const mare = clamp(1.7 * (1.36 - basin + broad * 0.96 + fine * 0.88));
    albedo[i] = 0.86 - 0.33 * mare + 0.24 * broad + 0.26 * fine;
    relief[i] = fine * (0.18 - 0.14 * mare);
  }

  // Small impacts perturb the surface normal and leave a narrow bright rim.
  function crater(x: number, y: number, radius: number, brightness: number) {
    const v = radius * Math.sqrt(Math.max(0.1, 1 - ((x - r) ** 2 + (y - r) ** 2) / (r * r)));
    for (let row = Math.max(0, Math.floor(y - 1.6 * v)); row <= Math.min(size - 1, y + 1.6 * v); row++) {
      for (let col = Math.max(0, Math.floor(x - 1.6 * radius)); col <= Math.min(size - 1, x + 1.6 * radius); col++) {
        const i = row * size + col;
        const d = Math.sqrt(((col - x) / radius) ** 2 + ((row - y) / v) ** 2);
        const rim = clamp(1 - 3 * Math.abs(d - 1));
        const bowl = clamp(1 - d * d);
        relief[i] += (rim * 0.064 - 0.10 * bowl) * radius;
        albedo[i] += brightness * (rim - 0.6 * bowl);
      }
    }
  }
  for (let j = 0; j < 5500; j++) {
    const x = random() * size;
    const y = random() * size;
    if (albedo[Math.floor(y) * size + Math.floor(x)] > 0.63) {
      crater(x, y, r * (0.004 + 0.024 * random() ** 14), random() * 0.23);
    }
  }

  // Tycho, Copernicus and Kepler are especially recognizable by their rays.
  for (const [x, y, radius] of [[-0.14, 0.69, 0.025], [-0.34, -0.17, 0.027], [-0.61, -0.14, 0.013]]) {
    const cx = (1 + x) * r;
    const cy = (1 + y) * r;
    crater(cx, cy, radius * r, 0.36);
    for (let j = 0; j < 60; j++) {
      const theta = random() * 2 * Math.PI;
      const length = (0.08 + random() ** 3 * (y > 0 ? 1.14 : 0.55)) * r;
      for (let t = 0; t < length; t += 0.4) {
        const col = Math.round(cx + t * Math.cos(theta) + random() - 0.5);
        const row = Math.round(cy + t * Math.sin(theta) + random() - 0.5);
        if (row < 0 || col < 0 || row >= size || col >= size) break;
        albedo[row * size + col] += 0.11 * random() * (1 - t / length);
      }
    }
  }
  return { albedo, relief };
}

// Reuse a single orthographic surface for every preview and widget.
export const diameter = 336;
let terrain: ReturnType<typeof makeTerrain> | undefined;

export function drawDisc(pixels: Uint8ClampedArray, sunZ: number, waxing: boolean) {
  const { albedo, relief } = terrain ??= makeTerrain(diameter);
  const sunX = Math.sqrt(Math.max(0, 1 - sunZ * sunZ)) * (waxing ? 1 : -1);
  const r = diameter / 2;
  for (let i = 0; i < albedo.length; i++) {
    const x = (i % diameter + 0.5) / r - 1;
    const y = (Math.floor(i / diameter) + 0.5) / r - 1;
    const squared = x * x + y * y;
    if (squared >= 1) continue;
    const z = Math.sqrt(1 - squared);
    const incidence = x * sunX + z * sunZ;
    const slope = ((relief[i - 1] || 0) - (relief[i + 1] || 0)) * sunX;
    const light = Math.max(0, incidence + slope * clamp((incidence + 0.04) * 14));
    // A broad Lommel-Seeliger response retains detail near the bright limb.
    const scatter = Math.sqrt(light / (light + z + 0.02));
    const lit = 305 * scatter * Math.min(1.18, albedo[i]);
    const earthshine = (1 - sunZ) * 17 * Math.min(1, albedo[i]) * (0.7 + 0.3 * z);
    pixels[4 * i] = lit + earthshine + 13;
    pixels[4 * i + 1] = 0.985 * lit + earthshine + 15;
    pixels[4 * i + 2] = 0.942 * lit + earthshine + 21;
    pixels[4 * i + 3] = 255 * clamp((1 - squared) * r / 2 + 0.4);
  }
}
