// Tests for the hourly observation archive, using mocked CWA responses (field layout matches real data fetched 2026-12-23)
import assert from "node:assert/strict";
import { test } from "node:test";
import { ObservationArchive, importRows, rainRows, toColumns, weatherRows } from "../src/archive.js";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { installMockCwa } from "./fixtures.mjs";

const HOUR = 3600e3;
const sqlite = await import("node:sqlite").catch(() => null);
const needsSqlite = { skip: sqlite ? false : "this Node version has no node:sqlite" };

/** The parts of Durable Object storage the archive uses, on Node's own SQLite */
function storage() {
  const db = new sqlite.DatabaseSync(":memory:");
  let writes = 0;
  return {
    sql: {
      exec(sql, ...params) {
        const st = db.prepare(sql);
        if (/^\s*SELECT/i.test(sql)) { const rows = st.all(...params); return { toArray: () => rows }; }
        writes += Number(st.run(...params).changes);
        return { toArray: () => [] };
      },
    },
    transactionSync: (fn) => fn(),
    get writes() { return writes; },
  };
}

const tw = (ms) => new Date(ms + 8 * HOUR).toISOString().replace(/\.\d+Z$/, "+08:00");
const station = (id, ms, t, extra = {}) => ({
  StationName: id, StationId: id, ObsTime: { DateTime: tw(ms) }, GeoInfo: { CountyName: "桃園市" },
  WeatherElement: { Now: { Precipitation: "0.0" }, WindDirection: "259.0", WindSpeed: "0.5", AirTemperature: String(t), RelativeHumidity: "70", AirPressure: "1005.4", ...extra },
});
const gauge = (id, ms, mm) => ({ StationName: id, StationId: id, ObsTime: { DateTime: tw(ms) }, RainfallElement: { Past1hr: { Precipitation: String(mm) } } });
const staffedDay = (id, times) => ({ station: { StationID: id }, stationObsTimes: { stationObsTime: times.map(([ms, v]) => ({
  DateTime: tw(ms), weatherElements: { AirPressure: "1020.0", AirTemperature: "15.5", RelativeHumidity: "72", WindSpeed: "1.9", WindDirection: "X,X", Precipitation: "0.0", SunshineDuration: "0.0", ...v } })) } });

/** Mock CWA: handlers by dataset ID; everything else is empty */
function mockCwa(handlers) {
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url), id = u.pathname.split("/").pop();
    calls.push({ id, params: Object.fromEntries(u.searchParams) });
    const records = handlers[id] ? handlers[id](u.searchParams) : {};
    if (records instanceof Response) return records;
    return new Response(JSON.stringify({ success: "true", records }));
  };
  return calls;
}
const make = () => { const s = storage(); return { s, a: new ObservationArchive({ storage: s }, { CWA_API_KEY: "FAKE" }) }; };
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

const T10 = Date.parse("2026-12-23T10:00:00+08:00");

test("parsing: missing codes, trace rain and wind points", () => {
  const [w] = weatherRows({ records: { Station: [station("467050", T10, "-1.8", { Now: { Precipitation: "-990.0" }, SunshineDuration: "0.6", UVIndex: "-99", WindSpeed: "-99" })] } });
  assert.equal(w.ta, -18, "temperatures may be negative");
  assert.equal(w.rd, null); assert.equal(w.uv, null); assert.equal(w.ws, null);
  assert.equal(w.sd, 6);
  assert.equal(rainRows({ records: { Station: [gauge("C0C700", T10, "-998.00")] } })[0].r1, null, "negative codes are not rain");
  const wind = (code) => importRows({ records: { location: [staffedDay("467050", [[T10, { WindDirection: code, Precipitation: "T" }]])] } })[0];
  assert.deepEqual(["X,X", "北,N", "東北東,ENE", "靜風,Calm"].map((c) => wind(c).wd), [null, 360, 68, 0]);
  assert.equal(wind("X,X").r1, -1, "T is trace rain");
});

test("collect: saves only on-the-hour readings, then stops asking for that hour", needsSqlite, async () => {
  const { a } = make();
  let shown = T10 - 10 * 60e3;
  const calls = mockCwa({
    "O-A0001-001": () => ({ Station: [station("C0C700", shown, 21.6), station("C0C480", shown, 21), station("C0C999", T10, 20)] }),
    "O-A0002-001": () => ({ Station: [gauge("C0C700", shown, 2.5)] }),
  });
  await a.collect(T10 + 5 * 60e3); // CWA still shows 09:50 for two stations
  assert.equal(a.history("C0C700", T10).since, null);
  assert.equal(a.history("C0C999", T10).v.t[0], 20, "a station that is early is saved at once");
  shown = T10;
  await a.collect(T10 + 15 * 60e3);
  const got = a.history("C0C700", T10);
  assert.equal(got.since, "2026-12-23T10:00:00+08:00");
  assert.equal(got.hours, 1);
  assert.deepEqual([got.v.t[0], got.v.rh[0], got.v.ws[0], got.v.wd[0], got.v.p[0], got.v.rain[0]], [21.6, 70, 0.5, 259, 1005.4, 2.5]);
  shown = T10 + 10 * 60e3;
  await a.collect(T10 + 25 * 60e3); // most stations have moved on: the hour is finished
  const n = calls.filter((c) => c.id !== "C-B0024-001").length;
  await a.collect(T10 + 30 * 60e3);
  assert.equal(calls.filter((c) => c.id !== "C-B0024-001").length, n, "no more requests for this hour");
  assert.equal(a.history("C0C700", T10).hours, 1, "10:10 is not saved");
});

test("collect: an unchanged reading is not written again, and missing never replaces a value", needsSqlite, async () => {
  const { a, s } = make();
  let temp = 21.6;
  mockCwa({ "O-A0001-001": () => ({ Station: [station("C0C700", T10, temp)] }), "C-B0024-001": () => new Response("", { status: 500 }) });
  await quiet(() => a.collect(T10 + 10 * 60e3));
  const before = s.writes;
  await quiet(() => a.collect(T10 + 15 * 60e3));
  assert.equal(s.writes, before);
  temp = "-99";
  await quiet(() => a.collect(T10 + 20 * 60e3));
  assert.equal(a.history("C0C700", T10).v.t[0], 21.6);
});

test("collect: one failing dataset does not stop the others", needsSqlite, async () => {
  const { a } = make();
  mockCwa({ "O-A0001-001": () => new Response("", { status: 503 }), "O-A0002-001": () => ({ Station: [gauge("C0C700", T10, 1)] }) });
  const r = await quiet(() => a.collect(T10 + 10 * 60e3));
  assert.equal(r.weather, "failed");
  assert.equal(a.history("C0C700", T10).v.rain[0], 1);
});

test("import: staffed history arrives in batches, keeps saved wind degrees, and is not fetched twice", needsSqlite, async () => {
  const { a } = make();
  const newest = Date.parse("2026-12-22T00:00:00+08:00"); // CWA has published up to the end of 12/21
  const calls = mockCwa({
    "O-A0003-001": () => ({ Station: [station("467050", T10, 21)] }),
    "C-B0024-001": (q) => {
      const from = Date.parse(q.get("timeFrom") + "+08:00"), to = Math.min(newest, Date.parse(q.get("timeTo") + "+08:00"));
      const times = []; for (let t = from; t <= to; t += HOUR) times.push([t, {}]);
      return { location: times.length ? [staffedDay("467050", times)] : [] };
    },
  });
  const imports = () => calls.filter((c) => c.id === "C-B0024-001");
  for (let m = 5; m <= 40; m += 5) await a.collect(T10 + m * 60e3);
  assert.equal(imports().length, 5, "three batches of ten days, then the two latest days at minutes 35 and 40");
  assert.deepEqual([imports()[0].params.timeFrom, imports()[0].params.timeTo], ["2026-11-23T01:00:00", "2026-12-03T00:00:00"]);
  const h = a.history("467050", T10);
  assert.equal(h.since, "2026-11-23T01:00:00+08:00");
  assert.equal(h.v.t[0], 15.5);
  assert.equal(h.v.t[h.hours - 1], 21, "today's reading comes from the hourly archive");
  assert.equal(h.v.t[h.hours - 2], null, "hours nobody published stay empty");
  await a.collect(T10 + HOUR + 5 * 60e3);
  assert.equal(imports().length, 5, "12/22 is asked for again only late in the hour");
});

test("import: official values win, but a direction saved in degrees stays", needsSqlite, () => {
  const { a } = make();
  const row = (v) => [{ sid: "467050", time: tw(T10), ...v }];
  const run = (rows, imported) => {
    if (!imported) { mockCwa({}); a.save(rows, a.constructor.UPSERT); } else a.save(rows, a.constructor.UPSERT_IMPORT);
  };
  run(row({ ta: 200, wd: 183 }));
  run(row({ ta: 201, wd: 180, s1: 5 }), true);
  const h = a.history("467050", T10);
  assert.deepEqual([h.v.t[0], h.v.wd[0], h.v.sun[0]], [20.1, 183, 0.5]);
});

test("hourly rain without a gauge value: rise of the station's own total, never guessed", () => {
  const h0 = Date.parse("2026-12-23T00:00:00+08:00") / HOUR; // midnight
  const rows = [
    { h: h0 - 2, rd: 10 }, { h: h0 - 1, rd: 25 }, { h: h0, rd: 0 }, { h: h0 + 1, rd: 5 }, { h: h0 + 2, rd: 5 },
    /* 03:00 is missing */ { h: h0 + 4, rd: 30 }, { h: h0 + 5, rd: 30, r1: -1 }, { h: h0 + 6, rd: null },
  ];
  assert.deepEqual(toColumns(rows, h0 - 2, h0 + 6).rain, [null, 1.5, null, 0.5, 0, null, null, "T", null]);
});

test("history keeps at most 31 days and leaves unknown stations empty", needsSqlite, () => {
  const { a } = make();
  a.save([40 * 24, 20 * 24, 0].map((back) => ({ sid: "C0C700", time: tw(T10 - back * HOUR), ta: 200 })), a.constructor.UPSERT);
  const h = a.history("C0C700", T10);
  assert.equal(h.since, tw(T10 - 40 * 24 * HOUR));
  assert.equal(h.hours, 20 * 24 + 1);
  assert.deepEqual(a.history("C0C701", T10), { station: "C0C701", since: null, from: null, hours: 0, v: {} });
});

test("/api/history: known stations only, same protection as the other endpoints", needsSqlite, async () => {
  _resetForTests();
  const { a } = make();
  const stub = { fetch: (url, init) => a.fetch(new Request(url, init)) };
  const env = { CWA_API_KEY: "FAKE", ARCHIVE: { idFromName: (n) => n, get: () => stub } };
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  a.save([{ sid: "467050", time: tw(hour), ta: 185 }], a.constructor.UPSERT);
  installMockCwa();
  const get = (q, headers = { "Sec-Fetch-Site": "same-origin" }) =>
    worker.fetch(new Request(`https://cwa-mcp.example.workers.dev/api/history?${q}`, { headers }), env, { waitUntil() {} });
  const ok = await get("station=467050");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).v.t[0], 18.5);
  assert.equal((await get("station=C0ZZZZ")).status, 404);
  assert.equal((await get("station=' OR 1=1")).status, 400);
  assert.equal((await get("station=467050", {})).status, 403);
});

test("the cron run reaches the archive", needsSqlite, async () => {
  const { a } = make();
  const calls = mockCwa({});
  const env = { ARCHIVE: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => a.fetch(new Request(url, init)) }) } };
  await worker.scheduled({}, env, {});
  assert.deepEqual([...new Set(calls.map((c) => c.id))].sort(), ["C-B0024-001", "O-A0001-001", "O-A0002-001", "O-A0003-001"]);
});
