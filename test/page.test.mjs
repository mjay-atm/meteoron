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
 */
function openPage({ local = {}, session = {}, pos = null, version = null } = {}) {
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
        return worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "9.9.9.9" } }), env, { waitUntil() {} });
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
