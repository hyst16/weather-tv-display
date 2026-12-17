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
  const direction = Number.isFinite(windDirection?.value)
    ? ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(windDirection.value / 45) % 8]
    : "Variable";
  const gust = milesPerHour(windGust);
  const gustText = gust !== null && gust > speed ? ` · Gust ${Math.round(gust)} mph` : "";
  return `${Math.round(speed)} mph ${direction}${gustText}`;
}
