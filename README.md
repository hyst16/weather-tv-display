# Weather TV Display

A keyless, static, 16:9 weather-signage slide for GitHub Pages and website-based TV players. Each slide is selected by a readable configured path, for example:

`https://hyst16.github.io/weather-tv-display/david-city-ne/`

Available slides:

- `https://hyst16.github.io/weather-tv-display/david-city-ne/`
- `https://hyst16.github.io/weather-tv-display/schuyler-ne/`
- `https://hyst16.github.io/weather-tv-display/syracuse-ne/`
- `https://hyst16.github.io/weather-tv-display/tarnov-ne/`

The app is intentionally configuration-led: it does not claim that an arbitrary URL represents a business location.

## Add a city slide

1. Add one entry to [`src/offices.json`](src/offices.json), keyed by a unique URL-safe `slug`.
2. Provide the city display `name`, full `state`, two-letter `stateCode`, WGS84 `coordinates`, IANA `timezone`, and `radar` configuration. Coordinates are the authoritative input—obtain and verify them from a reliable reference before adding a slide.
3. Keep `"coverage": "iem-conus"` and the `windowDegrees` from an existing entry. The map spans `windowDegrees.longitude` (6.8°) centered on the coordinates, with the latitude span set by the map's shape so the map isn't stretched.
4. Copy `nearbyCities` (`[name, longitude, latitude, population]`) from an existing Nebraska entry; labels that don't fit or fall off the map are skipped automatically.
5. If the new location is outside the current basemap region (see `region` in `public/map/basemap.json`), run `npm run basemap` and commit the updated `public/map/` files.
6. Optional: `"brand": "none"` shows the slide without the Frontier logo and tagline (for non-Frontier locations).
7. Commit and push to `main`. `npm run build` reads the JSON and creates `dist/<slug>/index.html` for every configured office, making direct loads and refreshes work on GitHub Pages.

The configuration schema is:

```json
{
  "city-state-slug": {
    "slug": "city-state-slug",
    "name": "City",
    "state": "State",
    "stateCode": "ST",
    "coordinates": { "latitude": 0, "longitude": 0 },
    "timezone": "Area/City",
    "radar": {
      "coverage": "iem-conus",
      "windowDegrees": { "longitude": 6.8, "latitude": 2.95 }
    },
    "nearbyCities": []
  }
}
```

## Data and coverage

For every configured office, the browser requests `https://api.weather.gov/points/<latitude>,<longitude>`. It then follows that response's `forecast`, `forecastHourly`, and `observationStation` endpoints to retrieve the weather data for display.

Tarnov uses the NWS point locality coordinate `41.6147991, -97.5024784`, which resolves to `https://api.weather.gov/gridpoints/OAX/29,77/` and its associated forecast, hourly forecast, and station data.

Observed conditions come from the nearest NWS station. NWS sometimes publishes a station's newest report before its values arrive, so the app reads the last 12 reports and uses the newest one with a temperature (never more than two hours older than the newest). The report's time is always in the card header. Once it is more than 75 minutes old, the header turns red and reads **Last Observed** instead of **Current Conditions**, with how long it has been since the station reported.

The app converts the NWS wind speed using its returned `unitCode` (`km/h`, `m/s`, knots, or mph) and only shows a numeric speed for a finite value.

Hourly signage displays exactly four periods starting with the next full local hour; if NWS temporarily provides fewer than four, the panel clearly says it is retrying rather than silently showing stale values.

### Map

Everything on the map is keyless public data:

- **Basemap**: static files in `public/map/`, built by `npm run basemap` from U.S. government public-domain sources: Census TIGERweb (states, counties, interstates, U.S. highways), the USGS National Hydrography Dataset (major rivers and lakes) and USGS 3DEP elevation (hillshade). They're committed, so the build and the TVs don't depend on those services.
- **Radar**: NOAA MRMS lowest composite reflectivity, as Iowa Environmental Mesonet publishes it every 2 minutes. MRMS is quality-controlled, so ground clutter and wind-farm returns are removed. The app loads 20 frames four minutes apart (the last 76 minutes), recolors them on a smooth translucent scale, and steps through them TV-style: each frame shows for 0.4 s with a 0.15 s fade, the newest rests for 1.5 s, then the loop fades back to the oldest. The first load downloads about 18 MB; after that each refresh downloads only new frames (about 0.9 MB each).
- **Wind streaks**: current ASOS airport observations for Nebraska, Iowa, Kansas, Missouri and South Dakota from Iowa Environmental Mesonet, interpolated across the map and animated as particle trails. Streak speed and brightness follow the observed wind speed; refreshed every 10 minutes.

### Branding

Colors, type and logo match `grain-bids-tv` and the Frontier brand guide: charcoal `#242223`, gold `#ca9d3b`, blue `#1a658f`, the reversed logo in `public/frontier-logo-reversed.svg` (top bar) and the FC badge in `public/fc-badge.png` (bottom right). Brand fonts are Bison (headings) and Avenir Next (body); they're commercial, so the slide uses them when installed and otherwise Bebas Neue and Nunito Sans from Google Fonts.

## Deploy and display

1. In GitHub **Settings → Pages**, choose **GitHub Actions** as the source.
2. Merge or push the change to `main`; `.github/workflows/deploy-pages.yml` runs `npm ci` and `npm run build`, then deploys the generated static paths.
3. In PosterBooking or another website signage player, configure a landscape 16:9 Website/Web Page screen with the exact configured URL, such as the David City URL above. Prefer kiosk/fullscreen mode and disable browser UI chrome.

The slide is a fixed 1920×1080 logical canvas. It uses JavaScript to uniformly scale and center itself for any browser or fullscreen-webview dimensions with root overflow disabled, so it does not lose the intended composition.

## Development

```sh
npm install
npm run build
npm run dev
```

The build output includes the root entry page plus one static direct route per configured office.
