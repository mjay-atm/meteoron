// Tests for the page data API, using mocked CWA responses (field layout matches real data fetched 2026-12-22)
import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";
import { installMockCwa, samples, townAlert, calls as mockCalls, H, start3h, start12h, tIso, week, town3day, TOWNS, texts } from "./fixtures.mjs";
import { parseTownAlerts } from "../src/cwa.js";
import { _resetForTests, taipeiDate, townWarnings, parseTownDetail, parseWeek, summarizeWarning, toIso, isAllowedRequest, clientKey } from "../src/api.js";

const KEY = "FAKE-KEY-FOR-TEST";
const base = "https://cwa-mcp.example.workers.dev";
const ctx = { waitUntil() {} };

installMockCwa();
const calls = mockCalls;

const env = { CWA_API_KEY: KEY, MCP_SECRET: "x".repeat(32), ALLOWED_ORIGINS: "https://weather.example.com, https://me.github.io/" };
const get = (path, headers = { "Sec-Fetch-Site": "same-origin" }, e = env, ip = "1.1.1.1") =>
  worker.fetch(new Request(base + path, { headers: { "CF-Connecting-IP": ip, ...headers } }), e, ctx);

test("overview：各縣市預報、觀測、警特報", async () => {
  _resetForTests(); calls.length = 0;
  const res = await get("/api/overview");
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.deepEqual(Object.keys(d.counties).sort(), ["桃園市", "臺北市", "屏東縣"].sort());
  const ty = d.counties["桃園市"];
  assert.equal(ty.periods.length, 6);
  assert.equal(ty.periods[0].wx, "晴時多雲");
  assert.equal(ty.periods[0].hi, 20);
  assert.equal(ty.periods[0].pop, 10);
  assert.equal(ty.periods[4].pop, null, "「-」要變成 null");
  assert.equal(ty.obs.st, "中德", "離預報點最近的測站");
  assert.equal(ty.p36[0].ci, "稍有寒意");
  assert.equal(ty.p36[0].pop, 20);
  assert.match(ty.p36[0].s, /T\d\d:00:00\+08:00$/);
  assert.equal(d.counties["臺北市"].obs.st, "信義", "缺值的測站要跳過");
  assert.deepEqual(d.counties["屏東縣"].warnings.map((w) => w.name), ["陸上強風特報"]);
  assert.equal(d.counties["屏東縣"].warnings[0].end, "2026-12-22T23:00:00+08:00");
  assert.match(d.warnText["陸上強風特報"].text, /^東北風偏強/);
  assert.ok(calls.every((c) => !c.url.includes(KEY) && c.auth === KEY), "授權碼只能在標頭");
  assert.ok(!JSON.stringify(d).includes(KEY));
});

test("overview：第二次走快取，不再打氣象署", async () => {
  calls.length = 0;
  const res = await get("/api/overview", { "Sec-Fetch-Site": "same-origin" }, env, "2.2.2.2");
  assert.equal(res.status, 200);
  assert.equal(calls.length, 0);
});

test("towns：縣市內各鄉鎮的逐 12 小時預報（畫地圖用）", async () => {
  _resetForTests(); calls.length = 0;
  const res = await get("/api/towns?county=" + encodeURIComponent("桃園市"));
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.county, "桃園市");
  assert.equal(d.dataset, "F-D0047-007");
  assert.deepEqual(Object.keys(d.towns), ["桃園區", "中壢區", "大溪區"]);
  const p = d.towns["中壢區"].periods;
  assert.equal(p.length, 6);
  assert.deepEqual(Object.keys(p[0]).sort(), ["bf", "e", "hi", "lo", "pop", "s", "wd", "ws", "wx"]);
  assert.equal(p[0].hi, 20); assert.equal(p[0].lo, 14); assert.equal(p[0].pop, 10);
  assert.equal(p[4].pop, null);
  // Wind stays as CWA words it, so the strongest class (">= 11") is not lost; "-" and -99 become null
  assert.deepEqual(p.map(({ ws, bf, wd }) => [ws, bf, wd]), [
    ["4", "3", "東北風"], [">=11", ">=6", "偏北風"], ["1", "<=1", "西南風"], ["6", "4", "偏東風"], [null, null, null], ["2", "2", null],
  ]);
  assert.deepEqual(new URL(calls[0].url).searchParams.get("ElementName").split(",").slice(-2), ["風向", "風速"]);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.includes("ElementName=") && calls[0].auth === KEY && !calls[0].url.includes(KEY));
  assert.equal((await get("/api/towns?county=火星")).status, 400);
});

test("town：預設鄉鎮、逐三小時、附近測站、日出日沒", async () => {
  _resetForTests();
  const d = await (await get("/api/town?county=桃園市")).json();
  assert.equal(d.town, "桃園區", "沒指定時用縣市預報點最近的鄉鎮");
  assert.deepEqual(d.towns.map((t) => t.n), ["桃園區", "中壢區", "大溪區"]);
  assert.ok(d.slots.length >= 9);
  const s0 = d.slots[0];
  assert.equal(s0.wx, "晴");
  assert.equal(s0.pop, 10);
  assert.match(s0.t, /^\d+(–\d+)?$/);
  assert.equal(s0.wd, "偏東");
  const ob = d.stations[0];
  assert.equal(ob.st, "中德");
  assert.match(ob.hiT, /T\d\d:00:00\+08:00$/, "今日最高溫的時間");
  assert.equal(ob.gust, null, "測站自己沒有陣風就是 null，不借別站的資料");
  assert.equal(ob.m10, null);
  const xw = d.stations.find((x) => x.st === "新屋");
  if (xw) { assert.equal(xw.gust.ms, 9.1); assert.equal(xw.m10.wd, 20); }
  assert.equal(d.slots[1].bf, "<=1");
  assert.equal(d.slots[6].pop, 80);
  assert.equal(d.stations.length, 2);
  assert.deepEqual(d.stations.map((s) => s.st).sort(), ["中德", "桃園"]);
  assert.deepEqual(d.sun, { rise: "06:37", set: "17:12" });
  const d2 = await (await get("/api/town?county=桃園&town=中壢區")).json();
  assert.equal(d2.town, "中壢區");
  assert.equal(d2.stations[0].st, "中壢");
});

test("town: the wind of a 3-hourly slot keeps CWA's wording, and a missing value stays missing", () => {
  const data = town3day([TOWNS[0]], true), els = data.records.Locations[0].Location[0].WeatherElement;
  const put = (name, key, values) => { const el = els.find((e) => e.ElementName === name); values.forEach((v, i) => { el.Time[i].ElementValue[0][key] = v; }); };
  put("風速", "BeaufortScale", ["5", ">= 6", "8", "-", "-99"]);
  put("風向", "WindDirection", ["東北風", "偏北風", "-", "偏西風", "-99"]);
  const { slots } = parseTownDetail(data, "桃園區", new Date(start3h));
  assert.deepEqual(slots.slice(0, 5).map((s) => [s.wd, s.bf]), [["東北", "5"], ["偏北", ">=6"], [null, "8"], ["偏西", null], [null, null]]);
});

test("town：錯誤的縣市或鄉鎮", async () => {
  assert.equal((await get("/api/town?county=火星")).status, 400);
  assert.equal((await get("/api/town?county=桃園市&town=不存在區")).status, 404);
  assert.equal((await get("/api/town?county=桃園市&town=<script>")).status, 400);
});

test("/lab, /sources and /privacy are the page itself, and nothing below them is", async () => {
  const asked = [], e = { ...env, ASSETS: { fetch: async (r) => { const u = new URL(r.url); asked.push(u.pathname); return new Response(u.pathname, { status: u.pathname === "/" ? 200 : 404 }); } } };
  for (const path of ["/lab", "/lab/", "/lab?v=1", "/sources", "/privacy/"]) assert.equal((await worker.fetch(new Request(base + path), e, ctx)).status, 200, path);
  for (const path of ["/lab/x", "/other"]) assert.equal((await worker.fetch(new Request(base + path), e, ctx)).status, 404, path);
  assert.deepEqual(asked, ["/", "/", "/", "/", "/", "/lab/x", "/other"]);
});

test("來源檢查", async () => {
  _resetForTests();
  assert.equal((await get("/api/overview", {})).status, 403, "沒有任何瀏覽器標頭");
  assert.equal((await get("/api/overview", { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await get("/api/overview", { "Sec-Fetch-Site": "cross-site", Referer: base + "/" })).status, 403);
  assert.equal((await get("/api/overview", { Referer: base + "/" })).status, 200, "舊瀏覽器只帶 Referer");
  assert.equal((await get("/api/overview", { Origin: base })).status, 200);
  const r = await get("/api/overview", { Origin: "https://me.github.io", "Sec-Fetch-Site": "cross-site" });
  assert.equal(r.status, 200, "ALLOWED_ORIGINS 裡的網址可以跨站呼叫");
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), "https://me.github.io");
  assert.equal((await get("/api/overview", { Origin: "https://me.github.io.evil.com" })).status, 403);
  const pre = await worker.fetch(new Request(base + "/api/overview", { method: "OPTIONS", headers: { Origin: "https://weather.example.com" } }), env, ctx);
  assert.equal(pre.status, 204);
  assert.equal((await worker.fetch(new Request(base + "/api/overview", { method: "POST", headers: { "Sec-Fetch-Site": "same-origin" } }), env, ctx)).status, 405);
  assert.equal(isAllowedRequest(new Request(base, { headers: { Referer: "not a url" } }), [base]), false);
});

test("次數限制", async () => {
  _resetForTests();
  const e = { ...env, RATE_LIMIT_PER_MIN: "3" };
  for (let i = 0; i < 3; i++) assert.equal((await get("/api/overview", undefined, e, "9.9.9.9")).status, 200);
  const r = await get("/api/overview", undefined, e, "9.9.9.9");
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("Retry-After"), "60");
  assert.equal((await get("/api/overview", undefined, e, "8.8.8.8")).status, 200, "別的 IP 不受影響");
  // Use the Cloudflare rate-limit binding when present
  const limited = { ...env, API_LIMITER: { limit: async () => ({ success: false }) } };
  assert.equal((await get("/api/overview", undefined, limited, "7.7.7.7")).status, 429);
});

test("overview: low temperature per township, without the warnings that are lifted or over", async () => {
  _resetForTests();
  const d = await (await get("/api/overview")).json();
  const [w, ...others] = d.counties["桃園市"].warnings;
  assert.deepEqual(others, []);
  assert.deepEqual({ ...w, levels: w.levels.map(({ lamp, towns }) => [lamp, ...towns]) }, {
    name: "低溫特報", start: tIso(start3h), end: tIso(start3h + 24 * H), lamp: "橙色", levels: [["橙色", "桃園區", "中壢區"], ["黃色", "大溪區"]],
  });
  assert.equal(d.counties["臺北市"].warnings[0].lamp, "黃色");
  assert.equal(d.warnText["低溫特報"].text, texts.cold);
});

test("overview: heavy rain and strong wind get township lamps only from a file of the same issue; one failing dataset leaves the others", async () => {
  const saved = { ...samples }, now = Date.parse("2026-10-24T18:00:00+08:00"), end = "2026-10-24T23:00:00+08:00";
  const real = Date.now;
  const gale = (text, ...levels) => ({ success: "true", records: { info: levels.flatMap(([lamp, ...towns]) => townAlert(`陸上強風特報(${lamp}燈號)`, text, now - H, Date.parse(end), [[lamp, ...towns]]).records.info) } });
  const ask = async () => { _resetForTests(); return (await get("/api/overview", undefined, env, "5.5.5.5")).json(); };
  const wind = (d, county) => d.counties[county].warnings.find((w) => w.name === "陸上強風特報");
  const plain = { name: "陸上強風特報", start: "2026-10-23T22:00:00+08:00", end };
  try {
    Date.now = () => now;
    samples["W-C0033-001"] = { success: "true", records: { location: ["桃園市", "臺北市"].map((locationName) => ({ locationName, hazardConditions: { hazards: [
      { info: { phenomena: "陸上強風", significance: "特報" }, validTime: { startTime: "2026-10-23 22:00:00", endTime: "2026-10-24 23:00:00" } }] } })) } };
    samples["W-C0033-002"] = { success: "true", records: { record: [{ datasetInfo: { datasetDescription: "陸上強風特報" }, contents: { content: { contentText: `一、概述：${texts.wind}\n\n二、注意(警戒)事項` } },
      hazardConditions: { hazards: { hazard: [{ info: { phenomena: "陸上強風", significance: "特報", affectedAreas: { location: [{ locationName: "桃園市" }] } } }] } } }] } };
    samples["W-C0033-006"] = gale(texts.wind, ["黃色", "桃園市中壢區", "屏東縣恆春鎮"], ["橙色", "桃園市觀音區", "桃園市新屋區"]);

    const d = await ask(), { levels, ...title } = wind(d, "桃園市");
    assert.deepEqual(title, { ...plain, lamp: "橙色" });
    assert.deepEqual(levels.map((l) => [l.lamp, ...l.towns]), [["橙色", "觀音區", "新屋區"], ["黃色", "中壢區"]]);
    assert.deepEqual(d.counties["桃園市"].warnings.map((w) => w.name), ["陸上強風特報", "低溫特報"]);
    assert.deepEqual(wind(d, "臺北市"), plain, "in the county list but not in the township file");
    assert.equal(wind(d, "屏東縣"), undefined, "not in the county list");
    assert.equal(d.warnText["陸上強風特報"].text, texts.wind, "the whole text, however long");

    samples["W-C0033-006"] = gale("上一次發布的特報", ["紅色", "桃園市中壢區"]);
    assert.deepEqual(wind(await ask(), "桃園市"), plain, "a township file of another issue is not used");

    samples["W-C0033-006"] = gale(texts.wind, ["橙色", "桃園市觀音區"]);
    for (const [broken, name, names, lamp, text] of [
      ["W-C0033-001", "warn", ["低溫特報"], undefined, texts.wind],
      ["W-C0033-002", "warnDetail", ["陸上強風特報", "低溫特報"], undefined, undefined],
      ["W-C0033-004", "W-C0033-004", ["陸上強風特報"], "橙色", texts.wind],
      ["W-C0033-006", "W-C0033-006", ["陸上強風特報", "低溫特報"], undefined, texts.wind],
    ]) {
      const sample = samples[broken];
      delete samples[broken];
      const { value, log } = await muted(ask);
      assert.ok(log.includes(`"overview:${name}"`), log);
      assert.deepEqual(value.counties["桃園市"].warnings.map((w) => w.name), names, broken);
      assert.equal(wind(value, "桃園市")?.lamp, lamp, broken);
      assert.equal(value.warnText["陸上強風特報"]?.text, text, broken);
      samples[broken] = sample;
    }
  } finally { Date.now = real; Object.assign(samples, saved); _resetForTests(); }
});

test("township alerts: lifted and ended ones are left out; one lamp with two criteria counts once", () => {
  const now = Date.parse("2026-12-25T08:00:00+08:00"), at = (h) => now + h * H;
  const make = (...a) => parseTownAlerts(townAlert(...a), now);
  assert.equal(make("低溫特報", "文字", at(-9), at(0), [["黃色", "桃園市中壢區"]]).length, 0);
  assert.equal(make("解除低溫特報", "文字", at(-9), at(9), [["黃色", "桃園市中壢區"]]).length, 0);
  assert.equal(make("低溫特報", "文字", at(-9), at(9), [["黃色", "桃園市中壢區"]], { urgency: "Past" }).length, 0);
  assert.equal(parseTownAlerts({ success: "true", records: {} }, now).length, 0);
  const alerts = make("豪雨特報", "文字", at(2), at(9), [["黃色", "新竹縣竹北市"], ["紅色", "新竹縣關西鎮"], ["紅色", "新竹縣尖石鄉", "新竹縣關西鎮", "不明地區"], ["橙色", "新竹縣竹東鎮"]]);
  const w = townWarnings(alerts);
  assert.deepEqual(Object.keys(w), ["新竹縣"]);
  assert.deepEqual(w["新竹縣"][0].levels.map((l) => [l.lamp, ...l.towns]), [["紅色", "關西鎮", "尖石鄉"], ["橙色", "竹東鎮"], ["黃色", "竹北市"]]);
  assert.equal(w["新竹縣"][0].lamp, "紅色");
});

test("沒有授權碼時回清楚的錯誤", async () => {
  _resetForTests();
  const r = await get("/api/overview", undefined, { ...env, CWA_API_KEY: "" });
  assert.equal(r.status, 502);
  assert.match((await r.json()).error, /CWA_API_KEY/);
});

test("工具函式", () => {
  assert.equal(toIso("2026-12-22 06:00:00"), "2026-12-22T06:00:00+08:00");
  assert.equal(toIso("2026-12-22T06:00:00+08:00"), "2026-12-22T06:00:00+08:00");
  assert.equal(summarizeWarning("\n 一、概述：東北風偏強。\n\n二、注意"), "東北風偏強。");
  const w = parseWeek(week([["桃園市", 25, 121]]), new Date(start12h + 13 * H));
  assert.equal(w["桃園市"].periods.length, 5, "已經過去的時段要拿掉");
  const now = new Date(start3h + 4 * H);
  const dayStart = Date.parse(`${taipeiDate(now)}T00:00:00+08:00`);
  const t = parseTownDetail(town3day([TOWNS[0]], true), "桃園區", now);
  const first = Math.max(start3h, dayStart);
  assert.equal(Date.parse(t.slots[0].s), first, "今天已過去的時段保留，昨天的拿掉");
  assert.equal(Date.parse(t.temps[0][0]), first);
  const later = parseTownDetail(town3day([TOWNS[0]], true), "桃園區", new Date(start3h + 30 * H));
  assert.ok(later.slots.every((x) => Date.parse(x.e) > Date.parse(`${taipeiDate(new Date(start3h + 30 * H))}T00:00:00+08:00`)));
});

const muted = async (fn) => { // run fn with console.error captured
  const real = console.error, lines = [];
  console.error = (...a) => lines.push(JSON.stringify(a));
  try { return { value: await fn(), log: lines.join("\n") }; } finally { console.error = real; }
};

test("town：不存在的鄉鎮不會一直打氣象署", async () => {
  _resetForTests(); calls.length = 0;
  for (let i = 0; i < 30; i++) {
    const name = String.fromCharCode(0x4e00 + i) + "區";
    assert.equal((await get(`/api/town?county=桃園市&town=${name}`)).status, 404);
  }
  assert.equal(calls.length, 1, "只抓一次鄉鎮清單");
});

test("town：同縣市換鄉鎮只多抓該鄉鎮的預報", async () => {
  _resetForTests();
  await get("/api/town?county=桃園市&town=桃園區"); calls.length = 0;
  assert.equal((await get("/api/town?county=桃園市&town=中壢區")).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).searchParams.get("LocationName"), "中壢區");
});

test("氣象署失敗時短暫記住，不會每次重試", async () => {
  _resetForTests();
  const real = globalThis.fetch; let n = 0;
  globalThis.fetch = async () => { n++; return new Response("x", { status: 500 }); };
  try {
    const { log } = await muted(async () => {
      for (let i = 0; i < 10; i++) assert.equal((await get("/api/overview")).status, 502);
    });
    assert.ok(n <= 10, `打了 ${n} 次`);
    assert.match(log, /overview/);
    assert.ok(!log.includes("1.1.1.1") && !log.includes(base), "紀錄不含訪客 IP 和網址");
  } finally { globalThis.fetch = real; }
});

test("氣象署的錯誤內容不會傳給使用者，授權碼也不會進紀錄", async () => {
  _resetForTests();
  const real = globalThis.fetch;
  globalThis.fetch = async (u, init) => new Response(JSON.stringify({ success: "false", message: `bad key ${init.headers.Authorization}` }));
  try {
    const { value, log } = await muted(async () => (await get("/api/overview")).text());
    assert.ok(!value.includes(KEY) && !value.includes("bad key"));
    assert.ok(log.includes("bad key [key]") && !log.includes(KEY));
  } finally { globalThis.fetch = real; }
});

test("次數限制：IPv6 以 /64 網段計算", async () => {
  assert.equal(clientKey("1.2.3.4"), "1.2.3.4");
  assert.equal(clientKey(null), "unknown");
  assert.equal(clientKey("2001:db8::1"), clientKey("2001:0DB8:0:0:ffff::9"));
  assert.notEqual(clientKey("2001:db8:0:1::1"), clientKey("2001:db8:0:2::1"));
  _resetForTests();
  const e = { ...env, RATE_LIMIT_PER_MIN: "3" }, seen = [];
  for (let i = 1; i <= 5; i++) seen.push((await get("/api/overview", undefined, e, `2001:db8::${i}`)).status);
  assert.deepEqual(seen, [200, 200, 200, 429, 429]);
});

test("縣市名稱不接受物件內建屬性名", async () => {
  for (const c of ["constructor", "__proto__", "toString"]) assert.equal((await get(`/api/towns?county=${c}`)).status, 400, c);
});

test("stations: every station of the county with its own readings and position", async () => {
  _resetForTests(); calls.length = 0;
  const res = await get(`/api/stations?county=${encodeURIComponent("桃園市")}`);
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.deepEqual(d.stations.map((s) => s.st).sort(), ["中壢", "中德", "桃園", "新屋"].sort());
  const xinwu = d.stations.find((s) => s.id === "467050");
  assert.deepEqual([xinwu.lat, xinwu.lon, xinwu.tw, xinwu.t], [24.98, 121.12, "新屋區", 18.5]);
  assert.equal(xinwu.gust.ms, 9.1);
  assert.equal(d.stations.find((s) => s.st === "中壢").gust, null, "nothing is taken from another station");
  assert.equal(d.sun.rise, "06:37");
  const taipei = await (await get(`/api/stations?county=${encodeURIComponent("臺北市")}`)).json();
  assert.equal(taipei.stations.find((s) => s.st === "壞站").t, null, "a station without readings stays on the list");
  const n = calls.length;
  await get(`/api/stations?county=${encodeURIComponent("桃園市")}`);
  assert.equal(calls.length, n, "a repeated request comes from the cache");
  assert.equal((await get("/api/stations?county=x")).status, 400);
  assert.equal((await get(`/api/stations?county=${encodeURIComponent("桃園市")}`, {})).status, 403);
});

test("points: ID and position of every station that reports a temperature, by county", async () => {
  _resetForTests();
  const res = await get("/api/points");
  assert.equal(res.status, 200);
  const { counties } = await res.json();
  assert.deepEqual(Object.keys(counties).sort(), ["桃園市", "臺北市"].sort());
  assert.deepEqual(counties["桃園市"].find(([id]) => id === "467050"), ["467050", 24.98, 121.12]);
  assert.deepEqual(counties["臺北市"].map(([id]) => id), ["C-信義"], "壞站 has no temperature");
  assert.equal((await get("/api/points", {})).status, 403);
});
