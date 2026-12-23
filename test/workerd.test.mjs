// Runs the Worker in Cloudflare's own runtime (workerd, installed with wrangler) to check what Node cannot:
// the Durable Object binding, its SQLite storage, the cron handler and the redirect of a history file.
// Skipped in Workers Builds, so a problem starting the runtime there cannot block a deploy; GitHub's test always runs it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const miniflare = process.env.WORKERS_CI ? null : await import("miniflare").catch(() => null);
const HOUR = 3600e3;
const tw = (ms) => new Date(ms + 8 * HOUR).toISOString().replace(/\.\d+Z$/, "+08:00");

test("workerd: cron saves observations and /api/history returns them", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  const geo = { Coordinates: [{ CoordinateName: "WGS84", StationLatitude: "24.97", StationLongitude: "121.25" }], CountyName: "桃園市", TownName: "中壢區" };
  const samples = {
    "O-A0001-001": { Station: [{ StationName: "中壢", StationId: "C0C700", ObsTime: { DateTime: tw(hour) }, GeoInfo: geo, WeatherElement: { Now: { Precipitation: "0.0" }, WindDirection: "259.0", WindSpeed: "0.5", AirTemperature: "21.6", RelativeHumidity: "70", AirPressure: "1005.4" } }] },
    "O-A0003-001": { Station: [] },
    "O-A0002-001": { Station: [{ StationName: "中壢", StationId: "C0C700", ObsTime: { DateTime: tw(hour) }, RainfallElement: { Past1hr: { Precipitation: "1.5" } } }] },
    "C-B0024-001": { location: [] },
  };
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const files = ["index.js", ...readdirSync(src).filter((f) => f !== "index.js")]; // the entry module comes first
  const mf = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: files.map((f) => ({ type: "ESModule", path: join(src, f) })),
    modulesRoot: src,
    compatibilityDate: "2026-12-01",
    bindings: { CWA_API_KEY: "FAKE" },
    durableObjects: { ARCHIVE: { className: "ObservationArchive", useSQLite: true } },
    outboundService: (request) => {
      const url = new URL(request.url);
      if (url.host === "storage.example") {
        assert.ok(!url.search && !request.headers.has("Authorization"), "the key stays with CWA");
        return new miniflare.Response(`<?xml version="1.0"?><cwaopendata xmlns="urn:cwa:gov:tw:cwacommon:0.1"><dataset><Station><StationId>C0C700</StationId><ObsTime><DateTime>${tw(hour - HOUR)}</DateTime></ObsTime><WeatherElement><AirTemperature>20.4</AirTemperature></WeatherElement></Station></dataset></cwaopendata>`);
      }
      if (url.pathname.includes("/getMetadata/")) {
        return new miniflare.Response(JSON.stringify({ dataset: { resources: { resource: { data: { time: [{ DateTime: tw(hour - HOUR) }] } } } } }));
      }
      if (url.pathname.includes("/getData/")) {
        return new miniflare.Response(null, { status: 302, headers: { Location: "https://storage.example/hour.xml" } });
      }
      const records = samples[url.pathname.split("/").pop()];
      return new miniflare.Response(JSON.stringify({ success: "true", records }));
    },
  }));
  try {
    const worker = await mf.getWorker();
    const run = await worker.scheduled({ cron: "5-40/5 * * * *" });
    assert.equal(run.outcome, "ok");
    const res = await mf.dispatchFetch("http://localhost/api/history?station=C0C700", { headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.equal(d.since, tw(hour - HOUR), "the previous hour comes from CWA's past file");
    assert.deepEqual(d.v.t, [20.4, 21.6]);
    assert.equal(d.v.rain[1], 1.5);
  } finally {
    await mf.dispose();
  }
});
