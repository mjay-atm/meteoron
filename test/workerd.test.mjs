// Runs the Worker in Cloudflare's own runtime (workerd, installed with wrangler) to check what Node cannot:
// the Durable Object bindings, their storage, the cron handler, the redirect of a history file, unpacking a rain map, handing on compressed bytes and how much memory it takes.
// Skipped in Workers Builds, so a problem starting the runtime there cannot block a deploy; GitHub's test always runs it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, inflateSync } from "node:zlib";
import { about, globe, region, wind } from "./grib.mjs";
import { TRUE_AREAS, bandsFor, tileRows } from "../src/truecolour.js";
import { bucket, satellite } from "./satellite.mjs";
import { townshipZip } from "./township-zip.mjs";
import { WIND_RANGES } from "../src/model.js";

const miniflare = process.env.WORKERS_CI ? null : await import("miniflare").catch(() => null);
const HOUR = 3600e3;
const tw = (ms) => new Date(ms + 8 * HOUR).toISOString().replace(/\.\d+Z$/, "+08:00");

/** The Worker in workerd, with outbound requests answered by reply(url, Response). more: options for the runtime. entry: code of an entry module to use instead of index.js */
function start(reply, more = {}, entry = null) {
  const src = fileURLToPath(new URL("../src/", import.meta.url));
  const files = ["index.js", ...readdirSync(src).filter((f) => f !== "index.js")]; // the entry module comes first
  return new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: [...(entry ? [{ type: "ESModule", path: join(src, "entry.js"), contents: entry }] : []), ...files.map((f) => ({ type: "ESModule", path: join(src, f) }))],
    modulesRoot: src,
    compatibilityDate: "2026-12-01",
    bindings: { CWA_API_KEY: "FAKE" },
    durableObjects: { ARCHIVE: { className: "ObservationArchive", useSQLite: true }, RAIN: { className: "RainForecast", useSQLite: true } },
    outboundService: (request) => reply(new URL(request.url), miniflare.Response, request),
    ...more,
  }));
}

/** With the object that keeps the winds of CWA's forecasts, and its switch on */
const WINDS = {
  bindings: { CWA_API_KEY: "FAKE", KEEP_WINDS: "on" },
  durableObjects: { ARCHIVE: { className: "ObservationArchive", useSQLite: true }, RAIN: { className: "RainForecast", useSQLite: true }, WINDS: { className: "WindForecasts", useSQLite: true } },
};

/** The last time (ms) at which a scan can be whole and night meets day all over East Asia, so that its true colour picture needs every band */
function lastDusk() {
  const all = Object.keys(TRUE_AREAS).flatMap((name) => tileRows(name).map((row) => [name, row])), from = Math.floor((Date.now() - 20 * 60e3) / 600e3) * 600e3;
  for (let t = from; t > from - 23 * HOUR; t -= 600e3) if (all.every(([name, row]) => bandsFor(name, row, t).length === 6)) return t;
  throw new Error("no such time");
}

/** Asks the runtime through its inspector: (method) => its answer */
async function inspect(port) {
  const [target] = await (await fetch(`http://127.0.0.1:${port}/json`)).json(), ws = new WebSocket(target.webSocketDebuggerUrl), waiting = new Map();
  await new Promise((done, fail) => { ws.onopen = done; ws.onerror = () => fail(new Error("no inspector")); });
  ws.onmessage = ({ data }) => { const { id, result } = JSON.parse(data); waiting.get(id)?.(result); waiting.delete(id); };
  let n = 0;
  return { ask: (method) => new Promise((done) => { waiting.set(++n, done); ws.send(JSON.stringify({ id: n, method })); }), close: () => ws.close() };
}

test("workerd: cron saves observations and /api/history returns them", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  const geo = { Coordinates: [{ CoordinateName: "WGS84", StationLatitude: "24.97", StationLongitude: "121.25" }], CountyName: "桃園市", TownName: "中壢區" };
  const samples = {
    "O-A0001-001": { Station: [{ StationName: "中壢", StationId: "C0C700", ObsTime: { DateTime: tw(hour) }, GeoInfo: geo, WeatherElement: { Now: { Precipitation: "0.0" }, WindDirection: "259.0", WindSpeed: "0.5", AirTemperature: "21.6", RelativeHumidity: "70", AirPressure: "1005.4" } }] },
    "O-A0003-001": { Station: [] },
    "O-A0002-001": { Station: [{ StationName: "中壢", StationId: "C0C700", ObsTime: { DateTime: tw(hour) }, RainfallElement: { Past1hr: { Precipitation: "1.5" } } }] },
    "C-B0024-001": { location: [] },
  };
  const mf = start((url, Response, request) => {
    if (url.host === "storage.example") {
      assert.ok(!url.search && !request.headers.has("Authorization"), "the key stays with CWA");
      return new Response(`<?xml version="1.0"?><cwaopendata xmlns="urn:cwa:gov:tw:cwacommon:0.1"><dataset><Station><StationId>C0C700</StationId><ObsTime><DateTime>${tw(hour - HOUR)}</DateTime></ObsTime><WeatherElement><AirTemperature>20.4</AirTemperature></WeatherElement></Station></dataset></cwaopendata>`);
    }
    if (url.pathname.includes("/getMetadata/")) {
      return new Response(JSON.stringify({ dataset: { resources: { resource: { data: { time: [{ DateTime: tw(hour - HOUR) }] } } } } }));
    }
    if (url.pathname.includes("/getData/")) {
      return new Response(null, { status: 302, headers: { Location: "https://storage.example/hour.xml" } });
    }
    return new Response(JSON.stringify({ success: "true", records: samples[url.pathname.split("/").pop()] }));
  });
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

test("workerd: an archive from before the gusts keeps its rows, gets the new columns and collects 10-minute gusts", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const hour = Math.floor(Date.now() / HOUR) * HOUR, asked = [];
  const geo = { Coordinates: [{ CoordinateName: "WGS84", StationLatitude: "24.97", StationLongitude: "121.25" }], CountyName: "桃園市", TownName: "中壢區" };
  const now = { Station: [{ StationName: "中壢", StationId: "C0C700", ObsTime: { DateTime: tw(hour) }, GeoInfo: geo, WeatherElement: { AirTemperature: "21.6" } }] };
  // The table as it was in the live archive until 2026-12-31, with a row
  const entry = `import worker from "./index.js";
    import { ObservationArchive as Archive } from "./archive.js";
    export { RainForecast } from "./rain.js";
    export class ObservationArchive extends Archive {
      constructor(state, env) {
        state.storage.sql.exec("CREATE TABLE IF NOT EXISTS obs (sid TEXT NOT NULL, h INTEGER NOT NULL, ta INTEGER, rh INTEGER, ws INTEGER, wd INTEGER, pa INTEGER, uv INTEGER, r1 INTEGER, rd INTEGER, s1 INTEGER, sd INTEGER, PRIMARY KEY (sid, h)) WITHOUT ROWID");
        state.storage.sql.exec("INSERT OR IGNORE INTO obs (sid, h, ta, ws) VALUES ('C0C700', ?, 204, 12)", ${hour / HOUR - 1});
        super(state, env);
      }
    }
    export default worker;`;
  const mf = start((url, Response) => {
    if (url.host !== "qpeplus.cwa.gov.tw") return new Response(JSON.stringify({ success: "true", records: url.pathname.endsWith("/O-A0001-001") ? now : { Station: [] } }));
    asked.push(url.pathname);
    const [, y, mo, d, h, mi] = /(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\.QPESUMS_STATION/.exec(url.pathname), at = tw(Date.UTC(y, mo - 1, d, h, mi)), time = at.slice(11, 16).replace(":", "");
    return new Response(JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { STID: "C0C700", WS15M: "6.6", WD15M: "33", WS15T: time, OBS_TIME: `${at.slice(0, 10)}_${time}` } }] }));
  }, { bindings: { CWA_API_KEY: "FAKE", QPEPLUS_GUSTS: "on" } }, entry);
  try {
    const worker = await mf.getWorker(), run = (minute) => worker.scheduled({ cron: "* * * * *", scheduledTime: new Date(hour + minute * 60e3) });
    assert.deepEqual([(await run(1)).outcome, asked.length], ["ok", 1]);
    assert.deepEqual([(await run(2)).outcome, asked.length], ["ok", 1]);
    const res = await mf.dispatchFetch("http://localhost/api/history?station=C0C700", { headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(res.status, 200);
    const { v, g10 } = await res.json();
    assert.deepEqual([v.t[0], v.ws[0], v.gs[0]], [20.4, 1.2, null]);
    assert.deepEqual([g10.gs, g10.gd, g10.ga], [[6.6], [33], [0]]);
    const log = await (await mf.dispatchFetch("http://localhost/api/gust-log", { headers: { "Sec-Fetch-Site": "same-origin" } })).json();
    assert.deepEqual([log.total.due, log.total.read, log.last.got, log.days[0].asked, log.other], [1, 1, "ok", 1, []]);
  } finally {
    await mf.dispose();
  }
});

test("workerd: /api/rain reads the rain maps and the radar grid", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const png = readFileSync(new URL("rain-map.png", import.meta.url)), now = Date.now();
  // A coarse radar grid: 23 x 29 points, 0.25 degrees apart
  const grid = (value) => JSON.stringify({ cwaopendata: { dataset: { datasetInfo: { parameterSet: { StartPointLongitude: "118", StartPointLatitude: "20", GridResolution: "0.25", DateTime: tw(now), GridDimensionX: "23", GridDimensionY: "29", Precipitation: "mm" } }, contents: { content: Array(23 * 29).fill(value).join(",") } } } });
  const over = JSON.stringify({ cwaopendata: { Dataset: { DatasetInfo: { IssueTime: tw(now - 99 * HOUR), StartTime: tw(now - 90 * HOUR), EndTime: tw(now - 84 * HOUR) }, Contents: { ContentDescription: "", Content: { ContentText: "" } } } } });
  const mf = start((url, Response) => {
    const name = url.pathname.split("/").pop();
    if (name.endsWith(".png")) return new Response(png, { headers: { ETag: '"map"', "Last-Modified": "Thu, 24 Dec 2026 03:42:40 GMT" } });
    return new Response(name === "F-B0046-001.json" ? grid("1.500E+00") : name === "O-B0045-001.json" ? grid("0.000E+00") : over);
  });
  try {
    const res = await mf.dispatchFetch(`http://localhost/api/rain?county=${encodeURIComponent("桃園市")}&map=1`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(res.status, 200);
    const d = await res.json();
    const hour = d.periods.find((p) => p.k === "radar");
    assert.deepEqual(hour.v["中壢區"], [1.5, 1.5, 1.5, 1.5]);
    assert.deepEqual(hour.a.map((a) => Object.keys(a.d)), [["1", "2"]], "with the distribution, stored compressed and read back");
    // The map's period has ended by the time this test runs, so ask the Durable Object whether every file could be read
    const ns = await mf.getDurableObjectNamespace("RAIN");
    const own = await (await ns.get(ns.idFromName("taiwan")).fetch("https://rain/rain?county=")).json();
    assert.equal(own.failed, false);
  } finally {
    await mf.dispose();
  }
});

test("workerd: /api/rain?week=1 reads both models", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const run = Math.floor(Date.now() / (6 * HOUR)) * 6 * HOUR - 6 * HOUR;
  const mf = start((url, Response) => {
    const [, id, hour, type] = /(M-A0064|M-A0060)-(\d{3})\.(\w+)$/.exec(url.pathname) || [];
    if (!id) return new Response("", { status: 404 });
    if (type === "json") return new Response(JSON.stringify(about(run)));
    return new Response(id === "M-A0064" ? region({ run, hour: +hour, value: () => +hour }) : globe({ run, hour: +hour, value: () => 2 * hour, order: 1 }), { status: 206 });
  });
  try {
    const res = await mf.dispatchFetch(`http://localhost/api/rain?county=${encodeURIComponent("桃園市")}&week=1`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(res.status, 200);
    const { periods } = await res.json();
    assert.deepEqual([...new Set(periods.map((p) => `${p.k} ${p.v["中壢區"][0]}`))], ["region 12", "globe 24"]);
  } finally {
    await mf.dispose();
  }
});

test("workerd: /api/radar reads CWA's radar grid, all 811,401 points of it, the latest and a past one", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const nx = 921, ny = 881, value = (k) => (k % nx < 100 ? "-9.990E+02" : k % 7 ? "-9.900E+01" : (k % 60).toExponential(3).toUpperCase());
  const last = Math.floor(Date.now() / 6e5) * 6e5, past = tw(last - HOUR), content = Array.from({ length: nx * ny }, (_, k) => value(k)).join(",");
  const parameterSet = { StartPointLongitude: "115.0", StartPointLatitude: "18.0", GridResolution: "0.0125", DateTime: tw(last), GridDimensionX: String(nx), GridDimensionY: String(ny), Reflectivity: "dBZ" };
  const file = JSON.stringify({ cwaopendata: { dataset: { datasetInfo: { parameterSet }, contents: { contentDescription: "雷達", content } } } });
  // The history API has the same file as XML
  const xml = `<?xml version="1.0" encoding="UTF-8"?><cwaopendata xmlns="urn:cwa:gov:tw:cwacommon:0.1"><dataset><datasetInfo><parameterSet>${Object.entries({ ...parameterSet, DateTime: past }).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</parameterSet></datasetInfo><contents><contentDescription>雷達</contentDescription><content>${content}</content></contents></dataset></cwaopendata>`;
  const mf = start((url, Response) => {
    if (url.host === "storage.example") return new Response(xml);
    if (url.pathname.endsWith(`/getData/O-A0059-001/${past.slice(0, 19).replace(/[-T:]/g, "/")}`)) return new Response(null, { status: 302, headers: { Location: "https://storage.example/past.xml" } });
    return url.pathname.endsWith("/O-A0059-001.json") ? new Response(file, { headers: { ETag: '"a"' } }) : new Response("", { status: 404 });
  });
  try {
    const get = async (query) => {
      const res = await mf.dispatchFetch(`http://localhost/api/radar${query}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
      assert.equal(res.status, 200, query);
      return res.json();
    };
    const d = await get("");
    assert.deepEqual([d.time, d.nx, d.ny, [...d.v.matchAll(/\D(\d*)/g)].reduce((n, m) => n + (+m[1] || 1), 0)], [tw(last), nx, ny, nx * ny]);
    assert.ok(d.v.startsWith(":100"));
    const before = await get(`?time=${encodeURIComponent(past)}`);
    assert.deepEqual([before.time, before.v === d.v], [past, true]);
    assert.deepEqual((({ time, v }) => [time, v])(await get(`?time=${encodeURIComponent(tw(last - 2 * HOUR))}`)), [tw(last - 2 * HOUR), null], "no file for that time");
  } finally {
    await mf.dispose();
  }
});

test("workerd: /api/clouds reads NOAA's tiles, or CWA's satellite file while there are none, and hands the picture on compressed", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const scan = Math.floor((Date.now() - 13 * 60e3) / 600e3) * 600e3, file = satellite({ time: "20261226_1520", value: (c, r) => 20 - (r % 60) });
  for (const [noaa, time, source] of [[bucket({ times: [scan, scan - 600e3], value: (c, r) => 20 - (r % 60) }), tw(scan), "noaa"], [() => null, "2026-12-26T23:20:00+08:00", "cwa"]]) {
    const asked = [], mf = start((url, Response, request) => {
      asked.push(url.host.split(".")[0]);
      if (url.host === "noaa-himawari9.s3.amazonaws.com") { const body = noaa(url); return new Response(body, { status: body === null ? 404 : 200 }); }
      assert.equal(request.headers.get("Range"), "bytes=22799174-");
      return url.pathname.endsWith("/O-A0043-004.hdf") ? new Response(file, { status: 206, headers: { ETag: '"a"' } }) : new Response("", { status: 404 });
    });
    try {
      // With NOAA's scans also the one before, twice: read, then kept
      for (const [area, shown, ask = ""] of [["asia", time], ["taiwan", time], ...(source === "noaa" ? [1, 2].map(() => ["taiwan", tw(scan - 600e3), `&time=${encodeURIComponent(tw(scan - 600e3))}`]) : [])]) {
        const res = await mf.dispatchFetch(`http://localhost/api/clouds?area=${area}${ask}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
        assert.equal(res.status, 200, area);
        let b = Buffer.from(await res.arrayBuffer());
        if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);      // depends on whether the client here unpacks it, as browsers do
        const i = b.indexOf(10), d = JSON.parse(b.subarray(0, i));
        assert.deepEqual([d.time, d.source, d.min, b.length - i - 1], [shown, source, -39, d.nx * d.ny]);
        assert.ok(b.subarray(i + 1).every((x) => x >= 71 && x <= 130), "one layer of compression, whole degrees");
      }
      assert.ok(asked.length < 50 && asked.filter((h) => h === "cwaopendata").length === (source === "cwa" ? 1 : 0), "one read for both areas");
    } finally {
      await mf.dispose();
    }
  }
});

test("workerd: /api/clouds?look=colour unpacks NOAA's files while they arrive, and East Asia in a request for each row of tiles", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const dusk = lastDusk(), noaa = bucket({ times: [dusk], light: Object.assign((band, c, r) => ((c * 7 + r * 3) % 40) / 80, { same: true }), value: () => 2, drops: () => -2 }), asked = [];
  const mf = start((url, Response) => { asked.push(url.pathname.replace(/.*-T(\d+)_.*/, "$1")); const body = noaa(url); return new Response(body, { status: body === null ? 404 : 200 }); });
  try {
    for (const [area, files] of [["taiwan", 12 + 6], ["asia", 96 + 24], ["asia", 0]]) {
      asked.length = 0;
      const res = await mf.dispatchFetch(`http://localhost/api/clouds?area=${area}&look=colour&time=${encodeURIComponent(tw(dusk))}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
      assert.equal(res.status, 200, area);
      let b = Buffer.from(await res.arrayBuffer());
      if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
      const i = b.indexOf(10), d = JSON.parse(b.subarray(0, i));
      assert.deepEqual([d.time, d.source, b.length - i - 1, asked.length], [tw(dusk), "noaa", d.nx * d.ny * (1 + 2 / d.fine ** 2), files], area);
    }
  } finally {
    await mf.dispose();
  }
});

test("workerd: after a visitor's look, and with the cron trigger every minute, the true colour pictures are there before anyone asks for them", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const scan = Math.floor((Date.now() - 13 * 60e3) / 600e3) * 600e3, noaa = bucket({ times: [scan], light: Object.assign(() => 0.2, { same: true }), value: () => 2, drops: () => -2 }), asked = [];
  const mf = start((url, Response) => { asked.push(url.pathname); const body = noaa(url); return new Response(body, { status: body === null ? 404 : 200 }); }, { bindings: { CWA_API_KEY: "FAKE", CLOUD_AHEAD: "on" } });
  try {
    const get = async (query) => { const res = await mf.dispatchFetch(`http://localhost/api/clouds?${query}`, { headers: { "Sec-Fetch-Site": "same-origin" } }); assert.equal(res.status, 200, query); await res.arrayBuffer(); };
    const worker = await mf.getWorker(), run = () => worker.scheduled({ cron: "* * * * *" });
    assert.deepEqual([(await run()).outcome, asked.length], ["ok", 0], "nobody has looked yet");
    await get("area=asia");
    assert.equal((await run()).outcome, "ok"); // ends with the reading ahead that the look has started
    asked.length = 0;
    for (const area of ["taiwan", "asia"]) await get(`area=${area}&look=colour&time=${encodeURIComponent(tw(scan))}`);
    assert.deepEqual(asked, []);
  } finally {
    await mf.dispose();
  }
});

test("workerd: the cron trigger keeps the winds of new forecasts, and /api/winds hands them out", { skip: miniflare ? false : "miniflare is not available" }, async () => {
  const run = Math.floor(Date.now() / (6 * HOUR)) * 6 * HOUR - 6 * HOUR, published = Math.floor(Date.now() / 1000) * 1000 - HOUR, archive = townshipZip({ issued: published - HOUR, speed: (i, k) => (k === 1 ? "&gt;= 11" : "7") }), asked = [];
  const mf = start((url, Response, request) => {
    const name = url.pathname.split("/").pop(), [, hour, type] = /^M-A0064-(\d{3})\.(\w+)$/.exec(name) || [];
    if (name === "F-D0047-093.zip") {
      asked.push(request.headers.get("If-None-Match"));
      return asked.length > 1 ? new Response(null, { status: 304 }) : new Response(archive, { headers: { ETag: '"a"', "Last-Modified": new Date(published).toUTCString() } });
    }
    if (type === "json") return new Response(JSON.stringify(about(run)));
    const part = WIND_RANGES.indexOf(request.headers.get("Range")); // the rain is asked for with another range, and fails here
    return part < 0 ? new Response("", { status: 404 }) : new Response(wind({ run, hour: +hour, part, value: () => (part ? 4 : -3) }).slice(0, 1487173), { status: 206 });
  }, WINDS);
  try {
    const worker = await mf.getWorker(), get = async (query) => { const res = await mf.dispatchFetch(`http://localhost/api/winds${query}`); assert.equal(res.status, 200, query); return res.json(); };
    for (let k = 0; k < 2; k++) assert.equal((await worker.scheduled({ cron: "5-40/5 * * * *" })).outcome, "ok");
    assert.deepEqual(asked, [null, '"a"']);
    const list = await get("");
    assert.deepEqual([list.failed, list.towns.map((t) => [t.kind, t.id, t.towns]), list.model.map((m) => [m.id, m.hours.length, m.strongest[7]])], [{ towns: null, model: null }, [["12h", published, 44], ["3h", published, 44]], [[run, 8, 5]]]);
    const { counties } = await get(`?towns=${published}&kind=12h`), [town] = Object.values(counties[0].towns);
    assert.deepEqual([counties.length, town.speed.slice(0, 8), town.level.slice(0, 7), town.direction.slice(0, 7)], [22, "7 >=11 7", "4 >=6 4", "東北風 偏北風"]);
    const { nx, ny, wind: kept } = await get(`?model=${run}`), grid = inflateSync(Buffer.from(kept[48], "base64"));
    assert.deepEqual([grid.length, grid.readInt16LE(0), grid.readInt16LE(2), grid.readInt16LE(2 * nx * ny)], [4 * nx * ny, -30, 0, 70]);
  } finally {
    await mf.dispose();
  }
});

test("workerd: with everything asked for at once, the memory stays below the 128 MB that Cloudflare allows", { skip: miniflare ? false : "miniflare is not available" }, async (t) => {
  // Files of the same size as CWA's and NOAA's
  const now = Date.now(), run = Math.floor(now / (6 * HOUR)) * 6 * HOUR - 6 * HOUR, scan = Math.floor((now - 13 * 60e3) / 600e3) * 600e3, png = readFileSync(new URL("rain-map.png", import.meta.url));
  const grid = (nx, ny, step, unit, value) => JSON.stringify({ cwaopendata: { dataset: { datasetInfo: { parameterSet: { StartPointLongitude: "118", StartPointLatitude: "20", GridResolution: String(step), DateTime: tw(Math.floor(now / 600e3) * 600e3), GridDimensionX: String(nx), GridDimensionY: String(ny), ...unit } }, contents: { content: Array.from({ length: nx * ny }, (_, k) => value(k)).join(",") } } } });
  const number = (x) => `${(x < 0 ? "" : " ") + x.toExponential(3).toUpperCase()}`, end = new Uint8Array(2e6), dusk = lastDusk();
  // Light that is as hard to compress as the real one: 1.2 MB for a piece of a tile
  let seed = 1; const light = Object.assign(() => 0.1 + (seed = seed * 48271 % 2147483647) % 256 / 2048, { each: true, same: true }), noaa = bucket({ times: [scan, dusk], value: (c, r) => 20 - ((c * 7 + r * 13) % 60), drops: (c, r) => 18 - ((c * 5 + r * 11) % 60), light });
  const files = {
    "F-B0046-001.json": grid(441, 561, 0.0125, { Precipitation: "mm" }, (k) => number(k % 9 ? -99 : k % 40)), "O-B0045-001.json": grid(441, 561, 0.0125, { Precipitation: "mm" }, (k) => number(k % 9 ? 0 : k % 40)),
    "O-A0059-001.json": grid(921, 881, 0.0125, { Reflectivity: "dBZ" }, (k) => number(k % 7 ? -99 : k % 60)),
    "F-C0041-008.json": JSON.stringify({ cwaopendata: { Dataset: { DatasetInfo: { IssueTime: tw(now - 99 * HOUR), StartTime: tw(now - 90 * HOUR), EndTime: tw(now - 84 * HOUR) }, Contents: { ContentDescription: "", Content: { ContentText: "" } } } } }),
  };
  const model = (id, hour) => {
    if (id === "M-A0064") return region({ run, hour, value: () => hour }).subarray(0, 1487173);
    const m = globe({ run, hour, value: (x, y) => 2 * hour + ((x * 7 + y) % 5), order: 1 }), out = end.slice(); out.set(m, out.length - m.length); return out;
  };
  const townships = townshipZip({ issued: run, towns: 17, filler: 22, change: (all) => { all["10000_72hr_EN.xml"] = randomBytes(3e6).toString("latin1"); } }); // 60 MB in an archive of 4, as CWA's
  const reply = (url, Response, request) => {
    const name = url.pathname.split("/").pop(), [, id, hour, type] = /(M-A0064|M-A0060)-(\d{3})\.(\w+)$/.exec(name) || [], part = WIND_RANGES.indexOf(request.headers.get("Range"));
    if (name === "F-D0047-093.zip") return new Response(townships, { headers: { ETag: '"towns"', "Last-Modified": new Date(run).toUTCString() } });
    if (part >= 0) return new Response(wind({ run, hour: +hour, part, value: (x, y) => ((x * 7 + y * 13) % 90) / 10 }).slice(0, 1487173), { status: 206 });
    if (url.host.startsWith("noaa")) { const body = noaa(url); return new Response(body, { status: body === null ? 404 : 200 }); }
    if (id) return new Response(type === "json" ? JSON.stringify(about(run)) : model(id, +hour), { status: type === "json" ? 200 : 206 });
    if (name.endsWith(".png")) return new Response(png, { headers: { ETag: '"map"', "Last-Modified": "Thu, 24 Dec 2026 03:42:40 GMT" } });
    return new Response(files[name] || "", { status: files[name] ? 200 : 404, headers: { ETag: `"${name}"` } });
  };
  const paths = [...["宜蘭縣", "新北市", "桃園市", "彰化縣", "屏東縣"].map((c) => `rain?county=${encodeURIComponent(c)}&week=1`), `rain?county=${encodeURIComponent("桃園市")}`, "radar", "clouds?area=asia"], colour = ["taiwan", "asia"].map((area) => `clouds?area=${area}&look=colour&time=${encodeURIComponent(tw(dusk))}`);
  /**
   * The most memory while a new runtime answers what is asked for, looked at between the steps of the work, with the garbage that is not collected yet.
   * Collecting it before each look gives chance figures: a whole step can run between the two, and what it drops is counted.
   * trigger: with a run of the cron trigger at the same time, in which the winds of new forecasts are kept.
   */
  const measure = async (asks, trigger) => {
    const mf = start(reply, { inspectorPort: 9340, ...WINDS });
    try {
      await mf.ready;
      const kept = trigger && (await mf.getWorker()).scheduled({ cron: "5-40/5 * * * *" }).catch(() => {}); // the archive has no observations to read here
      const { ask, close } = await inspect(9340), from = Date.now();
      let going = true, most = 0;
      const watch = (async () => {
        while (going) {
          await new Promise((r) => setTimeout(r, 5));
          const { usedSize, backingStorageSize } = await ask("Runtime.getHeapUsage");
          most = Math.max(most, usedSize + backingStorageSize);
        }
      })();
      const got = await Promise.all(asks.map(async (path) => { const res = await mf.dispatchFetch(`http://localhost/api/${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } }); await res.arrayBuffer(); return res.status; }));
      await kept;
      const took = Date.now() - from;
      going = false; await watch; close();
      assert.deepEqual(got, asks.map(() => 200));
      if (trigger) { const list = await (await mf.dispatchFetch("http://localhost/api/winds")).json(); assert.deepEqual([list.towns.map((x) => x.towns), list.model[0].hours.length], [[374, 374], 4]); }
      t.diagnostic(`${asks.length} requests${trigger ? " and the trigger" : ""}: ${(most / 1e6).toFixed(0)} MB, ${(took / 1e3).toFixed(1)} s`);
      return most;
    } finally {
      await mf.dispose();
    }
  };
  // Which steps meet and when garbage is collected is left to chance, so the middle one of three runs counts.
  // Single runs until 2026-12-31: some 55 to 110 MB. The code from before large files were read in turn (PR #26) took 113 to 192 MB, even without the true colour pictures.
  for (const trigger of [false, true]) {
    const all = [];
    for (let k = 0; k < 3; k++) all.push(await measure([...paths, ...colour], trigger));
    const middle = all.sort((a, b) => a - b)[1];
    t.diagnostic(`middle one${trigger ? " with the trigger" : ""}: ${(middle / 1e6).toFixed(0)} MB, limit 115 MB`);
    assert.ok(middle > 10e6 && middle < 115e6, `${middle} bytes`);
  }
});
