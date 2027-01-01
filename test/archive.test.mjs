// Tests for the hourly observation archive, using mocked CWA responses (field layout matches real data fetched 2026-12-23)
import assert from "node:assert/strict";
import { test } from "node:test";
import { ObservationArchive, importRows, rainRows, toColumns, weatherRows } from "../src/archive.js";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { parseXml } from "../src/cwa.js";
import { gustRows, gustUrl } from "../src/gusts.js";
import { installMockCwa } from "./fixtures.mjs";

const HOUR = 3600e3;
const sqlite = await import("node:sqlite").catch(() => null);
const needsSqlite = { skip: sqlite ? false : "this Node version has no node:sqlite" };

/** The parts of Durable Object storage the archive uses, on Node's own SQLite */
function storage(db = new sqlite.DatabaseSync(":memory:")) {
  let writes = 0;
  return {
    sql: {
      exec(sql, ...params) {
        const st = db.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)/i.test(sql)) { const rows = st.all(...params); return { toArray: () => rows }; }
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

const xmlOf = (v) => (typeof v !== "object" ? String(v) : Object.entries(v).map(([k, x]) => [x].flat().map((y) => `<${k}>${xmlOf(y)}</${k}>`).join("\n")).join(""));
const hourFile = (stations) => `<?xml version="1.0" encoding="UTF-8"?>\n<cwaopendata xmlns="urn:cwa:gov:tw:cwacommon:0.1">${xmlOf({ identifier: "x", dataset: { Station: stations } })}</cwaopendata>\n`;

/**
 * Mock CWA: handlers by dataset ID; everything else is empty. `files` is the history API: hour (ms) -> its XML,
 * or null for a listed file that is gone. As at CWA, a file is a redirect to another host.
 */
function mockCwa(handlers, files = new Map()) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url), id = u.pathname.split("/").pop();
    if (u.host === "storage.example") {
      calls.push({ id: "storage", url: u.href, headers: init?.headers });
      const xml = files.get(Number(id));
      return new Response(xml ?? "", { status: xml == null ? 403 : 200 });
    }
    if (u.pathname.startsWith("/historyapi/")) {
      if (u.pathname === "/historyapi/v1/getMetadata/O-A0001-001") {
        calls.push({ id: "files" });
        const time = [...files.keys()].map((ms) => ({ DateTime: tw(ms), ProductURL: "" }));
        return new Response(JSON.stringify({ dataset: { resources: { resource: { data: { time } } } } }));
      }
      const [, dataset, y, mo, d, h, mi, sec] = u.pathname.match(/^\/historyapi\/v1\/getData\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/);
      assert.equal(dataset, "O-A0001-001"); assert.equal(init.redirect, "manual"); assert.equal(u.searchParams.get("Authorization"), "FAKE");
      const time = `${y}-${mo}-${d}T${h}:${mi}:${sec}+08:00`;
      calls.push({ id: "file", time });
      return new Response(null, { status: 302, headers: { Location: `https://storage.example/${Date.parse(time)}` } });
    }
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
  const live = () => calls.filter((c) => c.id.startsWith("O-")).length, n = live();
  await a.collect(T10 + 30 * 60e3);
  assert.equal(live(), n, "no more requests for this hour");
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

test("XML files read into the same shape as the JSON API", () => {
  const s = station("C0C700", T10, -1.5);
  const got = parseXml(hourFile([s, station("C0C480", T10, 21)])).cwaopendata.dataset.Station;
  assert.equal(got.length, 2);
  assert.deepEqual(weatherRows({ records: { Station: got } })[0], weatherRows({ records: { Station: [s] } })[0]);
  assert.deepEqual(parseXml("<a><!-- <b> --><b x='1'/><c>1 &lt; 2 &amp; 3</c></a>"), { a: { b: "", c: "1 < 2 & 3" } });
  assert.throws(() => parseXml("<a><b>1</b>"));
  assert.throws(() => parseXml("<a></b>"));
});

test("files: past hours of every station are copied once, oldest first, and only fill gaps", needsSqlite, async () => {
  const { a } = make();
  const files = new Map();
  for (let i = 24; i >= 0; i--) files.set(T10 - i * HOUR, hourFile([station("C0C700", T10 - i * HOUR, 10 + i / 10), station("C0C480", T10 - (i + 1) * HOUR, 5)]));
  files.set(T10 - 20 * HOUR, null); // listed, but gone
  a.save([{ sid: "C0C700", time: tw(T10 - 2 * HOUR), ta: 300, r1: 15 }], a.constructor.UPSERT); // collected live
  const calls = mockCwa({}, files);
  const fetched = () => calls.filter((c) => c.id === "file").map((c) => c.time);
  await a.collect(T10 + 5 * 60e3);
  assert.deepEqual(fetched(), [24, 23, 22, 21].map((i) => tw(T10 - i * HOUR)));
  for (let m = 10; m <= 40; m += 5) await a.collect(T10 + m * 60e3);
  assert.equal(fetched().length, 24, "24 past hours, each asked for once; the current hour is left to the live collection");
  assert.equal(new Set(fetched()).size, 24);
  const h = a.history("C0C700", T10);
  assert.equal(h.since, tw(T10 - 24 * HOUR));
  assert.equal(h.hours, 24);
  assert.equal(h.v.t[0], 12.4);
  assert.equal(h.v.t[4], null, "the hour whose file is gone stays empty");
  assert.deepEqual([h.v.t[22], h.v.rain[22], h.v.rh[22]], [30, 1.5, 70], "live values stay, missing ones are filled");
  assert.equal(a.history("C0C480", T10).since, null, "a reading from another hour is not saved");
  assert.ok(calls.filter((c) => c.id === "storage").every((c) => !JSON.stringify(c).includes("FAKE")), "the key stays with CWA");
  const lists = calls.filter((c) => c.id === "files").length;
  await a.collect(T10 + 45 * 60e3);
  assert.equal(calls.filter((c) => c.id === "files").length, lists, "nothing is missing: CWA is not asked again this hour");
});

test("files: anything older than a day follows at one file an hour", needsSqlite, async () => {
  const { a } = make();
  const files = new Map();
  for (let i = 30; i >= 1; i--) files.set(T10 - i * HOUR, hourFile([station("C0C700", T10 - i * HOUR, 20)]));
  const calls = mockCwa({}, files);
  for (let m = 5; m <= 40; m += 5) await a.collect(T10 + m * 60e3);
  const fetched = () => calls.filter((c) => c.id === "file").map((c) => c.time);
  assert.equal(fetched().length, 24);
  files.set(T10, hourFile([station("C0C700", T10, 20)]));
  for (const m of [5, 6, 10, 15]) await a.collect(T10 + HOUR + m * 60e3);
  assert.deepEqual(fetched().slice(24), [T10, T10 - 25 * HOUR].map(tw));
});

test("files: a failure is reported without the key and tried again", needsSqlite, async () => {
  const { a } = make();
  const files = new Map([[T10 - HOUR, "<html>busy</html>"]]);
  mockCwa({}, files);
  const errors = [], e = console.error; console.error = (x) => errors.push(JSON.stringify(x));
  try {
    assert.equal((await a.collect(T10 + 5 * 60e3)).files, "failed");
    globalThis.fetch = async (url) => { throw new Error(`cannot reach ${url}`); };
    assert.equal((await a.collect(T10 + 10 * 60e3)).files, "failed");
    globalThis.fetch = async (url) => new Response(`not JSON ${url}`);
    assert.equal((await a.collect(T10 + 15 * 60e3)).files, "failed");
  } finally { console.error = e; }
  assert.ok(errors.length >= 3 && !errors.join().includes("FAKE"), errors.join("\n"));
  files.set(T10 - HOUR, hourFile([station("C0C700", T10 - HOUR, 20)])); // a file with a single station is not an array
  mockCwa({}, files);
  assert.equal((await a.collect(T10 + 20 * 60e3)).files, 1);
  assert.equal(a.history("C0C700", T10).v.t[0], 20);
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

const gust = (ms, speed, deg = 40) => ({ GustInfo: { PeakGustSpeed: String(speed), Occurred_at: { WindDirection: String(deg), DateTime: ms == null ? "-99" : tw(ms) } } });

test("gusts: the reading on the hour gives the highest gust of the hour before it, and only of that hour", () => {
  const of = (extra) => { const [r] = weatherRows({ records: { Station: [station("467590", T10, 20, extra)] } }); return [r.gs ?? null, r.gd ?? null, r.ga ?? null]; };
  assert.deepEqual(of(gust(T10 - 24 * 60e3, "11.4")), [114, 40, 24]);
  assert.deepEqual(of(gust(T10, "0.0", 0)), [0, 0, 0], "no wind at all is a reading");
  assert.deepEqual(of(gust(T10 - 59 * 60e3, "7", -99)), [70, null, 59]);
  for (const [why, g] of [["the hour before", gust(T10 - HOUR, "9")], ["later", gust(T10 + 60e3, "9")], ["no time", gust(null, "9")], ["none", gust(null, "-99", -99)], ["no field", {}]]) assert.deepEqual(of(g), [null, null, null], why);
});

test("gusts: saved with the hour, and a station in both datasets is written once", needsSqlite, async () => {
  const { a, s } = make();
  const calls = mockCwa({
    "O-A0001-001": () => ({ Station: [station("467590", T10, 20), station("C0C700", T10, 21, gust(T10 - 5 * 60e3, "8.1"))] }),
    "O-A0003-001": () => ({ Station: [station("467590", T10, 20, { UVIndex: "3", ...gust(T10 - 24 * 60e3, "11.4") })] }),
    "C-B0024-001": () => new Response("", { status: 500 }),
  });
  await quiet(() => a.collect(T10 + 10 * 60e3));
  assert.equal(s.writes, 2);
  assert.ok(calls.filter((c) => /^O-A000[13]/.test(c.id)).every((c) => c.params.WeatherElement.split(",").includes("GustInfo")));
  const { v, g10 } = a.history("467590", T10);
  assert.deepEqual([v.t[0], v.uv[0], v.gs[0], v.gd[0], v.ga[0], g10], [20, 3, 11.4, 40, 24, null]);
  assert.equal(a.history("C0C700", T10).v.gs[0], 8.1);
});

test("gusts: a table from before them gets the columns and keeps its rows", needsSqlite, () => {
  const db = new sqlite.DatabaseSync(":memory:"), h = T10 / HOUR;
  db.exec(`CREATE TABLE obs (sid TEXT NOT NULL, h INTEGER NOT NULL, ${["ta", "rh", "ws", "wd", "pa", "uv", "r1", "rd", "s1", "sd"].map((c) => `${c} INTEGER`).join(", ")}, PRIMARY KEY (sid, h)) WITHOUT ROWID;
    INSERT INTO obs (sid, h, ta, ws) VALUES ('C0C700', ${h - 1}, 216, 5)`);
  const open = () => new ObservationArchive({ storage: storage(db) }, { CWA_API_KEY: "FAKE" });
  open().save([{ sid: "C0C700", time: tw(T10), ta: 210, gs: 81, gd: 40, ga: 5 }], ObservationArchive.UPSERT);
  const { v } = open().history("C0C700", T10); // a second start changes nothing
  assert.deepEqual([v.t, v.ws, v.gs, v.ga], [[21.6, 21], [0.5, null], [null, 8.1], [null, 5]]);
});

const STEP = 600e3;
let clock = 0; // the time of the run, for what the mock site answers
/** A row of QPEplus, with only the fields that are read. ago: how many minutes before the reading the gust blew */
const gauge10 = (id, ms, speed, ago = 3, deg = 40) => ({ type: "Feature", properties: {
  STID: id, WS15M: String(speed), WD15M: String(deg), WS15T: tw(ms - ago * 60e3).slice(11, 16).replace(":", ""), OBS_TIME: tw(ms).slice(0, 16).replace("T", "_").replace(":", "") } });
/** 100 more stations, so that one that is missing does not make a file look unfinished. share: how many of them are in the file */
const others = (ms, share = 1) => Array.from({ length: 100 * share }, (_, i) => gauge10(`C1X${String(i).padStart(3, "0")}`, ms, 2));
/** Mock QPEplus: reading (ms) -> its rows, or a status. Returns the readings asked for, as "HH:mm" */
function mockQpe(answer, name = (ms) => tw(ms).slice(11, 16)) {
  const asked = [];
  globalThis.fetch = async (url) => {
    const [, y, mo, d, h, mi] = /^https:\/\/qpeplus\.cwa\.gov\.tw\/static\/data\/station\/15M_json\/\d{4}\/\d\d\/\d\d\/\d\d\/(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\.QPESUMS_STATION\.15M\.geojson$/.exec(url);
    const ms = Date.UTC(y, mo - 1, d, h, mi), a = answer(ms);
    asked.push(name(ms));
    return typeof a === "number" ? new Response("", { status: a }) : Response.json({ type: "FeatureCollection", features: a });
  };
  return asked;
}
/** A site that writes each file `lag(ms)` minutes after its reading. Returns [reading, minutes after it, whether the file was there] of each request */
function slowQpe(lag, rows = (ms) => [gauge10("C0C700", ms, 5)]) {
  const at = [], age = (ms) => (clock - ms) / 60e3;
  mockQpe((ms) => { const there = age(ms) >= lag(ms); at.push([tw(ms).slice(11, 16), age(ms), there]); return there ? rows(ms, age(ms)) : 404; });
  return at;
}
/** The runs of the cron trigger, every minute, from one time (ms) to another */
const runGusts = (a, from, to) => quiet(async () => { for (let t = from; t <= to; t += 60e3) { clock = t; await a.collectGusts(t); } });

test("QPEplus: the address is in UTC; missing codes and a clock that runs ahead", () => {
  assert.equal(gustUrl(Date.parse("2026-12-27T07:50:00+08:00") / STEP), "https://qpeplus.cwa.gov.tw/static/data/station/15M_json/2026/12/26/23/202612262350.QPESUMS_STATION.15M.geojson");
  const none = { properties: { STID: "C0A640", WDIR: null, WDSD: null, WS15M: "-9.7", WD15M: "-97", WS15T: "-997", OBS_TIME: "2026-12-23_1000" } };
  const rows = gustRows({ features: [none, gauge10("C0AG80", T10, "6.6", 7, 33), gauge10("C0AC80", T10, "4.1", -1), gauge10("C0AK30", T10, "5", 200), gauge10("C0AH10", Date.parse("2026-12-24T00:00:00+08:00"), "3.0", 4), { properties: null }] });
  assert.deepEqual(rows.map((r) => [r.sid, r.gs, r.gd, r.ga]), [["C0AG80", 66, 33, 7], ["C0AC80", 41, 40, -1], ["C0AK30", 50, 40, null], ["C0AH10", 30, 40, 4]]);
  assert.equal(rows[0].t, T10 / STEP);
});

test("QPEplus: one request for each file; the hour's highest is saved when the hour is over", needsSqlite, async () => {
  const { a, s } = make(), speeds = { "10:10": 5, "10:20": 9.3, "10:30": 4, "10:50": 9.3, "11:00": 2 }; // none at 10:40
  const asked = mockQpe((ms) => {
    const at = tw(ms).slice(11, 16), rows = [gauge10("C0C480", ms, 1), ...others(ms)];
    if (speeds[at]) rows.push(gauge10("C0C700", ms, speeds[at], 4));
    if (at !== "11:00") rows.push(gauge10("C0C999", at === "11:10" ? ms - STEP : ms, at === "11:10" ? 7 : 3)); // its reading of 11:00 comes with the next file
    return rows;
  });
  a.save([{ sid: "C0C700", time: tw(T10 + HOUR), ta: 210, ws: 20 }], a.constructor.UPSERT);
  await runGusts(a, T10 + 32 * 60e3, T10 + 93 * 60e3);
  assert.deepEqual(asked, ["10:00", "10:10", "10:20", "10:30", "10:40", "10:50", "11:00"], "62 runs, one request for each file");
  assert.equal(a.history("C0C700", T10 + 2 * HOUR).v.gs[0], null, "a few stations report late, so the hour waits for one more file");
  await runGusts(a, T10 + 94 * 60e3, T10 + 102 * 60e3);
  const { v, g10 } = a.history("C0C700", T10 + 2 * HOUR);
  assert.deepEqual([v.t[0], v.gs[0], v.gd[0], v.ga[0]], [21, 9.3, 40, 44], "the first of two equal ones, 10:16, beside the readings of the hour");
  assert.deepEqual([g10.from, g10.gs, g10.ga], ["2026-12-23T10:10:00+08:00", [5, 9.3, 4, null, 9.3, 2], [4, 4, 4, null, 4, 4]], "the reading that is missing stays empty");
  assert.equal(a.history("C0C999", T10 + 2 * HOUR).v.gs[0], 7, "with the late reading");
  assert.equal(a.history("C0C480", T10 + 2 * HOUR).v.gs.length, 1, "not of the hour before, of which only one file was read");
  const before = s.writes;
  await runGusts(a, T10 + 102 * 60e3, T10 + 102 * 60e3);
  assert.deepEqual([asked.length, s.writes], [8, before], "nothing new: no request");
});

test("QPEplus: a gust from the open data stays unless a 10-minute one of the same hour is higher", needsSqlite, async () => {
  const { a } = make();
  mockQpe((ms) => [gauge10("C0C700", ms, 6), gauge10("C0C480", ms, 6)]);
  a.save([["C0C700", 90], ["C0C480", 50]].map(([sid, gs]) => ({ sid, time: tw(T10 + HOUR), gs, gd: 10, ga: 1 })), a.constructor.UPSERT);
  await runGusts(a, T10 + 32 * 60e3, T10 + 107 * 60e3);
  const of = (sid) => { const { v } = a.history(sid, T10 + 2 * HOUR); return [v.gs[0], v.gd[0], v.ga[0]]; };
  assert.deepEqual([of("C0C700"), of("C0C480")], [[9, 10, 1], [6, 40, 53]]);
});

test("QPEplus: a missed file is asked for again between two others; after four failures the wait grows; an old file is given up", needsSqlite, async () => {
  const { a } = make();
  let bad = (at) => at === "10:20";
  const asked = mockQpe((ms) => (bad(tw(ms).slice(11, 16)) ? 503 : [gauge10("C0C700", ms, 5)]));
  await runGusts(a, T10 + 42 * 60e3, T10 + 61 * 60e3);
  bad = () => false;
  await runGusts(a, T10 + 62 * 60e3, T10 + 72 * 60e3);
  assert.deepEqual(asked, ["10:10", "10:20", "10:20", "10:30", "10:20", "10:40"], "once more, then the newest first, then the gap");
  bad = () => true; asked.length = 0;
  await runGusts(a, T10 + 73 * 60e3, T10 + 24 * HOUR);
  assert.deepEqual([asked.slice(0, 4), asked.length], [["10:50", "10:50", "11:00", "11:10"], 11], "three files, then after 10, 20, 40, 80, 160 and 320 minutes, then every 6 hours");
  // Back in the afternoon of the next day, but the files of its morning are gone
  const later = mockQpe((ms) => (tw(ms).slice(11, 16) < "10:00" ? 404 : [gauge10("C0C700", ms, 5)]), (ms) => ms);
  await runGusts(a, T10 + 24 * HOUR + 6 * HOUR, T10 + 24 * HOUR + 9 * HOUR);
  assert.ok(later.length > 20 && later.length <= 37 && new Set(later).size === later.length, "no file twice, one request a run at most");
});

test("QPEplus: each file is asked for a minute sooner, until one is not there; then the wait stays for a day", needsSqlite, async () => {
  const { a } = make(), at = slowQpe(() => 26.5);
  await runGusts(a, T10 + 30 * 60e3, T10 + 110 * 60e3);
  assert.deepEqual(at, [["10:00", 30, true], ["10:10", 29, true], ["10:20", 28, true], ["10:30", 27, true],
    ["10:40", 26, false], ["10:40", 31, true], // once more, 5 minutes later
    ["10:50", 27, true], ["10:50", 32, true], // read again to see whether it was whole
    ["11:00", 27, true], ["11:10", 27, true], ["11:20", 27, true]]);
  at.length = 0;
  await runGusts(a, T10 + 111 * 60e3, T10 + 111 * 60e3 + 24 * HOUR);
  assert.deepEqual([at.length, at.filter((r) => !r[2]).length, at.at(-1)[1]], [145, 1, 27], "144 files; after a day 26 minutes are tried again, once");
});

test("QPEplus: one late file holds up neither the next one nor the wait", needsSqlite, async () => {
  const { a } = make(), at = slowQpe((ms) => (tw(ms).slice(11, 16) === "21:10" ? 28.5 : 8.5));
  await runGusts(a, T10 + 30 * 60e3, T10 + 11 * HOUR + 18 * 60e3);
  assert.deepEqual(at.slice(-2).map((r) => r[1]), [9, 9]);
  at.length = 0;
  await runGusts(a, T10 + 11 * HOUR + 19 * 60e3, T10 + 12 * HOUR);
  assert.deepEqual(at, [["21:10", 9, false], ["21:10", 14, false], ["21:20", 9, true], ["21:10", 24, false], ["21:30", 9, true], ["21:40", 9, true], ["21:10", 44, true], ["21:50", 9, true]]);
  assert.ok(a.gusts("C0C700", T10 + 12 * HOUR).gs.every((v) => v === 5), "no reading is lost");
  // A file that never comes is asked for 7 times in 3 hours, always between two others
  const never = slowQpe((ms) => (tw(ms).slice(11, 16) === "06:00" ? 1e6 : 8.5));
  await runGusts(a, T10 + 12 * HOUR + 60e3, T10 + 25 * HOUR);
  assert.deepEqual(never.filter((r) => r[0] === "06:00").map((r) => r[1]), [9, 14, 24, 44, 84, 144, 204]);
  assert.ok(never.filter((r) => r[0] !== "06:00").every((r) => r[1] === 9 && r[2]));
});

test("QPEplus: an archive of 2026-12-31, without a pace, goes on with the next file", needsSqlite, async () => {
  const db = new sqlite.DatabaseSync(":memory:"), open = () => new ObservationArchive({ storage: storage(db) }, {}), at = slowQpe(() => 9);
  await runGusts(open(), T10 + 30 * 60e3, T10 + 41 * 60e3);
  db.exec("DROP TABLE gust_pace; CREATE TABLE gust_file (t INTEGER PRIMARY KEY, at INTEGER NOT NULL, lag INTEGER); INSERT INTO gust_file VALUES (1, 1, NULL)");
  at.length = 0;
  await runGusts(open(), T10 + 42 * 60e3, T10 + 59 * 60e3);
  assert.deepEqual(at, [["10:20", 30, true], ["10:30", 29, true]]);
});

test("QPEplus: a file with too few stations is read again when it is whole, and the wait goes back", needsSqlite, async () => {
  // A file is there after 25 minutes with half of its stations, the others follow a minute later
  const { a } = make(), at = slowQpe(() => 25, (ms, age) => [...others(ms, age < 26 ? 0.5 : 1), ...(age < 26 ? [] : [gauge10("C0C700", ms, 5)])]);
  await runGusts(a, T10 + 30 * 60e3, T10 + 3 * HOUR);
  assert.deepEqual(at.slice(0, 10), [["10:00", 30, true], ["10:10", 29, true], ["10:20", 28, true], ["10:30", 27, true], ["10:40", 26, true], ["10:50", 25, true], ["10:50", 30, true],
    ["11:00", 26, true], ["11:00", 31, true], ["11:10", 26, true]]);
  assert.ok(at.every((r) => r[2]) && at.slice(9).every((r) => r[1] === 26), "26 minutes from then on");
  assert.ok(a.gusts("C0C700", T10 + 3 * HOUR).gs.every((v) => v === 5), "no reading is lost");
  // Many stations are silent: each of the next files is read again, until the first one shows that there are no more
  const quietAt = slowQpe(() => 1, (ms) => others(ms, 0.8));
  await runGusts(a, T10 + 3 * HOUR + 60e3, T10 + 9 * HOUR);
  assert.ok(quietAt.length <= 36 + 3, `${quietAt.length} requests for 36 files`);
});

test("QPEplus: a slower site is not asked again and again", needsSqlite, async () => {
  const { a } = make(); let lag = 26.5;
  const at = slowQpe(() => lag);
  await runGusts(a, T10 + 30 * 60e3, T10 + 2 * HOUR);
  lag = 29.5; at.length = 0;
  await runGusts(a, T10 + 2 * HOUR + 60e3, T10 + 14 * HOUR);
  assert.ok(at.filter((r) => !r[2]).length <= 3, "a minute later after each file that was not there");
  assert.deepEqual(at.slice(-5).map((r) => r[1]), [30, 30, 30, 30, 30]);
  lag = 1e6; at.length = 0; // no more files
  await runGusts(a, T10 + 14 * HOUR + 60e3, T10 + 26 * HOUR);
  assert.ok(at.length <= 11, `${at.length} requests in 12 hours`);
  // Every file comes 15 minutes later than before
  const { a: b } = make(), slow = slowQpe(() => lag); lag = 8.5;
  await runGusts(b, T10 + 30 * 60e3, T10 + 6 * HOUR);
  lag = 23.5; slow.length = 0;
  await runGusts(b, T10 + 6 * HOUR + 60e3, T10 + 18 * HOUR);
  assert.ok(slow.slice(-36).every((r) => r[1] === 24 && r[2]), "24 minutes from then on");
  assert.ok(slow.filter((r) => !r[2]).length < 30, `${slow.filter((r) => !r[2]).length} requests without a file`);
  assert.ok(b.gusts("C0C700", T10 + 18 * HOUR).gs.every((v) => v === 5), "no reading is lost");
});

test("QPEplus: when refused it stops for a day, and then does not ask early", needsSqlite, async () => {
  for (const status of [401, 403, 429]) {
    const { a } = make(), asked = mockQpe(() => status);
    await runGusts(a, T10, T10 + 23 * HOUR);
    assert.equal(asked.length, 1, `HTTP ${status}`);
    await runGusts(a, T10 + 24 * HOUR, T10 + 24 * HOUR);
    assert.equal(asked.length, 2);
    assert.equal(a.history("C0C700", T10).since, null);
  }
  // A site that refuses a file that is not there yet
  const { a } = make(), at = [];
  mockQpe((ms) => { const age = (clock - ms) / 60e3; at.push(age); return age < 26 ? 403 : [gauge10("C0C700", ms, 5)]; });
  await runGusts(a, T10 + 30 * 60e3, T10 + 20 * HOUR);
  assert.deepEqual(at, [30, 29, 28, 27, 26, 25]);
  at.length = 0;
  await runGusts(a, T10 + 25 * HOUR + 20 * 60e3, T10 + 30 * HOUR);
  assert.ok(at.length > 25 && at.every((age) => age >= 30));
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

test("/api/pressure: the last 24 hours of a county's own stations, asked for by county; same protection as the other endpoints", needsSqlite, async () => {
  _resetForTests();
  const { a } = make();
  const env = { CWA_API_KEY: "FAKE", ARCHIVE: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => a.fetch(new Request(url, init)) }) } };
  const hour = Math.floor(Date.now() / HOUR) * HOUR, save = (sid, back, pa) => a.save([{ sid, time: tw(hour - back * HOUR), ta: 185, pa }], a.constructor.UPSERT);
  for (const [back, pa] of [[25, 10100], [24, 10123], [3, 10150], [2, null], [1, 10171]]) save("467050", back, pa);
  save("C-信義", 1, 10200);      // in another county
  save("C-中壢", 1, null);
  installMockCwa();
  const get = (q, headers = { "Sec-Fetch-Site": "same-origin" }) => worker.fetch(new Request(`https://cwa-mcp.example.workers.dev/api/pressure?${q}`, { headers }), env, { waitUntil() {} });
  const ok = await get(`county=${encodeURIComponent("桃園市")}`);
  assert.equal(ok.status, 200);
  const d = await ok.json(), v = Array(25).fill(null);
  v[0] = 1012.3; v[21] = 1015; v[23] = 1017.1;
  assert.deepEqual(d, { from: tw(hour - 24 * HOUR), stations: { 467050: v } });
  assert.equal((await get("county=x")).status, 400);
  assert.equal((await get(`county=${encodeURIComponent("桃園市")}`, {})).status, 403);
});

test("the cron run of every minute looks for gusts, only while the setting is on", needsSqlite, async () => {
  const { a } = make(), asked = mockQpe(() => [gauge10("C0C700", T10, 5)]), ARCHIVE = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => a.fetch(new Request(url, init)) }) };
  const run = async (env, from, to) => { for (let m = from; m <= to; m++) await worker.scheduled({ cron: "* * * * *", scheduledTime: T10 + m * 60e3 }, { ARCHIVE, ...env }, {}); };
  await quiet(() => run({}, 0, 9));
  await quiet(() => run({ QPEPLUS_GUSTS: "off" }, 0, 9));
  assert.deepEqual(asked, []);
  await quiet(() => run({ QPEPLUS_GUSTS: "on" }, 0, 4));
  assert.equal(asked.length, 1);
});

test("the cron run reaches the archive", needsSqlite, async () => {
  const { a } = make();
  const calls = mockCwa({});
  const env = { ARCHIVE: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => a.fetch(new Request(url, init)) }) } };
  await worker.scheduled({}, env, {});
  assert.deepEqual([...new Set(calls.map((c) => c.id))].sort(), ["C-B0024-001", "O-A0001-001", "O-A0002-001", "O-A0003-001", "files"]);
});
