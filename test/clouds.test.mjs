// Infrared cloud picture: reading CWA's satellite file, keeping it in the Durable Object and handing it out through /api/clouds
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { AREAS, cut, gridPoint, halfSides, readClouds } from "../src/clouds.js";
import { RainForecast } from "../src/rain.js";
import { satellite } from "./satellite.mjs";

/** The byte for a place in one of the areas */
const byteAt = ({ v }, name, lat, lon) => { const { c0, r0, nx } = cut(AREAS[name]), { every } = AREAS[name], [c, r] = gridPoint(lat, lon); return v[Math.round((r - r0) / every) * nx + Math.round((c - c0) / every)]; };
const size = (name) => { const { nx, ny } = cut(AREAS[name]); return nx * ny; };

test("satellite file: the projection gives the file's own coordinates", () => {
  // [column, line], then the latitude and longitude CWA's file of 2026-12-26 23:20 has there
  for (const [c, r, lat, lon] of [[900, 900, 19.8364, 119.5679], [1000, 713, 23.6296, 121.073], [300, 20, 42.0927, 90.6345], [1800, 1400, 10.0198, 137.8167], [1500, 500, 27.9611, 131.1368]]) {
    const [x, y] = gridPoint(lat, lon);
    assert.ok(Math.hypot(x - c, y - r) < .4, `${c}, ${r}: ${x}, ${y}`);
  }
});

test("satellite file: the areas in whole degrees, point by point; missing values stay missing", () => {
  const { time, areas } = readClouds(satellite({ time: "20261226_1520", value: (c, r) => (c < 900 ? null : r < 700 ? -30.4 : 20.6), set: [[1011, 721, -71.26], [270, 1470, -99]] }));
  assert.equal(new Date(time).toISOString(), "2026-12-26T15:20:00.000Z");
  assert.deepEqual(Object.values(areas).map((a) => a.min), [-71.3, -71.3], "a value between the points counts too, one outside the area does not");
  for (const name of ["asia", "taiwan"]) {
    assert.equal(areas[name].v.length, size(name));
    assert.deepEqual([byteAt(areas[name], name, 27, 123), byteAt(areas[name], name, 21, 123), byteAt(areas[name], name, 23, 117)], [110 - 30, 110 + 21, 0], name);
  }
  const { c0, r0, nx } = cut(AREAS.taiwan);
  assert.deepEqual([...areas.taiwan.v.entries()].filter(([, b]) => b === 110 - 71).map(([k]) => [c0 + k % nx, r0 + Math.floor(k / nx)]), [[1011, 721]], "every point once, where the satellite has it");
  assert.ok(!areas.asia.v.includes(110 - 71), "every second point only");
  assert.ok(!readClouds(satellite({ time: "20261226_1520", value: () => 0 })).areas.asia.v.includes(0), "the file covers both areas whole");
  assert.equal(readClouds(satellite({ time: "20261226_1520", value: () => null })).areas.asia.min, null);
});

test("areas: the file for Taiwan holds every township with what the page shows around it, the outlying islands included", () => {
  const { at: [lat, lon] } = AREAS.taiwan, [h, w] = halfSides(AREAS.taiwan), index = JSON.parse(readFileSync(new URL("../public/geo/index.json", import.meta.url), "utf8"));
  let n = 0;
  for (const [county, id] of Object.entries(index)) {
    const g = JSON.parse(readFileSync(new URL(`../public/geo/${id}.json`, import.meta.url), "utf8"));
    for (const t of g.towns) {
      const [px, x0, py, y0] = t.p || g.p, pts = t.d.split("M").slice(1).flatMap((l) => { let x = 0, y = 0; return [...l.matchAll(/(-?\d+) (-?\d+)/g)].map((m) => [((x += +m[1]) - x0) / px, ((y += +m[2]) - y0) / py]); });
      const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]), [a, b, c, d] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
      // The page shows a square of 1.14 times the longer side, at least 20 km (townArea); 20 km more on each side also covers the 40 km around anyone in the township
      const r = Math.max(10, (b - a) * 111.3 * Math.cos((c + d) / 2 * Math.PI / 180) * .57, (d - c) * 110.6 * .57) + 20, y = (c + d) / 2, x = (a + b) / 2;
      assert.ok(y + r / 110.6 < lat + h && y - r / 110.6 > lat - h && x + r / 99 < lon + w && x - r / 99 > lon - w, county + t.n);
      n++;
    }
  }
  assert.equal(n, 368);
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
    const all = points(paths[name]), near = (lon, lat, d) => all.some(([x, y]) => Math.hypot(x - lon, y - lat) < d), [h, w] = halfSides(a);
    assert.ok(all.every(([x, y]) => Math.abs(x - a.at[1]) < w + .4 && Math.abs(y - a.at[0]) < h + .4), name);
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
  assert.deepEqual({ ...d, v: d.v.length }, { time: "2026-12-26T23:20:00+08:00", min: -49, ...AREAS.asia, down: d.down, nx: d.nx, ny: d.ny, v: size("asia") });
  // The point straight below the satellite, counted from the first one in the answer
  assert.ok(gridPoint(0, 140.7).every((p, i) => Math.abs(p - d.down[i] - [cut(AREAS.asia).c0, cut(AREAS.asia).r0][i]) < 1e-9));
  const t = await open(await get("taiwan"));
  assert.deepEqual([t.time, t.v.length], [d.time, size("taiwan")]);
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
