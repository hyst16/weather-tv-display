import test from "node:test";
import assert from "node:assert/strict";
import { formatObservedWind, milesPerHour, pickObservation } from "../src/weather-data.js";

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
