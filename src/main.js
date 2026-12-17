import "./style.css";
import { getOffice } from "./offices.js";
import { createWeatherMap, RADAR_LEGEND } from "./map.js";
import { formatObservedWind, iemStationId, iemToObservation, newestObservation, observationAge, pickObservation } from "./weather-data.js";
import { conditionKind, shortCondition, weatherIconSvg, windSpeedSummary, windTowardDegrees } from "./weather-icons.js";

const office = getOffice();
const NWS_HOST = "https://api.weather.gov";
const RADAR_REFRESH_MS = 5 * 60 * 1000;
const WIND_REFRESH_MS = 10 * 60 * 1000;
const DATA_REFRESH_MS = 10 * 60 * 1000;
const FORECAST_ROTATION_MS = 20 * 1000;
const BASE = import.meta.env.BASE_URL;
const $ = (selector) => document.querySelector(selector);
const frontier = office.brand !== "none";
let weatherSources;
let forecastView = "hourly";
let forecastRotationTimer;
let observedAt = null;
let observedStation = null;
const IEM_HOST = "https://mesonet.agron.iastate.edu";
const OBSERVATION_RADIUS_MILES = 30;

document.title = `${office.name} Weather`;
$("#app").innerHTML = `
  <main class="slide${frontier ? "" : " brand-none"}" aria-label="${office.name} weather display">
    <header class="top-bar">
      <img class="brand-logo" src="${BASE}frontier-logo-reversed.svg" alt="Frontier Cooperative" />
      <div class="title"><span class="title-main">${office.name}</span><span class="title-sub">Local Weather · ${office.state}</span></div>
      <div class="clock-block"><span id="date" class="clock-date"></span><time id="clock" class="clock-time"></time></div>
    </header>
    <section class="content">
      <section id="conditions" class="card conditions" aria-label="Observed conditions">
        <div class="card-head"><span id="conditions-title">Current Conditions</span><span id="observed-time" class="head-time">--</span></div>
        <div id="observed-age" class="observed-age">Locating the nearest official station…</div>
        <div class="conditions-body">
          <div id="temperature" class="temperature">--<span>°F</span></div>
          <div id="condition" class="condition">Loading NOAA observation…</div>
          <dl class="stats">
            <div><dt>Wind</dt><dd id="wind">--</dd></div>
            <div><dt>Humidity</dt><dd id="humidity">--</dd></div>
            <div><dt>Feels Like</dt><dd id="feels-like">--</dd></div>
            <div><dt>Dew Point</dt><dd id="dew-point">--</dd></div>
          </dl>
        </div>
        <p id="observation-note" class="card-foot">NWS observation</p>
      </section>
      <section class="card map-card" aria-label="Radar and wind map">
        <div class="card-head"><span>Radar &amp; Wind</span><span id="radar-status" class="pill loading">Loading</span></div>
        <div id="weather-map" class="weather-map">
          <canvas id="map-base"></canvas>
          <canvas id="map-radar"></canvas>
          <canvas id="map-wind"></canvas>
          <svg id="map-labels" class="map-labels" aria-hidden="true"></svg>
          <div class="map-chip map-time"><span id="map-frame-time">RADAR --</span><span id="map-timeline" class="map-timeline"></span></div>
          <div class="map-chip map-legend"><span>Rain / Snow</span><span class="legend-ramp" style="background: linear-gradient(90deg, ${RADAR_LEGEND.join(", ")})"></span><span class="legend-ends"><span>Light</span><span>Heavy</span></span></div>
          <div class="map-chip map-wind-key"><i></i><span id="wind-status">Wind loading…</span></div>
        </div>
        <p class="card-foot">NOAA MRMS radar via Iowa Environmental Mesonet · Wind streaks from live airport weather stations</p>
      </section>
      <aside class="card forecast" aria-label="Forecast">
        <div class="card-head"><span id="forecast-title">Next Hours</span><span id="forecast-status" class="pill loading">Loading</span></div>
        <div id="forecast-slots" class="forecast-slots" aria-live="polite"><div class="forecast-loading">Loading ${office.name} forecast…</div></div>
        <p class="card-foot"><span id="forecast-source">NWS point forecast for ${office.name}</span> · <span id="forecast-updated">loading</span></p>
      </aside>
    </section>
    <footer class="bottom-bar">
      <div class="notices"><span id="system-status" class="notice">Data: connecting</span><span id="last-refresh" class="notice">--</span><span class="disclaimer">Weather awareness display — check official alerts</span></div>
      <img class="fc-badge" src="${BASE}fc-badge.png" alt="Frontier Cooperative" />
    </footer>
  </main>
`;

const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: office.timezone, hour: "numeric", minute: "2-digit", hour12: true });
const formatTime = (date) => timeFormat.format(date);

function zoneName(date = new Date()) {
  return new Intl.DateTimeFormat("en-US", { timeZone: office.timezone, timeZoneName: "short" })
    .formatToParts(date).find((part) => part.type === "timeZoneName").value;
}

function celsiusToFahrenheit(value) {
  return Number.isFinite(value) ? Math.round((value * 9) / 5 + 32) : null;
}

function updateClock() {
  const now = new Date();
  $("#clock").textContent = `${new Intl.DateTimeFormat("en-US", { timeZone: office.timezone, hour: "numeric", minute: "2-digit", hour12: true }).format(now)} ${zoneName(now)}`;
  $("#date").textContent = new Intl.DateTimeFormat("en-US", { timeZone: office.timezone, weekday: "long", month: "long", day: "numeric" }).format(now);
  renderObservationAge();
}

function fitSlideToViewport() {
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  Object.assign($(".slide").style, {
    transform: `translate(${(window.innerWidth - 1920 * scale) / 2}px, ${(window.innerHeight - 1080 * scale) / 2}px) scale(${scale})`
  });
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { Accept: "application/geo+json" }, cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function miles(meters) {
  return `${Math.round(meters / 1609.344)} mi`;
}

function stationLabel(station = weatherSources.station) {
  return `${station.name} (${station.stationIdentifier}), ${miles(station.distance.value)} from ${office.name}`;
}

// The observation's time sits in the card header. Once the newest usable report is too old, the
// header stops saying "Current" and turns red so nobody mistakes old numbers for right now.
function renderObservationAge() {
  if (!observedAt) return;
  const age = observationAge(observedAt);
  $("#conditions").classList.toggle("is-stale", age.stale);
  $("#conditions-title").textContent = age.stale ? "Last Observed" : "Current Conditions";
  $("#observed-time").textContent = formatTime(new Date(observedAt));
  const id = (observedStation || weatherSources.station).stationIdentifier;
  $("#observed-age").textContent = age.stale
    ? `No newer report from ${id} for ${age.text.replace(" ago", "")}`
    : `Observed ${age.text} at ${id}`;
}

// The nearest station's NWS report, plus IEM's copy of the nearby stations' latest METARs.
// The newest nearest-station report wins; if even that is stale, the freshest station within
// OBSERVATION_RADIUS_MILES stands in, and the card names whichever station was used.
async function loadObservation() {
  const [nws, iem] = await Promise.allSettled([
    fetchJson(weatherSources.observation),
    fetchJson(`${IEM_HOST}/api/1/currents.json?${weatherSources.candidates.map((station) => `station=${iemStationId(station.stationIdentifier)}`).join("&")}`)
  ]);
  const iemRecords = new Map((iem.value?.data || []).map((record) => [record.station, record]));
  const fromIem = (station) => ({ station, props: iemToObservation(iemRecords.get(iemStationId(station.stationIdentifier))) });
  const nearest = newestObservation([{ station: weatherSources.station, props: pickObservation(nws.value?.features) }, fromIem(weatherSources.station)]);
  if (nearest && !observationAge(nearest.props.timestamp).stale) return nearest;
  const fresher = weatherSources.candidates.slice(1).map(fromIem)
    .find((candidate) => candidate.props && Number.isFinite(candidate.props.temperature?.value) && !observationAge(candidate.props.timestamp).stale);
  return fresher || nearest;
}

async function initializeWeatherSources() {
  const point = await fetchJson(`${NWS_HOST}/points/${office.coordinates.latitude},${office.coordinates.longitude}`);
  const props = point.properties;
  const stations = await fetchJson(props.observationStations);
  const sorted = stations.features
    .map((station) => station.properties)
    .filter((station) => station?.stationIdentifier && Number.isFinite(station.distance?.value))
    .sort((a, b) => a.distance.value - b.distance.value);
  const nearestStation = sorted[0];
  if (!nearestStation) throw new Error("NWS point returned no observation stations");
  const candidates = [nearestStation, ...sorted.slice(1).filter((station) => station.distance.value <= OBSERVATION_RADIUS_MILES * 1609.344)].slice(0, 5);
  weatherSources = {
    daily: props.forecast,
    hourly: props.forecastHourly,
    office: props.forecastOffice.split("/").pop(),
    station: nearestStation,
    candidates,
    observation: `${NWS_HOST}/stations/${nearestStation.stationIdentifier}/observations?limit=12`
  };
  $("#observation-note").textContent = `Observations: ${stationLabel()}.`;
  $("#forecast-updated").textContent = `NWS ${weatherSources.office}`;
}

function setPill(selector, state, text) {
  $(selector).className = `pill ${state}`;
  $(selector).textContent = text;
}

async function loadWeather() {
  try {
    const [observation, hourlyForecast, dailyForecast] = await Promise.all([
      loadObservation(),
      fetchJson(weatherSources.hourly),
      fetchJson(weatherSources.daily)
    ]);
    if (!observation) throw new Error("No recent observations from NWS or IEM");
    const { props } = observation;
    observedStation = observation.station;
    $("#observation-note").textContent = `Observations: ${stationLabel(observedStation)}.`;
    const fahrenheit = celsiusToFahrenheit(props.temperature?.value);
    const feels = celsiusToFahrenheit(props.windChill?.value ?? props.heatIndex?.value ?? props.temperature?.value);
    const dewPoint = celsiusToFahrenheit(props.dewpoint?.value);
    $("#temperature").innerHTML = `${fahrenheit ?? "--"}<span>°F</span>`;
    $("#condition").textContent = props.textDescription || "Conditions not reported";
    $("#wind").textContent = formatObservedWind(props.windSpeed, props.windDirection, props.windGust).replace(" · ", "\n");
    $("#humidity").textContent = Number.isFinite(props.relativeHumidity?.value) ? `${Math.round(props.relativeHumidity.value)}%` : "--";
    $("#feels-like").textContent = feels === null ? "--" : `${feels}°F`;
    $("#dew-point").textContent = dewPoint === null ? "--" : `${dewPoint}°F`;
    observedAt = props.timestamp;
    renderObservationAge();

    const periods = upcomingFullHourPeriods(hourlyForecast.properties.periods || [], new Date());
    if (periods.length !== 4) throw new Error(`NWS supplied only ${periods.length} future full-hour periods`);
    cachedHourlyPeriods = periods;
    cachedDailyPeriods = dailyForecast.properties.periods || [];
    forecastView = "hourly";
    renderForecastView();
    startForecastRotation();
    setPill("#forecast-status", "live", "Live");
    $("#forecast-updated").textContent = `Issued ${formatTime(new Date(hourlyForecast.properties.updateTime))} ${zoneName()} · NWS ${weatherSources.office}`;
    $("#system-status").textContent = "Data: live NOAA / NWS";
    $("#system-status").classList.remove("warn");
    $("#last-refresh").textContent = `Updated ${formatTime(new Date())}`;
  } catch (error) {
    $("#forecast-slots").innerHTML = `<div class="forecast-loading error-copy">${office.name} forecast is temporarily unavailable. Retrying automatically.</div>`;
    setPill("#forecast-status", "error", "Retrying");
    $("#system-status").textContent = "Data: NWS retrying";
    $("#system-status").classList.add("warn");
    console.warn("NWS weather request failed:", error);
  }
}

function upcomingFullHourPeriods(periods, now) {
  const nextHour = new Date(now);
  nextHour.setMinutes(0, 0, 0);
  nextHour.setHours(nextHour.getHours() + 1);
  return periods.filter((period) => new Date(period.endTime) > now && new Date(period.startTime) >= nextHour).slice(0, 4);
}

const DROP_SVG = `<svg class="precip-drop" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c-4 5.5-6.5 9-6.5 12a6.5 6.5 0 0 0 13 0c0-3-2.5-6.5-6.5-12z"/></svg>`;

// Wind arrow on a small dial, pointing where the wind blows to. The arrow glides along its own
// direction and loops, faster in stronger wind.
function windReadout(direction, speed) {
  const { text, top } = windSpeedSummary(speed);
  const toward = windTowardDegrees(direction);
  if (top === 0) return `<span class="wind"><span class="wind-dial calm" aria-hidden="true"></span>Calm</span>`;
  if (toward === null) return `<span class="wind"><span class="wind-dial calm" aria-hidden="true"></span>${text === "--" ? "--" : `Variable ${text} <small>mph</small>`}</span>`;
  const flow = Math.max(0.8, 2.6 - top * 0.09).toFixed(2);
  return `<span class="wind" aria-label="Wind from the ${direction} at ${text} mph"><span class="wind-dial" style="--toward:${toward}deg;--flow:${flow}s" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/></svg></span>${direction} ${text} <small>mph</small></span>`;
}

function chanceOfPrecip(...periods) {
  const values = periods.map((period) => period?.probabilityOfPrecipitation?.value).filter(Number.isFinite);
  return values.length ? Math.max(...values) : null;
}

function forecastSlot({ heading, period, high, low = null, chance, daily = false }) {
  const label = shortCondition(period.shortForecast);
  const temps = daily
    ? `<strong class="temp hilo"><span>${high}°</span><small>${low === null ? "--" : `${low}°`}</small></strong>`
    : `<strong class="temp">${high}°</strong>`;
  return `<article class="forecast-slot${daily ? " daily" : ""}">
    <time>${heading}</time>${weatherIconSvg(conditionKind(period.shortForecast, period.isDaytime), period.shortForecast)}${temps}
    <span class="slot-condition" title="${period.shortForecast}">${label}</span>
    <span class="slot-detail"><span class="precip">${DROP_SVG}${chance === null ? "--" : `${chance}%`}</span>${windReadout(period.windDirection, period.windSpeed)}</span>
  </article>`;
}

// Each daytime period paired with the night after it: the day's high and that night's low.
function dailyRows(periods) {
  const rows = [];
  periods.forEach((period, index) => {
    if (!period.isDaytime || rows.length >= 4) return;
    const night = periods[index + 1] && !periods[index + 1].isDaytime ? periods[index + 1] : null;
    rows.push({ period, night });
  });
  return rows;
}

function dayHeading(period) {
  const day = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: office.timezone }).format(date);
  if (day(new Date(period.startTime)) === day(new Date())) return "Today";
  return new Intl.DateTimeFormat("en-US", { timeZone: office.timezone, weekday: "short" }).format(new Date(period.startTime));
}

function renderForecastView() {
  $("#forecast-title").textContent = forecastView === "hourly" ? "Next Hours" : "Next Days";
  const slots = $("#forecast-slots");
  slots.classList.remove("forecast-fade");
  void slots.offsetWidth;
  slots.classList.add("forecast-fade");
  slots.innerHTML = forecastView === "hourly"
    ? cachedHourlyPeriods.map((period) => forecastSlot({
      heading: formatTime(new Date(period.startTime)).replace(":00", ""), period, high: period.temperature, chance: chanceOfPrecip(period)
    })).join("")
    : dailyRows(cachedDailyPeriods).map(({ period, night }) => forecastSlot({
      heading: dayHeading(period), period, high: period.temperature, low: night?.temperature ?? null, chance: chanceOfPrecip(period, night), daily: true
    })).join("");
}

let cachedHourlyPeriods = [];
let cachedDailyPeriods = [];

function startForecastRotation() {
  clearInterval(forecastRotationTimer);
  forecastRotationTimer = setInterval(() => {
    if (!cachedHourlyPeriods.length || !cachedDailyPeriods.length) return;
    forecastView = forecastView === "hourly" ? "daily" : "hourly";
    renderForecastView();
  }, FORECAST_ROTATION_MS);
}

fitSlideToViewport();
window.addEventListener("resize", fitSlideToViewport, { passive: true });
updateClock();
setInterval(updateClock, 15 * 1000);

const weatherMap = createWeatherMap({
  container: $("#weather-map"),
  office,
  basemapUrl: new URL(`${BASE}map/basemap.json`, location.href).href,
  formatTime: (date) => `${formatTime(date)} ${zoneName(date)}`,
  onRadarStatus: ({ state, text }) => setPill("#radar-status", state, text),
  onWindStatus: ({ state, stations, time }) => {
    $("#wind-status").textContent = state === "live"
      ? `Wind · ${stations} stations · ${formatTime(time)}`
      : "Wind data unavailable";
  }
});
weatherMap.start();
setInterval(() => weatherMap.refreshRadar(), RADAR_REFRESH_MS);
setInterval(() => weatherMap.refreshWind(), WIND_REFRESH_MS);

initializeWeatherSources().then(loadWeather).catch((error) => {
  $("#condition").textContent = "NOAA sources unavailable";
  $("#forecast-slots").innerHTML = `<div class="forecast-loading error-copy">${office.name} weather sources unavailable. Retrying automatically.</div>`;
  setPill("#forecast-status", "error", "Retrying");
  console.warn("NWS source discovery failed:", error);
});
setInterval(() => {
  if (weatherSources) loadWeather();
  else initializeWeatherSources().then(loadWeather).catch((error) => console.warn("NWS source discovery retry failed:", error));
}, DATA_REFRESH_MS);
