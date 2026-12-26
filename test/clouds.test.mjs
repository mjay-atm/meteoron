// Infrared cloud picture: reading CWA's satellite file, keeping it in the Durable Object and handing it out through /api/clouds
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { AREAS, gridPoint, readClouds } from "../src/clouds.js";
import { RainForecast } from "../src/rain.js";
import { satellite } from "./satellite.mjs";

/** The byte for a place in one of the areas */
const byteAt = ({ v }, name, lat, lon) => { const a = AREAS[name]; return v[Math.round((a.lat - lat) / a.step) * a.nx + Math.round((lon - a.lon) / a.step)]; };

test("satellite file: the projection gives the file's own coordinates", () => {
  // [column, line], then the latitude and longitude CWA's file of 2026-12-26 23:20 has there
  for (const [c, r, lat, lon] of [[900, 900, 19.8364, 119.5679], [1000, 713, 23.6296, 121.073], [300, 20, 42.0927, 90.6345], [1800, 1400, 10.0198, 137.8167], [1500, 500, 27.9611, 131.1368]]) {
    const [x, y] = gridPoint(lat, lon);
    assert.ok(Math.hypot(x - c, y - r) < .4, `${c}, ${r}: ${x}, ${y}`);
  }
});

test("satellite file: each point has the value nearest to it, in whole degrees; missing values stay missing", () => {
  const { time, areas } = readClouds(satellite({ time: "20261226_1520", value: (c, r) => (c < 900 ? null : r < 700 ? -30.4 : 20.6), set: [[1010, 720, -71.26]] }));
  assert.equal(new Date(time).toISOString(), "2026-12-26T15:20:00.000Z");
  assert.deepEqual(Object.values(areas).map((a) => a.min), [-71.3, -71.3], "a value between the points counts too");
  for (const name of ["asia", "taiwan"]) {
    assert.equal(areas[name].v.length, AREAS[name].nx * AREAS[name].ny);
    assert.deepEqual([byteAt(areas[name], name, 27, 123), byteAt(areas[name], name, 21, 123), byteAt(areas[name], name, 23, 117)], [110 - 30, 110 + 21, 0], name);
  }
  // The point is 2 km wide, so the finer area shows it once or twice and only there
  const cold = [...areas.taiwan.v.entries()].filter(([, b]) => b === 110 - 71).map(([k]) => gridPoint(AREAS.taiwan.lat - Math.floor(k / AREAS.taiwan.nx) * .02, AREAS.taiwan.lon + (k % AREAS.taiwan.nx) * .02));
  assert.ok(cold.length > 0 && cold.length < 4 && cold.every(([c, r]) => Math.abs(c - 1010) <= .5 && Math.abs(r - 720) <= .5), String(cold));
  assert.ok(!readClouds(satellite({ time: "20261226_1520", value: () => 0 })).areas.asia.v.includes(0), "the file covers both areas whole");
  assert.equal(readClouds(satellite({ time: "20261226_1520", value: () => null })).areas.asia.min, null);
});

test("satellite file: one that is not as expected is refused", () => {
  const good = { time: "20261226_1520", value: () => 0 };
  for (const more of [{ time: "2026" }, { name: "temp_6_2um_nom" }, { scale: 3 }, { offset: 0 }, { shift: 2 }]) assert.throws(() => readClouds(satellite({ ...good, ...more })), /unexpected satellite file/, JSON.stringify(more));
  assert.throws(() => readClouds(satellite(good).subarray(0, 4000000)));
});

test("coastlines: they lie where the areas are, and the closer map leaves Taiwan to the county files", () => {
  const { p, ...paths } = JSON.parse(readFileSync(new URL("../public/geo/coast.json", import.meta.url), "utf8"));
  const points = (d) => d.split("M").slice(1).flatMap((l) => { let x = 0, y = 0; return [...l.matchAll(/(-?\d+)[ ]?(-?\d+)/g)].map((m) => [((x += +m[1]) - p[1]) / p[0], ((y += +m[2]) - p[3]) / p[2]]); });
  assert.deepEqual(Object.keys(paths), Object.keys(AREAS));
  for (const [name, a] of Object.entries(AREAS)) {
    const all = points(paths[name]), near = (lon, lat, d) => all.some(([x, y]) => Math.hypot(x - lon, y - lat) < d);
    assert.ok(all.every(([x, y]) => x > a.lon - .4 && x < a.lon + a.step * a.nx + .4 && y < a.lat + .4 && y > a.lat - a.step * a.ny - .4), name);
    assert.ok(near(124.2, 24.4, .2) && near(119.65, 25.6, .3), `${name}: Ishigaki and the coast of Fujian`);
    assert.equal(near(120.85, 21.9, .1), name === "asia", `${name}: the southern tip of Taiwan`);
  }
});

/** The Durable Object behind /api/clouds, with CWA's file answered by reply(request headers) */
function setup(reply) {
  const asked = [], saved = new Map();
  globalThis.fetch = async (url, init) => { asked.push(`${new URL(url).pathname} ${init.headers.Range}`); return reply(init.headers); };
  const storage = { get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); } };
  const env = { RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => rain.fetch(new Request(u)) }) } };
  const make = () => new RainForecast({ storage }, env);
  let rain = make();
  const get = (area) => { _resetForTests(); return worker.fetch(new Request(`https://w.example/api/clouds?area=${area}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  return { asked, saved, get, restart: () => { rain = make(); }, look: () => { rain.nextClouds = 0; } };
}
const open = async (res) => { const b = gunzipSync(Buffer.from(await res.arrayBuffer())), i = b.indexOf(10); return { ...JSON.parse(b.subarray(0, i)), v: b.subarray(i + 1) }; };
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("/api/clouds: both areas from one read of the file, asked about at most once a minute", async () => {
  let time = "20261226_1520";
  const { asked, saved, get, restart, look } = setup((h) => (h["If-None-Match"] === time ? new Response(null, { status: 304 }) : new Response(satellite({ time, value: (c, r) => -(r % 50) }), { status: 206, headers: { ETag: time } })));
  const res = await get("asia"), d = await open(res);
  assert.deepEqual([res.status, res.headers.get("Content-Encoding"), res.headers.get("Content-Type")], [200, "gzip", "application/octet-stream"]);
  assert.deepEqual({ ...d, v: d.v.length }, { time: "2026-12-26T23:20:00+08:00", min: -49, ...AREAS.asia, v: AREAS.asia.nx * AREAS.asia.ny });
  const t = await open(await get("taiwan"));
  assert.deepEqual([t.time, t.v.length], [d.time, AREAS.taiwan.nx * AREAS.taiwan.ny]);
  assert.deepEqual(asked, ["/Observation/O-A0043-004.hdf bytes=22799174-"], "only the values and what follows them");
  look(); await get("asia"); restart();
  assert.equal((await open(await get("asia"))).time, d.time, "kept in the storage");
  assert.equal(asked.length, 3);
  time = "20261226_1530"; look();
  assert.equal((await open(await get("taiwan"))).time, "2026-12-26T23:30:00+08:00");
  assert.ok([...saved.values()].every((f) => Object.values(f.areas).every((a) => a.length < 1e6)), "each area fits the storage's 2 MB per entry");
});

test("/api/clouds: after a failure the last picture stays with its own time; without any it says so; other areas are refused", async () => {
  let reply = () => new Response("", { status: 503 });
  const { asked, get, look } = setup(() => reply());
  const { value: none, log } = await quiet(() => get("asia"));
  assert.deepEqual([none.status, (await none.json()).error], [502, "氣象署的衛星雲圖資料暫時讀不到，請稍後再試。"]);
  assert.match(log, /rain:clouds.*HTTP 503/);
  reply = () => new Response(satellite({ time: "20261226_1520", value: () => 5 }), { status: 206, headers: { ETag: "a" } });
  look();
  assert.equal((await open(await get("asia"))).time, "2026-12-26T23:20:00+08:00");
  reply = () => new Response(satellite({ time: "20261226_1530", value: () => 5, name: "other" }), { status: 206, headers: { ETag: "b" } });
  look();
  const { value: kept, log: more } = await quiet(() => get("asia"));
  assert.equal((await open(kept)).time, "2026-12-26T23:20:00+08:00");
  assert.match(more, /rain:clouds.*unexpected satellite file/);
  const n = asked.length;
  for (const area of ["", "world", "constructor"]) assert.equal((await get(area)).status, 400, area);
  assert.equal(asked.length, n);
});
