// Weather map: a static public-domain basemap, a TV-style stepping radar loop, and animated
// wind streaks driven by live station observations (in the style of particle wind maps).
// Radar is NOAA MRMS lowest composite reflectivity (quality-controlled, so ground clutter and
// wind-farm returns are removed) as published every 2 minutes by Iowa Environmental Mesonet.
import { interpolateWind, windVector } from "./weather-data.js";
import { decodeLcref, radarBlend, rampColor, RAMP_STOPS } from "./radar-palette.js";

const IEM_HOST = "https://mesonet.agron.iastate.edu";
const RADAR_BOUNDS = { west: -130, east: -60, south: 20, north: 55 };
// 20 frames 4 minutes apart: 76 minutes of history in small steps (MRMS updates every 2 minutes).
const RADAR_FRAMES = 20;
const RADAR_STEP_MS = 4 * 60 * 1000;
const RADAR_LATENCY_MS = 8 * 60 * 1000;
// Classic TV-radar stepping: each frame shows briefly, then a short fade steps to the next, so
// storms read as moving rather than ghosting. The newest frame rests so viewers can read "now",
// then the loop fades back to the oldest instead of jumping.
const FRAME_HOLD_MS = 400;
const FRAME_FADE_MS = 150;
const NEWEST_REST_MS = 1500;
const WRAP_BLEND_MS = 1200;
const WIND_NETWORKS = ["NE_ASOS", "IA_ASOS", "KS_ASOS", "MO_ASOS", "SD_ASOS"];
const WIND_MAX_AGE_MS = 90 * 60 * 1000;
const WIND_CELL_PX = 14;
const TRAIL_POINTS = 26;
const STREAK_PX_PER_SECOND_PER_MPH = 3.2;

export const RADAR_LEGEND = RAMP_STOPS.map(([, r, g, b]) => `rgb(${r},${g},${b})`);

const $ = (selector, root = document) => root.querySelector(selector);

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function percentile(histogram, total, fraction) {
  let count = 0;
  for (let value = 0; value < 256; value += 1) {
    count += histogram[value];
    if (count >= total * fraction) return value;
  }
  return 255;
}

function loadImage(url, crossOrigin) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    if (crossOrigin) image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Image unavailable: ${url}`));
    image.src = url;
  });
}

// MRMS is already quality-controlled; this only clears the odd isolated few-pixel echo, which on a
// TV reads as speckle. Pixels are about 1 km, so this is roughly 6 km².
const MIN_ECHO_PIXELS = 6;
function removeSpeckle(data, width, height) {
  const visited = new Uint8Array(width * height);
  const stack = new Int32Array(width * height);
  const blob = [];
  for (let start = 0; start < width * height; start += 1) {
    if (visited[start] || data[start * 4 + 3] === 0) continue;
    let top = 0;
    stack[top++] = start;
    visited[start] = 1;
    blob.length = 0;
    while (top) {
      const index = stack[--top];
      blob.push(index);
      const x = index % width;
      const y = (index - x) / width;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (!visited[next] && data[next * 4 + 3] !== 0) {
            visited[next] = 1;
            stack[top++] = next;
          }
        }
      }
    }
    if (blob.length < MIN_ECHO_PIXELS) for (const index of blob) data[index * 4 + 3] = 0;
  }
}

function radarUrl(date) {
  const pad = (value) => String(value).padStart(2, "0");
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  return `${IEM_HOST}/archive/data/${y}/${m}/${d}/GIS/mrms/lcref_${y}${m}${d}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}.png`;
}

export function createWeatherMap({ container, office, basemapUrl, onRadarStatus, onWindStatus, formatTime }) {
  const layers = {
    base: $("#map-base", container),
    radar: $("#map-radar", container),
    wind: $("#map-wind", container),
    labels: $("#map-labels", container)
  };
  let view;
  let basemap;
  let radarFrames = [];
  let windStations = [];
  let windField = null;
  let particles = [];
  let radarCycleStart = performance.now();
  let lastTick = 0;
  let radarSupported = false;

  function computeView() {
    const width = container.clientWidth;
    const height = container.clientHeight;
    // Render at the TV's real pixel density, since the slide itself is CSS-scaled to fit the screen.
    const slideScale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    const pixelRatio = clamp(slideScale * (window.devicePixelRatio || 1), 1, 2);
    const { latitude, longitude } = office.coordinates;
    const lonSpan = office.radar.windowDegrees.longitude;
    const pxPerLon = width / lonSpan;
    const pxPerLat = pxPerLon / Math.cos((latitude * Math.PI) / 180);
    const latSpan = height / pxPerLat;
    return {
      width, height, pixelRatio,
      west: longitude - lonSpan / 2, east: longitude + lonSpan / 2,
      south: latitude - latSpan / 2, north: latitude + latSpan / 2
    };
  }

  const project = (lon, lat) => [
    ((lon - view.west) / (view.east - view.west)) * view.width,
    ((view.north - lat) / (view.north - view.south)) * view.height
  ];

  function sizeCanvas(canvas) {
    canvas.width = Math.round(view.width * view.pixelRatio);
    canvas.height = Math.round(view.height * view.pixelRatio);
    const context = canvas.getContext("2d");
    context.setTransform(view.pixelRatio, 0, 0, view.pixelRatio, 0, 0);
    return context;
  }

  // ---------- Basemap ----------
  function strokeLines(context, lines, style, width) {
    context.beginPath();
    for (const line of lines) {
      line.forEach(([lon, lat], index) => {
        const [x, y] = project(lon, lat);
        if (index) context.lineTo(x, y);
        else context.moveTo(x, y);
      });
    }
    context.strokeStyle = style;
    context.lineWidth = width;
    context.stroke();
  }

  function drawHillshade(context, image) {
    const { region } = basemap;
    const scaleX = image.width / (region.east - region.west);
    const scaleY = image.height / (region.north - region.south);
    const sx = (view.west - region.west) * scaleX;
    const sy = (region.north - view.north) * scaleY;
    const sw = (view.east - view.west) * scaleX;
    const sh = (view.north - view.south) * scaleY;
    const width = Math.round(view.width * view.pixelRatio);
    const height = Math.round(view.height * view.pixelRatio);
    const scratch = document.createElement("canvas");
    scratch.width = width;
    scratch.height = height;
    const scratchContext = scratch.getContext("2d");
    scratchContext.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
    const pixels = scratchContext.getImageData(0, 0, width, height);
    const data = pixels.data;
    const histogram = new Uint32Array(256);
    for (let i = 0; i < data.length; i += 4) histogram[data[i]] += 1;
    const total = data.length / 4;
    // The plains are nearly flat, so stretch the subtle relief to a full dark tonal range.
    const low = percentile(histogram, total, 0.01);
    const high = Math.max(low + 1, percentile(histogram, total, 0.995));
    const dark = [14, 21, 28];
    const light = [70, 84, 92];
    for (let i = 0; i < data.length; i += 4) {
      const t = clamp((data[i] - low) / (high - low), 0, 1) ** 1.25;
      data[i] = dark[0] + (light[0] - dark[0]) * t;
      data[i + 1] = dark[1] + (light[1] - dark[1]) * t;
      data[i + 2] = dark[2] + (light[2] - dark[2]) * t;
      data[i + 3] = 255;
    }
    scratchContext.putImageData(pixels, 0, 0);
    context.drawImage(scratch, 0, 0, view.width, view.height);
  }

  async function drawBasemap() {
    const context = sizeCanvas(layers.base);
    context.fillStyle = "#121b23";
    context.fillRect(0, 0, view.width, view.height);
    if (!basemap) return;
    try {
      drawHillshade(context, await loadImage(new URL(basemap.hillshade.url, basemapUrl).href));
    } catch (error) {
      console.warn("Hillshade unavailable:", error);
    }
    context.lineJoin = "round";
    context.lineCap = "round";
    context.beginPath();
    for (const polygon of basemap.lakes) {
      for (const ring of polygon) {
        ring.forEach(([lon, lat], index) => {
          const [x, y] = project(lon, lat);
          if (index) context.lineTo(x, y);
          else context.moveTo(x, y);
        });
        context.closePath();
      }
    }
    context.fillStyle = "rgba(64, 118, 158, 0.75)";
    context.fill("evenodd");
    strokeLines(context, basemap.rivers, "rgba(84, 146, 196, 0.62)", 1.1);
    strokeLines(context, basemap.counties, "rgba(220, 230, 236, 0.13)", 0.7);
    strokeLines(context, basemap.highways, "rgba(220, 214, 200, 0.2)", 0.9);
    strokeLines(context, basemap.interstates, "rgba(202, 157, 59, 0.62)", 1.7);
    strokeLines(context, basemap.states, "rgba(10, 14, 18, 0.55)", 4);
    strokeLines(context, basemap.states, "rgba(244, 246, 247, 0.82)", 1.6);
  }

  // ---------- Labels (above radar and wind) ----------
  function drawLabels() {
    const placed = [];
    const overlaps = (box) => placed.some((other) => box.x < other.x + other.w + 6 && box.x + box.w + 6 > other.x
      && box.y < other.y + other.h + 3 && box.y + box.h + 3 > other.y);
    const [officeX, officeY] = project(office.coordinates.longitude, office.coordinates.latitude);
    const officeLabel = office.name.toUpperCase();
    const officeBox = { x: officeX + 16, y: officeY - 40, w: officeLabel.length * 13 + 22, h: 30 };
    placed.push({ x: officeX - 14, y: officeY - 14, w: 28, h: 28 }, officeBox);
    const offsets = [[9, -7], [9, 15], [-9, -7], [-9, 15]];
    const cities = (office.nearbyCities || []).slice().sort((a, b) => b[3] - a[3]).map(([name, lon, lat]) => {
      const [x, y] = project(lon, lat);
      if (x < 10 || y < 10 || x > view.width - 10 || y > view.height - 10) return "";
      const label = name.toUpperCase();
      const w = label.length * 8.6 + 4;
      const choice = offsets.map(([dx, dy]) => ({ x: dx < 0 ? x + dx - w : x + dx, y: y + dy - 12, w, h: 16, dx, dy }))
        .find((box) => !overlaps(box) && box.x > 4 && box.x + w < view.width - 4);
      if (!choice) return "";
      placed.push(choice, { x: x - 4, y: y - 4, w: 8, h: 8 });
      return `<g class="map-city"><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2"/><text x="${(choice.x + (choice.dx < 0 ? w : 0)).toFixed(1)}" y="${(choice.y + 13).toFixed(1)}" text-anchor="${choice.dx < 0 ? "end" : "start"}">${label}</text></g>`;
    }).join("");
    layers.labels.setAttribute("viewBox", `0 0 ${view.width} ${view.height}`);
    layers.labels.innerHTML = `${cities}<g class="map-office">
      <circle class="pulse" cx="${officeX}" cy="${officeY}" r="11"/><circle class="ring" cx="${officeX}" cy="${officeY}" r="9"/><circle class="dot" cx="${officeX}" cy="${officeY}" r="4"/>
      <rect x="${officeBox.x}" y="${officeBox.y}" width="${officeBox.w}" height="${officeBox.h}" rx="4"/>
      <text x="${officeBox.x + 11}" y="${officeBox.y + 22}">${officeLabel}</text></g>`;
  }

  // ---------- Radar ----------
  // Crops the national mosaic to this map, decodes dBZ and recolors it, at source resolution.
  // Only this small crop is kept, never the 7000x3500 mosaic, to stay light on TV player memory.
  function cropRadar(image) {
    const sx = ((view.west - RADAR_BOUNDS.west) / (RADAR_BOUNDS.east - RADAR_BOUNDS.west)) * image.width;
    const sy = ((RADAR_BOUNDS.north - view.north) / (RADAR_BOUNDS.north - RADAR_BOUNDS.south)) * image.height;
    const sw = ((view.east - view.west) / (RADAR_BOUNDS.east - RADAR_BOUNDS.west)) * image.width;
    const sh = ((view.north - view.south) / (RADAR_BOUNDS.north - RADAR_BOUNDS.south)) * image.height;
    // Copy whole pixels 1:1 with smoothing off: resampling here would blend neighboring palette
    // colors into ones that decode to no dBZ, leaving dark seams where intensity bands meet.
    // Smoothing happens later, after recoloring, while scaling up in scaleRadar().
    const x0 = Math.floor(sx);
    const y0 = Math.floor(sy);
    const source = document.createElement("canvas");
    source.width = Math.max(1, Math.ceil(sx + sw) - x0);
    source.height = Math.max(1, Math.ceil(sy + sh) - y0);
    source.crop = { x: sx - x0, y: sy - y0, width: sw, height: sh };
    const sourceContext = source.getContext("2d", { willReadFrequently: true });
    sourceContext.imageSmoothingEnabled = false;
    sourceContext.drawImage(image, x0, y0, source.width, source.height, 0, 0, source.width, source.height);
    const pixels = sourceContext.getImageData(0, 0, source.width, source.height);
    const data = pixels.data;
    const cache = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 16 || (data[i] + data[i + 1] + data[i + 2]) < 30) {
        data[i + 3] = 0;
        continue;
      }
      const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
      let color = cache.get(key);
      if (!color) {
        color = rampColor(decodeLcref(data[i], data[i + 1], data[i + 2]));
        cache.set(key, color);
      }
      [data[i], data[i + 1], data[i + 2], data[i + 3]] = color;
    }
    removeSpeckle(data, source.width, source.height);
    sourceContext.putImageData(pixels, 0, 0);
    return source;
  }

  // Scales a recolored crop to the map canvas; the browser's smoothing gives soft echo edges.
  function scaleRadar(source) {
    const frame = document.createElement("canvas");
    frame.width = Math.round(view.width * view.pixelRatio);
    frame.height = Math.round(view.height * view.pixelRatio);
    const frameContext = frame.getContext("2d");
    frameContext.imageSmoothingEnabled = true;
    frameContext.imageSmoothingQuality = "high";
    frameContext.filter = "blur(0.6px)";
    const { x, y, width, height } = source.crop;
    frameContext.drawImage(source, x, y, width, height, 0, 0, frame.width, frame.height);
    return frame;
  }

  async function loadRadar() {
    radarSupported = office.radar.coverage === "iem-conus"
      && view.west >= RADAR_BOUNDS.west && view.east <= RADAR_BOUNDS.east
      && view.south >= RADAR_BOUNDS.south && view.north <= RADAR_BOUNDS.north;
    if (!radarSupported) {
      onRadarStatus({ state: "error", text: "Radar not available" });
      return;
    }
    if (!radarFrames.length) onRadarStatus({ state: "loading", text: "Loading radar" });
    // MRMS files land every 2 minutes, a few minutes after valid time.
    const latest = new Date(Date.now() - RADAR_LATENCY_MS);
    latest.setUTCMinutes(Math.floor(latest.getUTCMinutes() / 2) * 2, 0, 0);
    const wanted = Array.from({ length: RADAR_FRAMES }, (_, index) => new Date(latest.getTime() - (RADAR_FRAMES - 1 - index) * RADAR_STEP_MS));
    // Reuse frames already loaded, so each refresh downloads only the new ones (about 0.9 MB each).
    const known = new Map(radarFrames.map((frame) => [frame.date.getTime(), frame]));
    const settled = await Promise.allSettled(wanted.map((date) => known.get(date.getTime())
      || loadImage(radarUrl(date), true).then((image) => {
        const source = cropRadar(image);
        return { date, source, canvas: scaleRadar(source) };
      })));
    const loaded = settled.filter((r) => r.status === "fulfilled").map((r) => r.value);
    if (loaded.length < 2) {
      if (!radarFrames.length) onRadarStatus({ state: "error", text: "Radar unavailable" });
      return;
    }
    const changed = loaded.length !== radarFrames.length || loaded.some((frame, index) => frame !== radarFrames[index]);
    radarFrames = loaded;
    if (changed) {
      radarCycleStart = performance.now();
      $("#map-timeline", container).innerHTML = radarFrames.map(() => "<i></i>").join("");
      delete $("#map-timeline", container).dataset.shown;
    }
    onRadarStatus({ state: "live", text: `${radarFrames.length} frames live` });
  }

  function drawRadar(now) {
    const context = layers.radar.getContext("2d");
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, layers.radar.width, layers.radar.height);
    if (radarFrames.length < 2) return;
    const { from, to, mix } = radarBlend(now - radarCycleStart, radarFrames.length,
      { hold: FRAME_HOLD_MS, fade: FRAME_FADE_MS, rest: NEWEST_REST_MS, wrap: WRAP_BLEND_MS });
    // "lighter" adds the two premultiplied frames, so from*(1-mix) + to*mix is an exact blend:
    // echoes neither dim mid-fade nor vanish when one fade ends and the next begins.
    context.globalCompositeOperation = "lighter";
    context.globalAlpha = 1 - mix;
    context.drawImage(radarFrames[from].canvas, 0, 0);
    if (mix > 0) {
      context.globalAlpha = mix;
      context.drawImage(radarFrames[to].canvas, 0, 0);
    }
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    const shown = mix > 0.5 ? to : from;
    const timeline = $("#map-timeline", container);
    if (timeline.dataset.shown !== String(shown)) {
      timeline.dataset.shown = String(shown);
      [...timeline.children].forEach((tick, tickIndex) => tick.classList.toggle("on", tickIndex <= shown));
      $("#map-frame-time", container).textContent = `RADAR ${formatTime(radarFrames[shown].date)}`;
    }
  }

  // ---------- Wind ----------
  async function loadWind() {
    try {
      const responses = await Promise.allSettled(WIND_NETWORKS.map((network) => fetch(
        `${IEM_HOST}/api/1/currents.json?network=${network}`, { cache: "no-store" }
      ).then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))));
      const margin = 1.5;
      const now = Date.now();
      let newest = 0;
      const stations = responses.filter((r) => r.status === "fulfilled").flatMap((r) => r.value.data || [])
        .filter((s) => s.lon >= view.west - margin && s.lon <= view.east + margin && s.lat >= view.south - margin && s.lat <= view.north + margin)
        .filter((s) => {
          const age = now - Date.parse(s.utc_valid);
          return age <= WIND_MAX_AGE_MS && age >= -5 * 60 * 1000;
        })
        .map((s) => {
          const vector = windVector(s.sknt, s.drct);
          if (vector) newest = Math.max(newest, Date.parse(s.utc_valid));
          return vector && { longitude: s.lon, latitude: s.lat, ...vector };
        })
        .filter(Boolean);
      if (stations.length < 4) throw new Error(`only ${stations.length} current wind reports`);
      windStations = stations;
      buildWindField();
      onWindStatus({ state: "live", stations: stations.length, time: new Date(newest) });
    } catch (error) {
      console.warn("Wind observations unavailable:", error);
      if (!windStations.length) onWindStatus({ state: "error" });
    }
  }

  function buildWindField() {
    if (!windStations.length || !view) return;
    const columns = Math.ceil(view.width / WIND_CELL_PX) + 2;
    const rows = Math.ceil(view.height / WIND_CELL_PX) + 2;
    const u = new Float32Array(columns * rows);
    const v = new Float32Array(columns * rows);
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const lon = view.west + ((column * WIND_CELL_PX) / view.width) * (view.east - view.west);
        const lat = view.north - ((row * WIND_CELL_PX) / view.height) * (view.north - view.south);
        const wind = interpolateWind(windStations, lon, lat);
        u[row * columns + column] = wind.u;
        v[row * columns + column] = wind.v;
      }
    }
    windField = { columns, rows, u, v };
    if (!particles.length) {
      // Sparse enough that wind stays a background texture and radar remains the main subject.
      const count = Math.round((view.width * view.height) / 1200);
      particles = Array.from({ length: count }, () => spawnParticle({}, true));
    }
  }

  function sampleWind(x, y) {
    const gx = clamp(x / WIND_CELL_PX, 0, windField.columns - 1.001);
    const gy = clamp(y / WIND_CELL_PX, 0, windField.rows - 1.001);
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const i = y0 * windField.columns + x0;
    const mix = (field) => (field[i] * (1 - fx) + field[i + 1] * fx) * (1 - fy)
      + (field[i + windField.columns] * (1 - fx) + field[i + windField.columns + 1] * fx) * fy;
    return { u: mix(windField.u), v: mix(windField.v) };
  }

  function spawnParticle(particle, randomAge = false) {
    particle.x = Math.random() * view.width;
    particle.y = Math.random() * view.height;
    particle.life = 2 + Math.random() * 3.5;
    particle.age = randomAge ? Math.random() * particle.life : 0;
    particle.trail = [[particle.x, particle.y]];
    particle.speed = 0;
    return particle;
  }

  function updateWind(seconds) {
    for (const particle of particles) {
      particle.age += seconds;
      const { u, v } = sampleWind(particle.x, particle.y);
      particle.speed = Math.hypot(u, v);
      particle.x += u * STREAK_PX_PER_SECOND_PER_MPH * seconds;
      particle.y -= v * STREAK_PX_PER_SECOND_PER_MPH * seconds;
      if (particle.age > particle.life || particle.x < -2 || particle.y < -2 || particle.x > view.width + 2 || particle.y > view.height + 2) {
        spawnParticle(particle);
        continue;
      }
      particle.trail.push([particle.x, particle.y]);
      if (particle.trail.length > TRAIL_POINTS) particle.trail.shift();
    }
  }

  function drawWind() {
    const context = layers.wind.getContext("2d");
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, layers.wind.width, layers.wind.height);
    if (!windField) return;
    context.setTransform(view.pixelRatio, 0, 0, view.pixelRatio, 0, 0);
    context.lineCap = "round";
    context.lineWidth = 1.15;
    // One stroke per trail segment index, so older segments fade without per-particle draw calls.
    for (let segment = 1; segment < TRAIL_POINTS; segment += 1) {
      for (const [band, minSpeed, maxSpeed] of [[0.22, 0, 5], [0.38, 5, 12], [0.55, 12, Infinity]]) {
        context.beginPath();
        let any = false;
        for (const particle of particles) {
          if (particle.speed < minSpeed || particle.speed >= maxSpeed) continue;
          const offset = particle.trail.length - TRAIL_POINTS;
          const index = segment + offset;
          if (index < 1) continue;
          const [x0, y0] = particle.trail[index - 1];
          const [x1, y1] = particle.trail[index];
          context.moveTo(x0, y0);
          context.lineTo(x1, y1);
          any = true;
        }
        if (!any) continue;
        context.strokeStyle = `rgba(255, 255, 255, ${((segment / TRAIL_POINTS) ** 1.4 * band).toFixed(3)})`;
        context.stroke();
      }
    }
  }

  // ---------- Loop and lifecycle ----------
  function frame(now) {
    requestAnimationFrame(frame);
    // About 30 updates a second keeps motion smooth while staying light on TV player hardware.
    if (now - lastTick < 31) return;
    const seconds = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;
    drawRadar(now);
    if (windField) {
      updateWind(seconds);
      drawWind();
    }
  }

  async function layout() {
    view = computeView();
    sizeCanvas(layers.radar);
    sizeCanvas(layers.wind);
    particles = [];
    drawLabels();
    await drawBasemap();
    radarFrames = radarFrames.map((item) => ({ ...item, canvas: scaleRadar(item.source) }));
    buildWindField();
  }

  let resizeTimer;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(layout, 400);
  }, { passive: true });

  return {
    async start() {
      view = computeView();
      try {
        basemap = await (await fetch(basemapUrl)).json();
      } catch (error) {
        console.warn("Basemap unavailable:", error);
      }
      await layout();
      requestAnimationFrame(frame);
      await Promise.all([loadRadar(), loadWind()]);
    },
    refreshRadar: () => loadRadar(),
    refreshWind: () => loadWind()
  };
}
