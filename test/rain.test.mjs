// Tests for the forecast rain amounts. rain-map.png is CWA's own F-C0035-024 as published 2026-12-24 11:42 (Open Government Data License, Taiwan).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { RainForecast, decodePng, gridTowns, mapAmount, readDigit, readMap, readRadar, readTyphoon, unpack } from "../src/rain.js";
import { POINTS, ZONES } from "../src/rain-points.js";
import { _resetForTests } from "../src/api.js";
import worker from "../src/index.js";

const HOUR = 3600e3;
const PNG = new Uint8Array(readFileSync(new URL("rain-map.png", import.meta.url)));
const PUBLISHED = "Thu, 24 Dec 2026 03:42:40 GMT", NOON = Date.parse("2026-12-24T12:00:00+08:00");
const tw = (ms) => new Date(ms + 8 * HOUR).toISOString().replace(/\.\d+Z$/, "+08:00");
const geo = (id) => JSON.parse(readFileSync(new URL(`../public/geo/${id}.json`, import.meta.url), "utf8"));

/** A radar file on a coarse grid over Taiwan; at(lon, lat) gives the value */
const radar = (time, at, step = 0.25, lon0 = 118) => {
  const nx = 5.5 / step + 1, ny = 7 / step + 1, v = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v.push(at(lon0 + i * step, 20 + j * step).toExponential(3));
  return { cwaopendata: { dataset: { datasetInfo: { parameterSet: { StartPointLongitude: String(lon0), StartPointLatitude: "20", GridResolution: String(step), DateTime: tw(time), GridDimensionX: String(nx), GridDimensionY: String(ny), Precipitation: "mm" } }, contents: { content: v.join(", ") } } } };
};
const typhoon = (issued, start, value) => ({ cwaopendata: { Dataset: {
  DatasetInfo: { IssueTime: tw(issued), StartTime: tw(start), EndTime: tw(start + 6 * HOUR) },
  Contents: { ContentDescription: "一個130行 X 130列的數值資料矩陣（TWD67）。第1行之緯度為北緯20.8度，第130行為北緯26.65度;第1列之經度為東經117.56，第130列為東經123.91度。", Content: { ContentText: Array(130).fill(Array(130).fill(value).join(",")).join("\n") } },
} } });

test("township points: the same 368 townships as the page's map, each with points at its own place", () => {
  const index = geo("index");
  let n = 0;
  for (const [county, id] of Object.entries(index)) {
    const { towns, p } = geo(id);
    assert.deepEqual(Object.keys(POINTS[county]).sort(), towns.map((t) => t.n).sort(), county);
    for (const t of towns) {
      const { zone, runs } = unpack(POINTS[county][t.n]), [a, b, c, d] = ZONES[zone], own = t.p || p;
      let count = 0, sx = 0, sy = 0;
      for (let r = 0; r < runs.length; r += 3) { count += runs[r + 2]; sx += runs[r + 2] * (runs[r + 1] + (runs[r + 2] - 1) / 2); sy += runs[r + 2] * runs[r]; }
      assert.ok(count >= 10, `${county}${t.n} has ${count} points`);
      // The middle of the points, in the page map's units, lies within the township's outline box
      const x = own[0] * ((sx / count - b) / a) + own[1], y = own[2] * ((sy / count - d) / c) + own[3], X = [], Y = [];
      for (const ring of t.d.split("M").slice(1)) { let px = 0, py = 0; const v = ring.match(/-?\d+/g).map(Number); for (let i = 0; i < v.length; i += 2) { X.push(px += v[i]); Y.push(py += v[i + 1]); } }
      assert.ok(x > Math.min(...X) && x < Math.max(...X) && y > Math.min(...Y) && y < Math.max(...Y), `${county}${t.n} is out of place`);
      n++;
    }
  }
  assert.equal(n, 368);
});

test("map: times and amounts agree with values worked out by a separate program", async () => {
  const m = await readMap(PNG, Date.parse(PUBLISHED));
  assert.deepEqual([m.issued, m.s, m.e], ["2026-12-24T11:30:00+08:00", "2026-12-25T20:00:00+08:00", "2026-12-26T08:00:00+08:00"]);
  const v = (c, t) => m.towns[c][t];
  // Large mountain townships: a small peak sets the largest amount, the average stays low
  assert.deepEqual(v("花蓮縣", "秀林鄉"), [30, 40, 3.7, 6.8]);
  assert.deepEqual(v("南投縣", "仁愛鄉"), [20, 30, 4.5, 8.4]);
  assert.deepEqual(v("桃園市", "復興區").slice(0, 2), [15, 20]);
  // City, coast and islands, the ones drawn in insets included
  assert.deepEqual(v("臺中市", "中區"), [0, 0.5, 0, 0.5]);
  assert.deepEqual(v("臺北市", "北投區").slice(0, 2), [20, 30]);
  assert.deepEqual(v("屏東縣", "琉球鄉"), [1, 2, 1, 2]);
  assert.deepEqual(v("臺東縣", "蘭嶼鄉").slice(0, 2), [5, 10]);
  assert.deepEqual(v("金門縣", "金城鎮"), [0, 0.5, 0, 0.5]);
  assert.equal(v("金門縣", "烏坵鄉"), null, "CWA's map does not show it");
});

test("map: may be stored before the issue time written on it, but not long before or after", async () => {
  const issued = Date.parse("2026-12-24T11:30:00+08:00");
  assert.equal((await readMap(PNG, issued - 44 * 60000)).issued, "2026-12-24T11:30:00+08:00", "as CWA did with the maps of 2026-12-25 05:30");
  for (const h of [-4, 25]) await assert.rejects(readMap(PNG, issued + h * HOUR), /do not fit together/);
});

test("map: anything drawn differently is refused, not guessed", async () => {
  const at = Date.parse(PUBLISHED);
  await assert.rejects(readMap(PNG, at + 30 * HOUR), /do not fit together/, "an old picture under a new date");
  await assert.rejects(readMap(PNG.subarray(0, 2000), at));
  await assert.rejects(readMap(new TextEncoder().encode("<html>".padEnd(99)), at), /not a PNG/);
  // Repack the picture after a change to its pixels
  const redraw = async (change) => {
    const { px, at: offset } = await decodePng(PNG);
    for (let y = 0; y < 1500; y++) px[offset(0, y) - 1] = 0;
    change(px, offset);
    const data = new Uint8Array(await new Response(new Blob([px]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const out = new Uint8Array(33 + 12 + data.length); // readers of CWA's files skip the checksums, so they stay empty
    out.set(PNG.subarray(0, 33)); new DataView(out.buffer).setUint32(33, data.length); out.set([73, 68, 65, 84], 37); out.set(data, 41);
    return out;
  };
  assert.ok((await readMap(await redraw(() => {}), at)).towns);
  await assert.rejects(readMap(await redraw((px, o) => { px[o(1178, 711)] ^= 1; }), at), /colour bar/);
  await assert.rejects(readMap(await redraw((px, o) => { for (let y = 200; y < 700; y++) px.fill(255, o(14, y), o(1060, y)); }), at), /borders/);
  await assert.rejects(readMap(await redraw((px, o) => { for (let y = 104; y < 150; y++) px.copyWithin(o(446, y), o(465, y), o(484, y)); }), at), /do not fit together|not readable|laid out/, "20:00 changed to 00:00");
  await assert.rejects(readMap(await redraw((px, o) => { for (let y = 120; y < 124; y++) px.fill(0, o(440, y), o(700, y)); }), at), /not readable|laid out/);
});

test("map: the largest class needs three points, and averages are ranges", () => {
  const points = (o) => Object.assign(Array(18).fill(0), o);
  assert.deepEqual(mapAmount(points({ 0: 100 })), [0, 0.5, 0, 0.5]);
  assert.deepEqual(mapAmount(points({ 3: 97, 5: 3 })), [10, 15, 2.2, 5.3]);
  assert.deepEqual(mapAmount(points({ 3: 98, 5: 2 })).slice(0, 2), [2, 5], "two stray points do not count");
  assert.deepEqual(mapAmount(points({ 3: 97, 5: 1, 6: 2 })).slice(0, 2), [10, 15], "higher points still count towards the class below");
  assert.deepEqual(mapAmount(points({ 16: 50, 17: 50 })), [300, null, 250, null]);
  assert.equal(mapAmount(points({ 0: 2 })), null);
  assert.equal(mapAmount(points({ 0: 10 }), 11), null, "mostly unknown colours");
});

test("map: digits that fit nothing are not read", () => {
  assert.equal(readDigit([Array(160).fill(0)]), null);
  assert.equal(readDigit([Array(160).fill(15)]), null);
  assert.equal(readDigit([Array.from({ length: 160 }, (_, i) => i % 10)]), null);
});

test("map: 7 and 9, known only from the smaller numbers beside the colour bar, are read there too", async () => {
  // Enlarge each number of the bar to the size of the title digits, as was done for the shapes of 7 and 9
  const { px, at } = await decodePng(PNG);
  const digit = (x0, x1, y0, y1) => {
    const k = (y1 - y0) / 31, mid = (x0 + x1) / 2;
    const ink = (X, Y) => (X < x0 || X >= x1 || Y < y0 || Y >= y1 ? 0 : Math.max(0, 237 - px[at(X, Y)]));
    const dark = (x, y) => { // between the four pixels around the point
      const X = mid + (x + 0.5 - 10) * k - 0.5, Y = y0 + (y + 0.5) * k - 0.5, i = Math.floor(X), j = Math.floor(Y), p = X - i, q = Y - j;
      return (1 - q) * ((1 - p) * ink(i, j) + p * ink(i + 1, j)) + q * ((1 - p) * ink(i, j + 1) + p * ink(i + 1, j + 1));
    };
    return readDigit([-2, -1, 0, 1, 2].map((dx) => Array.from({ length: 160 }, (_, i) => { const x = 2 * (i % 10) + dx, y = 2 * Math.floor(i / 10); return dark(x, y) + dark(x + 1, y) + dark(x, y + 1) + dark(x + 1, y + 1); })));
  };
  assert.deepEqual([digit(1126, 1139, 973, 998), digit(1141, 1155, 973, 998)], ["7", "0"]);
  assert.deepEqual([digit(1126, 1139, 932, 956), digit(1142, 1156, 932, 956)], ["9", "0"]);
  assert.deepEqual([digit(1127, 1139, 1099, 1124), digit(1128, 1136, 1226, 1250)], ["3", "1"]);
});

test("grid: largest and average of the points, with TWD67 grid positions", () => {
  const plane = { lon: 118, lat: 20, dx: 0.25, dy: 0.25, nx: 23, ny: 29 };
  const v = Float64Array.from({ length: 23 * 29 }, (_, k) => 10 * (118 + (k % 23) * 0.25) - 1180);
  const t = gridTowns({ ...plane, v });
  // 中壢區 spans about 121.15 to 121.28 E; its TWD67 longitudes are 0.0082 smaller
  const [max, , mean] = t["桃園市"]["中壢區"];
  assert.ok(Math.abs(max - 32.7) <= 0.2 && Math.abs(mean - 32.2) <= 0.2, `${max} ${mean}`);
  assert.equal(t["臺中市"]["中區"].length, 4, "a township smaller than a grid cell has a value too");
  // One wet grid point near the middle of 秀林鄉 keeps its value; its neighbours in other townships get only their share
  const fine = { lon: 118, lat: 20, dx: 0.0125, dy: 0.0125, nx: 441, ny: 561 }, w = new Float64Array(441 * 561);
  w[Math.round((24.13 - 20) / 0.0125) * 441 + Math.round((121.45 - 118) / 0.0125)] = 50;
  const f = gridTowns({ ...fine, v: w });
  assert.deepEqual(f["花蓮縣"]["秀林鄉"].slice(0, 2), [50, 50]);
  assert.ok(f["花蓮縣"]["秀林鄉"][2] < 0.2);
  assert.deepEqual(f["花蓮縣"]["壽豐鄉"], [0, 0, 0, 0]);
  // No data over the west: only the townships there are left out
  const gap = gridTowns({ ...plane, v: v.map((x, k) => (k % 23 < 4 ? NaN : x)) });
  assert.equal(gap["金門縣"]["金城鎮"], null);
  assert.ok(gap["桃園市"]["中壢區"]);
});

test("radar: -99 is no rain only where the radar has data", () => {
  const t = NOON, east = (lon) => lon > 120.6;
  const r = readRadar(radar(t, (lon) => (lon > 121.4 ? 3 : -99)), radar(t, (lon) => (east(lon) ? 0 : -1)));
  assert.deepEqual([r.s, r.e], ["2026-12-24T12:00:00+08:00", "2026-12-24T13:00:00+08:00"]);
  assert.deepEqual(r.towns["宜蘭縣"]["宜蘭市"], [3, 3, 3, 3]);
  assert.deepEqual(r.towns["桃園市"]["新屋區"], [0, 0, 0, 0]);
  assert.equal(r.towns["金門縣"]["金城鎮"], null);
  assert.throws(() => readRadar(radar(t, () => 0), radar(t, () => 0, 0.5)), /do not match/);
  assert.throws(() => readRadar(radar(t, () => 0), radar(t - 2 * HOUR, () => 0)), /do not match/);
});

test("typhoon: read while its period lasts, ignored once it is over", () => {
  const y = readTyphoon(typhoon(NOON, NOON + 3 * HOUR, 12.34), NOON);
  assert.deepEqual([y.s, y.towns["臺東縣"]["綠島鄉"]], ["2026-12-24T15:00:00+08:00", [12.3, 12.3, 12.3, 12.3]]);
  assert.equal(readTyphoon(typhoon(NOON - 90 * HOUR, NOON - 80 * HOUR, 5), NOON).towns, null);
  const odd = typhoon(NOON, NOON, 1); odd.cwaopendata.Dataset.Contents.ContentDescription = "260行 X 260列";
  assert.throws(() => readTyphoon(odd, NOON), /unexpected typhoon grid/);
});

/** The Durable Object with mocked files: name -> () => Response; anything else is 404 */
function setup(files) {
  const calls = [], saved = new Map();
  globalThis.fetch = async (url, init) => {
    const name = new URL(url).pathname.split("/").pop(); calls.push(name);
    if (!files[name]) return new Response("", { status: 404 });
    const res = files[name](), etag = res.headers.get("ETag");
    return etag && init.headers["If-None-Match"] === etag ? new Response(null, { status: 304 }) : res;
  };
  const storage = { get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); } };
  return { calls, make: () => new RainForecast({ storage }) };
}
const png = (etag = "a", published = PUBLISHED) => () => new Response(PNG, { headers: { ETag: etag, "Last-Modified": published } });
const over = () => Response.json(typhoon(NOON - 90 * HOUR, NOON - 80 * HOUR, 5), { headers: { ETag: "old" } });
const all = { "F-C0035-015.png": png(), "F-C0035-017.png": png(), "F-C0035-023.png": png(), "F-C0035-024.png": png(), "F-C0041-008.json": over,
  "F-B0046-001.json": () => Response.json(radar(NOON, () => 1.5)), "O-B0045-001.json": () => Response.json(radar(NOON, () => 0)) };
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("Durable Object: periods in order, each file worked through once, ended periods dropped", async () => {
  const { calls, make } = setup(all), rain = make();
  await rain.refresh(NOON);
  const d = rain.forecast("花蓮縣", NOON);
  assert.deepEqual(d.periods.map((p) => [p.k, p.s]), [["radar", "2026-12-24T12:00:00+08:00"], ["map", "2026-12-25T20:00:00+08:00"]], "the same period from four files is listed once");
  assert.deepEqual(d.periods[1].v["秀林鄉"], [30, 40, 3.7, 6.8]);
  assert.equal(d.failed, false);
  assert.ok(!calls.includes("F-C0041-001.json"), "the other typhoon files are not read when the last one is over");
  assert.deepEqual(rain.forecast("花蓮縣", NOON + 2 * HOUR).periods.map((p) => p.k), ["map"]);
  assert.deepEqual(rain.forecast("花蓮縣", NOON + 48 * HOUR).periods, []);
  // A new instance starts from the stored results: unchanged files answer 304
  const next = make();
  await next.refresh(NOON);
  assert.deepEqual(next.forecast("花蓮縣", NOON).periods[1], d.periods[1]);
});

test("Durable Object: a source that fails keeps its last result and does not affect the others", async () => {
  const files = { ...all }, { make } = setup(files), rain = make();
  await rain.refresh(NOON);
  files["F-C0035-024.png"] = () => new Response("not a picture".padEnd(99), { headers: { ETag: "b", "Last-Modified": PUBLISHED } });
  files["F-B0046-001.json"] = () => Response.json(radar(NOON + HOUR / 6, () => 2.5));
  const { log } = await quiet(() => rain.refresh(NOON));
  assert.match(log, /rain:map.*not a PNG/);
  const d = rain.forecast("宜蘭縣", NOON);
  assert.equal(d.failed, true);
  assert.deepEqual(d.periods.map((p) => p.k), ["radar", "map"]);
  assert.deepEqual(d.periods[0].v["宜蘭市"], [2.5, 2.5, 2.5, 2.5]);
});

test("Durable Object: during a typhoon all eight files are read; a newer issue replaces periods it overlaps", async () => {
  const files = { ...all }, { make } = setup(files), rain = make();
  for (let i = 1; i <= 8; i++) files[`F-C0041-00${i}.json`] = () => Response.json(typhoon(NOON, NOON + (i - 1) * 6 * HOUR, i));
  await rain.refresh(NOON);
  assert.deepEqual(rain.forecast("臺東縣", NOON).periods.filter((p) => p.k === "typhoon").map((p) => p.v["蘭嶼鄉"][0]), [1, 2, 3, 4, 5, 6, 7, 8]);
  // Half of the files are already from the next issue, whose periods start 3 hours later
  for (let i = 1; i <= 4; i++) files[`F-C0041-00${i}.json`] = () => Response.json(typhoon(NOON + 3 * HOUR, NOON + 3 * HOUR + (i - 1) * 6 * HOUR, 10 + i));
  await rain.refresh(NOON);
  const now = rain.forecast("臺東縣", NOON).periods.filter((p) => p.k === "typhoon");
  assert.deepEqual(now.map((p) => p.v["蘭嶼鄉"][0]), [11, 12, 13, 14, 6, 7, 8]);
  assert.ok(now.every((p, i) => !i || Date.parse(p.s) >= Date.parse(now[i - 1].e)), "no two periods overlap");
});

test("/api/rain: one county per request, cached; failures and unknown names are reported", async () => {
  const get = (path, env) => worker.fetch(new Request(`https://w.example${path}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.8.8" } }), env, { waitUntil() {} });
  const { calls, make } = setup({ ...all, "F-B0046-001.json": () => Response.json(radar(Date.now(), () => 1.5)), "O-B0045-001.json": () => Response.json(radar(Date.now(), () => 0)) });
  const rain = make(), env = { RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => rain.fetch(new Request(u)) }) } };
  _resetForTests();
  const res = await get(`/api/rain?county=${encodeURIComponent("桃園市")}`, env);
  assert.equal(res.status, 200);
  const d = await res.json(), hour = d.periods.find((p) => p.k === "radar");
  assert.equal(d.county, "桃園市");
  assert.deepEqual([Object.keys(hour.v).length, hour.v["中壢區"]], [13, [1.5, 1.5, 1.5, 1.5]]);
  const n = calls.length;
  assert.equal((await get(`/api/rain?county=${encodeURIComponent("臺北市")}`, env)).status, 200);
  assert.equal(calls.length, n, "another county needs no new look at the files");
  assert.equal((await get("/api/rain?county=x", env)).status, 400);
  await quiet(async () => {
    assert.equal((await get(`/api/rain?county=${encodeURIComponent("新北市")}`, {})).status, 502, "no binding");
    const { make: none } = setup({}), bad = none();
    const r = await get(`/api/rain?county=${encodeURIComponent("基隆市")}`, { RAIN: { idFromName: (x) => x, get: () => ({ fetch: (u) => bad.fetch(new Request(u)) }) } });
    assert.deepEqual([r.status, (await r.json()).error], [502, "氣象署的雨量預報暫時讀不到，請稍後再試。"]);
  });
});
