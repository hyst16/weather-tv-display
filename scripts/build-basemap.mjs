// Builds the static regional basemap used behind the radar and wind animation.
// Run `npm run basemap` after adding an office outside the current region, then commit public/map/.
// Every source is U.S. government public-domain data and needs no API key:
//   Census TIGERweb (states, counties, interstates and U.S. highways),
//   USGS National Hydrography Dataset (major rivers and lakes), USGS 3DEP (hillshade).
import { mkdir, readFile, writeFile } from "node:fs/promises";

const PIXELS_PER_DEGREE = 200;
const MARGIN_DEGREES = 0.6;
const TIGER = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb";
const NHD = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer";
const DEP = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer";

const offices = Object.values(JSON.parse(await readFile(new URL("../src/offices.json", import.meta.url))));
const round = (value, step) => Math.round(value / step) * step;
const region = {
  west: round(Math.min(...offices.map((o) => o.coordinates.longitude - o.radar.windowDegrees.longitude / 2)) - MARGIN_DEGREES, 0.1),
  east: round(Math.max(...offices.map((o) => o.coordinates.longitude + o.radar.windowDegrees.longitude / 2)) + MARGIN_DEGREES, 0.1),
  south: round(Math.min(...offices.map((o) => o.coordinates.latitude - o.radar.windowDegrees.latitude / 2)) - MARGIN_DEGREES, 0.1),
  north: round(Math.max(...offices.map((o) => o.coordinates.latitude + o.radar.windowDegrees.latitude / 2)) + MARGIN_DEGREES, 0.1)
};
const envelope = [region.west, region.south, region.east, region.north].map((v) => v.toFixed(2)).join(",");

async function fetchWithRetry(url, attempts = 4) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": "weather-tv-display basemap builder" } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      if (attempt >= attempts) throw new Error(`${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
    }
  }
}

// Pages through an ArcGIS layer query and returns rounded, generalized GeoJSON-style geometries.
async function query(layerUrl, { where = "1=1", fields = "", offset = 0.004 } = {}) {
  const features = [];
  for (let start = 0; ; start += 1000) {
    const params = new URLSearchParams({
      where, geometry: envelope, geometryType: "esriGeometryEnvelope", inSR: "4326", outSR: "4326",
      spatialRel: "esriSpatialRelIntersects", outFields: fields, returnGeometry: "true",
      maxAllowableOffset: String(offset), geometryPrecision: "3", resultOffset: String(start),
      resultRecordCount: "1000", orderByFields: "OBJECTID", f: "geojson"
    });
    const page = await (await fetchWithRetry(`${layerUrl}/query?${params}`)).json();
    if (page.error) throw new Error(`${layerUrl}: ${JSON.stringify(page.error)}`);
    features.push(...page.features.filter((feature) => feature.geometry));
    if (page.features.length < 1000 && !page.properties?.exceededTransferLimit) break;
  }
  return features;
}

const lines = (features) => features.flatMap(({ geometry }) => (
  geometry.type === "LineString" ? [geometry.coordinates]
    : geometry.type === "MultiLineString" ? geometry.coordinates
      : geometry.type === "Polygon" ? geometry.coordinates
        : geometry.type === "MultiPolygon" ? geometry.coordinates.flat() : []
)).filter((line) => line.length > 1);

console.log("Region", region);
const [states, counties, interstates, highways, rivers, lakes] = await Promise.all([
  query(`${TIGER}/tigerWMS_Current/MapServer/80`, { offset: 0.002 }),
  query(`${TIGER}/tigerWMS_Current/MapServer/82`, { offset: 0.003 }),
  query(`${TIGER}/Transportation/MapServer/1`, { where: "RTTYP='I'", offset: 0.003 }),
  query(`${TIGER}/Transportation/MapServer/3`, { where: "RTTYP='U'", offset: 0.003 }),
  query(`${NHD}/4`, { where: "StreamOrde>=7", offset: 0.003 }),
  query(`${NHD}/10`, { where: "AreaSqKM>8", offset: 0.002 })
]);

const width = Math.round((region.east - region.west) * PIXELS_PER_DEGREE);
const height = Math.round((region.north - region.south) * PIXELS_PER_DEGREE);
const hillshadeParams = new URLSearchParams({
  bbox: envelope, bboxSR: "4326", imageSR: "4326", size: `${width},${height}`, format: "jpg",
  compression: "88", renderingRule: JSON.stringify({ rasterFunction: "Hillshade Multidirectional" }), f: "image"
});
const hillshade = Buffer.from(await (await fetchWithRetry(`${DEP}/exportImage?${hillshadeParams}`)).arrayBuffer());

await mkdir("public/map", { recursive: true });
await writeFile("public/map/hillshade.jpg", hillshade);
await writeFile("public/map/basemap.json", JSON.stringify({
  source: "U.S. Census Bureau TIGERweb; USGS National Hydrography Dataset; USGS 3DEP hillshade (public domain)",
  region,
  hillshade: { url: "hillshade.jpg", width, height },
  states: lines(states),
  counties: lines(counties),
  interstates: lines(interstates),
  highways: lines(highways),
  rivers: lines(rivers),
  lakes: lakes.flatMap(({ geometry }) => (geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : []))
}));
console.log({ states: states.length, counties: counties.length, interstates: interstates.length, highways: highways.length, rivers: rivers.length, lakes: lakes.length, hillshade: `${width}x${height}, ${hillshade.length} bytes` });
