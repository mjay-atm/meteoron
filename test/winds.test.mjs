// Tests for the winds kept to compare with the observations (src/winds.js), with files like CWA's
import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { MODELS, WIND_RANGES, readRegionWind } from "../src/model.js";
import { WindForecasts } from "../src/winds.js";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { about, wind } from "./grib.mjs";
import { countyXml, townshipZip, zip } from "./township-zip.mjs";

const HOUR = 3600e3, DAY = 24 * HOUR, sqlite = await import("node:sqlite").catch(() => null);
const needsSqlite = { skip: sqlite ? false : "this Node version has no node:sqlite" };
const RUN = Date.parse("2027-01-01T08:00+08:00"), ISSUED = Date.parse("2027-01-01T11:00+08:00"), PUBLISHED = Date.parse("2027-01-01T12:16:04+08:00"), NOW = Date.parse("2027-01-01T14:05+08:00");
const HOURS = [6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66, 72, 78, 84];
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => { if (x.where) log.push(x.message); }; try { return { value: await run(), log }; } finally { console.error = real; } };

// The model's wind: 3 m/s towards the west, and towards the north the forecast hour / 10. One cell of the part that is kept has more, and the first column, which is not kept, most
const { nx, ny, x0, y0 } = MODELS.region;
const blows = (part, hour) => (x, y) => (x === 0 ? 50 : part ? hour / 10 : x === x0 && y === y0 + 1 ? -20.04 : -3);
const made = new Map();
const message = (run, hour, part) => { const key = `${run} ${hour} ${part}`; if (!made.has(key)) made.set(key, wind({ run, hour, part, value: blows(part, hour) }).slice(0, 1487173)); return made.get(key); };

/** The object on Node's own SQLite, and CWA's file store. broken: names that fail; late: name -> the run it still belongs to */
function make({ env = { KEEP_WINDS: "on" }, archive = townshipZip({ issued: ISSUED }) } = {}) {
  const db = new sqlite.DatabaseSync(":memory:"), exec = (sql, ...params) => { const st = db.prepare(sql), rows = /^\s*SELECT/i.test(sql) ? st.all(...params) : (st.run(...params), []); return { toArray: () => rows }; };
  const s = { run: RUN, published: PUBLISHED, archive, broken: [], late: {}, calls: [], a: new WindForecasts({ storage: { sql: { exec } } }, env) };
  globalThis.fetch = async (url, { headers }) => {
    const u = new URL(url), name = u.pathname.split("/").pop();
    assert.ok(!u.search && !headers.Authorization, "public files, no key");
    s.calls.push(name);
    if (s.broken.includes(name)) return new Response("", { status: 503 });
    if (name === "F-D0047-093.zip") {
      const etag = `"${s.published}"`;
      if (headers["If-None-Match"] === etag) return new Response(null, { status: 304 });
      return new Response(s.archive, { headers: { ETag: etag, "Last-Modified": new Date(s.published).toUTCString() } });
    }
    const [, hour, type] = /^M-A0064-(\d{3})\.(\w+)$/.exec(name);
    if (type === "json") return Response.json(about(s.run));
    const part = WIND_RANGES.indexOf(headers.Range);
    assert.ok(part >= 0, "only the wind is asked for");
    return new Response(message(s.late[name] || s.run, +hour, part), { status: 206 });
  };
  return s;
}
const asked = (s, pattern) => s.calls.splice(0).filter((name) => pattern.test(name)).length;

/** What packWind() made, read back as its comment says: [towards the east, towards the north] in tenths of m/s */
function unpacked(text) {
  const b = inflateSync(Buffer.from(text, "base64")), all = [];
  for (let i = 0, last = 0; i < b.length; i += 2) all.push(last += b.readInt16LE(i));
  return [all.slice(0, nx * ny), all.slice(nx * ny)];
}

test("regional model: both parts of the wind 10 m above the ground", () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-3, `${a} instead of ${b}`), make = (part, more = {}) => wind({ run: RUN, hour: 84, part, value: (x, y) => x / 100 - y / 10, ...more });
  for (const part of [0, 1]) {
    const w = readRegionWind(make(part), part);
    assert.deepEqual([w.run, w.hour, w.v.length], [RUN, 84, nx * ny]);
    near(w.v[0], x0 / 100 - y0 / 10); near(w.v.at(-1), (x0 + nx - 1) / 100 - (y0 + ny - 1) / 10);
  }
  for (const [part, more] of [[1, {}], [0, { field: { 24: [4, 80] } }], [0, { field: { 22: [1, 100] } }], [0, { field: { 9: [1, 1] } }], [0, { field: { 17: [1, 0] } }], [0, { field: { 7: [2, 8] } }]]) assert.throws(() => readRegionWind(make(part ? 0 : 0, more), part), /the wind has moved/);
  assert.throws(() => readRegionWind(make(0).subarray(9), 0), /the wind has moved/);
  assert.throws(() => readRegionWind(make(0, { grid: { 46: [1, 56] } }), 0), /follows its grid/);
  assert.throws(() => readRegionWind(make(0, { packing: { 19: [1, 16] } }), 0), /unexpected grid or packing/);
  assert.throws(() => readRegionWind(make(0).subarray(0, 1e6), 0), /incomplete/);
});

test("winds: the township forecast is kept once per publication, in CWA's words", needsSqlite, async () => {
  const s = make({ archive: townshipZip({ issued: ISSUED, speed: (i, k) => (k === 3 ? "&gt;= 11" : k === 4 ? "&lt;= 1" : String(2 + i + (k % 5))) }) });
  s.broken = ["M-A0064-084.json"];
  const first = await quiet(() => s.a.collect(NOW));
  assert.deepEqual([first.value, first.log], [{ towns: 2, model: "failed" }, ["Model/M-A0064-084.json: HTTP 503"]], "one source does not stop the other");
  const list = s.a.list(NOW), three = await s.a.towns(PUBLISHED, "3h"), week = await s.a.towns(PUBLISHED, "12h");
  assert.deepEqual(list.towns.map(({ bytes, ...x }) => x), ["12h", "3h"].map((kind) => ({ id: PUBLISHED, kind, published: "2027-01-01T12:16:04+08:00", issued: "2027-01-01T11:00:00+08:00", towns: 44 })));
  assert.deepEqual([list.now, list.days, list.model, list.failed.towns, list.failed.model], ["2027-01-01T14:05:00+08:00", 35, [], null, { at: "2027-01-01T14:05:00+08:00", message: "Model/M-A0064-084.json: HTTP 503" }]);
  const county = three.counties.find((c) => c.county === "花蓮縣"), [code] = Object.keys(county.towns), town = Object.fromEntries(Object.entries(county.towns[code]).map(([k, v]) => [k, v.split(" ")]));
  assert.deepEqual([three.counties.length, county.issued, county.times.length, county.times[0], county.times[31], county.ends], [22, "2027-01-01T11:00:00+08:00", 32, "2027-01-01T14:00:00+08:00", "2027-01-05T11:00:00+08:00", undefined]);
  assert.deepEqual([town.speed.slice(0, 6), town.level.slice(0, 4), town.direction.slice(0, 2), town.speed.length], [["2", "3", "4", ">=11", "<=1", "2"], ["2", "2", "3", ">=6"], ["東北風", "偏北風"], 32]);
  const w = week.counties.find((c) => c.county === "花蓮縣");
  assert.deepEqual([w.times.length, w.times[0], w.ends[0], w.ends[13]], [14, "2027-01-01T14:00:00+08:00", "2027-01-02T02:00:00+08:00", "2027-01-08T14:00:00+08:00"]);

  assert.equal((await quiet(() => s.a.collect(NOW + 5 * 60e3))).value.towns, 0);
  s.published += 3 * HOUR; s.archive = townshipZip({ issued: ISSUED, speed: () => "9" });
  assert.equal((await quiet(() => s.a.collect(NOW + 3 * HOUR))).value.towns, 2);
  assert.deepEqual(s.a.list().towns.map((t) => t.id), [PUBLISHED + 3 * HOUR, PUBLISHED + 3 * HOUR, PUBLISHED, PUBLISHED], "the same issue published anew stands beside the earlier one");
  assert.equal(await s.a.towns(PUBLISHED, "6h"), null); assert.equal(await s.a.towns(1, "3h"), null);
});

test("winds: an archive laid out differently is refused and not asked for again until there is a new one", needsSqlite, async () => {
  const xml = (more) => countyXml({ county: "花蓮縣", towns: ["10015010", "10015020"], issued: ISSUED, times: [ISSUED, ISSUED + HOUR], speed: () => "3", ...more }), file = "10010_72hr_CH.xml";
  const cases = {
    "21 counties in the township archive": (files) => { delete files[file]; },
    "incomplete township forecast": (files) => { files[file] = xml().slice(0, -60); },
    "no wind for some townships": (files) => { files[file] = xml().replace("<ElementName>風向</ElementName>", "<ElementName>風</ElementName>"); },
    "no WindSpeed for some times in the township forecast": (files) => { files[file] = xml().replace("<WindSpeed>3</WindSpeed>", "<WindSpeed></WindSpeed>"); },
    "unexpected times in the township forecast": (files) => { files[file] = xml().replace(/(風向<.*?<DataTime>)[^<]*/s, "$1later"); },
  };
  for (const [message, change] of Object.entries(cases)) {
    const s = make({ archive: townshipZip({ issued: ISSUED, change }) });
    const { value, log } = await quiet(() => s.a.collect(NOW));
    assert.deepEqual([value.towns, log], ["failed", [message]]);
    assert.equal(s.a.list().failed.towns.message, message);
    assert.equal((await s.a.collect(NOW)).towns, 0, message);
  }
  for (const [archive, message] of [[townshipZip({ issued: ISSUED }).subarray(0, 5000), "the township archive is not complete"], [zip({}), "0 counties in the township archive"]]) {
    assert.deepEqual((await quiet(() => make({ archive }).a.collect(NOW))).log, [message]);
  }
  // No answer at all is another matter: that is tried again
  const s = make(); s.broken = ["F-D0047-093.zip"];
  assert.equal((await quiet(() => s.a.collect(NOW))).value.towns, "failed");
  s.broken = [];
  assert.equal((await s.a.collect(NOW)).towns, 2);
});

test("winds: a run of the model is kept in steps, then left alone until the next one can be there", needsSqlite, async () => {
  const s = make(), steps = [];
  for (let k = 0; k < 6; k++) { steps.push((await s.a.collect(NOW + k * 300e3)).model); assert.ok(s.calls.filter((n) => n.endsWith(".grb2")).length <= 8); asked(s, /./); }
  assert.deepEqual(steps, [4, 4, 4, 2, 0, 0]);
  const [run] = s.a.list().model, d = s.a.model(RUN);
  assert.deepEqual([run.id, run.run, run.hours, run.strongest[0], run.strongest[13], s.a.list().failed], [RUN, "2027-01-01T08:00:00+08:00", HOURS, 20, 21.7, { towns: null, model: null }]);
  assert.deepEqual([d.run, d.x0, d.y0, d.nx, d.ny, Object.keys(d.wind).map(Number)], ["2027-01-01T08:00:00+08:00", x0, y0, nx, ny, HOURS]);
  const [east, north] = unpacked(d.wind[84]);
  assert.deepEqual([east.length, east[0], east[nx], east[nx + 1], east.at(-1), north[0], north.at(-1)], [nx * ny, -30, -200, -30, -30, 84, 84]);

  assert.equal((await s.a.collect(RUN + 11 * HOUR)).model, 0); assert.equal(asked(s, /M-A0064/), 0, "no look at the model while no new run can be there");
  assert.equal((await s.a.collect(RUN + 11.6 * HOUR)).model, 0); assert.equal(asked(s, /M-A0064/), 1);
  s.run = RUN + 6 * HOUR;
  assert.equal((await s.a.collect(RUN + 12 * HOUR)).model, 4);
  assert.deepEqual(s.a.list().model.map((r) => [r.id, r.hours.length]), [[RUN + 6 * HOUR, 4], [RUN, 14]]);
  assert.equal(s.a.model(5), null);
});

test("winds: files of the model that fail or are being replaced do not hold up the others, and are not asked for endlessly", needsSqlite, async () => {
  const s = make();
  s.broken = ["M-A0064-006.grb2"]; s.late = { "M-A0064-012.grb2": RUN - 6 * HOUR };
  const { value, log } = await quiet(() => s.a.collect(NOW));
  assert.deepEqual([value.model, log, s.a.list().model[0].hours], ["failed", ["Model/M-A0064-006.grb2: HTTP 503"], [18, 24]]);
  s.late = {};
  await quiet(async () => { for (let k = 1; k < 5; k++) await s.a.collect(NOW + k * 300e3); });
  assert.deepEqual(s.a.list().model[0].hours, HOURS.slice(1));
  asked(s, /./);
  await quiet(async () => { for (let k = 5; k < 30; k++) await s.a.collect(NOW + k * 300e3); });
  assert.equal(asked(s, /grb2/), 3, "eight tries in all");
  s.run = RUN + 6 * HOUR; s.broken = [];
  assert.equal((await s.a.collect(RUN + 12 * HOUR)).model, 4, "the next run starts afresh");
});

test("winds: what is older than 35 days goes, also after the reading was turned off", needsSqlite, async () => {
  const s = make();
  await s.a.collect(NOW);
  s.a.env = { KEEP_WINDS: "off" }; asked(s, /./);
  assert.deepEqual([await s.a.collect(RUN + 35 * DAY), s.a.list().towns.length, s.a.list().model.length], [{}, 2, 1]);
  await s.a.collect(RUN + 35 * DAY + 1); assert.deepEqual([s.a.list().towns.length, s.a.list().model.length], [2, 0]);
  await s.a.collect(PUBLISHED + 35 * DAY + 1); assert.deepEqual([s.a.list().towns.length, s.a.list().bytes, s.calls.length], [0, 0, 0]);
});

test("/api/winds: open to scripts and to its address, unlike the page's data, and the trigger fills it after the other jobs", needsSqlite, async () => {
  _resetForTests();
  const s = make(), order = [], object = (name, fetch) => ({ idFromName: (n) => n, get: () => ({ fetch: async (url, init) => { order.push(name); return fetch(new Request(url, init)); } }) });
  const env = { ARCHIVE: object("archive", () => Response.json({})), RAIN: object("rain", () => Response.json({})), WINDS: object("winds", (r) => s.a.fetch(r)) };
  await worker.scheduled({ cron: "5-40/5 * * * *" }, env);
  assert.deepEqual(order, ["archive", "rain", "winds"]);
  const get = (query, headers = {}) => worker.fetch(new Request(`https://x.example/api/${query}`, { headers }), env, {});
  const res = await get("winds"), list = await res.json();
  assert.deepEqual([res.status, res.headers.get("Cache-Control"), list.towns.length, list.model[0].hours.length], [200, "no-store", 2, 4]);
  assert.equal((await (await get(`winds?towns=${list.towns[0].id}&kind=3h`)).json()).counties.length, 22);
  assert.equal((await (await get(`winds?model=${list.model[0].id}`)).json()).nx, nx);
  for (const query of ["winds?towns=1&kind=3h", "winds?model=x", "winds?towns="]) assert.equal((await get(query)).status, 404, query);
  assert.equal((await get("gust-log")).status, 403);
  assert.equal((await worker.fetch(new Request("https://x.example/api/winds", { method: "POST" }), env, {})).status, 405);

  // The other jobs do not notice when this one fails, and it still runs when one of them does
  const down = object("winds", () => { throw new Error("gone"); }), broken = object("archive", () => new Response("", { status: 500 }));
  const { log } = await quiet(() => worker.scheduled({}, { ...env, WINDS: down })); assert.deepEqual(log, ["gone"]);
  order.length = 0;
  await assert.rejects(worker.scheduled({}, { ...env, ARCHIVE: broken }), /archive collect/); assert.ok(order.includes("winds"));
  await worker.scheduled({}, { ...env, WINDS: undefined });
});
