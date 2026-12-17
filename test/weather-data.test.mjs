import test from "node:test";
import assert from "node:assert/strict";
import { formatObservedWind, interpolateWind, milesPerHour, observationAge, pickObservation, windVector } from "../src/weather-data.js";

test("labels an observation stale only once it is over 75 minutes old", () => {
  const now = new Date("2026-12-17T19:00:00Z");
  assert.deepEqual(observationAge("2026-12-17T18:15:00Z", now), { minutes: 45, text: "45 min ago", stale: false });
  assert.deepEqual(observationAge("2026-12-17T17:45:00Z", now), { minutes: 75, text: "1 hr 15 min ago", stale: false });
  assert.deepEqual(observationAge("2026-12-17T16:55:00Z", now), { minutes: 125, text: "2 hr 5 min ago", stale: true });
  assert.equal(observationAge("2026-12-17T17:00:00Z", now).text, "2 hr ago");
});

test("turns a wind report into a vector pointing where the wind blows to", () => {
  const north = windVector(10, 0);
  assert.ok(Math.abs(north.u) < 1e-9 && Math.abs(north.v + 11.50779) < 1e-6);
  const west = windVector(10, 270);
  assert.ok(Math.abs(west.u - 11.50779) < 1e-6 && Math.abs(west.v) < 1e-6);
  assert.deepEqual(windVector(0, null), { u: 0, v: 0 });
  assert.equal(windVector(5, null), null);
  assert.equal(windVector(null, 90), null);
});

test("interpolates wind between stations, exact at a station", () => {
  const stations = [{ longitude: -97, latitude: 41, u: 10, v: 0 }, { longitude: -95, latitude: 41, u: 0, v: 10 }];
  assert.deepEqual(interpolateWind(stations, -97, 41), { u: 10, v: 0 });
  const middle = interpolateWind(stations, -96, 41);
  assert.ok(Math.abs(middle.u - 5) < 1e-9 && Math.abs(middle.v - 5) < 1e-9);
  assert.deepEqual(interpolateWind([], -96, 41), { u: 0, v: 0 });
});

import { decodeLcref, radarBlend, rampColor } from "../src/radar-palette.js";

test("radar loop holds each frame, fades briefly, and wraps back smoothly", () => {
  const timing = { hold: 800, fade: 200, rest: 500, wrap: 2000 };
  assert.deepEqual(radarBlend(0, 3, timing), { from: 0, to: 1, mix: 0 });
  assert.deepEqual(radarBlend(700, 3, timing), { from: 0, to: 1, mix: 0 });
  assert.deepEqual(radarBlend(900, 3, timing), { from: 0, to: 1, mix: 0.5 });
  assert.deepEqual(radarBlend(1850, 3, timing), { from: 1, to: 2, mix: 0.25 });
  assert.deepEqual(radarBlend(2200, 3, timing), { from: 2, to: 2, mix: 0 });
  assert.deepEqual(radarBlend(3500, 3, timing), { from: 2, to: 0, mix: 0.5 });
  assert.deepEqual(radarBlend(4500, 3, timing), { from: 0, to: 1, mix: 0 });
  assert.deepEqual(radarBlend(-500, 3, timing), { from: 2, to: 0, mix: 0.75 });
});

test("decodes MRMS lcref palette colors to dBZ", () => {
  assert.equal(decodeLcref(0, 0, 0), null);
  assert.equal(decodeLcref(164, 164, 255), 11);
  assert.equal(decodeLcref(0, 249, 0), 31.5);
  assert.equal(decodeLcref(255, 0, 0), 51);
  assert.equal(decodeLcref(90, 40, 10), null);
});

test("ramp is transparent below light echoes and opaque for heavy ones", () => {
  assert.deepEqual(rampColor(null), [0, 0, 0, 0]);
  assert.deepEqual(rampColor(8), [0, 0, 0, 0]);
  assert.equal(rampColor(12)[3], 80);
  assert.equal(rampColor(75)[3], 246);
});

const report = (timestamp, temperature) => ({ properties: { timestamp, temperature: { value: temperature } } });

test("skips a newest report that NWS published without values", () => {
  const picked = pickObservation([
    report("2026-12-17T18:15:00+00:00", null),
    report("2026-12-17T17:55:00+00:00", 4.4),
    report("2026-12-17T17:35:00+00:00", 4.1)
  ]);
  assert.equal(picked.timestamp, "2026-12-17T17:55:00+00:00");
});

test("uses the newest report when it is complete, regardless of input order", () => {
  const picked = pickObservation([report("2026-12-17T17:55:00+00:00", 4.4), report("2026-12-17T18:15:00+00:00", 5)]);
  assert.equal(picked.timestamp, "2026-12-17T18:15:00+00:00");
});

test("does not fall back to a report more than two hours older than the newest", () => {
  const picked = pickObservation([report("2026-12-17T18:15:00+00:00", null), report("2026-12-17T16:00:00+00:00", 2)]);
  assert.equal(picked.timestamp, "2026-12-17T18:15:00+00:00");
  assert.equal(pickObservation([]), null);
});

test("converts NWS kilometers per hour instead of treating it as meters per second", () => {
  assert.equal(Math.round(milesPerHour({ value: 18.504, unitCode: "wmoUnit:km_h-1" })), 11);
  assert.equal(formatObservedWind(
    { value: 18.504, unitCode: "wmoUnit:km_h-1" },
    { value: 60 },
    { value: null, unitCode: "wmoUnit:km_h-1" }
  ), "11 mph NE");
});

test("shows a gust only when NWS supplies a valid gust exceeding sustained wind", () => {
  assert.equal(formatObservedWind(
    { value: 10, unitCode: "wmoUnit:m_s-1" },
    { value: 90 },
    { value: 15, unitCode: "wmoUnit:m_s-1" }
  ), "22 mph E · Gust 34 mph");
});

test("does not render missing or unsupported wind speed as a numeric value", () => {
  assert.equal(formatObservedWind({ value: null, unitCode: "wmoUnit:km_h-1" }, { value: 90 }), "Unavailable");
  assert.equal(formatObservedWind({ value: 10, unitCode: "wmoUnit:unknown" }, { value: 90 }), "Unavailable");
});

import { conditionKind, shortCondition, weatherIconSvg, windSpeedSummary, windTowardDegrees } from "../src/weather-icons.js";

test("forecast text maps to the right icon, day or night", () => {
  assert.equal(conditionKind("Showers And Thunderstorms Likely"), "storm");
  assert.equal(conditionKind("Chance Rain Showers"), "showers");
  assert.equal(conditionKind("Light Rain"), "rain");
  assert.equal(conditionKind("Freezing Drizzle"), "sleet");
  assert.equal(conditionKind("Snow Likely"), "snow");
  assert.equal(conditionKind("Patchy Fog"), "fog");
  assert.equal(conditionKind("Mostly Sunny"), "partly-day");
  assert.equal(conditionKind("Partly Cloudy", false), "partly-night");
  assert.equal(conditionKind("Cloudy"), "cloudy");
  assert.equal(conditionKind("Sunny"), "clear-day");
  assert.equal(conditionKind("Clear", false), "clear-night");
  assert.equal(conditionKind("Sunny then Chance Rain"), "clear-day");
});

test("condition labels are short enough to fit without scrolling", () => {
  assert.equal(shortCondition("Showers And Thunderstorms Likely"), "T-Storms");
  assert.equal(shortCondition("Chance Showers And Thunderstorms"), "T-Storms");
  assert.equal(shortCondition("Rain Showers Likely"), "Showers");
  assert.equal(shortCondition("Chance Rain And Snow"), "Wintry Mix");
  assert.equal(shortCondition("Mostly Sunny"), "Mostly Sunny");
  assert.equal(shortCondition("Patchy Fog then Mostly Sunny"), "Fog");
  for (const text of ["Slight Chance Light Freezing Drizzle", "Areas Of Blowing Snow", "Scattered Snow Showers", "Partly Sunny"]) {
    assert.ok(shortCondition(text).length <= 16, text);
  }
});

test("wind arrow points where the wind blows to, and speeds summarise ranges", () => {
  assert.equal(windTowardDegrees("N"), 180);
  assert.equal(windTowardDegrees("E"), 270);
  assert.equal(windTowardDegrees("SW"), 45);
  assert.equal(windTowardDegrees(""), null);
  assert.deepEqual(windSpeedSummary("0 mph"), { text: "Calm", top: 0 });
  assert.deepEqual(windSpeedSummary("12 mph"), { text: "12", top: 12 });
  assert.deepEqual(windSpeedSummary("5 to 10 mph"), { text: "5–10", top: 10 });
  assert.match(weatherIconSvg("storm", "Thunderstorms"), /wx-bolt/);
});

import { iemStationId, iemToObservation, metarDescription, newestObservation } from "../src/weather-data.js";

test("METAR codes and sky cover become NWS-style condition text", () => {
  assert.equal(metarDescription(null, ["CLR"]), "Clear");
  assert.equal(metarDescription([], ["FEW", "BKN"]), "Mostly Cloudy");
  assert.equal(metarDescription(["-RA", "BR"], ["OVC"]), "Light Rain");
  assert.equal(metarDescription(["+TSRA"], ["BKN"]), "Thunderstorm");
  assert.equal(metarDescription(["-SHSN"], ["OVC"]), "Light Snow Showers");
  assert.equal(metarDescription(["FZDZ"], []), "Freezing Rain");
  assert.equal(metarDescription(null, []), null);
});

test("IEM records convert to NWS-shaped observations and the newest source wins", () => {
  const props = iemToObservation({ utc_valid: "2026-12-17T19:56:00Z", tmpf: 43, dwpf: 20, relh: 39.4, sknt: 5, drct: 210, gust: null, feel: 39.5, skyc1: "CLR", wxcodes: null });
  assert.equal(props.textDescription, "Clear");
  assert.equal(Math.round(props.temperature.value * 10) / 10, 6.1);
  assert.equal(formatObservedWind(props.windSpeed, props.windDirection, props.windGust), "6 mph SW");
  assert.ok(props.windChill.value < props.temperature.value);
  assert.equal(iemStationId("KOLU"), "OLU");
  assert.equal(iemStationId("PAFA"), "PAFA");
  const nws = { station: "nws", props: { timestamp: "2026-12-17T19:15:00Z", temperature: { value: 6 } } };
  const iem = { station: "iem", props };
  assert.equal(newestObservation([nws, iem]).station, "iem");
  assert.equal(newestObservation([nws, { station: "empty", props: { timestamp: "2026-12-17T20:30:00Z", temperature: { value: null } } }]).station, "nws");
});

test("still air reads as Calm", () => {
  assert.equal(formatObservedWind({ value: 0, unitCode: "wmoUnit:kn" }, { value: 0 }), "Calm");
});
