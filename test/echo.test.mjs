// Radar echoes: reading CWA's grid, keeping it in the Durable Object and handing it out through /api/radar
import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { readEcho } from "../src/echo.js";
import { RainForecast } from "../src/rain.js";

/** The file's layout as CWA wrote it on 2026-12-26 */
const file = (values, nx, ny, more = {}) => ({ cwaopendata: { dataid: "O-A0059-001", dataset: {
  datasetInfo: { datasetDescription: "雷達合成回波", parameterSet: { StartPointLongitude: "115.0", StartPointLatitude: "18.0", GridResolution: "0.0125", DateTime: "2026-12-26T21:50:00+08:00", GridDimensionX: String(nx), GridDimensionY: String(ny), Reflectivity: "dBZ", ...more } },
  contents: { contentDescription: "", content: values.map((v) => v.toExponential(3).toUpperCase()).join(",") },
} } });

test("echo grid: values rounded down and packed as runs; no echo and no data are told apart", () => {
  const g = readEcho(file([-999, -999, -99, -99, -99, -.5, 0, .9, 14.9, 66, 75, 63.4], 4, 3));
  assert.deepEqual(g, { time: Date.parse("2026-12-26T21:50:00+08:00"), lon: 115, lat: 18, step: .0125, nx: 4, ny: 3, v: ":2;4<2J~2{" });
});

test("echo grid: a file that is not as expected is refused", () => {
  const bad = (change, why) => assert.throws(() => { const f = file([1, 2, 3, 4], 2, 2); change(f.cwaopendata.dataset); readEcho(f); }, why);
  bad((d) => { d.contents.content += ",1.000E+00"; }, /incomplete/);
  bad((d) => { d.contents.content = "1,2,3"; }, /incomplete/);
  bad((d) => { d.contents.content = "1,2,x,4"; }, /unreadable/);
  bad((d) => { d.contents.content = "1,2,,4"; }, /unreadable/);
  bad((d) => { d.datasetInfo.parameterSet.Reflectivity = "mm"; }, /unexpected/);
  bad((d) => { d.datasetInfo.parameterSet.DateTime = "-"; }, /unexpected/);
});

/** The Durable Object behind /api/radar, with CWA's file answered by reply() */
function setup(reply) {
  const asked = [], saved = new Map();
  globalThis.fetch = async (url, init) => {
    asked.push(new URL(url).pathname);
    const res = reply(), etag = res.headers.get("ETag");
    return etag && init.headers["If-None-Match"] === etag ? new Response(null, { status: 304 }) : res;
  };
  const make = () => new RainForecast({ storage: { get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); } } });
  let rain = make();
  const env = { RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => rain.fetch(new Request(u)) }) } };
  const get = () => { _resetForTests(); return worker.fetch(new Request("https://w.example/api/radar", { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  return { asked, get, restart: () => { rain = make(); }, look: () => { rain.nextEcho = 0; } };
}
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("/api/radar: the whole grid in TWD97; the file is read once and asked about at most once a minute", async () => {
  let time = "2026-12-26T21:50:00+08:00";
  const { asked, get, restart, look } = setup(() => Response.json(file([-999, -99, 20, 30], 2, 2, { DateTime: time }), { headers: { ETag: time } }));
  const d = await (await get()).json();
  assert.deepEqual({ ...d, fetched: "", lon: +d.lon.toFixed(4), lat: +d.lat.toFixed(4) }, { fetched: "", time, lon: 115.0082, lat: 17.9982, step: .0125, nx: 2, ny: 2, v: ":;PZ" });
  await get();
  assert.deepEqual(asked, ["/Observation/O-A0059-001.json"], "and none of the rain files");
  restart();
  assert.equal((await (await get()).json()).v, ":;PZ", "unchanged: the stored result");
  time = "2026-12-26T22:00:00+08:00"; look();
  assert.equal((await (await get()).json()).time, time);
});

test("/api/radar: after a failure the last echoes stay with their own time; without any it says so", async () => {
  let ok = true;
  const { get, look } = setup(() => (ok ? Response.json(file([1, 2, 3, 4], 2, 2)) : new Response("", { status: 503 })));
  await get();
  ok = false; look();
  const { value: res, log } = await quiet(get);
  assert.match(log, /rain:echo.*HTTP 503/);
  assert.deepEqual([res.status, (await res.json()).time], [200, "2026-12-26T21:50:00+08:00"]);
  const { value: none } = await quiet(setup(() => new Response("", { status: 503 })).get);
  assert.deepEqual([none.status, (await none.json()).error], [502, "氣象署的雷達回波暫時讀不到，請稍後再試。"]);
});
