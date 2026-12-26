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

/** The same file as the history API has it, always XML */
const xml = (time) => {
  const tags = (o) => Object.entries(o).map(([k, v]) => `<${k}>${typeof v === "object" ? tags(v) : v}</${k}>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n${tags(file([-999, -99, 20, 30], 2, 2, { DateTime: time }))}`;
};

/** The Durable Object behind /api/radar, with CWA's file answered by reply(url) */
function setup(reply) {
  const asked = [], saved = new Map();
  globalThis.fetch = async (url, init) => {
    asked.push(new URL(url).pathname);
    const res = reply(new URL(url)), etag = res.headers.get("ETag");
    return etag && init.headers["If-None-Match"] === etag ? new Response(null, { status: 304 }) : res;
  };
  const storage = {
    get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); }, delete: async (keys) => { for (const k of keys) saved.delete(k); },
    list: async ({ start, end, limit }) => new Map([...saved].filter(([k]) => k >= start && k < end).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
  };
  const env = { CWA_API_KEY: "CWA-SECRET", RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => rain.fetch(new Request(u)) }) } };
  const make = () => new RainForecast({ storage }, env);
  let rain = make();
  const get = (time) => { _resetForTests(); return worker.fetch(new Request(`https://w.example/api/radar${time ? `?time=${encodeURIComponent(time)}` : ""}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  return { asked, saved, get, restart: () => { rain = make(); }, look: () => { rain.nextEcho = 0; } };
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

const DAY = 864e5, STEP = 6e5, recent = Math.floor(Date.now() / STEP) * STEP - 6 * STEP; // an hour ago
const text = (ms) => `${new Date(ms + 8 * 36e5).toISOString().slice(0, 19)}+08:00`;
const pastPath = (ms) => `/historyapi/v1/getData/O-A0059-001/${text(ms).slice(0, 19).replace(/[-T:]/g, "/")}`;
/** The history API and its storage: a redirect to the file of the time asked for */
const history = (u) => (u.hostname === "opendata.cwa.gov.tw"
  ? new Response(null, { status: 302, headers: { Location: `https://storage.example/${u.pathname.split("/").slice(5).join("-")}` } })
  : new Response(xml(u.pathname.slice(1).replace(/^(\d+-\d+-\d+)-(\d+)-(\d+)-(\d+)$/, "$1T$2:$3:$4+08:00"))));

test("/api/radar?time=: a past time comes from the history API once and is then kept", async () => {
  const { asked, get, restart } = setup(history), time = text(recent);
  const d = await (await get(time)).json();
  assert.deepEqual([d.time, d.v, d.nx, +d.lon.toFixed(4)], [time, ":;PZ", 2, 115.0082]);
  assert.deepEqual(asked, [pastPath(recent), `/${time.slice(0, 19).replace(/[T:]/g, "-")}`]);
  restart();
  assert.equal((await (await get(time)).json()).v, ":;PZ");
  assert.equal(asked.length, 2, "the kept one");
});

test("/api/radar?time=: the latest echoes are kept too, and those of more than 25 hours ago are deleted", async () => {
  const { asked, saved, get } = setup(() => Response.json(file([1, 2, 3, 4], 2, 2, { DateTime: text(recent) })));
  for (const ago of [2 * DAY, 26 * 36e5, 23 * 36e5]) saved.set(`echo:${text(recent - ago)}`, {});
  await get();
  assert.deepEqual([...saved.keys()].filter((k) => k.startsWith("echo:")).sort(), [`echo:${text(recent - 23 * 36e5)}`, `echo:${text(recent)}`]);
  assert.equal((await (await get(text(recent))).json()).time, text(recent));
  assert.deepEqual(asked, ["/Observation/O-A0059-001.json"]);
});

test("/api/radar?time=: a time without a file is named as such, never filled with another one", async () => {
  const { get } = setup(() => new Response("", { status: 404 }));
  const res = await get(text(recent));
  assert.equal(res.status, 200);
  const { fetched, ...d } = await res.json();
  assert.deepEqual(d, { time: text(recent), v: null });

  // A file whose own time is another one is refused, and the key is in no answer or log
  const other = setup((u) => (u.hostname === "opendata.cwa.gov.tw" ? history(u) : new Response(xml(text(recent - STEP)))));
  const { value: wrong, log } = await quiet(() => other.get(text(recent)));
  assert.equal(wrong.status, 502);
  assert.match(log, /rain:echo.*another time/);
  const { value: down, log: more } = await quiet(() => setup(() => new Response("", { status: 503 })).get(text(recent)));
  assert.equal(down.status, 502);
  assert.match(more, /rain:echo.*HTTP 503/);
  assert.doesNotMatch(log + more + await wrong.text() + await down.text(), /SECRET/);
});

test("/api/radar?time=: only the 10-minute times of the last 25 hours; anything else does not reach CWA", async () => {
  const { asked, get } = setup(history);
  for (const time of [text(recent + 6e4), text(recent + DAY), text(recent - 25 * 36e5), new Date(recent).toISOString(), "yesterday", "../O-A0001-001"]) {
    const res = await get(time);
    assert.deepEqual([res.status, (await res.json()).error], [400, "時間不正確：只有最近一天、每 10 分鐘一次的雷達回波。"], time);
  }
  assert.deepEqual(asked, []);
  assert.equal((await get(text(recent - 23 * 36e5))).status, 200);
});
