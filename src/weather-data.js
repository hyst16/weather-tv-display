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
