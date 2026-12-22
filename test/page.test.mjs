// Page start-up tests: load public/index.html in jsdom against the Worker with mocked CWA data
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import worker from "../src/index.js";
import { installMockCwa } from "./fixtures.mjs";
import { _resetForTests } from "../src/api.js";

installMockCwa();
const base = "https://cwa-mcp.example.workers.dev";
const env = { CWA_API_KEY: "FAKE-KEY-FOR-TEST", MCP_SECRET: "x".repeat(32) };
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const geoDir = new URL("../public/", import.meta.url);
const TAOYUAN = ["桃園區", "中壢區", "大溪區"];

/**
 * Open the page with optional saved storage and geolocation.
 * pos: [lat, lon] to grant, or null to deny. version: { page, served } to test the update check.
 * periods: 12-hourly forecast periods that replace the mocked ones for every county and township.
 */
function openPage({ local = {}, session = {}, pos = null, version = null, periods = null } = {}) {
  _resetForTests();
  const errors = [], navigations = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => (/navigation/i.test(String(e.message || e)) ? navigations.push(e) : errors.push(e)));
  let page = html;
  if (version) page = page.replace('<meta name="theme-color"', `<meta name="app-version" content="${version.page}">\n<meta name="theme-color"`);
  const dom = new JSDOM(page, {
    url: base + "/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      for (const [k, v] of Object.entries(local)) w.localStorage.setItem(k, JSON.stringify(v));
      for (const [k, v] of Object.entries(session)) w.sessionStorage.setItem(k, JSON.stringify(v));
      w.fetch = async (p) => {
        const u = new URL(p, base);
        if (u.pathname === "/version.json") return new Response(JSON.stringify({ v: version ? version.served : "" }));
        if (u.pathname.startsWith("/geo/")) {
          try { return new Response(readFileSync(new URL("." + u.pathname, geoDir))); } catch { return new Response("nf", { status: 404 }); }
        }
        const res = await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "9.9.9.9" } }), env, { waitUntil() {} });
        if (!periods || !res.ok || !["/api/overview", "/api/towns"].includes(u.pathname)) return res;
        const data = await res.json();
        for (const x of Object.values(data.counties || data.towns)) { x.periods = periods; if (x.p36) x.p36 = []; }
        return Response.json(data);
      };
      const geo = { getCurrentPosition: (ok, err) => setTimeout(() => (pos ? ok({ coords: { latitude: pos[0], longitude: pos[1] } }) : err({ code: 1 })), 10) };
      Object.defineProperty(w.navigator, "geolocation", { value: geo });
      w.ResizeObserver = class { observe() {} };
      w.scrollTo = () => {};
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  const towns = () => [...$("town").options].map((o) => o.value).filter(Boolean);
  const until = async (cond, ms = 3000) => {
    const end = Date.now() + ms;
    while (!cond()) { if (Date.now() > end) throw new Error("timed out waiting for the page"); await new Promise((r) => setTimeout(r, 20)); }
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  return { w, $, towns, until, settle, errors, navigations, close: () => w.close() };
}

test("頁面：上次只選縣市，重開後鄉鎮選單完整、仍停在全縣", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "" } } });
  await p.until(() => p.towns().length === TAOYUAN.length);
  await p.settle();
  assert.equal(p.$("cty").value, "桃園市");
  assert.equal(p.$("town").value, "");
  assert.deepEqual(p.towns(), TAOYUAN);
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxPick")), { c: "桃園市", town: "" });
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：上次選了鄉鎮，重開後選回那個鄉鎮", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => p.towns().length === TAOYUAN.length);
  await p.settle();
  assert.equal(p.$("cty").value, "桃園市");
  assert.equal(p.$("town").value, "中壢區");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：第一次開啟允許定位，選到最近的鄉鎮", async () => {
  const p = openPage({ pos: [24.965, 121.225] });
  await p.until(() => p.$("town").value === "中壢區");
  assert.equal(p.$("cty").value, "桃園市");
  assert.deepEqual(p.towns(), TAOYUAN);
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxPick")), { c: "桃園市", town: "中壢區" });
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：有新版時帶新版本號重新載入", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, version: { page: "old1", served: "new2" } });
  await p.until(() => p.navigations.length > 0);
  assert.equal(JSON.parse(p.w.sessionStorage.getItem("wxReloadTo")).v, "new2");
  assert.ok(p.w.sessionStorage.getItem("wxResume"));
  p.close();
});

test("頁面：換新版重新載入後，只選縣市的設定保留，鄉鎮選單完整", async () => {
  const p = openPage({
    local: { wxPick: { c: "桃園市", town: "" } },
    session: { wxResume: { view: "detail", tab: "obs", y: 0 }, wxReloadTo: { v: "new2", at: Date.now() } },
    version: { page: "new2", served: "new2" },
  });
  await p.until(() => p.towns().length === TAOYUAN.length);
  await p.settle();
  assert.equal(p.$("town").value, "");
  assert.equal(p.$("stat").textContent, "已更新到新版 · 沿用你選的地點");
  assert.equal(p.navigations.length, 0);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** 12-hourly periods from [start, end, low, high]; times are Taiwan time without the zone */
const periodsOf = (list) => list.map(([s, e, lo, hi]) => ({ s: `${s}:00+08:00`, e: `${e}:00+08:00`, lo, hi, wx: "晴時多雲", pop: 10 }));
/** Temperature bars of the overview list: { text, a, b, colors }; a and b are the ends on the shared scale (0 to 1) */
const bars = (p) => [...p.$("ovList").querySelectorAll(".rng")].map((r) => {
  const bar = r.querySelector("i b"), css = bar ? bar.getAttribute("style") : "";
  return {
    text: r.textContent,
    a: bar && Number(/--a:([\d.-]+)/.exec(css)[1]), b: bar && Number(/--b:([\d.-]+)/.exec(css)[1]),
    colors: css.match(/rgb\([\d,]+\)/g) || [],
  };
});

test("頁面：溫度橫條共用同一個刻度，位置、長度和顏色依最低溫與最高溫", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, periods: periodsOf([
    ["2026-12-23T00:00", "2026-12-23T06:00", 16, 18],
    ["2026-12-23T06:00", "2026-12-23T18:00", 16, 25],
    ["2026-12-23T18:00", "2026-12-24T06:00", 18, 21],
    ["2026-12-24T06:00", "2026-12-24T18:00", 18, 25],
    ["2026-12-26T06:00", "2026-12-26T18:00", 11, 12],
    ["2026-12-26T18:00", "2026-12-27T06:00", 10, 11],
  ]) });
  await p.until(() => bars(p).length === 5);
  const [dawn, day, , , sat] = bars(p);
  // The whole list runs from 10° to 25°
  assert.deepEqual([dawn.text, dawn.a, dawn.b], ["16°18°", 0.4, 0.533]);
  assert.deepEqual([day.text, day.a, day.b], ["16°25°", 0.4, 1]);
  assert.deepEqual([sat.text, sat.a, sat.b], ["10°12°", 0, 0.133]);
  // Same temperature, same colour; different temperatures, different colours
  assert.equal(dawn.colors[0], day.colors[0]);
  assert.notEqual(dawn.colors.at(-1), day.colors.at(-1));
  assert.notEqual(sat.colors[0], day.colors[0]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：最低溫等於最高溫、缺值時溫度橫條仍正常", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, periods: periodsOf([
    ["2026-12-23T06:00", "2026-12-23T18:00", 15, 15],
    ["2026-12-23T18:00", "2026-12-24T06:00", null, null],
    ["2026-12-24T06:00", "2026-12-24T18:00", null, 20],
    ["2026-12-24T18:00", "2026-12-25T06:00", 10, 12],
  ]) });
  await p.until(() => bars(p).length === 4);
  assert.deepEqual(bars(p).map(({ text, a, b }) => [text, a, b]), [["15°15°", 0.5, 0.5], ["—°—°", null, null], ["—°20°", 1, 1], ["10°12°", 0, 0.2]]);
  assert.ok(!p.$("ovList").innerHTML.includes("NaN"));
  p.close();

  const flat = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, periods: periodsOf([["2026-12-23T06:00", "2026-12-23T18:00", 15, 15]]) });
  await flat.until(() => bars(flat).length === 1);
  assert.deepEqual([bars(flat)[0].a, bars(flat)[0].b], [0, 0]);
  assert.deepEqual(flat.errors, []);
  flat.close();
});
