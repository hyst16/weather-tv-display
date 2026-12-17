// Decodes Iowa Environmental Mesonet MRMS "lcref" (lowest composite reflectivity) PNG colors back to
// dBZ, and recolors them with a smooth, translucent display ramp.
// IEM's 8-bit palette stores dBZ as index / 2 - 32; colored indexes run in seven 10 dBZ bands.
const LCREF_BANDS = [
  [86, 105, [164, 164, 255], [103, 103, 195]],
  [106, 126, [64, 128, 255], [32, 64, 128]],
  [127, 146, [0, 249, 0], [0, 128, 0]],
  [147, 165, [255, 249, 0], [255, 134, 0]],
  [166, 185, [255, 0, 0], [165, 0, 0]],
  [186, 205, [255, 0, 255], [134, 0, 134]],
  [206, 226, [255, 255, 255], [128, 128, 128]]
];

const LCREF_TABLE = LCREF_BANDS.flatMap(([first, last, from, to]) => Array.from({ length: last - first + 1 }, (_, step) => {
  const t = last === first ? 0 : step / (last - first);
  return { dbz: (first + step) / 2 - 32, rgb: from.map((value, channel) => Math.round(value + (to[channel] - value) * t)) };
}));

export function decodeLcref(r, g, b) {
  if (r + g + b < 30) return null;
  let best = null;
  let bestDistance = Infinity;
  for (const entry of LCREF_TABLE) {
    const distance = (entry.rgb[0] - r) ** 2 + (entry.rgb[1] - g) ** 2 + (entry.rgb[2] - b) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = entry;
    }
  }
  return bestDistance <= 300 ? best.dbz : null;
}

// Where the radar loop is `elapsed` ms in: blending frame `from` into frame `to` by `mix` (0..1).
// Each frame shows for `hold`, then a short `fade` steps it to the next: distinct steps read as
// motion, while the brief fade avoids a hard strobe. The newest rests for `rest`, then blends
// back into the oldest over `wrap`, so the loop never jumps.
export function radarBlend(elapsed, count, { hold, fade, rest, wrap }) {
  const step = hold + fade;
  const forward = step * (count - 1);
  const cycle = forward + rest + wrap;
  const t = ((elapsed % cycle) + cycle) % cycle;
  if (t < forward) {
    const from = Math.floor(t / step);
    const into = t - from * step;
    return { from, to: from + 1, mix: into < hold ? 0 : (into - hold) / fade };
  }
  if (t < forward + rest) return { from: count - 1, to: count - 1, mix: 0 };
  return { from: count - 1, to: 0, mix: (t - forward - rest) / wrap };
}

// dBZ, then RGBA. Light echoes stay translucent so the map shows through drizzle and flurries.
export const RAMP_STOPS = [
  [12, 120, 196, 255, 80], [18, 82, 160, 250, 140], [25, 58, 196, 120, 180], [32, 40, 168, 70, 205],
  [40, 245, 222, 60, 220], [47, 242, 150, 35, 230], [54, 228, 45, 40, 238], [62, 205, 40, 175, 242], [70, 176, 124, 240, 246]
];

export function rampColor(dbz) {
  if (dbz === null || dbz < RAMP_STOPS[0][0]) return [0, 0, 0, 0];
  for (let i = 1; i < RAMP_STOPS.length; i += 1) {
    if (dbz <= RAMP_STOPS[i][0]) {
      const [d0, ...c0] = RAMP_STOPS[i - 1];
      const [d1, ...c1] = RAMP_STOPS[i];
      const t = (dbz - d0) / (d1 - d0);
      return c0.map((value, channel) => Math.round(value + (c1[channel] - value) * t));
    }
  }
  return RAMP_STOPS[RAMP_STOPS.length - 1].slice(1);
}
