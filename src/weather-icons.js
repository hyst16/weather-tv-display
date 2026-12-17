// Broadcast-style line weather icons, short condition labels, and wind-direction helpers for the
// forecast card. Icons are inline SVG on a 64-unit grid so they stay crisp at any TV size.

// Which icon fits an NWS shortForecast. Precipitation wins over sky cover, the most severe first.
export function conditionKind(shortForecast, isDaytime = true) {
  const text = (shortForecast || "").toLowerCase().split(" then ")[0];
  const sky = (day, night) => (isDaytime === false ? night : day);
  if (/thunder|t-storm/.test(text)) return "storm";
  if (/hail/.test(text)) return "hail";
  if (/freezing|sleet|ice pellets|wintry|mix/.test(text)) return "sleet";
  if (/snow|flurr|blizzard/.test(text)) return "snow";
  if (/heavy rain/.test(text)) return "heavy-rain";
  if (/drizzle/.test(text)) return "drizzle";
  if (/shower/.test(text)) return "showers";
  if (/rain/.test(text)) return "rain";
  if (/fog|mist/.test(text)) return "fog";
  if (/haze|smoke/.test(text)) return "haze";
  if (/dust|sand/.test(text)) return "dust";
  if (/partly|mostly sunny|mostly clear|mostly cloudy|few clouds|increasing clouds|decreasing clouds/.test(text)) return sky("partly-day", "partly-night");
  if (/cloudy|overcast/.test(text)) return "cloudy";
  if (/wind|breezy|blustery/.test(text)) return "windy";
  return sky("clear-day", "clear-night");
}

// A short label that fits one line without scrolling. The forecast already shows the chance of
// precipitation, so "Chance", "Likely" and similar qualifiers are dropped rather than abbreviated.
export function shortCondition(shortForecast) {
  const original = (shortForecast || "").split(/ then /i)[0].trim();
  const text = original.toLowerCase();
  if (/severe/.test(text) && /thunder/.test(text)) return "Severe T-Storms";
  if (/thunder/.test(text)) return "T-Storms";
  if (/freezing rain|freezing drizzle/.test(text)) return "Freezing Rain";
  if (/blizzard/.test(text)) return "Blizzard";
  if (/blowing snow/.test(text)) return "Blowing Snow";
  if (/rain and snow|snow and rain|wintry mix|rain and sleet/.test(text)) return "Wintry Mix";
  if (/sleet/.test(text)) return "Sleet";
  if (/hail/.test(text)) return "Hail";
  if (/flurr/.test(text)) return "Flurries";
  if (/snow shower/.test(text)) return "Snow Showers";
  if (/heavy snow/.test(text)) return "Heavy Snow";
  if (/snow/.test(text)) return "Snow";
  if (/drizzle/.test(text)) return "Drizzle";
  if (/heavy rain/.test(text)) return "Heavy Rain";
  if (/shower/.test(text)) return "Showers";
  if (/rain/.test(text)) return "Rain";
  if (/fog/.test(text)) return "Fog";
  if (/smoke/.test(text)) return "Smoke";
  if (/haze/.test(text)) return "Haze";
  if (/dust|sand/.test(text)) return "Blowing Dust";
  return original
    .replace(/^(slight chance|chance|areas of|patchy|isolated|scattered|periods of)\s+/i, "")
    .replace(/\s+likely$/i, "")
    .replace(/\band\b/gi, "&") || "Forecast";
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

// NWS gives the direction the wind comes FROM; the arrow points where it blows TO.
export function windTowardDegrees(cardinal) {
  const index = COMPASS.indexOf((cardinal || "").trim().toUpperCase());
  return index < 0 ? null : (index * 22.5 + 180) % 360;
}

// "5 to 10 mph" -> { text: "5–10", top: 10 }; "0 mph" -> { text: "Calm", top: 0 }.
export function windSpeedSummary(windSpeed) {
  const numbers = (String(windSpeed || "").match(/\d+/g) || []).map(Number);
  if (!numbers.length) return { text: "--", top: null };
  const top = Math.max(...numbers);
  if (top === 0) return { text: "Calm", top: 0 };
  return { text: numbers.length > 1 ? `${numbers[0]}–${top}` : String(top), top };
}

// ---------- Icon drawing ----------
const SUN_RAY_GAP = 4;
const SUN_RAY_LENGTH = 5;

function sun(cx, cy, r) {
  const rays = Array.from({ length: 8 }, (_, i) => {
    const angle = (i * Math.PI) / 4;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const a = r + SUN_RAY_GAP;
    const b = a + SUN_RAY_LENGTH;
    return `M${(cx + c * a).toFixed(1)} ${(cy + s * a).toFixed(1)}L${(cx + c * b).toFixed(1)} ${(cy + s * b).toFixed(1)}`;
  }).join("");
  return `<g class="wx-sun"><circle cx="${cx}" cy="${cy}" r="${r}"/><path d="${rays}"/></g>`;
}

const moon = (transform = "") => `<path class="wx-moon" transform="${transform}" d="M38 12a20 20 0 1 0 14 30A17 17 0 0 1 38 12z"/>`;
const CLOUD = "M20 48h26a11 11 0 0 0 2-21.8A15 15 0 0 0 19.6 24 12 12 0 0 0 20 48z";
const cloud = (transform = "") => `<path class="wx-cloud" transform="${transform}" d="${CLOUD}"/>`;
const upperCloud = cloud("translate(0 -8)");
const drop = (x, y) => `<path class="wx-drop" d="M${x} ${y}c-2.6 3.6-4 6-4 8a4 4 0 0 0 8 0c0-2-1.4-4.4-4-8z"/>`;
const flake = (x, y, s = 4) => `<path class="wx-flake" d="M${x} ${y - s}V${y + s}M${x - s * 0.87} ${y - s / 2}L${x + s * 0.87} ${y + s / 2}M${x - s * 0.87} ${y + s / 2}L${x + s * 0.87} ${y - s / 2}"/>`;
const streaks = (pairs, length = 5) => `<path class="wx-rain" d="${pairs.map(([x, y]) => `M${x} ${y}l-${(length * 0.38).toFixed(1)} ${length}`).join("")}"/>`;

const ICONS = {
  "clear-day": () => sun(32, 32, 11),
  "clear-night": () => moon("translate(1 3)"),
  "partly-day": () => `${sun(43, 21, 8)}${cloud("translate(0 12) scale(0.85)")}`,
  "partly-night": () => `${moon("translate(30 0) scale(0.55)")}${cloud("translate(0 12) scale(0.85)")}`,
  cloudy: () => `${cloud("translate(14 -6) scale(0.72)")}${cloud("translate(-2 6)")}`,
  rain: () => `${upperCloud}${drop(21, 46)}${drop(32, 50)}${drop(43, 46)}`,
  "heavy-rain": () => `${upperCloud}${streaks([[23, 45], [32, 45], [41, 45], [27.5, 53.5], [36.5, 53.5]], 6)}`,
  showers: () => `${upperCloud}${streaks([[22, 45], [34, 45], [46, 45], [28, 54], [40, 54]], 4.5)}`,
  drizzle: () => `${upperCloud}<g class="wx-dots">${[[22, 48], [32, 51], [42, 48], [27, 57], [37, 57]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.9"/>`).join("")}</g>`,
  storm: () => `${upperCloud}<path class="wx-bolt" d="M35 36l-9 12h7l-4 12 12-15h-7l5-9z"/>${streaks([[20, 46], [48, 46]], 7)}`,
  snow: () => `${upperCloud}${flake(21, 49)}${flake(32, 56)}${flake(43, 49)}`,
  sleet: () => `${upperCloud}${drop(21, 45)}${flake(32, 55)}${drop(43, 45)}`,
  hail: () => `${upperCloud}<g class="wx-hail">${[[22, 49], [32, 54], [42, 49], [27, 59], [37, 59]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.6"/>`).join("")}</g>`,
  fog: () => `${cloud("translate(0 -10)")}<path class="wx-mist" d="M10 46h44M16 53h34M22 60h20"/>`,
  haze: () => `<g class="wx-sun"><path d="M21 38a11 11 0 0 1 22 0"/><path d="${[180, 225, 270, 315, 360].map((deg) => {
    const a = (deg * Math.PI) / 180;
    return `M${(32 + Math.cos(a) * 15).toFixed(1)} ${(38 + Math.sin(a) * 15).toFixed(1)}L${(32 + Math.cos(a) * 20).toFixed(1)} ${(38 + Math.sin(a) * 20).toFixed(1)}`;
  }).join("")}"/></g><path class="wx-mist" d="M8 38h48M14 46h36M20 54h24"/>`,
  windy: () => `<path class="wx-wind" d="M8 24h28a7 7 0 1 0-7-7M8 34h40a7 7 0 1 1-7 7M8 44h18"/>`,
  dust: () => `<path class="wx-dust" d="M8 18h48M14 28h42M8 38h48M14 48h42"/>`
};

export function weatherIconSvg(kind, label = "") {
  const draw = ICONS[kind] || ICONS["clear-day"];
  const title = label ? `<title>${label.replace(/[<&]/g, "")}</title>` : "";
  return `<svg class="wx-icon wx-${kind}" viewBox="0 0 64 64" role="img" aria-label="${label.replace(/"/g, "")}">${title}${draw()}</svg>`;
}
