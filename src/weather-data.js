const MPH_PER_KILOMETER_PER_HOUR = 0.621371;
const MPH_PER_METER_PER_SECOND = 2.236936;
const MPH_PER_KNOT = 1.150779;

export function milesPerHour(measurement) {
  const value = measurement?.value;
  if (!Number.isFinite(value) || value < 0) return null;
  switch (measurement.unitCode) {
    case "wmoUnit:km_h-1":
      return value * MPH_PER_KILOMETER_PER_HOUR;
    case "wmoUnit:m_s-1":
      return value * MPH_PER_METER_PER_SECOND;
    case "wmoUnit:kn":
      return value * MPH_PER_KNOT;
    case "wmoUnit:mph":
      return value;
    default:
      return null;
  }
}

const MAX_FALLBACK_AGE_MS = 2 * 60 * 60 * 1000;

// NWS sometimes publishes a station's newest report before its values arrive (temperature,
// wind and humidity all null). Prefer the newest report with a temperature, but never one
// more than two hours older than the newest; otherwise keep the newest so nothing stale shows.
export function pickObservation(features) {
  const reports = (features || [])
    .map((feature) => feature?.properties)
    .filter((props) => props && Number.isFinite(Date.parse(props.timestamp)))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  if (!reports.length) return null;
  const newest = Date.parse(reports[0].timestamp);
  return reports.find((props) => Number.isFinite(props.temperature?.value)
    && newest - Date.parse(props.timestamp) <= MAX_FALLBACK_AGE_MS) || reports[0];
}

// Condition text from METAR weather codes and sky cover, worded like NWS textDescription.
const WEATHER_CODES = [
  [/TS/, "Thunderstorm", false], [/FZ(RA|DZ)/, "Freezing Rain", true], [/PL/, "Sleet", true], [/GR|GS/, "Hail", false],
  [/SN/, "Snow", true], [/RA/, "Rain", true], [/DZ/, "Drizzle", true], [/FG/, "Fog", false], [/BR/, "Mist", false],
  [/HZ/, "Haze", false], [/FU/, "Smoke", false], [/DU|SA/, "Blowing Dust", false]
];
const SKY_WORDS = { CLR: 0, SKC: 0, FEW: 1, SCT: 2, BKN: 3, OVC: 4, VV: 4 };

export function metarDescription(wxcodes, skyCovers = []) {
  const codes = (wxcodes || []).filter(Boolean);
  for (const [pattern, name, hasIntensity] of WEATHER_CODES) {
    const code = codes.find((value) => pattern.test(value));
    if (!code) continue;
    const intensity = hasIntensity ? (code.startsWith("-") ? "Light " : code.startsWith("+") ? "Heavy " : "") : "";
    return `${intensity}${name}${/SH/.test(code) && /Rain|Snow/.test(name) ? " Showers" : ""}`;
  }
  const cover = Math.max(-1, ...skyCovers.filter((value) => value in SKY_WORDS).map((value) => SKY_WORDS[value]));
  return cover < 0 ? null : ["Clear", "Mostly Clear", "Partly Cloudy", "Mostly Cloudy", "Overcast"][cover];
}

const fahrenheitToCelsius = (value) => (Number.isFinite(value) ? ((value - 32) * 5) / 9 : null);

// An Iowa Environmental Mesonet "currents" record in the shape of an NWS observation, so either
// source renders the same way. IEM ingests METARs within minutes; api.weather.gov can lag an hour.
export function iemToObservation(record) {
  if (!record || !Number.isFinite(Date.parse(record.utc_valid))) return null;
  const temperature = fahrenheitToCelsius(record.tmpf);
  const feels = fahrenheitToCelsius(record.feel);
  const measure = (value, unitCode) => ({ value: Number.isFinite(value) ? value : null, unitCode });
  return {
    timestamp: record.utc_valid,
    textDescription: metarDescription(record.wxcodes, [record.skyc1, record.skyc2, record.skyc3, record.skyc4]),
    temperature: measure(temperature, "wmoUnit:degC"),
    dewpoint: measure(fahrenheitToCelsius(record.dwpf), "wmoUnit:degC"),
    relativeHumidity: measure(record.relh, "wmoUnit:percent"),
    windSpeed: measure(record.sknt, "wmoUnit:kn"),
    windDirection: measure(record.sknt > 0 ? record.drct : null, "wmoUnit:degree_(angle)"),
    windGust: measure(record.gust, "wmoUnit:kn"),
    windChill: measure(feels !== null && temperature !== null && feels < temperature ? feels : null, "wmoUnit:degC"),
    heatIndex: measure(feels !== null && temperature !== null && feels > temperature ? feels : null, "wmoUnit:degC")
  };
}

// NWS uses ICAO ids (KOLU); IEM drops the K for contiguous-US airports (OLU).
export function iemStationId(stationIdentifier) {
  return /^K[A-Z0-9]{3}$/.test(stationIdentifier) ? stationIdentifier.slice(1) : stationIdentifier;
}

// The newest report with a temperature, from any source. Each candidate is { props, station }.
export function newestObservation(candidates) {
  return candidates
    .filter((candidate) => candidate?.props && Number.isFinite(candidate.props.temperature?.value))
    .sort((a, b) => Date.parse(b.props.timestamp) - Date.parse(a.props.timestamp))[0] || null;
}

// ASOS stations report hourly and NWS takes a few minutes to publish, so a normal report can be
// up to about an hour and ten minutes old. Older than this, the display stops calling it "current".
export const STALE_OBSERVATION_MINUTES = 75;

export function observationAge(timestamp, now = new Date()) {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(timestamp)) / 60000));
  const text = minutes < 60 ? `${minutes} min ago`
    : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ""} ago`;
  return { minutes, text, stale: minutes > STALE_OBSERVATION_MINUTES };
}

// Wind blowing FROM `directionDegrees` at `speedKnots`, as an east/north vector in mph.
export function windVector(speedKnots, directionDegrees) {
  if (!Number.isFinite(speedKnots) || speedKnots < 0) return null;
  if (speedKnots === 0) return { u: 0, v: 0 };
  if (!Number.isFinite(directionDegrees)) return null;
  const mph = speedKnots * MPH_PER_KNOT;
  const radians = (directionDegrees * Math.PI) / 180;
  return { u: -mph * Math.sin(radians), v: -mph * Math.cos(radians) };
}

// Inverse-distance-weighted wind at a point from station vectors ({ longitude, latitude, u, v }).
// Distances use degrees with longitude scaled by cos(latitude), which is accurate enough at this scale.
export function interpolateWind(stations, longitude, latitude) {
  const scale = Math.cos((latitude * Math.PI) / 180);
  let weightSum = 0;
  let u = 0;
  let v = 0;
  for (const station of stations) {
    const dx = (station.longitude - longitude) * scale;
    const dy = station.latitude - latitude;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared < 1e-8) return { u: station.u, v: station.v };
    const weight = 1 / (distanceSquared * distanceSquared);
    weightSum += weight;
    u += station.u * weight;
    v += station.v * weight;
  }
  return weightSum ? { u: u / weightSum, v: v / weightSum } : { u: 0, v: 0 };
}

export function formatObservedWind(windSpeed, windDirection, windGust) {
  const speed = milesPerHour(windSpeed);
  if (speed === null) return "Unavailable";
  if (Math.round(speed) === 0) return "Calm";
  const direction = Number.isFinite(windDirection?.value)
    ? ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(windDirection.value / 45) % 8]
    : "Variable";
  const gust = milesPerHour(windGust);
  const gustText = gust !== null && gust > speed ? ` · Gust ${Math.round(gust)} mph` : "";
  return `${Math.round(speed)} mph ${direction}${gustText}`;
}
