// Tests for the rain amounts of CWA's numerical models (src/model.js and the models in src/rain.js)
import assert from "node:assert/strict";
import { test } from "node:test";
import { MODELS, modelHours, periodsOf, readGlobe, readRegion } from "../src/model.js";
import { RainForecast } from "../src/rain.js";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { about, globe, region } from "./grib.mjs";

const HOUR = 3600e3, RUN = Date.parse("2026-12-25T18:00Z"), NOW = Date.parse("2026-12-26T10:47:00+08:00");
const near = (a, b, by = 1e-3) => assert.ok(Math.abs(a - b) < by, `${a} instead of ${b}`);
const cell = (model, mm, x, y) => mm[y * model.nx + x];
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("forecast hours: every 08:00 and 20:00 in Taiwan, whatever hour the run started", () => {
  const at = (h) => Date.UTC(2026, 11, 26, h);
  assert.deepEqual(modelHours(MODELS.region, at(0)), [0, 12, 24, 36, 48, 60, 72, 84]);
  assert.deepEqual(modelHours(MODELS.region, at(12)), [0, 12, 24, 36, 48, 60, 72, 84]);
  for (const h of [6, 18]) assert.deepEqual(modelHours(MODELS.region, at(h)), [6, 18, 30, 42, 54, 66, 78]);
  assert.deepEqual([modelHours(MODELS.globe, at(0))[0], modelHours(MODELS.globe, at(0)).at(-1)], [24, 192]);
  assert.deepEqual([modelHours(MODELS.globe, at(18))[0], modelHours(MODELS.globe, at(18)).at(-1)], [30, 186]);
});

test("regional model: amounts at their place on the grid", () => {
  const { nx, ny, at, x0, y0 } = MODELS.region;
  const d = readRegion(region({ run: RUN, hour: 84, value: (x, y) => x + y / 1000 }));
  assert.deepEqual([d.run, d.hour, d.mm.length], [RUN, 84, nx * ny]);
  near(cell(MODELS.region, d.mm, 0, 0), x0 + y0 / 1000); near(cell(MODELS.region, d.mm, nx - 1, ny - 1), x0 + nx - 1 + (y0 + ny - 1) / 1000);
  // Positions of two corners as ecCodes gives them for CWA's own file
  for (const [lon, lat, x, y] of [[117.87132850638932, 21.442834733100486, 0, 0], [122.59066988375511, 26.656468260690957, nx - 1, ny - 1]]) {
    const p = at(lon, lat); near(p[0], x, 1e-6); near(p[1], y, 1e-6);
  }
  // Every part of Taiwan is inside: 東引, 烏坵, 蘭嶼, 彭佳嶼, 七美
  for (const [lon, lat] of [[120.5, 26.38], [119.45, 24.99], [121.6, 22], [122.08, 25.63], [119.42, 23.2]]) { const [x, y] = at(lon, lat); assert.ok(x > 1 && y > 1 && x < nx - 2 && y < ny - 2, `${lon} ${lat}`); }
});

test("regional model: a file laid out differently is refused, not guessed", () => {
  const make = (more) => region({ run: RUN, hour: 84, value: () => 1, ...more });
  assert.throws(() => readRegion(make().subarray(7)), /moved/);
  assert.throws(() => readRegion(make({ from: 78 })), /moved/, "the last 6 hours are not the total");
  assert.throws(() => readRegion(make({ grid: { 51: [4, 121e6] } })), /unexpected grid/);
  assert.throws(() => readRegion(make({ packing: { 19: [1, 16] } })), /unexpected grid or packing/);
  assert.throws(() => readRegion(make().subarray(0, 1000000)), /incomplete/);
});

test("global model: the total is found among the last messages and unpacked", () => {
  const value = (x, y) => ((x * 7 + y * 3) % 50) / 4 + (x > 470 && x < 475 ? 100 : 0), file = (list) => { const out = new Uint8Array(list.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of list) { out.set(p, at); at += p.length; } return out; };
  const letters = new TextEncoder().encode("..GRIB...7777.GRIB");
  for (const order of [1, 2]) {
    const total = globe({ run: RUN, hour: 42, value, order });
    const d = readGlobe(file([letters, globe({ run: RUN, from: 36, hour: 42, value: () => 3 }), total]));
    assert.deepEqual([d.run, d.hour, d.mm.length], [RUN, 42, 23 * 25]);
    // From 117.5 E, 21 N: column 470, row 276 from the north
    for (const [x, y] of [[0, 0], [4, 0], [22, 24], [10, 13]]) assert.equal(cell(MODELS.globe, d.mm, x, y), value(470 + x, 276 - y), `${order}: ${x} ${y}`);
  }
  assert.deepEqual(MODELS.globe.at(118, 21.5), [2, 2]);
  assert.throws(() => readGlobe(globe({ run: RUN, from: 36, hour: 42, value })), /no total rain/);
  assert.throws(() => readGlobe(globe({ run: RUN, hour: 42, value, packing: { 22: [1, 1] } })), /unexpected grid or packing/);
});

test("periods: the difference between two totals, never below 0 and never across runs", () => {
  const total = (hour, v, run = RUN) => ({ run, hour, mm: Float32Array.from(v) });
  const [a, b] = periodsOf([total(6, [1, 5]), total(18, [4, 4.9]), total(30, [4, 10])]);
  assert.deepEqual([a.s, a.e, [...a.mm]], [Date.parse("2026-12-26T08:00+08:00"), Date.parse("2026-12-26T20:00+08:00"), [3, 0]]);
  assert.equal(b.s, a.e); near(b.mm[1], 5.1);
  assert.throws(() => periodsOf([total(6, [1]), total(18, [1], RUN + 6 * HOUR)]), /not from one run/);
  assert.throws(() => periodsOf([total(6, [1]), total(30, [1])]), /not from one run/);
});

/** A Durable Object with CWA's file store: per hour 1 mm in the regional and 2 mm in the global model. broken: file names that fail. */
const made = new Map();
function store({ run = { region: RUN, globe: RUN }, broken = [], late = {} } = {}) {
  const s = { run, broken, late, calls: [], saved: new Map() }; // late: file name -> the run it still belongs to
  globalThis.fetch = async (url, init) => {
    const name = new URL(url).pathname.split("/").pop(), [, id, hour, type] = /^(M-A0064|M-A0060)-(\d{3})\.(\w+)$/.exec(name) || [];
    s.calls.push(name);
    if (!id || s.broken.some((x) => name.includes(x))) return new Response("", { status: 404 });
    const k = id === "M-A0064" ? "region" : "globe", of = s.late[name] || s.run[k];
    if (type === "json") return Response.json(about(of));
    assert.equal(init.headers.Range, MODELS[k].range, "only a part of the file is asked for");
    const key = `${k}${of}${+hour}`;
    if (!made.has(key)) made.set(key, k === "region" ? region({ run: of, hour: +hour, value: () => +hour }) : globe({ run: of, hour: +hour, value: () => 2 * hour, order: 1 }));
    return new Response(made.get(key), { status: 206 });
  };
  const storage = { get: async (k) => s.saved.get(k), put: async (k, v) => { s.saved.set(k, structuredClone(v)); } };
  return Object.assign(s, { make: () => new RainForecast({ storage }) });
}
const brief = ({ periods }, town = "中壢區") => periods.map((p) => `${p.k} ${new Date(Date.parse(p.s) + 8 * HOUR).toISOString().slice(5, 13)} ${p.v[town][0]}`);

test("Durable Object: the regional model as far as it reaches, then the global one; a run is read once", async () => {
  const s = store(), d = s.make();
  await d.refreshModels(NOW);
  const out = d.modelForecast("桃園市", NOW);
  assert.equal(out.failed, false);
  assert.deepEqual(brief(out).slice(0, 8), ["region 12-26T08 12", "region 12-26T20 12", "region 12-27T08 12", "region 12-27T20 12", "region 12-28T08 12", "region 12-28T20 12", "globe 12-29T08 24", "globe 12-29T20 24"]);
  assert.equal(out.periods.at(-1).e, "2027-01-02T20:00:00+08:00");
  assert.deepEqual(out.periods[0], { k: "region", issued: "2026-12-26T02:00:00+08:00", s: "2026-12-26T08:00:00+08:00", e: "2026-12-26T20:00:00+08:00", v: out.periods[0].v });
  assert.equal(Object.keys(out.periods[0].v).length, 13);
  assert.equal(Object.keys(d.modelForecast("連江縣", NOW).periods[0].v).length, 4);
  assert.deepEqual(s.calls.length, 2 + 7 + 14);
  // Another look, and a restart, need only the descriptions of the last files
  s.calls.length = 0;
  await d.refreshModels(NOW); const again = s.make(); await again.refreshModels(NOW);
  assert.deepEqual([...new Set(s.calls)], ["M-A0064-084.json", "M-A0060-192.json"]);
  assert.deepEqual(brief(again.modelForecast("桃園市", NOW)), brief(out));
  // Periods that are over go away
  assert.equal(brief(d.modelForecast("桃園市", NOW + 12 * HOUR))[0], "region 12-26T20 12");
});

test("Durable Object: a model that cannot be read leaves its days to the other one, and is tried again", async () => {
  const s = store({ broken: ["M-A0064-042.grb2"] }), d = s.make();
  const { log } = await quiet(() => d.refreshModels(NOW));
  assert.match(log, /rain:region.*M-A0064-042/);
  const out = d.modelForecast("桃園市", NOW);
  assert.equal(out.failed, true);
  assert.deepEqual(brief(out).slice(0, 2), ["globe 12-27T08 24", "globe 12-27T20 24"], "nothing is made up for the hours before");
  s.broken = [];
  await d.refreshModels(NOW);
  assert.equal(brief(d.modelForecast("桃園市", NOW))[0], "region 12-26T08 12");
});

test("Durable Object: a new run replaces the old one when it is complete; the current period stays from the old one", async () => {
  const s = store(), d = s.make(), next = RUN + 12 * HOUR, later = NOW + 5 * HOUR;
  await d.refreshModels(NOW);
  // The files are being replaced one by one
  s.run = { region: next, globe: RUN }; s.late = { "M-A0064-030.grb2": RUN };
  const { log } = await quiet(() => d.refreshModels(later));
  assert.match(log, /being replaced/);
  assert.equal(d.modelForecast("桃園市", later).periods[0].issued, "2026-12-26T02:00:00+08:00");
  s.late = {};
  await d.refreshModels(later);
  const out = d.modelForecast("桃園市", later).periods.filter((p) => p.k === "region");
  assert.deepEqual(out.map((p) => [p.issued.slice(8, 13), p.s.slice(8, 13)]).slice(0, 2), [["26T02", "26T08"], ["26T14", "26T20"]]);
  assert.equal(new Set(out.map((p) => p.s)).size, out.length);
});

test("/api/rain?week=1: the models come after CWA's own forecasts, and only when asked for", async () => {
  _resetForTests();
  const s = store({ run: { region: Date.now() - (Date.now() % (6 * HOUR)) - 6 * HOUR, globe: Date.now() - (Date.now() % (6 * HOUR)) - 6 * HOUR } }), d = s.make();
  const env = { RAIN: { idFromName: (n) => n, get: () => ({ fetch: (u) => d.fetch(new Request(u)) }) } };
  const get = (more) => worker.fetch(new Request(`https://w.example/api/rain?county=${encodeURIComponent("桃園市")}${more}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} });
  await quiet(async () => {
    assert.equal((await get("")).status, 502, "no map or grid can be read");
    assert.ok(!s.calls.some((n) => n.startsWith("M-")));
    const res = await get("&week=1"), out = await res.json();
    assert.equal(res.status, 200);
    assert.deepEqual([...new Set(out.periods.map((p) => p.k))], ["region", "globe"]);
    // The cron run looks for new runs, and a failure there stays there
    s.calls.length = 0; d.nextModels = 0;
    const archive = { idFromName: (n) => n, get: () => ({ fetch: async () => Response.json({}) }) };
    await worker.scheduled({}, { ...env, ARCHIVE: archive });
    assert.deepEqual(s.calls, ["M-A0064-084.json", "M-A0060-192.json"]);
    await worker.scheduled({}, { ARCHIVE: archive, RAIN: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response("", { status: 500 }) }) } });
  });
});
