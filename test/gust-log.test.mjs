// Tests for the log of the requests to QPEplus: what the archive writes, the report made of it and its words on the page
import assert from "node:assert/strict";
import { test } from "node:test";
import { ObservationArchive } from "../src/archive.js";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { LOG_DAYS, gustReport } from "../src/gust-log.js";
import { answer, sections, summary } from "../public/gust-log.js";

const MIN = 60e3, HOUR = 60 * MIN, sqlite = await import("node:sqlite").catch(() => null);
const needsSqlite = { skip: sqlite ? false : "this Node version has no node:sqlite" };
const ms = (s) => Date.parse(`2027-01-${s}:00+08:00`), START = ms("01T18:00");

/** An archive on Node's own SQLite. before(sql): called first, may throw */
function make(before = () => {}) {
  const db = new sqlite.DatabaseSync(":memory:"), exec = (sql, ...params) => {
    before(sql);
    const st = db.prepare(sql), rows = /^\s*(SELECT|PRAGMA)/i.test(sql) ? st.all(...params) : (st.run(...params), []);
    return { toArray: () => rows };
  };
  return { db, a: new ObservationArchive({ storage: { sql: { exec }, transactionSync: (fn) => fn() } }, {}) };
}

/** Run every minute from one time to another. site(reading as "02T08:10", age in minutes) -> a status, a number of stations as { n }, or an error to throw */
async function run(a, from, to, site) {
  const fetched = globalThis.fetch, shown = console.error, asked = [];
  let now;
  console.error = () => {};
  globalThis.fetch = async (url) => {
    const [, y, mo, d, h, mi] = /(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)\.QPESUMS/.exec(url), at = Date.UTC(y, mo - 1, d, h, mi), t = new Date(at + 8 * HOUR).toISOString();
    asked.push([t.slice(8, 16), Math.floor((now - at) / MIN)]);
    const res = site(t.slice(8, 16), Math.floor((now - at) / MIN));
    if (res instanceof Error) throw res;
    if (typeof res !== "object") return new Response(typeof res === "string" ? res : "", { status: typeof res === "string" ? 200 : res });
    const o = t.slice(0, 16).replace("T", "_").replace(":", "");
    return Response.json({ features: Array.from({ length: res.n }, (_, i) => ({ properties: { STID: `C${i}`, WS15M: "5", WD15M: "40", WS15T: o.slice(-4), OBS_TIME: o } })) });
  };
  try { for (now = from + 2e3; now <= to; now += MIN) await a.collectGusts(now).catch(() => {}); } finally { globalThis.fetch = fetched; console.error = shown; }
  return asked;
}
const usual = (at, age) => (age < 9 ? 404 : { n: 480 });
const hm = (r) => r.at.slice(11, 16);

test("gust log: a late file, every request for it, and the file after it", needsSqlite, async () => {
  const { a } = make();
  const asked = await run(a, START, ms("02T12:00"), (at, age) => (at === "02T08:10" && age < 29 ? 404 : usual(at, age)));
  const r = a.gustLog(ms("02T12:00")), late = r.missed.find((m) => m.file === "2027-01-02T08:10:00+08:00");
  assert.deepEqual(late.asked.map((x) => [hm(x), x.age, x.got]), [["08:19", 9, "HTTP 404"], ["08:24", 14, "HTTP 404"], ["08:34", 24, "HTTP 404"], ["08:54", 44, "ok"]]);
  assert.deepEqual([late.end, late.wait, late.next], ["read", [9, 9], { file: "2027-01-02T08:20:00+08:00", at: "2027-01-02T08:29:02+08:00", age: 9, late: 0, got: "ok" }]);
  assert.deepEqual(r.total, { due: 111, read: 111, missed: 2, came: 2, quit: 0, open: 0 }, "the other one showed how soon files can be had");
  assert.equal(r.days.reduce((n, d) => n + d.asked, 0), asked.length, "every request is in the log");
  assert.deepEqual(r.days.map((d) => [d.day, d.due, d.read, d.missed, d.gap[0] >= 5, d.gap[1] <= 11]), [["2027-01-02", 72, 72, 1, true, true], ["2027-01-01", 39, 39, 1, true, true]]);
  assert.deepEqual([r.waits.length, r.waits[0].from, r.waits[0].to, r.waits.at(-1).from, r.other], [23, 8, 9, 30, []]);
  assert.deepEqual([r.since, r.last], ["2027-01-01T18:00:02+08:00", { at: "2027-01-02T11:59:02+08:00", file: "2027-01-02T11:50:00+08:00", got: "ok", wait: 9, until: null }]);
});

test("gust log: a file given up, a pause, a refusal, other answers, a file with few stations", needsSqlite, async () => {
  const { a } = make(), timeout = Object.assign(new Error("late"), { name: "TimeoutError" });
  const site = { "02T06:00": () => 404, "02T10:00": (age) => age < 30 ? { n: 400 } : { n: 480 }, "02T11:00": () => 403, "01T23:00": (age) => (age < 14 ? 503 : { n: 480 }), "01T23:30": (age) => (age < 14 ? timeout : { n: 480 }),
    "02T00:00": (age) => (age < 14 ? new TypeError("lost") : { n: 480 }), "02T00:30": (age) => (age < 14 ? "{\"features\": [" : { n: 480 }), "02T01:00": (age) => (age < 14 ? { n: 0 } : { n: 480 }) };
  await run(a, START, ms("02T13:00"), (at, age) => (at >= "02T03:00" && at < "02T03:40" && age < 60 ? 404 : (site[at] ? site[at](age) : usual(at, age))));
  const r = a.gustLog(ms("02T13:00")), of = (at) => r.missed.find((m) => m.file.includes(at));
  assert.deepEqual(["01T23:00", "01T23:30", "02T00:00", "02T00:30", "02T01:00"].map((at) => of(at).asked.map((x) => x.got)),
    [["HTTP 503", "ok"], ["no answer", "ok"], ["no connection", "ok"], ["not readable", "ok"], ["no gusts", "ok"]]);
  assert.deepEqual([of("02T06:00").end, of("02T06:00").asked.at(-1).age >= 190, of("02T11:00").end], ["given up", true, "open"]);
  const paused = r.other.filter((o) => o.what === "paused");
  assert.deepEqual([paused.at(-1).fails, paused.at(-1).minutes], [4, 10]);
  assert.deepEqual(r.other.filter((o) => o.what !== "paused").map(({ at, ...o }) => o), [
    { what: "refused", file: "2027-01-02T11:00:00+08:00", got: "HTTP 403", minutes: 1440 },
    { what: "few stations", file: "2027-01-02T10:00:00+08:00", n: 400, usual: 480, then: 480 }]);
  assert.deepEqual([r.last.wait, r.last.until], [30, `2027-01-03T${hm(of("02T11:00").asked[0])}:00+08:00`], "nothing is asked for until then, and that is not reported as a silence");
  assert.deepEqual([r.days[0].refused, r.days[0].paused, r.days[0].few, r.days[0].quit], [1, paused.length, 1, 1]);
});

test("gust log: a log that cannot be written changes nothing; old rows go; a file that was not saved shows", needsSqlite, async () => {
  const plain = make(), broken = make((sql) => { if (/gust_log/.test(sql) && !/^CREATE/.test(sql)) throw new Error("full"); });
  const late = (at, age) => (at === "01T22:10" && age < 29 ? 404 : usual(at, age)), to = START + 8 * HOUR;
  assert.deepEqual(await run(broken.a, START, to, late), await run(plain.a, START, to, late));
  plain.db.exec("UPDATE gust_pace SET wait = 9");
  await run(plain.a, START + LOG_DAYS * 24 * HOUR, START + LOG_DAYS * 24 * HOUR + 30 * MIN, usual);
  assert.equal(plain.a.gustLog(START + LOG_DAYS * 24 * HOUR + 30 * MIN).since.slice(0, 15), "2027-01-01T18:3", "31 days are kept");
  let fail = true;
  const { a } = make((sql) => { if (fail && /^INSERT OR REPLACE INTO gust10/.test(sql)) { fail = false; throw new Error("full"); } });
  await run(a, START, START + 3 * MIN, usual);
  const r = a.gustLog(START + 3 * MIN);
  assert.deepEqual([r.other.map((o) => o.what), r.total.read], [["too close", "not saved"], 1], "asked for again a minute later");
});

test("gust log: requests too close together, none for too long, and one whose answer is not known", () => {
  const row = (s, t, more = {}) => ({ at: ms(s) + 2e3, t: ms(t) / 600e3, again: 0, wait: 10, usual: 480, got: "ok", n: 480, quit: 0, next: 10, fails: 0, ...more });
  const rows = [row("02T10:00", "02T09:50"), row("02T10:10", "02T10:00", { got: null, n: null, next: null, fails: null }), row("02T10:11", "02T10:00"), row("02T10:50", "02T10:40"), row("02T11:00", "02T10:50", { got: "HTTP 404", fails: 4 }), row("02T11:10", "02T11:00")];
  const opts = { pauseOf: (fails) => (fails >= 4 ? 10 : 0), refusedFor: 1440 }, r = gustReport(rows, ms("02T11:45"), opts);
  assert.deepEqual(r.other.map((o) => [hm(o), o.what, o.minutes ?? null]), [["11:10", "silent", 35], ["11:00", "paused", 10], ["10:11", "silent", 39], ["10:10", "too close", 1], ["10:10", "no answer known", null]]);
  assert.deepEqual([r.total.due, r.total.read], [11, 4], "files that were never asked for are due, too");
  assert.deepEqual(gustReport(rows.slice(0, 1), ms("02T10:00") + 30e3, opts).other, []);
  const waiting = [row("02T10:00", "02T09:50"), row("02T10:10", "02T10:00", { got: null, n: null, next: null, fails: null })];
  assert.deepEqual([10.5, 13].map((m) => { const x = gustReport(waiting, ms("02T10:00") + m * MIN, opts); return [x.total.missed, x.last.got, x.other.length]; }), [[0, "ok", 0], [1, null, 1]], "a request may take a moment");
  const older = gustReport([row("02T10:05", "02T08:00"), row("02T10:10", "02T10:00")], ms("02T10:12"), opts);
  assert.deepEqual([older.total.due, older.total.read, older.since], [1, 1, "2027-01-02T10:05:02+08:00"], "the files between the two were read before the log began");
  assert.deepEqual(summary(gustReport([], ms("02T10:00"), opts)), ["還沒有紀錄。"]);
});

test("gust log: the words on the page", needsSqlite, async () => {
  const { a } = make();
  await run(a, START, ms("02T12:00"), (at, age) => (at === "02T08:10" && age < 29 ? 404 : at === "02T09:00" ? 404 : usual(at, age)));
  const r = a.gustLog(ms("02T12:00")), [missed, other, days, waits] = sections(r);
  assert.deepEqual(summary(r), ["紀錄從 1/1 18:00 開始，現在是 1/2 12:00。", "應有 110 個檔案，取到 109 個。第一次取不到的有 3 個：後來取到 2 個，放棄 0 個，還沒取到 1 個。", "最近一次：1/2 11:50 取 11:40 的檔案，取到。現在的等候時間是觀測後 10 分鐘。"]);
  assert.deepEqual(missed[1][1], ["1/2 08:10 的檔案", "後來取到", ["08:19 還沒有、08:24 還沒有、08:34 還沒有、08:54 取到，是觀測後 44 分鐘。", "下一個檔案 08:20：08:29 去取，準時，取到。", "等候時間 9 分鐘，沒有改變。"]]);
  assert.deepEqual([missed[1][0][1], missed[1][2][2].at(-1)], ["還沒取到", "等候時間從 8 分鐘改成 9 分鐘。"]);
  assert.deepEqual(other.slice(1), [[], "沒有。沒有被拒絕、暫停、測站偏少，請求的間隔也都正常。"]);
  assert.deepEqual(days[1][0].slice(0, 2), ["1/2（六）", "取到 70／71 個檔案"]);
  assert.deepEqual(waits[1].slice(0, 2), [["9 → 10 分鐘", "1/2 09:09", ["1/2 09:00 的檔案：還沒有。"]], ["8 → 9 分鐘", "1/1 21:18", ["1/1 21:10 的檔案：還沒有。"]]]);
  assert.deepEqual(["HTTP 404", "HTTP 403", "HTTP 500", null].map(answer), ["還沒有", "被拒絕（403）", "網站錯誤（500）", "沒有留下結果"]);
  const say = (o) => sections({ missed: [], days: [], waits: [], other: [{ at: "2027-01-02T10:00:02+08:00", file: "2027-01-02T09:50:00+08:00", ...o }] })[1][1][0][2][0];
  assert.deepEqual([say({ what: "refused", got: "HTTP 403", minutes: 1440 }), say({ what: "paused", fails: 4, minutes: 10 }), say({ what: "few stations", n: 400, usual: 480, then: null }), say({ what: "silent", minutes: 35, paused: 20 })],
    ["1/2 09:50 的檔案：被拒絕（403），停 24 小時。", "連續 4 次沒有取到，停 10 分鐘。", "1/2 09:50 的檔案只有 400 個測站，平常 480 個；還沒再讀一次。", "之後 35 分鐘沒有請求，其中 20 分鐘是暫停。"]);
});

test("/api/gust-log: for this site's pages only, and it asks QPEplus for nothing", needsSqlite, async () => {
  _resetForTests();
  const { a } = make(), asked = await run(a, START, START + 20 * MIN, usual), fetched = globalThis.fetch;
  globalThis.fetch = async (url) => assert.fail(`no request expected: ${url}`);
  try {
    const env = { ARCHIVE: { idFromName: (n) => n, get: () => ({ fetch: (url, init) => a.fetch(new Request(url, init)) }) } };
    const get = (headers) => worker.fetch(new Request("https://cwa-mcp.example.workers.dev/api/gust-log", { headers }), env, { waitUntil() {} });
    const res = await get({ "Sec-Fetch-Site": "same-origin" });
    assert.equal(res.status, 200);
    assert.deepEqual([(await res.json()).days.at(-1).asked, asked.length], [3, 3]);
    assert.equal((await get({})).status, 403);
  } finally { globalThis.fetch = fetched; }
});
