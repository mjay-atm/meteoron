// Infrared cloud picture: reading CWA's satellite file and NOAA's tiles, taking the newer picture, keeping it in the Durable Object and handing it out through /api/clouds
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { gunzipSync } from "node:zlib";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { AREAS, cut, cutAreas, gridPoint, halfSides, readCwa, readNoaa, scanFiles, scanPath } from "../src/clouds.js";
import { RainForecast } from "../src/rain.js";
import { bucket, satellite, tile, tileList, tileNames } from "./satellite.mjs";

/** The byte for a place in one of the areas */
const byteAt = ({ v }, name, lat, lon) => { const { c0, r0, nx } = cut(AREAS[name]), { every } = AREAS[name], [c, r] = gridPoint(lat, lon); return v[Math.round((r - r0) / every) * nx + Math.round((c - c0) / every)]; };
const LEFT = 792, TOP = 800; // the full disk's column and line of the first point in CWA's file
const TILES = [7, 8, 9, 10, 16, 17, 18, 19, 26, 27, 28, 29, 36, 37, 38, 39];
const size = (name) => { const { nx, ny } = cut(AREAS[name]); return nx * ny; };

test("satellite file: the projection gives the file's own coordinates", () => {
  // [column, line], then the latitude and longitude CWA's file of 2026-12-26 23:20 has there
  for (const [c, r, lat, lon] of [[900, 900, 19.8364, 119.5679], [1000, 713, 23.6296, 121.073], [300, 20, 42.0927, 90.6345], [1800, 1400, 10.0198, 137.8167], [1500, 500, 27.9611, 131.1368]]) {
    const [x, y] = gridPoint(lat, lon);
    assert.ok(Math.hypot(x - LEFT - c, y - TOP - r) < .4, `${c}, ${r}: ${x}, ${y}`);
  }
});

test("satellite file: the areas in whole degrees, point by point; missing values stay missing", () => {
  const { time, value } = readCwa(satellite({ time: "20261226_1520", value: (c, r) => (c < 900 ? null : r < 700 ? -30.4 : 20.6), set: [[1011, 721, -71.26], [270, 1470, -99]] })), areas = cutAreas(value);
  assert.equal(new Date(time).toISOString(), "2026-12-26T15:20:00.000Z");
  assert.deepEqual(Object.values(areas).map((a) => a.min), [-71.3, -71.3], "a value between the points counts too, one outside the area does not");
  for (const name of ["asia", "taiwan"]) {
    assert.equal(areas[name].v.length, size(name));
    assert.deepEqual([byteAt(areas[name], name, 27, 123), byteAt(areas[name], name, 21, 123), byteAt(areas[name], name, 23, 117)], [110 - 30, 110 + 21, 0], name);
  }
  const { c0, r0, nx } = cut(AREAS.taiwan);
  assert.deepEqual([...areas.taiwan.v.entries()].filter(([, b]) => b === 110 - 71).map(([k]) => [c0 + k % nx - LEFT, r0 + Math.floor(k / nx) - TOP]), [[1011, 721]], "every point once, where the satellite has it");
  assert.ok(!areas.asia.v.includes(110 - 71), "every second point only");
  assert.ok(!cutAreas(readCwa(satellite({ time: "20261226_1520", value: () => 0 })).value).asia.v.includes(0), "the file covers both areas whole");
  assert.equal(cutAreas(readCwa(satellite({ time: "20261226_1520", value: () => null })).value).asia.min, null);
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
  for (const more of [{ time: "2026" }, { name: "temp_6_2um_nom" }, { scale: 3 }, { offset: 0 }, { shift: 2 }]) assert.throws(() => readCwa(satellite({ ...good, ...more })), /unexpected satellite file/, JSON.stringify(more));
  assert.throws(() => readCwa(satellite(good).subarray(0, 4000000)));
});

test("NOAA's tiles: the same scan gives the same areas as CWA's file, whatever the order of the tiles; missing values stay missing", async () => {
  // Cold in one place, with a gap in another, on a pattern that no shift leaves as it is
  const field = (c, r) => (Math.hypot(c - 1400, r - 1500) < 40 ? null : c === 1803 && r === 1521 ? -71.3 : 20.1 - (c % 37) - 2 * (r % 11));
  const time = Date.UTC(2026, 11, 26, 15, 20), noaa = await readNoaa([...TILES].reverse().map((n) => tile(n, { time, value: field })));
  const cwa = readCwa(satellite({ time: "20261226_1520", value: (c, r) => field(c + LEFT, r + TOP) }));
  assert.equal(noaa.time, cwa.time);
  const a = cutAreas(noaa.value), b = cutAreas(cwa.value);
  for (const name of Object.keys(AREAS)) {
    assert.equal(a[name].min, -71.3, name);
    assert.deepEqual([a[name].min, a[name].v.findIndex((x, i) => x !== b[name].v[i])], [b[name].min, -1], name);
  }
  assert.ok(a.asia.v.includes(0) && a.taiwan.v.filter((x) => x === 110 - 71).length === 1);
});

test("NOAA's tiles: one that is not as expected is refused, and so is a scan without one", async () => {
  const good = { time: Date.UTC(2026, 11, 26, 15, 20), value: () => 0 }, others = TILES.slice(1).map((n) => tile(n, good));
  assert.equal((await readNoaa([tile(7, good), ...others])).time, good.time);
  for (const more of [{ product: "HFD-020-B12-M1C14" }, { start: "2026360153000" }, { start: "26" }, { scale: 3 }, { points: 1000 }, { entries: 2 }]) await assert.rejects(readNoaa([tile(7, { ...good, ...more }), ...others]), /unexpected satellite tile/, JSON.stringify(more));
  await assert.rejects(readNoaa(others), /incomplete satellite scan/);
  await assert.rejects(readNoaa([others[0], ...others]), /incomplete satellite scan/);
  await assert.rejects(readNoaa([tile(7, good).subarray(0, 300), ...others]));
});

test("NOAA's list: the 16 tiles that hold the areas, the last made of each, and nothing while one is missing", () => {
  const time = Date.UTC(2026, 0, 5, 3, 0);
  assert.equal(scanPath(time), "AHI-L2-FLDK-ISatSS/2026/01/05/0300/OR_HFD-020-B12-M1C13-T");
  const names = tileNames(time), again = names[4].replace("_c2026", "_c2027");
  assert.ok(names.every((n) => n.startsWith(scanPath(time))));
  assert.deepEqual(scanFiles(tileList([...names.slice(0, 5), again, ...names.slice(5), names[0].replace("T007", "T088"), "AHI-L2-FLDK-ISatSS/2026/01/05/0300/../x.nc"])), names.with(4, again));
  for (const n of TILES) assert.equal(scanFiles(tileList(tileNames(time, [n]))), null, `without ${n}`);
  assert.equal(scanFiles(tileList([])), null);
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

/**
 * The Durable Object behind /api/clouds at the time `now` (Taiwan time on 2026-12-26 or later, such as "23:35"). CWA's file is answered
 * by cwa(request headers), NOAA's bucket by noaa(url) with text, bytes or null; first: CLOUD_FIRST. asked: "cwa", "cwa 304", "list 23:10" or "tile 23:10".
 */
function setup(t, { now, cwa = () => new Response("", { status: 503 }), noaa = bucket({ times: [], value: () => 0 }), first }) {
  const at = (clock) => Date.parse(`2026-12-26T${clock}:00+08:00`), asked = [], saved = new Map(), self = { cwa, noaa };
  mock.timers.enable({ apis: ["Date"], now: at(now) });
  t.after(() => mock.timers.reset());
  globalThis.fetch = async (u, init) => {
    const url = new URL(u);
    if (url.host !== "noaa-himawari9.s3.amazonaws.com") {
      assert.deepEqual([url.pathname, init.headers.Range], ["/Observation/O-A0043-004.hdf", "bytes=22799174-"], "only the values and what follows them");
      const res = await self.cwa(init.headers); asked.push(res.status === 304 ? "cwa 304" : "cwa"); return res;
    }
    const [, y, m, d, h, min] = /ISatSS\/(\d+)\/(\d+)\/(\d+)\/(\d\d)(\d\d)\//.exec(url.href), clock = new Date(Date.UTC(y, m - 1, d, +h + 8, min)).toISOString().slice(11, 16);
    asked.push(`${url.search ? "list" : "tile"} ${clock}`);
    const body = await self.noaa(url);
    return new Response(body, { status: body == null ? 404 : 200 });
  };
  const storage = {
    get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); }, delete: async (keys) => { for (const k of keys) saved.delete(k); },
    list: async ({ start, end, limit }) => new Map([...saved].filter(([k]) => k >= start && k < end).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
  };
  const env = { RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => rain.fetch(new Request(u)) }) }, ...(first && { CLOUD_FIRST: first }) };
  const make = () => new RainForecast({ storage }, env);
  let rain = make();
  const get = (area, time) => { _resetForTests(); return worker.fetch(new Request(`https://w.example/api/clouds?area=${area}${time ? `&time=${encodeURIComponent(time)}` : ""}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  /** The clock, source and lowest value of the picture that a visitor gets then, and what was asked for it */
  const see = async (clock) => {
    if (clock) mock.timers.setTime(at(clock));
    asked.length = 0;
    const { time, source, min } = await open(await get("taiwan"));
    return [`${time.slice(11, 16)} ${source} ${min}`, [...new Set(asked)].sort().join(", ")];
  };
  return Object.assign(self, { asked, saved, get, see, at, restart: () => { rain = make(); } });
}
/** CWA's file with its ETag, for a request that may name it */
const cwaFile = (time, value = () => 5, more) => (h) => (h["If-None-Match"] === time ? new Response(null, { status: 304 }) : new Response(satellite({ time, value, ...more }), { status: 206, headers: { ETag: time } }));
const open = async (res) => { const b = gunzipSync(Buffer.from(await res.arrayBuffer())), i = b.indexOf(10); return { ...JSON.parse(b.subarray(0, i)), v: b.subarray(i + 1) }; };
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("/api/clouds: both areas from one scan of NOAA's, asked about at most once a minute", async (t) => {
  const value = (c, r) => -(r % 50), S = setup(t, { now: "23:35", noaa: bucket({ times: [Date.UTC(2026, 11, 26, 15, 10), Date.UTC(2026, 11, 26, 15, 20)], value }) });
  const res = await S.get("asia"), d = await open(res);
  assert.deepEqual([res.status, res.headers.get("Content-Encoding"), res.headers.get("Content-Type")], [200, "gzip", "application/octet-stream"]);
  assert.deepEqual({ ...d, v: d.v.length }, { time: "2026-12-26T23:20:00+08:00", source: "noaa", min: -49, ...AREAS.asia, down: d.down, nx: d.nx, ny: d.ny, v: size("asia") });
  // The point straight below the satellite, counted from the first one in the answer
  assert.ok(gridPoint(0, 140.7).every((p, i) => Math.abs(p - d.down[i] - [cut(AREAS.asia).c0, cut(AREAS.asia).r0][i]) < 1e-9));
  assert.equal(S.asked.filter((a) => a === "tile 23:20").length, 16);
  assert.ok(S.asked.length < 50, "Cloudflare's free plan allows 50 requests at a time");
  S.asked.length = 0;
  const o = await open(await S.get("taiwan"));
  assert.deepEqual([o.time, o.v.length, S.asked], [d.time, size("taiwan"), []]);
  assert.ok([...S.saved.values()].every((f) => Object.values(f.areas || f).every((a) => !a.length || a.length < 1e6)), "each area fits the storage's 2 MB per entry");
  S.restart();
  assert.deepEqual(await S.see("23:41"), ["23:20 noaa -49", ""], "kept in the storage; the next scan cannot be whole yet");
  assert.deepEqual(await S.see("23:43"), ["23:20 noaa -49", "list 23:30"]);
  S.noaa = bucket({ times: [Date.UTC(2026, 11, 26, 15, 30)], value });
  assert.deepEqual(await S.see("23:45"), ["23:30 noaa -49", "list 23:30, tile 23:30"]);
});

test("/api/clouds: a scan that is missing or not whole is passed over, and never older than the picture shown", async (t) => {
  const scan = (clock) => S.at(clock), value = () => 5, S = setup(t, { now: "23:00" });
  // 22:40 is missing every day, 22:50 has only some of its tiles
  S.noaa = bucket({ times: [scan("22:20"), scan("22:30")], partial: [scan("22:50")], value });
  assert.equal((await S.see("23:05"))[0], "22:30 noaa 5");
  assert.deepEqual(await S.see("23:06"), ["22:30 noaa 5", "list 22:40, list 22:50"]);
  S.noaa = bucket({ times: [scan("22:20")], value });
  assert.deepEqual((await S.see("23:07"))[0], "22:30 noaa 5");
  S.noaa = bucket({ times: [scan("22:50")], value: () => 6 });
  assert.deepEqual((await S.see("23:08"))[0], "22:50 noaa 6");
});

test("/api/clouds: while NOAA is late CWA's file is read too, only when it has changed; the time never goes back", async (t) => {
  const scan = (clock) => S.at(clock), S = setup(t, { now: "20:35", cwa: cwaFile("20261226_1140", () => 1) });
  S.noaa = bucket({ times: [scan("20:20")], value: () => 2 });
  assert.deepEqual((await S.see())[0], "20:20 noaa 2");
  assert.ok(!(await S.see("21:00"))[1].includes("cwa"), "40 minutes old is still in time");
  assert.match((await S.see("21:01"))[1], /^cwa, list/);
  assert.deepEqual(await S.see("21:03"), ["20:20 noaa 2", "cwa 304, list 20:30, list 20:40, list 20:50"], "CWA's older file is not taken, and read only once");
  S.cwa = cwaFile("20261226_1230", () => 3);
  assert.equal((await S.see("21:20"))[0], "20:30 cwa 3");
  S.restart();
  assert.match((await S.see("21:22")).join(), /^20:30 cwa 3,cwa 304,/);
  S.noaa = bucket({ times: [scan("20:20"), scan("20:30")], value: () => 4 });
  assert.equal((await S.see("21:24"))[0], "20:30 cwa 3", "the same scan again changes nothing");
  S.noaa = bucket({ times: [scan("21:10")], value: () => 5 });
  assert.deepEqual((await S.see("21:26"))[0], "21:10 noaa 5");
  assert.ok(!(await S.see("21:28"))[1].includes("cwa"));
});

test("/api/clouds: with CLOUD_FIRST = cwa, NOAA is asked only while CWA is late", async (t) => {
  const scan = (clock) => S.at(clock), S = setup(t, { now: "21:20", first: "cwa", cwa: cwaFile("20261226_1230", () => 1) });
  S.noaa = bucket({ times: [scan("21:00"), scan("21:40")], value: () => 2 });
  assert.deepEqual(await S.see(), ["20:30 cwa 1", "cwa"]);
  assert.deepEqual(await S.see("21:45"), ["20:30 cwa 1", "cwa 304"]);
  assert.match((await S.see("21:55")).join(), /^21:40 noaa 2,cwa 304, list/);
  S.cwa = cwaFile("20261226_1330", () => 3);
  assert.deepEqual(await S.see("22:20"), ["21:40 noaa 2", "cwa"], "CWA is back, but not as far yet");
  S.cwa = cwaFile("20261226_1350", () => 4);
  assert.deepEqual(await S.see("22:41"), ["21:50 cwa 4", "cwa"]);
});

test("/api/clouds: after a failure the last picture stays with its own time; without any it says so; other areas are refused", async (t) => {
  const S = setup(t, { now: "23:35", noaa: () => { throw new Error("no route"); } });
  // A picture kept in an earlier form is not used
  S.saved.set("O-A0043-004", { format: 2, etag: "20261226_1420", time: "2026-12-26T22:20:00+08:00", areas: {} });
  const { value: none, log } = await quiet(() => S.get("asia"));
  assert.deepEqual([none.status, (await none.json()).error], [502, "NOAA 和氣象署的資料都讀不到，請稍後再試。"]);
  assert.match(log, /rain:clouds:noaa.*no route[^]*rain:clouds:cwa.*HTTP 503/);
  S.cwa = cwaFile("20261226_1440");
  assert.equal((await quiet(() => S.see("23:37"))).value[0], "22:40 cwa 5");
  S.cwa = cwaFile("20261226_1450", () => 5, { name: "other" });
  const { value: kept, log: more } = await quiet(() => S.see("23:39"));
  assert.equal(kept[0], "22:40 cwa 5");
  assert.match(more, /rain:clouds:cwa.*unexpected satellite file/);
  // A scan whose tiles cannot be fetched, though they are listed
  const whole = bucket({ times: [S.at("23:20")], value: () => 7 });
  S.noaa = (url) => (url.search ? whole(url) : null);
  assert.equal((await quiet(() => S.see("23:41"))).value[0], "22:40 cwa 5");
  S.noaa = whole;
  assert.equal((await quiet(() => S.see("23:43"))).value[0], "23:20 noaa 7");
  S.asked.length = 0;
  for (const area of ["", "world", "constructor"]) assert.equal((await S.get(area)).status, 400, area);
  assert.deepEqual(S.asked, []);
});

test("/api/clouds: a source that hangs keeps a visitor waiting for 8 seconds at most when there is a picture", async (t) => {
  const S = setup(t, { now: "23:35" });
  S.noaa = bucket({ times: [S.at("23:20")], value: () => 5 });
  await S.see();
  let answer;
  S.noaa = () => new Promise((done) => { answer = done; });
  mock.timers.reset(); mock.timers.enable({ apis: ["Date", "setTimeout"], now: S.at("23:45") });
  const seen = S.see();
  while (!answer) await new Promise(setImmediate);
  mock.timers.tick(8000);
  assert.equal((await seen)[0], "23:20 noaa 5");
  answer(tileList([]));
  while (S.asked.length < 1) await new Promise(setImmediate);
  await new Promise(setImmediate); // until the look has ended
});

test("/api/clouds with a time: read from NOAA's bucket once for both areas, kept for a day, and the latest ones are kept too", async (t) => {
  const S = setup(t, { now: "20:35", cwa: cwaFile("20261226_1230", () => 3) }), at = (clock) => `2026-12-26T${clock}:00+08:00`;
  const see = async (area, clock) => { S.asked.length = 0; const { time, source, min, nx, ny, v } = await open(await S.get(area, at(clock))); return [`${time.slice(11, 16)} ${source} ${min}`, v.length === (nx ? nx * ny : 0), [...new Set(S.asked)].sort().join(", ")]; };
  S.noaa = bucket({ times: [S.at("19:50"), S.at("20:20")], partial: [S.at("20:00")], value: () => 2 });
  await S.see();
  assert.deepEqual(await see("asia", "20:20"), ["20:20 noaa 2", true, ""], "the latest one");
  // Both areas at once: one look
  const both = await Promise.all([see("taiwan", "19:50"), see("asia", "19:50")]);
  assert.deepEqual(both.map((x) => x.slice(0, 2)), [["19:50 noaa 2", true], ["19:50 noaa 2", true]]);
  assert.deepEqual([S.asked.filter((a) => a === "list 19:50").length, S.asked.filter((a) => a === "tile 19:50").length], [1, 16]);
  S.restart();
  assert.deepEqual(await see("asia", "19:50"), ["19:50 noaa 2", true, ""], "kept in the storage");
  // Not whole, or missing: said so, with the area for the empty map, and asked for again the next time
  for (const clock of ["20:00", "20:10"]) for (const again of [1, 2]) assert.deepEqual(await see("taiwan", clock), [`${clock} undefined undefined`, true, `list ${clock}`], `${again}`);
  const none = await open(await S.get("taiwan", at("20:10")));
  assert.deepEqual({ ...none, v: none.v.length }, { time: at("20:10"), ...AREAS.taiwan, v: 0 });
  // One that was the latest, from CWA, stays CWA's
  await S.see("21:20");
  assert.deepEqual(await see("asia", "20:30"), ["20:30 cwa 3", true, ""]);
  // Older than 25 hours: deleted when the next one is kept
  assert.equal([...S.saved.keys()].filter((k) => k.startsWith("cloud:")).length, 6);
  mock.timers.setTime(S.at("20:35") + 24.8 * 3600e3);
  S.noaa = bucket({ times: [S.at("20:20") + 24 * 3600e3], value: () => 7 });
  await S.see();
  assert.deepEqual([...S.saved.keys()].filter((k) => k.startsWith("cloud:")).map((k) => k.slice(14, 22)), ["26T20:30", "26T20:30", "27T20:20", "27T20:20"]);
});

test("/api/clouds with a time: only whole 10 minutes of the last day; a failure is told and not kept", async (t) => {
  const S = setup(t, { now: "20:35", noaa: () => null });
  for (const time of ["2026-12-26T20:25:00+08:00", "2026-12-26T20:40:00+08:00", "2026-12-25T19:30:00+08:00", "2026-12-26T12:20:00Z", "x"]) {
    const res = await S.get("asia", time);
    assert.deepEqual([res.status, (await res.json()).error], [400, "時間不正確：只有最近一天、每 10 分鐘一次的衛星雲圖。"], time);
  }
  assert.deepEqual(S.asked, []);
  const { value: res, log } = await quiet(() => S.get("asia", "2026-12-26T19:50:00+08:00"));
  assert.deepEqual([res.status, (await res.json()).error], [502, "NOAA 的衛星雲圖暫時讀不到，請稍後再試。"]);
  assert.match(log, /rain:clouds:past.*HTTP 404/);
  S.noaa = bucket({ times: [S.at("19:50")], value: () => 2 });
  assert.equal((await open(await S.get("asia", "2026-12-26T19:50:00+08:00"))).min, 2);
});
