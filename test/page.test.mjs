// Page start-up tests: load public/index.html in jsdom against the Worker with mocked CWA data
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { JSDOM, VirtualConsole } from "jsdom";
import worker from "../src/index.js";
import { installMockCwa, samples, texts, townAlert, H, start3h, tIso, liveStation, gauges } from "./fixtures.mjs";
import { _resetForTests } from "../src/api.js";
import { AREAS, cut, gridPoint } from "../src/clouds.js";
import { readEcho } from "../src/echo.js";
import { TRUE_AREAS, cells, packTrue, tileRows } from "../src/truecolour.js";

installMockCwa();
const base = "https://cwa-mcp.example.workers.dev";
const env = { CWA_API_KEY: "FAKE-KEY-FOR-TEST", MCP_SECRET: "x".repeat(32) };
const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const geoDir = new URL("../public/", import.meta.url);
const TAOYUAN = ["桃園區", "中壢區", "大溪區"];

const hhmm = (ms) => new Date(ms + 8 * H).toISOString().slice(11, 16);      // Taiwan time
const open = new Set(); // pages whose test failed before closing them: their timers would keep the run alive
after(() => { for (const w of open) w.close(); });

/**
 * Open the page with optional saved storage and geolocation.
 * pos: [lat, lon] to grant, or null to deny. version: { page, served } to test the update check.
 * periods: 12-hourly forecast periods that replace the mocked ones for every county and township.
 * towns: what /api/towns returns, by township name.
 * now: () => ms, the page's clock.
 * history: what /api/history returns, by station ID.
 * answer: (url) => a Response of its own for a request, or undefined to use the Worker.
 * path: the address after the site's own, such as "lab".
 * browser: values of navigator, such as userAgent and onLine. prompts: the browser has an install window.
 * Returned with it, drawn: what the last drawing of the radar map did, as [name, ...arguments]; clouds: the same for the cloud map.
 * near(): brings the sections that wait for it into view.
 */
function openPage({ path = "", local = {}, session = {}, pos = null, version = null, periods = null, towns: week = null, now = null, history = null, answer = null, browser = {}, prompts = false } = {}) {
  _resetForTests();
  const errors = [], navigations = [], requests = [], drawn = [], clouds = [], eyes = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => (/navigation/i.test(String(e.message || e)) ? navigations.push(e) : errors.push(e)));
  let page = html;
  if (version) page = page.replace('<meta name="theme-color"', `<meta name="app-version" content="${version.page}">\n<meta name="theme-color"`);
  const dom = new JSDOM(page, {
    url: `${base}/${path}`, runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      if (now) w.Date = class extends w.Date { constructor(...a) { super(...(a.length ? a : [now()])); } static now() { return now(); } };
      for (const [k, v] of Object.entries(local)) w.localStorage.setItem(k, JSON.stringify(v));
      for (const [k, v] of Object.entries(session)) w.sessionStorage.setItem(k, JSON.stringify(v));
      w.fetch = async (p) => {
        const u = new URL(p, base);
        requests.push(decodeURIComponent(u.href));
        const own = answer && await answer(u);
        if (own) return own;
        if (u.pathname === "/version.json") return new Response(JSON.stringify({ v: version ? version.served : "" }));
        if (u.pathname.startsWith("/geo/")) {
          try { return new Response(readFileSync(new URL("." + u.pathname, geoDir))); } catch { return new Response("nf", { status: 404 }); }
        }
        if (history && u.pathname === "/api/history") return Response.json(history[u.searchParams.get("station")] || { error: "找不到這個測站。" }, { status: history[u.searchParams.get("station")] ? 200 : 404 });
        if (week && u.pathname === "/api/towns") return Response.json({ towns: week });
        const res = await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "9.9.9.9" } }), env, { waitUntil() {} });
        if (!periods || !res.ok || !["/api/overview", "/api/towns"].includes(u.pathname)) return res;
        const data = await res.json();
        for (const x of Object.values(data.counties || data.towns)) { x.periods = periods; if (x.p36) x.p36 = []; }
        return Response.json(data);
      };
      const geo = { getCurrentPosition: (ok, err) => setTimeout(() => (pos ? ok({ coords: { latitude: pos[0], longitude: pos[1] } }) : err({ code: 1 })), 10) };
      for (const [k, value] of Object.entries({ geolocation: geo, ...browser })) Object.defineProperty(w.navigator, k, { value, configurable: true });
      if (prompts) w.onbeforeinstallprompt = null;
      w.ResizeObserver = class { observe() {} };
      w.IntersectionObserver = class { constructor(f, o) { if (o) eyes.push(Object.assign(f, o)); } observe() {} disconnect() {} };
      w.scrollTo = () => {};
      // jsdom has no canvas: note down what is drawn since the whole of it was last filled
      w.Path2D = class { constructor(d) { this.d = d; } };
      w.HTMLCanvasElement.prototype.getContext = function () {
        const list = this.id === "cloudMap" ? clouds : drawn;
        const own = { createImageData: (nx, ny) => ({ data: new Uint8ClampedArray(nx * ny * 4) }), putImageData: (img) => { this.img = img.data; }, measureText: (t) => ({ width: 13 * t.length }), isPointInPath: () => true };
        return new Proxy({}, { set: () => true, get: (_, k) => own[k] || ((...a) => { if (k === "fillRect" && !a[0] && !a[1]) list.length = 0; list.push([k, ...a]); }) });
      };
    },
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  const towns = () => [...$("town").options].map((o) => o.value).filter(Boolean);
  const until = async (cond, ms = 3000) => {
    const end = Date.now() + ms;
    while (!cond()) { if (Date.now() > end) throw new Error("timed out waiting for the page"); await new Promise((r) => setTimeout(r, 20)); }
  };
  const settle = () => new Promise((r) => setTimeout(r, 150));
  open.add(w);
  return { w, $, towns, until, settle, errors, navigations, requests, drawn, clouds, eyes, near: () => { for (const f of eyes.splice(0)) f([{ isIntersecting: true }]); }, close: () => { open.delete(w); w.close(); } };
}

/* The observation card has its reading: all of the place is drawn in one step */
const loaded = (p) => /°C$/.test(p.$("obT").textContent);

/** Every state that the page could show from now on, as read() gives it, without repeats */
function states(p, read) {
  const list = [JSON.stringify(read())];
  new p.w.MutationObserver(() => { const x = JSON.stringify(read()); if (x !== list.at(-1)) list.push(x); }).observe(p.w.document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  return () => list.map((x) => JSON.parse(x));
}
/** An answer for openPage() that waits: hold(test) keeps the requests back that it is true for, until the function that it returns is called */
function gate() {
  let test = () => false, go = () => {}, wait = null;
  return { answer: async (u) => { if (test(u)) await wait; }, hold(t) { test = t; wait = new Promise((r) => { go = r; }); return () => { test = () => false; go(); }; } };
}
/** The mark that turns for a block, or for the page with "busy" */
const turns = (p, ...ids) => ids.map((id) => p.$(id).classList.contains("on"));
/** What is still a frame, a dial without its value or an empty cell */
const frames = (p, within = "body") => [...p.w.document.querySelector(within).querySelectorAll(".fr, .blank, .wait")].filter((x) => !x.closest("[hidden]")).length;
const entry = (p) => [p.$("place").textContent, p.$("obM").textContent, p.$("obT").textContent, [...p.$("fcF").querySelectorAll("b")].map((b) => b.textContent).join(" "), warnings(p).map((w) => w[1]).join()];
const storedPick = (p) => JSON.parse(p.w.localStorage.getItem("wxPick"));

test("another place: a county picked by hand is shown whole at once, and nothing of a single township before or after", async () => {
  const taipei = { county: "臺北市", town: "中正區", towns: [{ n: "中正區", lat: 25.03, lon: 121.52 }, { n: "士林區", lat: 25.09, lon: 121.52 }], stations: [], slots: [], temps: [], fetched: new Date().toISOString() };
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: (u) => (u.pathname === "/api/town" && u.searchParams.get("county") === "臺北市" ? Response.json(taipei) : undefined) });
  await p.until(() => loaded(p));
  const seen = states(p, () => entry(p));
  pickIn(p, "cty", "臺北市");
  assert.deepEqual([p.$("place").textContent, p.$("cty").value, p.$("town").value, p.$("town").options[0].textContent, storedPick(p)], ["臺北市", "臺北市", "", "全市", { c: "臺北市", town: "", by: "hand" }], "without waiting for anything");
  await p.until(() => p.towns().join() === "中正區,士林區"); await p.settle();
  assert.equal(seen().length, 2, "one change, also once the list of townships is in");
  assert.ok(!p.requests.some((r) => /county=臺北市&town=/.test(r)));
  // The same on the observation page, from the menu and from the tiles at the bottom
  p.$("goObs").click();
  await p.until(() => /^臺北市/.test(p.$("oSub").textContent));
  p.w.document.querySelector('.tile[data-c="桃園市"]').click();
  await p.until(() => p.$("oTitle").textContent === "桃園市測站觀測");
  assert.deepEqual([p.$("town").value, storedPick(p)], ["", { c: "桃園市", town: "", by: "hand" }]);
  pickIn(p, "cty", "臺北市");
  await p.until(() => p.$("oTitle").textContent === "臺北市測站觀測");
  assert.equal(p.$("town").value, "");
  // And on the forecast page, where the three-hourly block waits for a township
  p.$("tabFc").click();
  await p.until(() => p.$("tmap").querySelector("path[data-n]"));
  pickIn(p, "cty", "桃園市");
  await p.until(() => p.$("mTitle").textContent === "桃園市各行政區");
  assert.deepEqual([p.$("threeH").hidden, p.$("noThree").hidden, p.$("town").value], [true, false, ""]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("another place: a township's page comes in one step, and until then the place before stays whole", async () => {
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  await p.until(() => loaded(p));
  const seen = states(p, () => entry(p)), go = g.hold((u) => u.pathname === "/api/town");
  pickIn(p, "town", "大溪區");
  await p.settle();
  assert.deepEqual([p.$("place").textContent, p.$("town").value, storedPick(p).town], ["桃園市中壢區", "大溪區", "中壢區"], "only the menu shows what was picked");
  await p.until(() => p.$("busyTxt").textContent === "正在載入桃園市大溪區" && turns(p, "fLogo", "bLogo").join() === "true,true");
  go();
  await p.until(() => p.$("place").textContent === "桃園市大溪區"); await p.settle();
  assert.equal(seen().length, 2);
  assert.ok(seen()[1].every((x, i) => i === 4 || (x && !/—/.test(x))), "nothing is empty");
  assert.deepEqual([p.$("stat").textContent, storedPick(p).town], ["手動選定", "大溪區"]);
  // On the forecast page the map marks the township at once; the rest follows together
  p.$("goFc").click();
  await p.until(() => p.$("tmap").querySelector("path.on"));
  const back = g.hold((u) => u.pathname === "/api/town"), fc = () => [p.$("nM").textContent.match(/（(.+?)）/)?.[1], p.$("thPlace").textContent, p.$("rPlace").textContent];
  const parts = states(p, fc);
  p.$("tmap").querySelector('path[data-n="桃園區"]').dispatchEvent(new p.w.Event("click", { bubbles: true }));
  assert.deepEqual([p.$("tmap").querySelector("path.on").dataset.n, p.$("mPick").querySelector("b").textContent, p.$("thPlace").textContent], ["桃園區", "桃園區", "大溪區"]);
  back();
  await p.until(() => p.$("thPlace").textContent === "桃園區"); await p.settle();
  assert.deepEqual(parts().length, 2);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("another place: with a slow connection its name comes after 1.5 seconds with empty boxes, never with figures of the place before", async () => {
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  await p.until(() => loaded(p));
  const names = [...p.$("obF").querySelectorAll("small")].map((x) => x.textContent.split(" ")[0]), go = g.hold((u) => u.pathname.startsWith("/api/"));
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  assert.deepEqual([p.$("obT").textContent.trim(), p.$("obM").textContent.trim(), p.$("obF").hidden, [...p.$("obF").querySelectorAll("b")].map((b) => b.textContent.trim()).join("")], ["", "", false, ""]);
  assert.deepEqual([...p.$("obF").querySelectorAll("small")].map((x) => x.textContent), names, "the same four boxes");
  assert.equal(storedPick(p).town, "中壢區", "not before its forecast is here");
  p.$("goFc").click();
  assert.deepEqual([p.$("threeH").hidden, p.$("thPlace").textContent, p.$("nTog").disabled, p.$("gTog").disabled], [false, "大溪區", true, true], "nothing to unfold yet");
  assert.doesNotMatch(["nBox", "sumTxt"].map((id) => p.$(id).textContent).join(), /\d|—/, "names, but no figure");
  assert.ok(frames(p, "#nBox") > 10 && frames(p, "#threeH") > 1);
  pickIn(p, "cty", "臺北市");
  await p.until(() => p.$("mTitle").textContent === "臺北市各行政區");
  await p.until(() => p.$("tmap").querySelector('path[data-n="士林區"]'));
  assert.deepEqual([p.$("tmap").parentElement.className, p.$("mMsg").textContent, ...turns(p, "mLogo", "rLogo", "busy")], ["mapbox", "", true, true, false], "the outlines do not wait for the forecast; the blocks have the mark, not the page");
  assert.match(p.$("tmap").textContent, /士林/); assert.doesNotMatch(p.$("tmap").textContent, /\d/);
  go();
  await p.until(() => !turns(p, "mLogo", "rLogo", "cLogo").includes(true) && !frames(p));
  assert.deepEqual([p.$("nTog").disabled, p.$("noThree").hidden], [false, false]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("another place: a township that cannot be loaded leaves the page where it was and says why, also when that comes late", async () => {
  let down = false;
  const g = gate(), answer = async (u) => { await g.answer(u); if (down && u.pathname === "/api/town") return Response.json({ error: "氣象署暫時沒有回應。" }, { status: 502 }); };
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer });
  await p.until(() => loaded(p) && /權限/.test(p.$("stat").textContent));
  const before = entry(p), said = "大溪區的預報暫時抓不到：氣象署暫時沒有回應。先留在原本的地點。";
  down = true;
  pickIn(p, "town", "大溪區");
  await p.until(() => !p.$("err").hidden);
  assert.deepEqual([p.$("err").textContent, entry(p), p.$("town").value, storedPick(p).town], [said, before, "中壢區", "中壢區"]);
  const go = g.hold((u) => u.pathname === "/api/town");
  pickIn(p, "town", "大溪區");
  assert.equal(p.$("err").hidden, true);
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  go();
  await p.until(() => !p.$("err").hidden);
  assert.deepEqual([p.$("err").textContent, entry(p), p.$("town").value, storedPick(p).town], [said, before, "中壢區", "中壢區"]);
  assert.match(p.$("stat").textContent, /權限/, "the line is that of the place before");
  // Opened while it fails: the remembered township stays, in the menu, under the title and on the device
  p.close();
  const q = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer });
  await q.until(() => loaded(q));
  assert.deepEqual([q.$("place").textContent, q.$("town").value, storedPick(q).town, q.$("err").textContent], ["桃園市中壢區", "中壢區", "中壢區", "中壢區的鄉鎮預報暫時抓不到：氣象署暫時沒有回應。"]);
  q.$("goFc").click();
  await q.until(() => /暫時抓不到/.test(q.$("noThree").textContent));
  await q.settle();
  assert.equal(q.$("threeH").hidden, true);
  down = false;
  q.w.document.dispatchEvent(new q.w.Event("visibilitychange"));
  await q.until(() => !q.$("threeH").hidden && q.$("err").hidden);
  assert.deepEqual([...p.errors, ...q.errors], []);
  q.close();
});

test("another place: one picked by hand stays, whether the position comes late or not at all", async () => {
  for (const answer of [(ok) => ok({ coords: { latitude: 24.9, longitude: 121.3 } }), (ok, no) => no({ code: 1 })]) {
    let give = null;
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: { geolocation: { getCurrentPosition: (...a) => { give = () => answer(...a); } } } });
    await p.until(() => loaded(p));
    pickIn(p, "cty", "臺北市");
    const n = p.requests.length;
    give();
    await p.settle();
    assert.deepEqual([p.$("place").textContent, p.$("stat").textContent, p.requests.slice(n).some((r) => r.includes("/api/points"))], ["臺北市", "手動選定", false]);
    assert.deepEqual(p.errors, []);
    p.close();
  }
});

test("opening: the cards have their full height before any data, everything is asked for at once and drawn in one step", async () => {
  const g = gate(), go = g.hold((u) => u.pathname.startsWith("/api/")), clock = () => clockOf("14:00"), data = newest(clock), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: clock, answer: async (u) => { await g.answer(u); return data(u); } });
  const shape = () => [p.$("fcF").children.length, [...p.$("fcF").querySelectorAll("small:first-child")].map((x) => x.textContent).join(), p.$("obF").hidden, p.$("obF").children.length], before = shape();
  assert.deepEqual([before[0], before[3], before[2]], [8, 4, false]);
  assert.match(before[1], /^下午,今晚,明早,明晚,後天,/);
  await p.settle();
  assert.deepEqual(["overview", "town?", "towns?", "pressure?"].filter((x) => p.requests.some((r) => r.includes(`/api/${x}`))), ["overview", "town?", "towns?", "pressure?"]);
  const seen = states(p, () => entry(p));
  go();
  await p.until(() => loaded(p)); await p.settle();
  assert.equal(seen().length, 2, "never the county's station first");
  assert.deepEqual(shape(), before);
  assert.deepEqual(p.errors, []);
  p.close();
  // The first visit: the whole county, not one of its townships
  const q = openPage({});
  await q.until(() => loaded(q) && q.towns().length);
  assert.deepEqual([q.$("place").textContent, q.$("town").value], ["桃園市", ""]);
  q.close();
});

test("loading: names, scales, dials and base maps stand there from the start, and nothing reads as a value", async () => {
  const g = gate(), go = g.hold((u) => u.pathname.startsWith("/api/")), clock = () => clockOf("14:00"), data = newest(clock), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: clock, answer: async (u) => { await g.answer(u); return data(u); } });
  const text = (...ids) => ids.map((id) => p.$(id).textContent.replace(/\s+/g, " ").trim()).join(" "), parts = (id) => [...p.$(id).querySelectorAll("svg")].map((x) => x.innerHTML);
  // Entry page: the four pictures without needle, filling, water or curve
  assert.equal(text("obT", "obM", "obF").trim(), "溼度風今日雨量氣壓");
  const [ring, dial, drop, air] = parts("obF");
  assert.deepEqual([ring.match(/<circle/g).length, /<circle/.test(dial), /--ink/.test(dial), /clip/.test(drop), /<path/.test(air)], [1, true, false, false, false]);
  assert.match(drop + air, /<path[^>]*stroke[^]*<rect[^>]*stroke/);
  assert.deepEqual([[...p.$("fcF").children].length, p.$("fcF").textContent.match(/\d|[°%—-]/), p.$("fcF").querySelectorAll("linearGradient, clipPath").length], [8, null, 0]);
  // Forecast page: also when it is opened before anything is here
  Object.defineProperty(p.$("chart"), "clientWidth", { value: 427 });
  p.$("goFc").click();
  assert.doesNotMatch(text("nT", "nHl", "nKv", "nWx", "nM", "sumTxt", "rList", "rPlace"), /\d|—|-/);
  assert.deepEqual([text("nHl"), p.$("nTog").disabled, p.$("gTog").disabled], ["最高最低", true, true]);
  assert.deepEqual([...p.$("chart").querySelectorAll("text")].map((x) => x.textContent), ["100%", "50%", "0%", "風勢"], "the scale; no day or hour, as it is not known yet with which the forecast begins");
  assert.match(text("grid3"), /上 ?午.*00-03.*21-24.*今天.*明天/);
  assert.equal(p.$("grid3").querySelectorAll("td.cur").length, 1, "the present hours are marked");
  assert.match(text("ovList"), /^今天白天/); assert.doesNotMatch(text("ovList"), /°|%|降雨/);
  await p.until(() => p.$("tmap").querySelectorAll("path[data-n]").length > 9);
  assert.match(text("tmap"), /中壢/); assert.doesNotMatch(text("tmap"), /\d/);
  assert.deepEqual([p.$("mMsg").textContent, p.$("mPick").textContent.trim()], ["", ""]);
  // Observation page: the base map and the scale before the stations
  p.$("tabObs").click();
  await p.until(() => p.$("omap").querySelector("path"));
  assert.deepEqual([p.$("omap").querySelectorAll("circle, text").length, /\d/.test(text("oLeg")), [...p.$("obsBody").querySelectorAll(".tile")].every((x) => x.disabled && !/\d|—/.test(x.textContent))], [0, true, true]);
  assert.doesNotMatch(text("oT", "oHl", "oKv", "hStat"), /\d|—/);
  go();
  await p.until(() => p.$("omap").querySelector("circle") && !frames(p));
  p.$("tabFc").click();
  await p.until(() => !frames(p) && !p.$("gTog").disabled && !p.$("nTog").disabled);
  assert.match(text("nT"), /\d/);
  // Another township: its days and hours are those of the forecast drawn last
  const hours = () => [...p.$("chart").querySelectorAll("text")].map((x) => x.textContent).filter((x) => /時$|天$/.test(x)), known = hours(), back = g.hold((u) => u.pathname === "/api/town");
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("thPlace").textContent === "大溪區");
  assert.ok(frames(p, "#sumTxt") && known.length > 2);
  assert.deepEqual(hours(), known);
  back();
  await p.until(() => !frames(p));
  // The same while both blocks are unfolded: they stay so
  p.$("nTog").click(); p.$("gTog").click();
  await p.until(() => p.$("gTog").getAttribute("aria-expanded") === "true" && hours().length !== known.length);
  await new Promise((r) => setTimeout(r, 900));      // the animation
  const all = hours(), again = g.hold((u) => u.pathname === "/api/town");
  pickIn(p, "town", "桃園區");
  await p.until(() => p.$("thPlace").textContent === "桃園區");
  assert.deepEqual(hours(), all);
  p.$("nTog").click(); p.$("gTog").click();      // not yet
  again();
  await p.until(() => !frames(p));
  assert.deepEqual([...["nTog", "gTog"].map((id) => p.$(id).getAttribute("aria-expanded")), hours()], ["true", "true", all]);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** CWA's forecasts on 2027-01-02 as [when it came in, when it starts, the morning it ends], in hours or days from 00:00. Given one of these times as ms, the newest one: its week, and the next days by three hours. */
const DAY0 = Date.parse("2027-01-02T00:00:00+08:00"), RUNS = [[-.9, 0, 7], [5.2, 6, 7], [11.16, 12, 7], [16.75, 18, 8], [23.1, 24, 8]];
function newestAt(t, runs = RUNS) {
  const iso = (h) => new Date(DAY0 + (h + 8) * H).toISOString().slice(0, 19) + "+08:00", [, start, last] = runs.findLast(([h]) => DAY0 + h * H <= t), week = [];
  for (let h = start; h < last * 24 + 6;) { const e = h + 12 - (h + 6) % 12; week.push({ s: iso(h), e: iso(e), lo: 10, hi: 20, pop: 10, wx: "晴", ws: "3", bf: "2", wd: "偏北風" }); h = e; }
  const slots = Array.from({ length: 32 }, (_, i) => ({ s: iso(start + 3 * i), e: iso(start + 3 * i + 3), wx: "晴", pop: 10, t: "15", rh: "70", wd: "偏北", ws: 3, bf: "2" }));
  return { week, slots, issued: iso(start), temps: slots.map((x) => [x.s, 15]) };
}
const clockOf = (hm) => DAY0 + (+hm.slice(0, 2) * 60 + +hm.slice(3)) * 60e3;
const newest = (clock, runs) => async (u) => {
  const r = await loadedNow(clock)(u);
  if (!r?.ok || !["/api/overview", "/api/town", "/api/towns"].includes(u.pathname)) return r;
  const d = await r.json(), { week, slots, issued, temps } = newestAt(clock(), runs);
  for (const x of Object.values(d.counties || d.towns || {})) { x.periods = week; if (x.p36) x.p36 = []; }
  return Response.json(u.pathname === "/api/town" ? { ...d, slots, issued, temps } : { ...d, issued });
};

test("loading: before any forecast the cells and the rows of the week have the names they keep, whenever the page is opened", async () => {
  const text = (L) => [...L].map((x) => (x.querySelector(".fr") || x.matches(".fr") ? "" : x.textContent));
  const open = async (hm, runs) => {
    const clock = () => clockOf(hm), g = gate(), go = g.hold((u) => u.pathname.startsWith("/api/")), data = newest(clock, runs);
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: clock, answer: async (u) => { await g.answer(u); return data(u); } });
    const names = () => [[...p.$("fcF").querySelectorAll("small:first-child")], [...p.$("ovList").querySelectorAll(".w > *")], [...p.$("mTime").options]].map(text);
    p.$("goFc").click();
    const before = names();
    go();
    await p.until(() => loaded(p) && !frames(p, "#ovList") && !p.$("mTime").disabled); await p.settle();
    const after = names();
    assert.deepEqual(p.errors, []);
    p.close();
    return { before, after };
  };
  const first = { "00:20": ["今早", "今天凌晨"], "05:20": ["今早", "今天白天"], "11:20": ["下午", "今天白天"], "16:10": ["下午", "今天白天"], "17:24": ["今晚", "今天晚上"], "17:59": ["今晚", "今天晚上"], "18:01": ["今晚", "今天晚上"], "22:30": ["今晚", "今天晚上"], "23:40": ["今晚", "明天凌晨"] };
  for (const [hm, [cell, row]] of Object.entries(first)) {
    const { before: [cells, rows, [menu]], after } = await open(hm);
    assert.deepEqual([cells[0], rows[0], cells.length], [cell, row, 8], hm);
    assert.deepEqual([cells, rows, menu], [after[0], after[1], after[2][0]], `${hm}: nothing changes its name when the data come`);
  }
  // About when a new one comes in it can be there or not: names that depend on it are left out, and none is wrong either way
  for (const [hm, known] of [["05:05", 8], ["11:05", 7], ["16:50", 0], ["23:03", 8]]) for (const late of [0, 1]) {
    const runs = RUNS.map(([, s, e]) => [s - (late ? .75 : 1.25), s, e]), { before, after } = await open(hm, runs);
    assert.equal(before[0].filter(Boolean).length, known, hm);
    for (const i of [0, 1]) assert.ok(before[i].every((x, k) => !x || x === after[i][k]), `${hm}: ${before[i]} / ${after[i]}`);
  }
});

test("loading: the hours of the chart are those of the newest forecast, also when the one drawn last is older", async () => {
  // Drawn at one time of day, and another township picked later
  const hoursAt = async (before, later) => {
    let hm = before; const clock = () => clockOf(hm), g = gate(), data = newest(clock);
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: clock, answer: async (u) => { await g.answer(u); return data(u); } });
    Object.defineProperty(p.$("chart"), "clientWidth", { value: 427 });
    const hours = () => [...p.$("chart").querySelectorAll("text")].map((x) => x.textContent).filter((x) => /時$|天$/.test(x)).join();
    await p.until(() => loaded(p)); p.$("goFc").click(); await p.settle();
    const first = hours(), back = g.hold((u) => u.pathname === "/api/town");
    hm = later; pickIn(p, "town", "大溪區");
    await p.until(() => p.$("thPlace").textContent === "大溪區" && frames(p, "#sumTxt"));
    const waiting = hours(); back();
    await p.until(() => !frames(p, "#sumTxt")); await p.settle();
    const last = hours(); assert.deepEqual(p.errors, []); p.close();
    return [first, waiting, last];
  };
  for (const [before, later, starts] of [["16:10", "16:20", /^今天,明天,15時,18時/], ["16:20", "17:24", /^今天,明天,18時/], ["17:24", "18:30", /^今天,明天,18時/], ["22:30", "23:40", /^明天,後天,00時/]]) {
    const [, waiting, last] = await hoursAt(before, later);
    assert.match(waiting, starts); assert.equal(waiting, last, later);
  }
  const [first, waiting] = await hoursAt("16:20", "16:50");
  assert.ok(first && !waiting, "left out while a newer one may be in");
});

test("loading: the periods of the rain are those drawn last only for ten minutes, and the next hour has no times until it is here", async () => {
  const rain = (clock) => { const at = (h) => later(DAY0 + h * H), x = clock() < clockOf("17:20") ? 8 : 20; return { fetched: later(clock()), periods: [{ k: "radar", issued: later(clock()), s: later(clock()), e: later(clock() + H), v: {} }, ...[0, 1, 2, 3].map((i) => ({ k: "map", issued: at(x - 3), s: at(x + 12 * i), e: at(x + 12 * i + 12), v: {} }))] }; };
  const names = async (hm1, hm2) => {
    let hm = hm1; const clock = () => clockOf(hm), g = gate(), data = newest(clock), p = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, now: clock, answer: async (u) => { await g.answer(u); return u.pathname === "/api/rain" ? Response.json({ county: u.searchParams.get("county"), ...rain(clock) }) : data(u); } });
    const rows = () => [...p.$("rList").querySelectorAll(".w")].map((x) => x.textContent);
    await p.until(() => loaded(p)); p.$("goFc").click(); await p.until(() => rows().length === 5 && rows()[0].startsWith("未來 1 小時1")); await p.settle();
    const back = g.hold((u) => u.pathname === "/api/rain"); hm = hm2; pickIn(p, "cty", "屏東縣");
    await p.until(() => p.$("rPlace").textContent === "全縣最大" && frames(p, "#rList"));
    const waiting = rows(); back();
    await p.until(() => !frames(p, "#rList")); const last = rows();
    assert.deepEqual(p.errors, []); p.close();
    return [waiting, last];
  };
  const [near, now] = await names("16:20", "16:28");
  assert.deepEqual([near[0], near.slice(1)], ["未來 1 小時", now.slice(1)]);
  const [long, then] = await names("16:20", "17:24");
  assert.deepEqual([long, then[1]], [["", "", "", "", ""], "今天晚上20:00–08:00"]);
});

test("loading: the research page has as many columns before any forecast as after it, whenever it is opened", async () => {
  for (const hm of ["00:20", "05:20", "11:20", "17:24", "23:40"]) {
    const clock = () => clockOf(hm), g = gate(), go = g.hold((u) => u.pathname.startsWith("/api/")), data = newest(clock), full = labAnswer(both);
    const p = openPage({ path: "lab", local: { wxLab: [["桃園市", "中壢區"]] }, now: clock, answer: async (u) => {
      await g.answer(u);
      if (u.pathname !== "/api/towns") return full(u);
      const { week } = newestAt(clock()); return Response.json({ fetched: new Date(clock()).toISOString(), towns: { 中壢區: { periods: week } } });
    } });
    const days = () => [...p.$("labBox").querySelector(".days").querySelectorAll("text")].map((x) => `${x.textContent} ${(+x.getAttribute("x")).toFixed()}`), before = days();
    go();
    await p.until(() => !turns(p, "labLogo")[0] && p.$("labBox").querySelector(".wet, .dry, .none")); await p.settle();
    assert.deepEqual(before, days(), hm);
    assert.deepEqual(p.errors, []);
    p.close();
  }
});

test("loading: the research page has its days, rows, scales and maps before any forecast, without a hatched part", async () => {
  const g = gate(), go = g.hold((u) => /towns|rain|radar|clouds/.test(u.pathname)), full = labAnswer(both);
  const p = openPage({ path: "lab", local: { wxLab: [["桃園市", "中壢區"], ["宜蘭縣", "蘇澳鎮"]] }, now: () => LAB_NOW, answer: async (u) => { await g.answer(u); return full(u); } });
  const rows = (i) => [...p.$("labBox").querySelectorAll(`.lr[data-c="${i}"]`)];
  assert.deepEqual([0, 1, 2].map((i) => rows(i).map((x) => x.querySelector("b").textContent)), Array(3).fill(["中壢", "蘇澳"]));
  assert.deepEqual([...p.$("labBox").querySelector(".days").querySelectorAll("text.d")].map((x) => x.textContent).slice(0, 3), ["今天", "明天", "後天"]);
  assert.deepEqual([0, 1].map((i) => [...rows(i)[0].querySelectorAll("text")].map((x) => x.textContent).join()), ["0,5,10", "10,0"]);
  assert.deepEqual([p.$("labBox").querySelectorAll(".none, .wet, .dry").length, /沒有|抓不到|—/.test(p.$("labBox").textContent), p.$("labPrev").disabled, p.$("labNext").disabled], [0, false, true, true]);
  assert.deepEqual([...turns(p, "labLogo", "eLogo", "sLogo"), p.$("labStat").textContent, p.$("labStat").className], [true, true, true, "正在載入資料", "sr"]);
  assert.match(p.$("labBox").querySelector("[data-tip=rain]").outerHTML, /aria-label="降雨圖的說明"/, "what does not depend on the amounts can be read already");
  go();
  await p.until(() => !turns(p, "labLogo", "eLogo").includes(true) && !p.$("labStat").textContent && p.$("labBox").querySelector(".wet, .dry, .none"));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("loading: the mark turns only while something takes long, one at the top or those of the blocks, with words for screen readers only", async () => {
  const g = gate(), phone = asking(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: phone, answer: g.answer });
  phone.fail(1);
  await p.until(() => loaded(p) && !turns(p, "busy")[0] && !p.$("busyTxt").textContent);
  // A quick answer does not make it blink
  const seen = states(p, () => [turns(p, "busy")[0], p.$("busyTxt").textContent]), from = Date.now();
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  const quick = Date.now() - from < 380;      // not so on a machine that is busy
  await p.settle();
  if (quick) assert.deepEqual(seen(), [[false, ""]]);
  await p.until(() => !turns(p, "busy")[0]);
  // A slow one: those beside the titles, whose 0.4 seconds are in the style, and the words; never the one at the top with them
  const marks = () => turns(p, "busy", "fLogo", "bLogo"), go = g.hold((u) => u.pathname === "/api/town"), three = states(p, marks);
  pickIn(p, "town", "桃園區");
  assert.deepEqual(marks(), [false, true, true], "both cards change in one step");
  await p.until(() => p.$("busyTxt").textContent === "正在載入桃園市桃園區");
  assert.match(p.$("busyTxt").outerHTML, /class="sr"[^>]*role="status"/);
  go();
  await p.until(() => p.$("place").textContent === "桃園市桃園區"); await p.settle();
  assert.deepEqual([three(), p.$("busyTxt").textContent], [[[false, false, false], [false, true, true], [false, false, false]], ""]);
  // While the position is looked for no card waits: only the one at the top, after 0.4 seconds and for 0.9 at least
  const alone = states(p, marks), at = [Date.now()];
  new p.w.MutationObserver(() => at.push(Date.now())).observe(p.$("busy"), { attributeFilter: ["class"] });
  p.$("here").click();
  await p.until(() => turns(p, "busy")[0]);
  assert.ok(at[1] - at[0] >= 390, `${at[1] - at[0]} ms`);
  phone.fail(1);
  await p.until(() => !turns(p, "busy")[0]);
  assert.ok(at.length === 3 && at[2] - at[1] >= 890, `${at[2] - at[1]} ms`);
  assert.deepEqual(alone(), [[false, false, false], [true, false, false], [false, false, false]]);
  // Once the position is there its place is loaded: the one at the top gives way to those beside the titles
  const found = states(p, marks), on = g.hold((u) => u.pathname === "/api/town" && u.searchParams.get("town") === "中壢區");
  p.$("here").click();
  await p.until(() => turns(p, "busy")[0]);
  p.$("again").click(); phone.at(24.965, 121.225);
  await p.until(() => turns(p, "fLogo")[0]);
  assert.deepEqual(marks(), [false, true, true]);
  on();
  await p.until(() => p.$("place").textContent === "桃園市中壢區" && !marks().includes(true)); await p.settle();
  assert.ok(found().every(([top, f, b]) => !(top && (f || b))), JSON.stringify(found()));
  // It is drawn twice, faint and as the stroke that is written over it, takes no room, and stands still when it is out of sight or the device asks for less motion
  assert.equal(p.$("busy").querySelectorAll("path").length, 2);
  for (const x of p.w.document.querySelectorAll(".logo")) assert.ok(x.hasAttribute("viewBox") && x.getAttribute("aria-hidden") === "true");
  assert.match(html, /\n\.logo\{position:absolute;[^}]*pointer-events:none/);
  assert.match(html, /\n\.logo\.on:not\(\.far\) path\+path\{animation:/);
  assert.match(html, /@media\(prefers-reduced-motion:reduce\)\{\.logo path\{opacity:1\}[^}]*\.logo[^{]*\{animation:none\}/);
  // No text stands for it on any page
  assert.doesNotMatch(html.replace(/\/\*[^]*?\*\//g, "").replace(/(?:busy|turning)\((?:[^()]|\([^()]*\))*\)/g, ""), /載入中…|正在[^，。'`]*…/);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** Which buttons of the top row are filled: "hand" for both menus, "me" for the position, "" for neither; with the place that the page shows and the one in the menus */
const filled = (p) => [p.w.document.querySelector(".bar").dataset.by, p.$("place").textContent, p.$("cty").value + p.$("town").value];
/** A position that is answered when the test says so */
const asking = () => { const wait = [], take = () => wait.splice(0); return { geolocation: { getCurrentPosition: (ok, no) => wait.push([ok, no]) }, at: (latitude, longitude) => take().forEach(([ok]) => ok({ coords: { latitude, longitude } })), fail: (code) => take().forEach(([, no]) => no({ code })) }; };

test("top row: how the place shown was picked, by hand or by position, in one step with the place", async () => {
  const g = gate(), phone = asking(), p = openPage({ local: { wxPick: { c: "桃園市", town: "大溪區", by: "hand" } }, browser: phone, answer: g.answer }), seen = states(p, () => filled(p));
  await p.until(() => loaded(p)); await p.settle();
  assert.deepEqual(filled(p), ["", "桃園市大溪區", "桃園市大溪區"], "not known while the position is looked for on opening");
  phone.at(24.965, 121.225);
  await p.until(() => filled(p)[0]);
  assert.deepEqual(filled(p), ["me", "桃園市中壢區", "桃園市中壢區"]);
  // By hand: the menus show the pick at once, the filling goes with the place
  const go = g.hold((u) => u.pathname === "/api/town");
  pickIn(p, "town", "桃園區");
  await p.settle();
  assert.deepEqual(filled(p), ["me", "桃園市中壢區", "桃園市桃園區"]);
  go();
  await p.until(() => filled(p)[0] === "hand");
  assert.deepEqual(filled(p), ["hand", "桃園市桃園區", "桃園市桃園區"]);
  // While the position is looked for again, and when it is not found, the place shown is still the one picked by hand
  p.$("here").click(); await p.settle();
  assert.equal(filled(p)[0], "hand");
  phone.fail(2);
  await p.until(() => /沒有取得位置/.test(p.$("stat").textContent));
  assert.equal(filled(p)[0], "hand");
  // Found in the place shown: only the filling changes
  p.$("here").click(); phone.at(24.965, 121.225);
  await p.until(() => filled(p)[0] === "me");
  // From here on the map and the stations are picks by hand too, also on the other pages
  p.$("goObs").click();
  await p.until(() => p.$("omap").querySelector("circle"));
  assert.equal(filled(p)[0], "me");
  p.w.document.querySelector('.tile[data-c="臺北市"]').click();
  await p.until(() => p.$("place").textContent === "臺北市");
  assert.equal(filled(p)[0], "hand");
  p.$("toHome").click();
  assert.equal(filled(p)[0], "hand");
  assert.ok(seen().every(([by, place], i, L) => !i || by === L[i - 1][0] || !L[i - 1][0] || place !== L[i - 1][1] || by === "me"), "never from one to the other without another place, but for a position in the place shown");
  assert.deepEqual([...new Set(seen().filter(([, place, menu]) => menu !== place).map((x) => x[2]))], ["桃園市桃園區", "臺北市"], "before the page, the menus only show what was picked in them or by hand, not a place found by position");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("top row: a place from an earlier visit says how it was picked once the position is not looked for any more", async () => {
  const PICK = { c: "桃園市", town: "大溪區" };
  for (const [wxPick, end, by] of [[{ ...PICK, by: "hand" }, "hand", "hand"], [{ ...PICK, by: "me" }, "", "me"], [PICK, "", undefined], [undefined, "", undefined]]) {
    const phone = asking(), p = openPage({ local: wxPick ? { wxPick } : {}, browser: phone }), seen = states(p, () => filled(p)[0]);
    await p.until(() => loaded(p)); await p.settle();
    phone.fail(1);
    await p.until(() => /權限/.test(p.$("stat").textContent)); await p.settle();
    assert.deepEqual([seen(), storedPick(p)?.by], [end ? ["", end] : [""], by], JSON.stringify(wxPick));
    assert.deepEqual(p.errors, []);
    p.close();
  }
  // Without a connection the position is not looked for, so it stands there from the start
  const off = openPage({ local: { wxPick: { ...PICK, by: "hand" } }, browser: { onLine: false } });
  assert.equal(filled(off)[0], "hand");
  off.close();
  // After the page loaded itself anew for a new version it is as before; the version before this one only kept the station found by position
  for (const [wxResume, by] of [[{ view: "home", tab: "fc", y: 0, sta: null, by: "me" }, "me"], [{ view: "home", tab: "fc", y: 0, sta: null, by: "hand" }, "hand"], [{ view: "home", tab: "fc", y: 0, sta: { c: "桃園市", id: "467050" } }, "me"], [{ view: "home", tab: "fc", y: 0, sta: null }, ""]]) {
    const p = openPage({ local: { wxPick: PICK }, session: { wxResume } });
    assert.equal(filled(p)[0], by);
    await p.until(() => loaded(p)); await p.settle();
    assert.equal(filled(p)[0], by);
    p.close();
  }
});

test("top row: a pick that fails, and one made while the position is looked for, leave it true to the place shown", async () => {
  let down = false;
  const phone = asking(), answer = async (u) => (down && u.pathname === "/api/town" && u.searchParams.get("town") === "大溪區" ? Response.json({ error: "氣象署暫時沒有回應。" }, { status: 502 }) : undefined);
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區", by: "hand" } }, browser: phone, answer });
  await p.until(() => loaded(p));
  phone.at(24.965, 121.225);
  await p.until(() => filled(p)[0] === "me"); await p.settle();
  const seen = states(p, () => filled(p)[0]);
  down = true; pickIn(p, "town", "大溪區");
  await p.until(() => !p.$("err").hidden); await p.settle();
  assert.deepEqual([filled(p), seen()], [["me", "桃園市中壢區", "桃園市中壢區"], ["me"]]);
  // Picked on opening, before the position is there: it stays, and the position that comes late changes nothing
  const late = asking(), q = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區", by: "me" } }, browser: late });
  await q.until(() => loaded(q));
  const states2 = states(q, () => filled(q)[0]);
  pickIn(q, "cty", "臺北市");
  await q.until(() => q.$("place").textContent === "臺北市");
  late.at(24.965, 121.225); await q.settle();
  assert.deepEqual([filled(q), states2()], [["hand", "臺北市", "臺北市"], ["", "hand"]]);
  assert.deepEqual([...p.errors, ...q.errors], []);
  p.close(); q.close();
});

test("top row: the filling has enough contrast, and bold letters change no width", () => {
  const light = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b; };
  const fill = /--fill:(#[0-9a-f]{3,6})/.exec(html)[1].replace(/^#(.)(.)(.)$/, "#$1$1$2$2$3$3");
  assert.ok((light(fill) + .05) / (light(/--bg:(#[0-9a-f]{6})/.exec(html)[1]) + .05) >= 7, "dark letters on it");
  assert.match(html, /\n\.bar\[data-by=hand\] select,\.bar\[data-by=me\] #here\{[^}]*background-color:var\(--fill\);color:var\(--bg\);font-weight:700\}/);
  // The small arrow of a filled menu is dark too, and the list that it opens keeps its own colours
  assert.match(html, /\n\.bar\[data-by=hand\] select\{background-image:url\("[^"]*stroke='%230a1522'/);
  assert.match(html, /\nselect option\{color:var\(--ink\);background:var\(--card\)\}/);
  assert.match(html, /\n\.bar select\{font-weight:700\}/);
  // Room for the longest names in em, so the weight does not matter: every letter of them is 1em wide
  assert.match(html, /#cty\{flex:1 1 calc\(3em \+ /); assert.match(html, /#town\{flex:1 1 calc\(4em \+ /);
});

test("entry page: no title any more, but a heading for screen readers, and the line of times has its words from the start", async () => {
  const g = gate(), go = g.hold((u) => u.pathname.startsWith("/api/")), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  const h = p.$("place"), line = () => p.$("homeSub").textContent.replace(/\s+/g, " ").trim();
  assert.deepEqual([h.tagName, h.className, h.textContent, h.closest("[hidden]")], ["H1", "sr", "桃園市中壢區", null]);
  assert.deepEqual([line(), p.$("homeSub").querySelectorAll(".fr").length], ["預報 起 · 觀測 · 更新於", 4]);
  go();
  await p.until(() => loaded(p));
  assert.match(line(), /^\d+\/\d+（.）預報 .*\d\d:\d\d 起 · 觀測 .*\d\d:\d\d · 更新於 \d\d:\d\d$/);
  assert.equal(p.$("homeSub").querySelectorAll(".fr").length, 0);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("loading: a pick that another one takes the place of is not spoken of any more, however late its answer", async () => {
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  await p.until(() => loaded(p));
  const late = g.hold((u) => u.searchParams.get("town") === "大溪區");
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("busyTxt").textContent === "正在載入桃園市大溪區");
  pickIn(p, "town", "桃園區");
  await p.until(() => p.$("place").textContent === "桃園市桃園區"); await p.settle();
  assert.deepEqual([p.$("busyTxt").textContent, ...turns(p, "busy", "fLogo", "bLogo")], ["", false, false, false]);
  late(); await p.settle();
  assert.equal(p.$("place").textContent, "桃園市桃園區");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("loading: a mark beside each title of the entry page, until that card has its data, and the one at the top only for the position", async () => {
  // The township's own forecast comes first, its station later
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer }), marks = () => [...turns(p, "busy", "fLogo", "bLogo"), p.$("fcF").className, p.$("obIcon").parentElement.classList.contains("wait")];
  assert.deepEqual(marks().slice(1, 3), [true, true], "from the start");
  for (const [id, title, card] of [["fLogo", "預報", "goFc"], ["bLogo", "觀測", "goObs"]]) assert.deepEqual([p.$(id).parentElement.tagName, p.$(id).parentElement.textContent, p.$(id).closest("button").id], ["B", title, card]);
  await p.until(() => loaded(p) && !turns(p, "busy", "fLogo", "bLogo").includes(true));
  let go = g.hold((u) => u.pathname === "/api/town"), seen = states(p, marks);
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("place").textContent === "桃園市大溪區"); await p.settle();
  assert.deepEqual(marks(), [false, false, true, "cells", true]);
  go();
  await p.until(() => loaded(p)); await p.settle();
  assert.deepEqual(marks(), [false, false, false, "cells", false]);
  assert.ok(!seen().some(([top]) => top));
  // The other way round, in a county whose townships were not loaded yet
  go = g.hold((u) => u.pathname === "/api/towns"); seen = states(p, marks);
  p.$("again").click();
  await p.until(() => p.$("busyTxt").textContent === "正在更新資料");
  assert.deepEqual(marks(), [false, true, true, "cells", false], "a refresh: both, and what is there stays");
  go();
  await p.until(() => !turns(p, "fLogo", "bLogo").includes(true)); await p.settle();
  assert.deepEqual([marks(), seen().map((x) => x.slice(0, 3).map(Number).join("")).join()], [[false, false, false, "cells", false], "000,011,000"]);
  // Opened while the phone looks for the position: first the two, then the one at the top
  const phone = asking(), o = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: phone }), opened = states(o, () => turns(o, "busy", "fLogo", "bLogo").map(Number).join(""));
  await o.until(() => turns(o, "busy")[0]);
  phone.fail(1);
  await o.until(() => !turns(o, "busy")[0]);
  assert.deepEqual(opened(), ["011", "000", "100", "000"]);
  o.close();
  // None on the other pages, and none when it cannot be loaded
  const back = g.hold((u) => u.pathname === "/api/town");
  p.$("goFc").click(); pickIn(p, "town", "桃園區"); await p.settle();
  assert.deepEqual(turns(p, "fLogo", "bLogo"), [false, false]);
  back();
  const q = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: (u) => (u.pathname.startsWith("/api/") ? Response.json({ error: "x" }, { status: 502 }) : undefined) });
  await q.until(() => !q.$("err").hidden); await q.settle();
  assert.deepEqual([...turns(q, "fLogo", "bLogo"), frames(q, "#fcF") > 0], [false, false, true]);
  assert.match(html, /\n\.hd b\{position:relative\}\n\.hd \.logo\{left:100%;/);
  assert.deepEqual([...p.errors, ...q.errors], []);
  p.close(); q.close();
});

test("loading: the stroke of the mark is written from out of sight, whole in the middle and wiped out of sight, whatever its shape", () => {
  const d = /const STROKE = '[^']* d="([^"]+)"/.exec(html)[1], box = /MARKBOX = '([^']+)'/.exec(html)[1].split(" ").map(Number), turn = +/rotate\((\d+)\)/.exec(html.slice(html.indexOf("const STROKE")))[1] * Math.PI / 180;
  const n = d.match(/-?\d+(?:\.\d+)?/g).map(Number), at = (a, t) => [0, 1].map((k) => (1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * a[k + 2] + 3 * (1 - t) * t * t * a[k + 4] + t ** 3 * a[k + 6]), steps = Array.from({ length: 401 }, (_, i) => i / 400);
  assert.match(d, /^M[^A-Z]+C[^A-Z]+A180 180 0 0 0 180 0C[^A-Z]+$/);
  const line = [...steps.map((t) => at(n.slice(0, 8), t)), ...steps.map((t) => [180 * Math.cos(Math.PI * (1 - t)), 180 * Math.sin(Math.PI * (1 - t))]), ...steps.map((t) => at([180, 0, ...n.slice(-6)], t))];
  const long = line.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - line[i][0], q[1] - line[i][1]), 0);
  const [dash, gap, whole] = /\.logo path\+path\{opacity:1;stroke-dasharray:(\d+) (\d+);stroke-dashoffset:(\d+)\}/.exec(html).slice(1).map(Number), [from, mid, to] = [...html.slice(html.indexOf("@keyframes stroke{")).split("\n")[0].matchAll(/stroke-dashoffset:(\d+)/g)].map((m) => +m[1]);
  /* The part of the stroke that an offset shows, as [from, to]; round caps need the dash to end before the stroke begins, and the other way round */
  const shown = (o) => [-1, 0, 1].map((k) => [k * (dash + gap) - (o % (dash + gap)), k * (dash + gap) - (o % (dash + gap)) + dash]).filter(([a, b]) => b >= 0 && a <= long);
  assert.deepEqual([shown(from), shown(to), mid, from - mid, mid - to], [[], [], whole, (dash + gap) / 2, (dash + gap) / 2], `${long} long`);
  assert.ok(shown(mid).length === 1 && shown(mid)[0][0] <= 0 && shown(mid)[0][1] >= long);
  // All of the stroke is inside the picture, its width included
  for (const [x, y] of line) { const X = x * Math.cos(turn) - y * Math.sin(turn), Y = x * Math.sin(turn) + y * Math.cos(turn); assert.ok(X - 29 >= box[0] - 1 && X + 29 <= box[0] + box[2] + 1 && Y - 29 >= box[1] - 1 && Y + 29 <= box[1] + box[3] + 1); }
});

test("refresh: what is on the page stays until the new data are in, on all three pages", async () => {
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  await p.until(() => loaded(p));
  const again = async (read) => {
    const go = g.hold((u) => u.pathname.startsWith("/api/")), seen = states(p, read), line = p.$("stat").textContent;
    p.$("again").click();
    await p.until(() => p.$("busyTxt").textContent === "正在更新資料" && turns(p, "busy", "fLogo").includes(true));
    assert.equal(p.$("stat").textContent, line, "the line above the place stays too");
    go();
    await p.until(() => /更新/.test(p.$("stat").textContent) && !turns(p, "busy", "fLogo", "bLogo").includes(true)); await p.settle();
    assert.equal(seen().length, 1, JSON.stringify(seen()));
  };
  const blank = () => frames(p);
  await again(() => [entry(p), p.$("obF").textContent, blank()]);
  p.$("goFc").click();
  await p.until(() => p.$("tmap").querySelector("path[data-n]") && !blank() && !turns(p, "mLogo")[0]);
  pickIn(p, "mVar", "t");
  await again(() => [p.$("nT").textContent, p.$("grid3").textContent, p.$("rList").textContent, p.$("tmap").querySelectorAll("path").length, p.$("mLeg").hidden, p.$("mPick").textContent, p.$("mMsg").hidden, blank()]);
  p.$("tabObs").click();
  await p.until(() => p.$("omap").querySelector("circle") && !blank());
  await again(() => [p.$("oName").textContent, p.$("oT").textContent, p.$("oCap").textContent, p.$("obsBody").textContent, p.$("omap").querySelectorAll("circle").length, p.$("oMsg").hidden, blank()]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("observation page: while another county's stations load, the lines around the map keep their room", async () => {
  const g = gate(), p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: g.answer });
  await p.until(() => loaded(p));
  p.$("goObs").click();
  await p.until(() => p.$("omap").querySelector("circle"));
  const sun = () => p.$("obsBody").querySelector("p").className, line = sun();
  const go = g.hold((u) => u.pathname === "/api/stations");
  pickIn(p, "cty", "臺北市");
  await p.until(() => p.$("oTitle").textContent === "臺北市測站觀測");
  assert.deepEqual([p.$("oMsg").textContent, p.$("omap").parentElement.className, p.$("oCard").hidden, ...turns(p, "oLogo", "hLogo")], ["", "mapbox", false, true, false], "one mark, on the map");
  assert.equal(p.$("omap").querySelector("circle"), null);
  assert.ok(p.$("omap").querySelectorAll("path").length > 9, "the new county's outlines");
  assert.ok(p.$("oLeg").textContent && !p.$("oLeg").hidden, "with the scale");
  assert.ok(frames(p, "#oCard") > 10 && frames(p, "#oCap"));
  assert.doesNotMatch(["oName", "oTime", "oSub", "oT", "oHl", "oKv", "hStat"].map((id) => p.$(id).textContent).join(), /\d|—/, "no figure");
  assert.deepEqual([sun(), p.$("obsBody").querySelector("p").textContent.trim(), p.$("oSta").textContent, p.$("oSta").disabled], [line, "", "測站", true], "an empty line where sunrise and sunset stand");
  go();
  await p.until(() => p.$("omap").querySelector("circle") && !turns(p, "oLogo")[0] && !frames(p, "#oCard"));
  assert.deepEqual([p.$("oMsg").hidden, p.$("oSta").disabled], [true, false]);
  assert.match(p.$("oSub").textContent, /^臺北市/);
  assert.deepEqual(p.errors, []);
  p.close();
});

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
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxPick")), { c: "桃園市", town: "中壢區", by: "me" });
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The notice is the first thing on the page and nothing around it is hidden */
const assertNotice = (p, when) => {
  const n = p.w.document.body.firstElementChild;
  assert.equal(n.textContent, "資訊請以中央氣象署為準，本平台僅供參考", when);
  assert.equal(n.closest("[hidden]"), null, when);
};

test("notice: at the top of every page, also before any data arrives and when loading fails", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  assertNotice(p, "before any data");
  await p.until(() => loaded(p));
  assertNotice(p, "entry page");
  p.$("goFc").click();
  assertNotice(p, "forecast page");
  p.$("tabObs").click();
  assertNotice(p, "observation page");
  p.close();
  const lab = await openLab();
  assertNotice(lab, "research page");
  lab.close();
  const failed = openPage({ answer: (u) => (u.pathname.startsWith("/api/") ? Response.json({ error: "測試" }, { status: 502 }) : undefined) });
  await failed.until(() => !failed.$("err").hidden);
  assertNotice(failed, "location refused and no data");
  assert.deepEqual([...p.errors, ...lab.errors, ...failed.errors], []);
  failed.close();
});

test("control bar: the location button reports the township and the station distance in the line under the tabs", async () => {
  const p = openPage({ local: { wxPick: { c: "臺北市", town: "" } }, pos: [24.965, 121.225] });
  await p.until(() => p.$("town").value === "中壢區");
  const near = /^定位 · 桃園市中壢區，距最近測站約 0\.8 公里$/;
  assert.match(p.$("stat").textContent, near);
  p.$("again").click();
  await p.until(() => p.$("stat").textContent === "資料已更新");
  assert.equal(p.$("here").textContent, "定位");
  assert.match(p.$("here").getAttribute("aria-label"), /^定位/, "the accessible name starts with the visible label");
  p.$("here").click();
  await p.until(() => near.test(p.$("stat").textContent));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("control bar: one row of five controls; the tabs show only on the detail pages, above the status line", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => loaded(p));
  const bar = p.$("cty").parentElement;
  assert.deepEqual([...bar.children].map((x) => x.id), ["cty", "town", "here", "again", "infoBtn"]);
  assert.ok([...bar.children].every((x) => x.getAttribute("aria-label")));
  assert.equal(p.$("seg").hidden, true);
  p.$("goFc").click();
  assert.equal(p.$("seg").hidden, false);
  assert.ok(p.$("seg").nextElementSibling.contains(p.$("stat")));
  p.$("tabObs").click();
  assert.equal(p.$("seg").hidden, false);
  p.$("toHome").click();
  assert.equal(p.$("seg").hidden, true);
  // The help panel opens right under the bar
  assert.equal(bar.nextElementSibling, p.$("info"));
  assert.equal(p.$("info").hidden, true);
  p.$("infoBtn").click();
  assert.deepEqual([p.$("info").hidden, p.$("infoBtn").getAttribute("aria-expanded")], [false, "true"]);
  assert.match(p.$("info").textContent, /「定位」會依鄉鎮界線選你所在的縣市與鄉鎮，現況用離你最近的測站/);
  p.$("infoBtn").click();
  assert.deepEqual([p.$("info").hidden, p.$("infoBtn").getAttribute("aria-expanded")], [true, "false"]);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The warnings on the entry page: [dot class, title] and, when open, the paragraphs of the text */
const warnings = (p) => [...p.$("warnHome").children].map((box) => {
  const panel = box.querySelector(".warnX");
  return [box.querySelector("i").className.trim(), box.querySelector("span").textContent, ...(panel && !panel.hidden ? [...panel.querySelectorAll("p")].map((x) => x.innerHTML.replace(/<br>/g, "\n")) : [])];
});
const warnButtons = (p) => [...p.$("warnHome").querySelectorAll("button")];

test("warnings: titles only, the info button opens CWA's own text; the lamp is the chosen township's", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => loaded(p) && p.towns().length === TAOYUAN.length);
  const until = tIso(start3h + 24 * H), end = `到 ${+until.slice(5, 7)}/${+until.slice(8, 10)} ${until.slice(11, 16)}`;
  const range = "桃園市的發布範圍\n橙色燈號：桃園區、中壢區\n黃色燈號：大溪區";
  assert.deepEqual(warnings(p), [["orange", `低溫特報 · 中壢區橙色燈號 · ${end}`]]);
  const button = warnButtons(p)[0], panel = p.$(button.getAttribute("aria-controls"));
  assert.equal(button.getAttribute("type"), "button");
  assert.ok(button.querySelector("svg[aria-hidden=true]"));
  assert.deepEqual([button.getAttribute("aria-expanded"), panel.hidden], ["false", true]);

  button.click();
  assert.deepEqual([button.getAttribute("aria-expanded"), panel.hidden], ["true", false]);
  assert.deepEqual(warnings(p), [["orange", `低溫特報 · 中壢區橙色燈號 · ${end}`, texts.cold, range]]);
  pickIn(p, "town", "中壢區"); // the same place: the page is drawn again
  assert.equal(warnButtons(p)[0], button, "not redrawn without a change, so the focus stays");
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  assert.deepEqual(warnings(p), [["yellow", `低溫特報 · 大溪區黃色燈號 · ${end}`, texts.cold, range]], "stays open for another township");
  pickIn(p, "town", "");
  assert.deepEqual(warnings(p), [["orange", `低溫特報 · 最高橙色燈號 · ${end}`, texts.cold, range]]);
  warnButtons(p)[0].click();
  assert.deepEqual(warnings(p), [["orange", `低溫特報 · 最高橙色燈號 · ${end}`]]);
  assert.equal(warnButtons(p)[0].getAttribute("aria-expanded"), "false");

  warnButtons(p)[0].click();
  pickIn(p, "cty", "臺北市");
  await p.until(() => p.$("place").textContent.startsWith("臺北市"));
  assert.deepEqual(warnings(p).map((w) => w.length), [2], "another county starts with titles only");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("warnings: several at once open one by one; one that leaves out the chosen township is not shown", async () => {
  const end = tIso(start3h + 24 * H), until = `到 ${+end.slice(5, 7)}/${+end.slice(8, 10)} ${end.slice(11, 16)}`;
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: async (u) => {
    if (u.pathname !== "/api/overview") return undefined;
    const d = await (await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin" } }), env, { waitUntil() {} })).json();
    d.counties["桃園市"].warnings = [
      { name: "陸上強風特報", end, lamp: "紅色", levels: [{ lamp: "紅色", end, towns: ["大溪區"] }] },
      { name: "濃霧特報", end },
      { name: "大雨特報", end: null },
    ];
    d.warnText = { 濃霧特報: { text: "霧<b>" }, 陸上強風特報: { text: "風" } };
    return Response.json(d);
  } });
  await p.until(() => loaded(p) && p.towns().length === TAOYUAN.length);
  const wind = "陸上強風特報", fog = ["", `濃霧特報 · ${until}`], rain = ["", "大雨特報"];
  const range = "桃園市的發布範圍\n紅色燈號：大溪區";
  assert.deepEqual(warnings(p), [fog, rain], "no township list: shown for the whole county; no text: no button");
  assert.equal(warnButtons(p).length, 1);
  warnButtons(p)[0].click();
  assert.deepEqual(warnings(p), [[...fog, "霧&lt;b&gt;"], rain]);
  pickIn(p, "town", "大溪區");
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  assert.deepEqual(warnings(p), [["red", `${wind} · 大溪區紅色燈號 · ${until}`], [...fog, "霧&lt;b&gt;"], rain]);
  warnButtons(p)[0].click();
  assert.deepEqual(warnings(p)[0], ["red", `${wind} · 大溪區紅色燈號 · ${until}`, "風", range]);
  pickIn(p, "town", "");
  assert.deepEqual(warnings(p)[0], ["red", `${wind} · 紅色燈號 · ${until}`, "風", range], "no township chosen: any part of the county counts");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("warnings: past its end time one is not shown, also when it ends while the page is open", async () => {
  const at = (ms) => new Date(ms + 8 * H).toISOString().replace("Z", "+08:00");
  let soon;
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer: async (u) => {
    if (u.pathname !== "/api/overview") return undefined;
    const d = await (await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin" } }), env, { waitUntil() {} })).json();
    soon = at(Date.now() + 1500);
    d.counties["桃園市"].warnings = [
      { name: "濃霧特報", end: at(Date.now() - 60e3) },
      { name: "陸上強風特報", end: at(Date.now() + H), lamp: "黃色", levels: [{ lamp: "黃色", end: soon, towns: ["中壢區"] }] },
      { name: "大雨特報", end: null },
    ];
    return Response.json(d);
  } });
  const names = () => warnings(p).map((w) => /^.+?特報/.exec(w[1])[0]);
  await p.until(() => names().length);
  assert.deepEqual(names(), ["陸上強風特報", "大雨特報"], "no end time: shown");
  await p.until(() => names().length === 1);
  assert.ok(Date.now() >= Date.parse(soon));
  assert.deepEqual(names(), ["大雨特報"]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("warnings: nothing is left on the page when the only one leaves out the chosen township", async () => {
  const saved = samples["W-C0033-004"];
  samples["W-C0033-004"] = townAlert("低溫特報", texts.cold, start3h, start3h + 24 * H, [["橙色", "桃園市中壢區"]]);
  _resetForTests();
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  try {
    await p.until(() => loaded(p) && p.towns().length === TAOYUAN.length);
    assert.equal(warnings(p).length, 1);
    pickIn(p, "town", "大溪區");
    await p.until(() => p.$("place").textContent === "桃園市大溪區");
    assert.equal(p.$("warnHome").innerHTML, "");
    pickIn(p, "town", "中壢區");
    assert.equal(warnings(p).length, 1);
    assert.deepEqual(p.errors, []);
  } finally { samples["W-C0033-004"] = saved; _resetForTests(); p.close(); }
});

/** The 11 readings of a current-conditions block as [name, value, time], in the order on the page; k: n on the forecast page, o on the observation page */
const readings = (p, k) => [...[...p.$(k + "Hl").children].map((d) => [d.getAttribute("aria-label"), d]), ...[...p.$(k + "Kv").querySelectorAll(":scope > div > div")].map((d) => [d.querySelector("small").textContent, d])]
  .map(([name, d]) => [name, d.querySelector("b").textContent, ...[...d.querySelectorAll("b + small")].map((x) => x.textContent)]);
const NAMES = ["今日最高溫", "今日最低溫", "相對溼度", "今日雨量", "氣壓", "風勢", "最大十分鐘平均風", "最大陣風", "紫外線指數", "能見度", "今日日照"];

/** A position in 中壢區 that is nearer to 新屋 station, in 新屋區, than to 中壢 station */
const BETWEEN = [24.97, 121.165];
/** The station named on the entry card, in the current-conditions block and on the observation page */
async function shownStations(p) {
  const now = { card: /^(.+)測站 \d/.exec(p.$("obM").textContent)[1] };
  p.$("goObs").click();
  await p.until(() => p.$("oSta").options.length > 0 && p.$("oSub").textContent);
  now.obs = p.$("oName").textContent.replace("測站", "");
  p.$("tabFc").click();
  now.block = p.$("nM").textContent.replace(/^\S+ 於/, "");
  p.$("toHome").click();
  return now;
}
const pickIn = (p, id, value) => { p.$(id).value = value; p.$(id).dispatchEvent(new p.w.Event("change")); };

test("location: current conditions come from the station nearest to the device, everywhere, until another place is picked", async () => {
  const p = openPage({ pos: BETWEEN });
  await p.until(() => /^定位 · 桃園市中壢區，/.test(p.$("stat").textContent));
  assert.equal(p.$("stat").textContent, "定位 · 桃園市中壢區，距最近測站約 4.7 公里");
  const mine = { card: "新屋", obs: "新屋", block: "（新屋區）新屋測站" };
  assert.deepEqual(await shownStations(p), mine);
  assert.match(p.$("oSub").textContent, /^桃園市新屋區 · 離你約 4\.7 公里$/);
  assert.equal(p.$("thPlace").textContent, "中壢區", "the forecast stays with the township");
  assert.deepEqual(readings(p, "n").map(([name]) => name.replace(/ \d.*/, "")), NAMES);
  assert.deepEqual(readings(p, "n")[8], ["紫外線指數", "-"], "a missing reading stays missing");

  // Refreshing keeps it; the position itself is never part of a request or stored
  p.$("again").click();
  await p.until(() => p.$("stat").textContent === "資料已更新");
  assert.deepEqual(await shownStations(p), mine);
  const kept = JSON.stringify([p.requests, { ...p.w.localStorage }, { ...p.w.sessionStorage }]);
  assert.ok(p.requests.some((u) => u.endsWith("/api/points")));
  assert.ok(!kept.includes("24.97") && !kept.includes("121.165"));

  // Picked by hand: the station nearest to the township's forecast point, as before
  pickIn(p, "town", "桃園區");
  await p.until(() => p.$("obM").textContent.includes("中德"));
  assert.deepEqual(await shownStations(p), { card: "中德", obs: "中德", block: "（桃園區）中德測站" });
  pickIn(p, "town", "中壢區");
  await p.until(() => p.$("obM").textContent.includes("中壢"));
  assert.deepEqual(await shownStations(p), { card: "中壢", obs: "中壢", block: "（中壢區）中壢測站" });
  assert.match(p.$("oSub").textContent, /離中壢區預報點約/);

  p.$("here").click();
  await p.until(() => p.$("obM").textContent.includes("新屋"));
  assert.deepEqual(p.errors, []);
  p.close();
});

/** Answers for the parts of 新北市 that the CWA fixtures lack: the county, 鶯歌區 and its station */
async function newTaipei(u) {
  const ask = async (path) => (await worker.fetch(new Request(new URL(path, base), { headers: { "Sec-Fetch-Site": "same-origin" } }), env, { waitUntil() {} })).json();
  const at = { lat: 24.951533, lon: 121.346294 };
  const obs = { st: "鶯歌", id: "C0AD50", county: "新北市", tw: "鶯歌區", wx: "陰", t: 22.9, rh: 79, ws: 5.8, wd: 75, time: new Date().toISOString(), ...at };
  const county = u.searchParams.get("county");
  if (u.pathname === "/api/points") return Response.json({ counties: { 桃園市: [["C-桃園", 24.9924, 121.3232]], 新北市: [["C0AD50", 24.9515, 121.3463]] } });
  if (u.pathname === "/api/overview") {
    const d = await ask("/api/overview");
    d.counties["新北市"] = { ...d.counties["臺北市"], lat: 25.01154, lon: 121.450888 };
    return Response.json(d);
  }
  if (county !== "新北市") return undefined;
  if (u.pathname === "/api/stations") return Response.json({ stations: [obs], sun: null });
  if (u.pathname === "/api/town") return Response.json({ ...await ask("/api/town?county=桃園市"), county, town: "鶯歌區", lat: 24.957831, lon: 121.346152, towns: [{ n: "板橋區", lat: 25.01154, lon: 121.450888 }, { n: "鶯歌區", lat: 24.957831, lon: 121.346152 }] });
}

/** Answers as the Worker gives them, but loaded at the page's own time */
const loadedNow = (now) => async (u) => {
  if (!u.pathname.startsWith("/api/")) return undefined;
  const res = await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "9.9.9.9" } }), env, { waitUntil() {} });
  return Response.json({ ...await res.json(), fetched: new Date(now()).toISOString() }, { status: res.status });
};
const updated = (p) => p.$("homeSub").textContent.match(/更新於 (.+)$/)[1];

test("location: long after the page was opened, locating or picking a place loads all that is shown anew, and the time goes with it", async () => {
  let at = Date.now(); const now = () => at, t0 = hhmm(at), pos = [24.965, 121.225];
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "桃園區" } }, now, answer: loadedNow(now) }), asked = () => p.requests.filter((u) => u.includes("/api/overview")).length;
  await p.until(() => loaded(p) && /更新於/.test(p.$("homeSub").textContent));
  await p.settle();
  assert.deepEqual([updated(p), asked()], [t0, 1]);
  p.w.navigator.geolocation.getCurrentPosition = (ok) => setTimeout(() => ok({ coords: { latitude: pos[0], longitude: pos[1] } }), 10);
  at += 69 * 6e4;
  p.$("here").click();
  await p.until(() => p.$("town").value === "中壢區"); await p.settle();
  assert.deepEqual([updated(p), asked()], [hhmm(at), 2], "after locating");
  at += 4 * 6e4;
  p.$("town").value = "大溪區"; p.$("town").dispatchEvent(new p.w.Event("change"));
  await p.settle();
  assert.deepEqual([updated(p), asked()], [hhmm(at - 4 * 6e4), 2], "4 minutes later the rest is still good; the time is that of the oldest part");
  at += 30 * 6e4;
  p.$("town").value = "桃園區"; p.$("town").dispatchEvent(new p.w.Event("change"));
  await p.settle();
  assert.deepEqual([updated(p), asked()], [hhmm(at), 3], "after picking");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("status line: the time of the data stands in it on the forecast and observation pages only, as the entry page has it under the place", async () => {
  const at = Date.now(), now = () => at;
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "桃園區" } }, now, answer: loadedNow(now) });
  await p.until(() => loaded(p));
  pickIn(p, "town", "中壢區");
  await p.settle();
  const seen = () => p.$("stat").textContent, onAll = () => [seen(), (p.$("goFc").click(), seen()), (p.$("tabObs").click(), seen()), (p.$("toHome").click(), seen())];
  assert.deepEqual([onAll(), updated(p)], [["手動選定", `手動選定 · 資料更新於 ${hhmm(at)}`, `手動選定 · 資料更新於 ${hhmm(at)}`, "手動選定"], hhmm(at)]);
  p.$("again").click();
  await p.until(() => seen() === "資料已更新");
  await p.settle();
  assert.deepEqual(onAll(), ["資料已更新", `資料更新於 ${hhmm(at)}`, `資料更新於 ${hhmm(at)}`, "資料已更新"]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("entry page: one date leads the times under the place, and a time on another day has its own", async () => {
  const shown = async (loaded, from, seen, town = "桃園區") => {
    const time = (s) => `${s}:00+08:00`, now = () => Date.parse(time(loaded));
    const p = openPage({ local: { wxPick: { c: "桃園市", town } }, now, answer: async (u) => {
      const res = await loadedNow(now)(u);
      if (!["/api/overview", "/api/town"].includes(u.pathname)) return res;
      const d = await res.json();
      for (const o of [...Object.values(d.counties || {}).map((c) => c.obs), ...(d.stations || [])]) if (o) o.time = seen && time(seen);
      return Response.json({ ...d, issued: from && time(from) });
    } });
    await p.until(() => /更新於/.test(p.$("homeSub").textContent));
    await p.settle();
    const line = p.$("homeSub").textContent;
    assert.deepEqual(p.errors, []);
    p.close();
    return line;
  };
  assert.equal(await shown("2027-01-01T06:52", "2027-01-01T06:00", "2027-01-01T06:00"), "1/1（五）預報 06:00 起 · 觀測 06:00 · 更新於 06:52");
  assert.equal(await shown("2027-01-01T06:52", "2027-01-01T06:00", "2027-01-01T06:00", ""), "1/1（五）預報 06:00 起 · 觀測 06:00 · 更新於 06:52", "a whole county");
  assert.equal(await shown("2027-01-01T00:05", "2026-12-31T18:00", "2026-12-31T23:50"), "1/1（五）預報 12/31 18:00 起 · 觀測 12/31 23:50 · 更新於 00:05", "just after midnight");
  assert.equal(await shown("2026-12-31T23:40", "2027-01-01T00:00", "2026-12-31T23:30"), "12/31（四）預報 1/1 00:00 起 · 觀測 23:30 · 更新於 23:40", "just before midnight");
  assert.equal(await shown("2027-01-01T06:52", null, null), "1/1（五）預報 — 起 · 觀測 — · 更新於 06:52", "a missing time stays missing");
});

test("entry page: the cards do not name the county, and the time follows the station's name", async () => {
  const shown = async (town, wx) => {
    const p = openPage({ local: { wxPick: { c: "桃園市", town } }, answer: async (u) => {
      if (!["/api/overview", "/api/town"].includes(u.pathname)) return undefined;
      const d = await (await loadedNow(Date.now)(u)).json();
      for (const o of [...Object.values(d.counties || {}).map((c) => c.obs), ...(d.stations || [])]) if (o) Object.assign(o, { st: "花蓮", time: "2027-01-01T11:20:00+08:00", wx });
      return Response.json(d);
    } });
    await p.until(() => loaded(p));
    await p.settle();
    assert.doesNotMatch(p.$("goFc").textContent + p.$("goObs").textContent, /桃園/);
    assert.deepEqual(p.errors, []);
    const line = p.$("obM").textContent;
    p.close();
    return line;
  };
  assert.equal(await shown("中壢區", "陰"), "花蓮測站 11:20 · 陰");
  assert.equal(await shown("", ""), "花蓮測站 11:20", "without a weather word");
});

/** The cells on the forecast card: [name, highest, lowest, chance of rain], and the capsules as [top, bottom] of the drawing */
const cellsOf = (p) => [...p.$("fcF").children].map((x) => { const [name, pop] = x.querySelectorAll("small"), [hi, lo] = x.querySelectorAll("b"); return [name, hi, lo, pop].map((e) => e.textContent.trim()); });
const capsulesOf = (p) => [...p.$("fcF").children].map((x) => { const r = x.querySelector('rect[fill^="url(#cell"]'); return r && [+r.getAttribute("y"), +r.getAttribute("y") + +r.getAttribute("height")]; });

test("entry page: the forecast card has today and tomorrow by half-days and then whole days, in eight cells at any time of day", async () => {
  const at = (s) => `${s}:00+08:00`, two = (n) => String(n).padStart(2, "0"), day = (d) => [[`2027-01-${two(d)}T06:00`, `2027-01-${two(d)}T18:00`], [`2027-01-${two(d)}T18:00`, `2027-01-${two(d + 1)}T06:00`]];
  const V = [[15, 18, 10, "晴"], [14, 16, 30, "陰短暫雨"], [13, 17, 20, "多雲"], [12, 15, 0, "晴"], [12, 20, null, "晴"], [13, 15, 40, "陰"], [14, 21, null, "多雲"], [13, 16, null, "陰短暫雨"], [10, 22, null, "晴"], [9, 12, null, "晴"], [11, 19, null, "多雲"], [12, 14, null, "陰"], [15, 23, null, "晴"], [14, 18, null, "晴"], [16, 24, null, "晴"], [15, 17, null, "晴"]];
  const WEEK = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(day), weekOf = (values, from = 0, first) => WEEK.map(([s, e], i) => ({ s: at(s), e: at(e), lo: values[i][0], hi: values[i][1], pop: values[i][2], wx: values[i][3] })).slice(from).map((p, i) => (i || !first ? p : { ...p, s: at(first) }));
  const open = async (now, { from = 0, first, values = V, town = "中壢區", answer = () => undefined } = {}) => {
    const clock = () => Date.parse(at(now)), periods = weekOf(values, from, first);
    const p = openPage({ local: { wxPick: { c: "桃園市", town } }, now: clock, answer: async (u) => answer(u) || (u.pathname === "/api/towns" ? Response.json({ fetched: at(now), towns: { [town]: { periods } } }) : loadedNow(clock)(u)) });
    await p.until(() => loaded(p));
    await p.settle();
    return p;
  };
  const cells = async (...a) => { const p = await open(...a), d = cellsOf(p); assert.deepEqual(p.errors, []); p.close(); return d; };
  const tonight = ["今晚", "16°", "14°", "30%"], after = [["明早", "17°", "13°", "20%"], ["明晚", "15°", "12°", "0%"], ["後天", "20°", "12°", "40%"], ["週一", "21°", "13°", "-"], ["週二", "22°", "9°", "-"], ["週三", "19°", "11°", "-"]];
  const day1 = [["今早", "18°", "15°", "10%"], tonight, ...after];
  assert.deepEqual(await cells("2027-01-01T06:00"), day1, "the chance of a day is the higher of day and night, and none where CWA gives none");
  assert.deepEqual(await cells("2027-01-01T11:59"), day1);
  assert.deepEqual(await cells("2027-01-01T12:00"), [["下午", "18°", "15°", "10%"], ...day1.slice(1)], "after noon");
  assert.deepEqual(await cells("2027-01-01T11:30", { first: "2027-01-01T12:00" }), [["下午", "18°", "15°", "10%"], ...day1.slice(1)], "the period from noon on, issued before noon");
  const evening = [tonight, ...after, ["週四", "23°", "14°", "-"]];
  assert.deepEqual(await cells("2027-01-01T17:20", { from: 1 }), evening, "CWA has dropped today's daytime: a day moves up");
  assert.deepEqual(await cells("2027-01-01T18:00"), evening, "a period that is over is left out");
  assert.deepEqual(await cells("2027-01-01T23:40", { from: 1, first: "2027-01-02T00:00" }), evening, "the rest of the night, issued before midnight");
  const day2 = [["今早", "17°", "13°", "20%"], ["今晚", "15°", "12°", "0%"], ["明早", "20°", "12°", "-"], ["明晚", "15°", "13°", "40%"], ["後天", "21°", "13°", "-"], ["週二", "22°", "9°", "-"], ["週三", "19°", "11°", "-"], ["週四", "23°", "14°", "-"]];
  for (const [now, o] of [["00:00", { from: 1 }], ["01:00", { from: 1, first: "2027-01-02T00:00" }], ["05:30", { from: 2 }], ["06:00", { from: 1 }]]) assert.deepEqual(await cells(`2027-01-02T${now}`, o), day2, `past midnight, ${now}: the cells are those of the new day`);

  // The icon is that of the day, or of the night in a cell of its own; one scale for all; a missing temperature stays missing
  const cold = V.map((v) => [...v]); [cold[1], cold[2]] = [[-6, -1, 0, "晴"], [5, 5, 10, "晴"]]; [cold[6], cold[7]] = [[null, null, 10, "晴"], [null, null, 10, "晴"]]; cold[12] = [0, 1, null, "晴"];
  const p = await open("2027-01-01T09:00", { values: cold }), cap = capsulesOf(p), icons = [...p.$("fcF").children].map((x) => x.querySelector("svg").innerHTML);
  assert.deepEqual(cellsOf(p).map((x) => x.slice(1, 3).join(" ")), ["18° 15°", "-1° -6°", "5° 5°", "15° 12°", "20° 12°", "- -", "22° 9°", "19° 11°"]);
  assert.ok(icons[0] === icons[2] && icons[1] === icons[3] && icons[0] !== icons[1], "sun by day, moon by night");
  assert.deepEqual([cap[6][0], cap[1][1], cap[5]], [1, 55, null], "the warmest reaches the top, the coldest the foot");
  const per = (cap[1][1] - cap[1][0] - 10) / 5;
  assert.ok(Math.abs(cap[0][1] - cap[0][0] - 10 - 3 * per) < .3 && Math.abs(cap[2][1] - cap[2][0] - 10) < .1, "a degree is as high in every capsule");
  assert.equal(new Set([...p.$("vHome").querySelectorAll("[id]")].map((x) => x.id)).size, p.$("vHome").querySelectorAll("[id]").length, "no id twice");
  p.$("goFc").click();
  await p.until(() => p.$("tmap").querySelector("path"));      // loaded for the card, and used for the map as well
  assert.equal(p.requests.filter((u) => u.includes("/api/towns")).length, 1);
  p.close();

  // A whole county has its own cells, without a request; a failure is said. Fixed dates, and no 36-hour chances: the samples begin at the real time of the run, which can fall into this week
  const overview = loadedNow(() => Date.parse(at("2027-01-01T09:00")))(new URL("/api/overview", base)).then((r) => r.json());
  const county = await open("2027-01-01T09:00", { town: "", answer: (u) => (u.pathname === "/api/overview" ? overview.then((d) => Response.json({ ...d, counties: { ...d.counties, 桃園市: { ...d.counties["桃園市"], periods: weekOf(V), p36: [] } } })) : undefined) });
  assert.equal(county.requests.filter((u) => u.includes("/api/towns")).length, 0);
  assert.deepEqual(cellsOf(county), day1);
  county.close();
  const failed = await open("2027-01-01T09:00", { answer: (u) => (u.pathname === "/api/towns" ? Response.json({ error: "x" }, { status: 502 }) : undefined) });
  assert.equal(failed.$("fcF").textContent, "這一區未來幾天的預報暫時抓不到");
  failed.close();
  const slow = await open("2027-01-01T09:00", { answer: (u) => (u.pathname === "/api/towns" ? new Promise(() => {}) : undefined) });
  assert.deepEqual([slow.$("fcF").className, cellsOf(slow).length > 0 && cellsOf(slow).every(([name]) => name), slow.$("fcF").querySelectorAll("linearGradient").length, [...slow.$("fcF").querySelectorAll("b")].every((b) => !b.textContent && b.querySelector(".fr"))], ["cells blank", true, 0, true], "only the names while it loads");
  slow.close();
});

test("entry page: humidity, wind, rain and pressure of the station are small pictures with their figures", async () => {
  const time = (hhmm) => `2027-01-01T${hhmm}:00+08:00`;
  const shown = async (obs, v, check = () => {}) => {
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: () => Date.parse(time("16:40")), answer: async (u) => {
      if (u.pathname === "/api/pressure") return v ? Response.json({ from: "2026-12-31T16:00:00+08:00", stations: { X1: v } }) : Response.json({ error: "x" }, { status: 502 });
      if (!["/api/overview", "/api/town"].includes(u.pathname)) return undefined;
      const d = await (await loadedNow(() => Date.parse(time("16:40")))(u)).json();
      if (d.stations) d.stations[0] = { ...d.stations[0], county: "桃園市", ...obs };
      return Response.json(d);
    } });
    await p.until(() => p.$("obM").textContent.startsWith("花蓮") && p.requests.some((r) => r.includes("/api/pressure")));
    await p.settle();
    const cells = [...p.$("obF").children], out = { text: cells.map((c) => [c.querySelector("small").textContent, c.querySelector("b").textContent]), svg: cells.map((c) => c.querySelector("svg").innerHTML), asked: p.requests.filter((r) => r.includes("/api/pressure")) };
    check(p);
    assert.deepEqual(p.errors, []);
    p.close();
    return out;
  };
  const obs = { id: "X1", st: "花蓮", time: time("16:30"), wx: "陰", t: 15.5, rh: 71, ws: 4, wd: 10, rain: 2, p: 1021.9, pT: time("16:00") };
  const day = Array.from({ length: 25 }, (_, i) => (i === 10 ? null : 1015 + i / 4));
  const a = await shown(obs, day, (p) => {
    p.$("goFc").click();
    assert.deepEqual(readings(p, "n")[4], ["氣壓 16:00", "1021.9 hPa"], "the current conditions name the hour too");
    assert.match(p.$("nKv").innerHTML, /M4\.0 .*L64\.0 /, "with the same curve");
  });
  assert.deepEqual(a.text, [["溼度", "71%"], ["風", "北風 3 級"], ["今日雨量", "2.0 mm"], ["氣壓 16:00", "1021.9 hPa"]]);
  assert.match(a.svg[0], /stroke-dasharray="71 100"/);
  assert.match(a.svg[1], /rotate\(190\)/, "the arrow points where the wind blows to");
  assert.equal(a.svg[3].match(/stroke="var\(--air\)"/g).length, 2, "the missing hour parts the curve");
  assert.match(a.svg[3], /M4\.0 .*L64\.0 /, "from 24 hours ago to the last reading");
  assert.deepEqual(a.asked, [`${base}/api/pressure?county=桃園市`], "by county: the station is not told");

  // Strong wind and heavy rain: the arrow is red as everywhere, the rain never
  const b = await shown({ ...obs, rh: 100, ws: 33, wd: null, rain: 86, p: 979.6, pT: undefined }, null);
  assert.deepEqual(b.text, [["溼度", "100%"], ["風", "風 12 級"], ["今日雨量", "86.0 mm"], ["氣壓", "979.6 hPa"]]);
  assert.match(b.svg[1], /<circle r=/, "no direction");
  assert.match(b.svg[3], /stroke-dasharray/, "no curve without the earlier hours");
  const blue = (svg) => svg.match(/rgb\((\d+),(\d+),(\d+)\)/).slice(1).map(Number), level = (svg) => +svg.match(/y="([\d.]+)"/)[1];
  const drops = [a.svg[2], b.svg[2], (await shown({ ...obs, rain: 500 }, null)).svg[2]];
  assert.ok(drops.every((s) => { const [r, g, c] = blue(s); return c > g && g > r; }), "blue in every class");
  assert.ok(level(drops[0]) > level(drops[1]) && level(drops[1]) > level(drops[2]), "fuller with more rain");

  const none = await shown({ ...obs, rh: null, ws: 0, rain: 0, p: null, pT: undefined }, day);
  assert.deepEqual(none.text.map(([, v]) => v), ["-", "靜風", "0.0 mm", "-"]);
  assert.ok(!none.svg[2].includes("<rect"), "no rain, an empty drop");
});

test("current conditions: the 11 readings as pictures, and a dash without a picture where the station has none", async () => {
  const time = (hhmm) => `2027-01-01T${hhmm}:00+08:00`;
  const open = async (obs) => {
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: () => Date.parse(time("16:40")), answer: async (u) => {
      if (u.pathname === "/api/pressure") return Response.json({ from: "2026-12-31T16:00:00+08:00", stations: {} });
      if (!["/api/overview", "/api/town"].includes(u.pathname)) return undefined;
      const d = await (await loadedNow(() => Date.parse(time("16:40")))(u)).json();
      if (d.stations) d.stations[0] = { ...d.stations[0], county: "桃園市", ...obs };
      return Response.json(d);
    } });
    await p.until(() => p.$("obM").textContent.startsWith("花蓮"));
    await p.settle();
    p.$("goFc").click();
    assert.deepEqual(p.errors, []);
    return p;
  };
  const pic = (p, name) => [...p.$("nKv").querySelectorAll(".pics > div")].find((d) => d.textContent.startsWith(name)).querySelector("svg")?.innerHTML;
  const full = { id: "X1", st: "花蓮", time: time("16:30"), wx: "陰有雨", t: 27.4, hi: 29.1, hiT: time("03:12"), lo: 25.8, loT: time("11:47"), rh: 94, rain: 186.5, p: 962.4, pT: undefined,
    ws: 18.6, wd: 60, m10: { ms: 29.8, wd: 50, t: time("13:41") }, gust: { ms: 47.3, wd: null, t: time("13:36") }, uv: 7, vis: "16-20", sun: 1.5 };
  let p = await open(full);
  assert.deepEqual(readings(p, "n"), [["今日最高溫", "29.1°", "03:12"], ["今日最低溫", "25.8°", "11:47"], ["相對溼度", "94%"], ["今日雨量", "186.5 mm"], ["氣壓", "962.4 hPa"],
    ["風勢", "東北 18.6 m/s"], ["最大十分鐘平均風", "東北 29.8 m/s", "13:41"], ["最大陣風", "47.3 m/s", "13:36"], ["紫外線指數", "7"], ["能見度", "16–20 公里"], ["今日日照", "1.5 小時"]]);
  assert.match(pic(p, "最大十分鐘"), /rotate\(230\)/, "the arrow points where the wind blows to");
  assert.match(pic(p, "最大陣風"), /<circle r=/, "no direction");
  assert.equal(pic(p, "紫外線").match(/opacity="\.3"/g).length, 2, "index 7 is in the third of five classes");
  assert.equal(pic(p, "能見度").match(/stroke-dasharray/g).length, 1, "three of the four ridges");
  assert.equal(pic(p, "今日日照").match(/stroke="var\(--sun\)"/g).length, 2, "one hour and a half: two rays, the second paler");
  const ids = [...p.w.document.querySelectorAll("clipPath")].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, "a shape of the hidden entry card must not stand in for the one shown here");
  p.close();

  // Night at a staffed station: readings of 0 are drawn, and are not taken for missing ones
  p = await open({ ...full, t: -10.5, hi: -8.1, lo: -12.3, rain: 0, ws: .2, uv: 0, sun: 0 });
  assert.deepEqual(readings(p, "n").filter((_, i) => [0, 1, 3, 5, 8, 10].includes(i)).map((x) => x[1]), ["-8.1°", "-12.3°", "0.0 mm", "靜風 0.2 m/s", "0", "0 小時"]);
  assert.ok(p.$("nT").classList.contains("long"));
  assert.ok(pic(p, "今日日照") && pic(p, "紫外線") && !pic(p, "今日日照").includes("--sun"));
  p.close();

  // An hourly station without extremes
  p = await open({ ...full, hi: null, lo: null, hiT: null, loT: null, p: null, m10: null, gust: null, uv: null, vis: null, sun: null });
  assert.deepEqual(readings(p, "n").map((x) => x.slice(1).join("")), ["-", "-", "94%", "186.5 mm", "-", "東北 18.6 m/s", "-", "-", "-", "-", "-"]);
  assert.equal(p.$("nKv").querySelectorAll("svg").length, 3, "only for what was measured");
  p.close();
});

test("location: the county and township are the ones the position lies in, not those with the nearest forecast point", async () => {
  // 鶯歌 station is 7.7 km from 桃園市's forecast point and 11.5 km from 新北市's
  const p = openPage({ pos: [24.9545, 121.3555], answer: newTaipei });
  await p.until(() => /^定位 · 新北市鶯歌區，/.test(p.$("stat").textContent));
  assert.equal(p.$("stat").textContent, "定位 · 新北市鶯歌區，距最近測站約 1.0 公里");
  assert.deepEqual([p.$("cty").value, p.$("town").value], ["新北市", "鶯歌區"]);
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxPick")), { c: "新北市", town: "鶯歌區", by: "me" });
  assert.deepEqual(await shownStations(p), { card: "鶯歌", obs: "鶯歌", block: "（鶯歌區）鶯歌測站" });
  assert.deepEqual(p.errors, []);
  p.close();
});

test("location: the nearest station can lie in another county and is offered on this county's observation page", async () => {
  const p = openPage({ pos: [24.9, 121.3], answer: newTaipei });
  await p.until(() => /^定位 · 桃園市大溪區，距最近測站約 7\.4 公里$/.test(p.$("stat").textContent));
  assert.deepEqual(await shownStations(p), { card: "鶯歌", obs: "鶯歌", block: "（新北市鶯歌區）鶯歌測站" });
  p.$("goObs").click();
  assert.match(p.$("oSub").textContent, /^新北市鶯歌區 · 離你約 7\.4 公里$/);
  assert.match(p.$("oCap").textContent, / 4 個測站/, "the count is this county's");
  assert.deepEqual([...p.$("oSta").querySelectorAll("optgroup")].map((g) => g.label).filter((x) => x.includes("鶯歌")), ["新北市鶯歌區"]);
  assert.equal(p.$("omap").querySelectorAll(".lab > g").length + p.$("oOff").querySelectorAll("button").length, 5);
  pickIn(p, "oSta", "C-中德");
  await p.until(() => p.$("oName").textContent === "中德測站");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("location: without the outlines, or for a township CWA does not list, the nearest forecast points decide", async () => {
  const p = openPage({ pos: [24.965, 121.225], answer: async (u) => (u.pathname.startsWith("/geo/") ? new Response("", { status: 503 }) : undefined) });
  await p.until(() => p.$("town").value === "中壢區");
  assert.match(p.$("stat").textContent, /^定位 · 桃園市中壢區，距最近測站約/);
  p.close();
  const q = openPage({ pos: [24.965, 121.32] });     // in 八德區, which the fixtures do not list
  await q.until(() => q.$("town").value === "桃園區");
  assert.match(q.$("stat").textContent, /^定位 · 最近的是桃園市桃園區（約 4\.\d 公里），距最近測站約/);
  assert.deepEqual([...p.errors, ...q.errors], []);
  q.close();
});

test("location: a position far from Taiwan changes nothing", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "大溪區" } }, pos: [35.68, 139.76] });
  await p.until(() => p.$("stat").textContent === "你的位置不在台灣附近，請用選單選縣市");
  await p.settle();
  assert.equal(p.$("town").value, "大溪區");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("location: without the station data the township's station is shown and the line says so; a refresh tries again", async () => {
  let down = true;
  const p = openPage({ pos: BETWEEN, answer: async (u) => (down && u.pathname === "/api/points" ? Response.json({ error: "not found" }, { status: 404 }) : undefined) });
  await p.until(() => /^定位 · 桃園市中壢區，/.test(p.$("stat").textContent) && p.$("obM").textContent.includes("中壢"));
  assert.equal(p.$("stat").textContent, "定位 · 桃園市中壢區，最近的測站暫時抓不到，現況先用這一區的代表測站");
  p.$("again").click();
  await p.until(() => p.$("stat").textContent === "資料已更新 · 最近的測站暫時抓不到，現況先用這一區的代表測站");
  down = false;
  p.$("again").click();
  await p.until(() => p.$("stat").textContent === "資料已更新");
  assert.equal((await shownStations(p)).block, "（新屋區）新屋測站");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("location: when the nearest station stops reporting, a refresh moves on to the next nearest", async () => {
  const s = samples["O-A0003-001"].records.Station[0], { WeatherElement } = s;
  const p = openPage({ pos: BETWEEN });
  await p.until(() => p.$("obM").textContent.includes("新屋"));
  try {
    s.WeatherElement = { ...WeatherElement, AirTemperature: "-99" };
    _resetForTests();
    p.$("again").click();
    await p.until(() => p.$("obM").textContent.includes("中壢"));
    assert.equal((await shownStations(p)).block, "（中壢區）中壢測站");
    assert.deepEqual(p.errors, []);
  } finally { s.WeatherElement = WeatherElement; p.close(); }
});

test("location: a place picked by hand while the station is being looked up is kept", async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const p = openPage({ pos: BETWEEN, answer: async (u) => { if (u.pathname === "/api/points") await held; } });
  await p.until(() => p.$("busyTxt").textContent === "正在取得你的位置" && p.towns().length);
  pickIn(p, "town", "大溪區");
  await p.until(() => !p.$("busyTxt").textContent && !turns(p, "busy")[0]);      // the position does not matter any more
  release();
  await p.settle();
  assert.equal(p.$("town").value, "大溪區");
  assert.match(p.$("stat").textContent, /^手動選定/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("location: the station survives the automatic reload for a new version", async () => {
  const version = { page: "v1", served: "v1" };
  const p = openPage({ pos: BETWEEN, version });
  await p.until(() => p.$("obM").textContent.includes("新屋"));
  version.served = "v2";
  p.w.document.dispatchEvent(new p.w.Event("visibilitychange"));
  await p.until(() => p.navigations.length > 0);
  const wxResume = JSON.parse(p.w.sessionStorage.getItem("wxResume")), wxPick = JSON.parse(p.w.localStorage.getItem("wxPick"));
  assert.deepEqual(wxResume.sta, { c: "桃園市", id: "467050" });
  p.close();
  const q = openPage({ local: { wxPick }, session: { wxResume }, version: { page: "v2", served: "v2" } });
  await q.until(() => q.$("obM").textContent.includes("新屋"));
  await q.settle();
  assert.equal(q.$("town").value, "中壢區");
  assert.equal((await shownStations(q)).block, "（新屋區）新屋測站");
  assert.deepEqual(q.errors, []);
  q.close();
});

test("expand buttons: the same drawn arrow in both, open and closed", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => loaded(p));
  p.$("goFc").click();
  const [a, b] = [p.$("nTog"), p.$("gTog")], arrow = a.querySelector("svg").outerHTML;
  const state = (x) => [x.textContent, x.getAttribute("aria-expanded"), x.querySelector("svg").outerHTML === arrow];
  for (const x of [a, b]) {
    assert.deepEqual(state(x), ["展開", "false", true]);
    x.click();
    assert.deepEqual(state(x), ["收合", "true", true]);
    x.click();
    assert.deepEqual(state(x), ["展開", "false", true]);
  }
  assert.equal(a.querySelector("svg").getAttribute("aria-hidden"), "true");
  assert.ok(!/[⌄⌃]/.test(html), "the characters differ in size between fonts");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("expand buttons: the current conditions open to their full height", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => loaded(p));
  p.$("goFc").click();
  // The margin above the first row is part of the box, not of the readings inside it
  const box = p.$("nWrap"), readings = p.$("nKv"), ends = (x) => x.dispatchEvent(new p.w.Event("transitionend", { bubbles: true }));
  for (const [x, value] of [[box, 342], [readings, 330]]) Object.defineProperty(x, "scrollHeight", { value });
  p.$("nTog").click();
  assert.equal(box.style.height, "342px");
  ends(readings);
  assert.equal(box.style.height, "342px", "the fade ends before the height does");
  ends(box);
  assert.equal(box.style.height, "auto", "no fixed height is left");
  p.$("nTog").click();
  ends(box);
  assert.equal(box.style.height, "0px");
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

test("overview: the highest chance of rain stands on a light plate, from 50% on", async () => {
  const shown = async (...pops) => {
    const list = periodsOf([["2026-12-24T06:00", "2026-12-24T18:00", 16, 25], ["2026-12-24T18:00", "2026-12-25T06:00", 12, 18], ["2026-12-25T06:00", "2026-12-25T18:00", 12, 18], ["2026-12-25T18:00", "2026-12-26T06:00", 12, 18]]);
    const p = openPage({ local: { wxPick: { c: "桃園市", town: "" } }, periods: list.map((x, i) => ({ ...x, pop: pops[i] })) });
    await p.until(() => p.$("ovList").querySelector(".ov .p b"));
    const out = [...p.$("ovList").querySelectorAll(".p b")].map((b) => b.textContent + (b.className === "key" ? "*" : ""));
    assert.deepEqual(p.errors, []); p.close();
    return out;
  };
  assert.deepEqual(await shown(20, 70, 60, 70), ["20%", "70%*", "60%", "70%*"]);
  assert.deepEqual(await shown(20, 40, 10, 0), ["20%", "40%", "10%", "0%"], "none in a dry spell");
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

const tpe = (s) => Date.parse(`${s}:00+08:00`);
/** What the page says about the periods: overview rows, map menu, map caption and the picked township */
const labels = (p) => ({
  rows: [...p.$("ovList").querySelectorAll(".w")].map((w) => `${w.querySelector("b").textContent} ${w.querySelector("span").textContent}`),
  menu: [...p.$("mTime").options].map((o) => o.textContent),
  caption: p.$("mCap").textContent,
  picked: p.$("mPick").textContent,
});
/** Open the forecast page of 中壢區 at the given time with the given periods, and wait for the map menu */
async function openForecast(now, periods) {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, periods: periodsOf(periods), now });
  await p.until(() => p.$("town").value === "中壢區");
  p.$("goFc").click();
  await p.until(() => p.$("mPick").textContent.includes("中壢區"));
  return p;
}
const NIGHT_ISSUE = [
  ["2026-12-23T00:00", "2026-12-23T06:00", 16, 18],
  ["2026-12-23T06:00", "2026-12-23T18:00", 16, 25],
  ["2026-12-23T18:00", "2026-12-24T06:00", 18, 21],
  ["2026-12-24T06:00", "2026-12-24T18:00", 18, 25],
  ["2026-12-24T18:00", "2026-12-25T06:00", 18, 21],
  ["2026-12-25T06:00", "2026-12-25T18:00", 14, 19],
  ["2026-12-25T18:00", "2026-12-26T06:00", 11, 14],
];

test("頁面：第一個時段從 00:00 開始時標成凌晨，起訖時間照資料", async () => {
  const p = await openForecast(() => tpe("2026-12-22T23:10"), NIGHT_ISSUE);
  const l = labels(p);
  assert.deepEqual(l.rows, ["明天凌晨 00:00–06:00", "明天白天 06:00–18:00", "明天晚上 18:00–06:00", "後天白天 06:00–18:00", "週四 12/24 晚上", "週五 12/25 白天／晚上"]);
  assert.deepEqual(l.menu, ["明天凌晨 12/23", "明天白天 12/23", "明天晚上 12/23", "後天白天 12/24", "後天晚上 12/24", "週五白天 12/25", "週五晚上 12/25"]);
  assert.equal(l.caption, "預測：12/23(三) 凌晨");
  assert.match(l.picked, /12\/23\(三\) 凌晨 晴時多雲 16～18°C/);
  // 00–06 keeps the night icon (moon)
  assert.ok(p.$("ovList").querySelector(".ov svg").innerHTML.includes("M40 10a20"));
  p.$("mNext").click(); p.$("mNext").click();
  assert.equal(labels(p).caption, "預測：12/23(三) 晚上");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：第一個時段從 12:00 開始時顯示 12:00–18:00", async () => {
  const p = await openForecast(() => tpe("2026-12-22T11:30"), [
    ["2026-12-22T12:00", "2026-12-22T18:00", 20, 23],
    ["2026-12-22T18:00", "2026-12-23T06:00", 16, 19],
    ["2026-12-23T06:00", "2026-12-23T18:00", 16, 25],
  ]);
  const l = labels(p);
  assert.deepEqual(l.rows, ["今天白天 12:00–18:00", "今天晚上 18:00–06:00", "明天白天 06:00–18:00"]);
  assert.equal(l.caption, "預測：12/22(二) 白天");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("頁面：過了午夜，今天、昨天的名稱依新的日期", async () => {
  // Newer forecast: the first period is today's 00–06
  const p = await openForecast(() => tpe("2026-12-23T00:30"), NIGHT_ISSUE);
  assert.deepEqual(labels(p).rows.slice(0, 4), ["今天凌晨 00:00–06:00", "今天白天 06:00–18:00", "今天晚上 18:00–06:00", "明天白天 06:00–18:00"]);
  assert.equal(labels(p).menu[0], "今天凌晨 12/23");
  p.close();
  // Older forecast: the current period began yesterday at 18:00
  const q = await openForecast(() => tpe("2026-12-23T00:30"), [["2026-12-22T18:00", "2026-12-23T06:00", 16, 19], ...NIGHT_ISSUE.slice(1)]);
  assert.deepEqual(labels(q).rows.slice(0, 2), ["昨天晚上 18:00–06:00", "今天白天 06:00–18:00"]);
  assert.equal(labels(q).menu[0], "昨天晚上 12/22");
  assert.deepEqual(q.errors, []);
  q.close();
});

test("頁面：午夜前打開、過了午夜切回來，日期名稱會更新", async () => {
  let clock = tpe("2026-12-22T23:55");
  const p = await openForecast(() => clock, NIGHT_ISSUE);
  assert.equal(labels(p).rows[0], "明天凌晨 00:00–06:00");
  clock = tpe("2026-12-23T00:01");   // 6 minutes later, under the 10-minute refresh limit
  p.w.document.dispatchEvent(new p.w.Event("visibilitychange"));
  await p.until(() => labels(p).rows[0] === "今天凌晨 00:00–06:00");
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The forecast map in wind mode: per township its fill, arrow bearing (null for a dot, undefined without a mark) and texts */
function windMap(p) {
  p.$("mVar").value = "ws"; p.$("mVar").dispatchEvent(new p.w.Event("change"));
  const fill = Object.fromEntries([...p.$("tmap").querySelectorAll("path[data-n]")].map((x) => [x.dataset.n.slice(0, 2), x.getAttribute("fill").replace(/\s/g, "")]));
  return Object.fromEntries([...p.$("tmap").querySelectorAll("g.lab")].map((g) => {
    const texts = [...g.querySelectorAll("text")].map((x) => x.textContent), dart = g.querySelector("path");
    return [texts.at(-1), { fill: fill[texts.at(-1)], to: dart ? Number(/rotate\(([\d.]+)\)/.exec(dart.getAttribute("transform"))[1]) : g.querySelector("circle") ? null : undefined, speed: texts.length > 1 ? texts[0] : undefined }];
  }));
}
const legendColors = (p) => [...p.$("mLeg").querySelectorAll("i")].map((i) => i.getAttribute("style").replace(/^background:|\s/g, ""));

test("forecast map: wind shows each township's direction, speed and strength for the chosen period", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } } });
  await p.until(() => p.$("town").value === "中壢區");
  p.$("goFc").click();
  await p.until(() => p.$("mPick").textContent.includes("中壢區"));
  let m = windMap(p);
  const steps = legendColors(p);
  assert.equal(new Set(steps).size, 6);
  assert.deepEqual(m["中壢"], { fill: steps[2], to: 225, speed: "4" }, "a north-easterly blows towards 225°");
  assert.equal(Object.keys(m).length, 13, "every township keeps its name");
  assert.deepEqual([m["新屋"].to, m["新屋"].speed], [undefined, undefined], "no mark without a forecast");
  assert.notEqual(m["新屋"].fill, steps[0]);
  assert.match(p.$("mPick").textContent, /降雨 10%東北風 4 m\/s（3 級）$/);
  assert.match(p.$("tmap").querySelector('[data-n="大溪區"] title').textContent, /東北風 4 m\/s（3 級）$/);

  p.$("mNext").click(); m = windMap(p);
  assert.deepEqual(m["中壢"], { fill: steps[5], to: 180, speed: "≥11" }, "CWA's open-ended top class is not a missing value");
  assert.match(p.$("mPick").textContent, /偏北風 ≥11 m\/s（≥6 級）$/);
  p.$("mNext").click(); m = windMap(p);
  assert.deepEqual(m["中壢"], { fill: steps[0], to: 45, speed: "1" });
  assert.match(p.$("mPick").textContent, /西南風 1 m\/s（≤1 級）$/);
  assert.ok(!p.$("mLeg").textContent.includes("圓點"));

  // Missing values are shown as missing
  p.$("mNext").click(); p.$("mNext").click(); m = windMap(p);
  assert.deepEqual([m["中壢"].to, m["中壢"].speed], [null, "—"]);
  assert.ok(!steps.includes(m["中壢"].fill));
  assert.match(p.$("mMsg").textContent, /有 3 個鄉鎮沒有風速預報/);
  assert.match(p.$("mLeg").textContent, /圓點＝沒有風向/);
  assert.match(p.$("mPick").textContent, /風 —$/);
  p.$("mNext").click(); m = windMap(p);
  assert.deepEqual(m["中壢"], { fill: steps[1], to: null, speed: "2" });
  assert.match(p.$("mPick").textContent, /風 2 m\/s（2 級）$/);

  // The other items keep their own legend
  p.$("mVar").value = "t"; p.$("mVar").dispatchEvent(new p.w.Event("change"));
  assert.equal(p.$("mLeg").textContent, "6°32°");
  assert.ok(!p.$("mLeg").classList.contains("steps"));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: a response without wind fields (older API result) is explained, not drawn as missing wind", async () => {
  const p = await openForecast(() => tpe("2026-12-22T23:10"), NIGHT_ISSUE);
  const m = windMap(p);
  assert.ok(Object.values(m).every((x) => x.to === undefined && x.speed === undefined));
  assert.equal(p.$("tmap").querySelectorAll("circle").length, 0);
  assert.match(p.$("mMsg").textContent, /風的預報還沒準備好/);
  assert.ok(p.$("mLeg").hidden);
  assert.match(p.$("mPick").textContent, /降雨 10%$/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: where townships are crowded, the wind label drops the speed but keeps the arrow and the name", async () => {
  const names = JSON.parse(readFileSync(new URL("geo/H.json", geoDir))).towns.map((t) => t.n);
  const period = { s: "2026-12-23T06:00:00+08:00", e: "2026-12-23T18:00:00+08:00", wx: "晴", hi: 20, lo: 15, pop: 0, ws: "9", bf: "5", wd: "偏東風" };
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, towns: Object.fromEntries(names.map((n) => [n, { code: "1", periods: [period] }])) });
  Object.defineProperty(p.$("tmap"), "clientWidth", { value: 130 });
  await p.until(() => p.$("town").value === "中壢區");
  p.$("goFc").click();
  await p.until(() => p.$("mPick").textContent.includes("中壢區"));
  const m = Object.values(windMap(p));
  assert.equal(m.length, names.length);
  assert.ok(m.every((x) => x.to === 270));
  const bare = m.filter((x) => x.speed === undefined).length;
  assert.ok(bare > 0 && bare < m.length);
  assert.match(p.$("mLeg").textContent, /不標風速/);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** Wind marks of the 3-hourly chart, one per slot in time order: { to, size, fill, shape } */
const chartMarks = (p) => [...p.$("chart").querySelectorAll("g[transform^=translate]")].map((g) => {
  const e = g.firstElementChild, [, to, size] = /^rotate\((\d+)\) scale\(([\d.]+)\)$/.exec(e.getAttribute("transform") || "") || [];
  return { to: to && +to, size: +size || +e.getAttribute("r") || undefined, fill: e.getAttribute("fill"), shape: e.tagName === "circle" ? "circle" : to ? "arrow" : "dash" };
});
/** The forecast page of 中壢區, whose 10 slots have the given winds ([level, direction]), with the chart expanded and 427 px wide */
async function openChart(winds) {
  const answer = async (u) => {
    if (u.pathname !== "/api/town") return undefined;
    const d = await (await worker.fetch(new Request(u, { headers: { "Sec-Fetch-Site": "same-origin" } }), env, { waitUntil() {} })).json();
    d.slots.slice(-winds.length).forEach((s, i) => { [s.bf, s.wd] = winds[i]; });
    return Response.json(d);
  };
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, answer });
  Object.defineProperty(p.$("chart"), "clientWidth", { value: 427 });
  await p.until(() => p.$("town").value === "中壢區" && loaded(p));
  p.$("goFc").click();
  p.$("gTog").click();
  await p.until(() => chartMarks(p).length === winds.length);
  return p;
}

test("3-hourly chart: wind marks have one size per group of levels, a shade per level and point where the wind blows to", async () => {
  const p = await openChart([["<=1", "偏東"], ["5", "東北"], ["6", "東北"], [">=6", "偏北"], ["7", "偏西"], ["8", "西南"], ["9", "偏南"], ["11", "東南"], ["12", "西北"], ["17", "西北"]]);
  const m = chartMarks(p), [low, mid, high] = [m.slice(0, 2), m.slice(2, 5), m.slice(5)];
  assert.deepEqual(m.map((x) => x.to), [270, 225, 225, 180, 90, 45, 0, 315, 135, 135]);
  assert.ok(low.every((x) => x.fill === "none"));
  for (const group of [low, mid, high]) assert.equal(new Set(group.map((x) => x.size)).size, 1);
  assert.ok(low[0].size < mid[0].size && mid[0].size < high[0].size);
  const fill = m.map((x) => x.fill);
  assert.equal(fill[3], fill[2], "CWA's open-ended top class is drawn as level 6, never higher");
  assert.equal(new Set(fill).size, 7, "none, 6, 7, 8, 9, 11, 12 and up");
  assert.equal(fill[9], fill[8]);
  assert.equal(p.$("wLeg").textContent, "平均風5 級以下6、≥6 級7 級8 級9 級11 級12、17 級箭頭指向風吹去的方向");
  assert.match(p.$("chart").getAttribute("aria-label"), /降雨機率與風勢，風力最強 17 級$/);

  // The selected slot says its wind in words
  const tds = [...p.$("grid3").querySelectorAll("td[data-s]")].slice(-10);
  tds[3].click();
  assert.match(p.$("chart").textContent, /偏北風 ≥6 級/);
  assert.match(p.$("chart").getAttribute("aria-label"), /、偏北風 ≥6 級$/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("3-hourly chart: a missing wind direction or level is shown as missing", async () => {
  const p = await openChart([[">=6", "東北"], ["3", null], [null, "偏北"], [null, null], ...Array(6).fill(["2", "偏東"])]);
  assert.match(p.$("sumTxt").textContent, /，東北風 ≥6 級，/);
  const m = chartMarks(p);
  assert.deepEqual(m.slice(0, 5).map((x) => x.shape), ["arrow", "circle", "dash", "dash", "arrow"]);
  assert.equal(m[1].fill, "none");
  assert.equal(p.$("wLeg").textContent, "平均風5 級以下≥6 級沒有風向沒有風級箭頭指向風吹去的方向");
  const tds = [...p.$("grid3").querySelectorAll("td[data-s]")].slice(-10);
  for (const [i, words] of [[1, "風 3 級"], [2, "偏北風 —"], [3, "風 —"]]) { tds[i].click(); assert.ok(p.$("chart").getAttribute("aria-label").endsWith(`、${words}`)); }
  assert.deepEqual(p.errors, []);
  p.close();
});

/** /api/history of one station: hourly columns that end at the last full hour. Columns not given stay empty. */
function series(cols, ago = 0) {
  const n = Object.values(cols)[0].length, end = Math.floor(Date.now() / 3600e3) - ago;
  const at = (h) => new Date((h + 8) * 3600e3).toISOString().replace(/\.\d+Z$/, "+08:00");
  const v = Object.fromEntries(["t", "rh", "ws", "wd", "p", "rain", "uv", "sun", "gs", "gd", "ga"].map((k) => [k, cols[k] || Array(n).fill(null)]));
  return { since: at(end - n + 1), from: at(end - n + 1), hours: n, v };
}
/** Open the observation page for 中壢區, with 新屋 (467050) as the picked station */
async function openObs(history) {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, history: { 467050: history } });
  await p.until(() => loaded(p) && p.towns().length);
  p.$("goObs").click();
  await p.until(() => p.$("oSta").options.length === 4);
  p.first = p.$("oName").textContent;
  p.$("oSta").value = "467050";
  p.$("oSta").dispatchEvent(new p.w.Event("change"));
  await p.until(() => /新屋/.test(p.$("oName").textContent) && !p.$("hBox").classList.contains("stale"));
  p.tap = (id, sel) => p.$(id).querySelector(sel).click();
  p.stats = () => [...p.$("hStat").querySelectorAll("b")].map((b) => b.textContent);
  return p;
}

test("observation page: stations on the map, the nearest one first, always 11 readings", async () => {
  const p = await openObs(series({ t: [18, 19, 20] }));
  assert.equal(p.first, "中壢測站", "the station nearest the township's forecast point");
  assert.deepEqual([...p.$("oSta").querySelectorAll("optgroup")].map((g) => g.label).sort(), ["中壢區", "新屋區", "桃園區"].sort());
  const map = p.$("omap");
  assert.equal(map.querySelectorAll("path[data-n]").length, 13);
  assert.equal(map.querySelectorAll(".lab > g").length, 4, "one mark per station");
  assert.equal(map.querySelector("text.on").textContent, "新屋 18.5°", "the picked station is always labelled");
  assert.ok([...map.querySelectorAll("text.tn")].every((t) => !/[鄉鎮市區]$/.test(t.textContent) || t.textContent.length === 2));
  assert.deepEqual(readings(p, "o").map(([name]) => name.replace(/ \d.*/, "")), NAMES);
  assert.equal(p.$("tmap").childElementCount, 0, "the forecast map is not loaded for this page");
  p.$("oVar").value = "ws"; p.$("oVar").dispatchEvent(new p.w.Event("change"));
  assert.equal(map.querySelector("text.on").textContent, "新屋 1.5");
  assert.match(map.querySelector(".lab > g path").getAttribute("transform"), /^rotate\(300\)/, "a wind from 120° blows towards 300°");
  // Tapping a township moves to it and to its own station
  [...map.querySelectorAll("path[data-n]")].find((x) => x.dataset.n === "桃園區").dispatchEvent(new p.w.MouseEvent("click", { bubbles: true, clientX: -5000, clientY: -5000 }));
  await p.until(() => p.$("town").value === "桃園區" && p.$("oName").textContent !== "新屋測站");
  assert.match(p.$("oSub").textContent, /^桃園市桃園區/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("observation page: the caption says when station times differ and counts gaps in the shown element", async () => {
  const s = samples["O-A0003-001"].records.Station[0], { ObsTime, WeatherElement } = s;
  const show = (p, k) => { p.$("oVar").value = k; p.$("oVar").dispatchEvent(new p.w.Event("change")); return p.$("oCap").textContent; };
  let p = await openObs(series({ t: [18, 19, 20] }));
  assert.match(show(p, "t"), /^觀測：.+ · 4 個測站。/);
  p.close();
  try {
    s.ObsTime = { DateTime: new Date(Date.parse(ObsTime.DateTime) + 28800e3 + 1200e3).toISOString().replace(/\.\d+Z$/, "+08:00") };
    s.WeatherElement = { ...WeatherElement, RelativeHumidity: "-99" };
    p = await openObs(series({ t: [18, 19, 20] }));
    assert.match(show(p, "t"), /^各站觀測時間不同，最新 .+:20 · 4 個測站。/);
    assert.match(show(p, "rh"), / · 4 個測站，1 個沒有溼度。/);
    assert.deepEqual(p.errors, []);
    p.close();
  } finally { Object.assign(s, { ObsTime, WeatherElement }); }
});

/** Opens 屏東縣 with a station that reports every 10 minutes: its word is of `at` (ms), its gauge ten minutes newer. set(word, at, mm) changes what CWA has */
async function openGauge(word, mm, f, more = {}) {
  const { "O-A0003-001": live, "O-A0002-001": rain } = samples, at = Math.floor(Date.now() / 600e3) * 600e3 - 600e3;
  const set = (w, t, v) => { samples["O-A0003-001"] = { success: "true", records: { Station: [...live.records.Station, liveStation(w, t)] } }; samples["O-A0002-001"] = gauges(["C2R170", at + 600e3, v]); _resetForTests(); };
  try {
    set(word, at, mm);
    const p = openPage({ local: { wxPick: { c: "屏東縣", town: "" } }, ...more });
    set(word, at, mm);
    await p.until(() => p.$("obM").textContent.includes("屏東測站"));
    await f(p, { at, hm: (ms) => tIso(ms).slice(11, 16), set });
    assert.deepEqual(p.errors, []);
    p.close();
  } finally { samples["O-A0003-001"] = live; samples["O-A0002-001"] = rain; _resetForTests(); }
}
const drops = (el) => el.innerHTML.includes("#6fb7ef");      // the icon has rain

test("weather word: a guess from the newer gauge is shown everywhere, with an info button that says what it is made of", async () => {
  await openGauge("陰", "1.5", async (p, { at, hm }) => {
    const note = `「陰有雨」是推測的：氣象署 ${hm(at)} 的描述是「陰」，但這個測站 ${hm(at + 600e3)} 的 10 分鐘雨量是 1.5 mm。其他觀測值都是 ${hm(at)} 的。`;
    assert.equal(p.$("obM").textContent, `屏東測站 ${hm(at)} · 陰有雨`);
    assert.ok(drops(p.$("obIcon")) && p.$("info").textContent.startsWith(`觀測的${note}\n`), "the entry card is a button, so its note stands in the panel at the top");
    p.$("goFc").click();
    assert.ok(!p.$("info").textContent.includes("推測"));
    assert.deepEqual([p.$("nWx").textContent, drops(p.$("nIcon")), p.$("nTip").hidden, p.$("nGuess").hidden, p.$("nTip").getAttribute("aria-expanded")], ["陰有雨", true, false, true, "false"], "closed at first");
    assert.match(p.$("nM").textContent, new RegExp(`^${hm(at)} 於`), "the other readings keep their time");
    assert.deepEqual(readings(p, "n")[3], ["今日雨量", "0.0 mm"]);
    p.$("nTip").click();
    assert.deepEqual([p.$("nGuess").hidden, p.$("nGuess").textContent, p.$("nTip").getAttribute("aria-expanded")], [false, note, "true"]);
    p.$("tabObs").click();
    await p.until(() => p.$("oName").textContent === "屏東測站");
    assert.deepEqual([p.$("oWx").textContent, drops(p.$("oIcon")), p.$("oTip").hidden, p.$("oGuess").textContent], ["陰有雨", true, false, note]);
    assert.ok(drops(p.$("obsBody").querySelector('[data-c="屏東縣"] svg')));
    p.$("oTip").click();
    assert.ok(p.$("oGuess").hidden && p.$("nGuess").hidden);
  });
  await openGauge("多雲有雨", "0.0", async (p, { at, hm }) => {
    p.$("goFc").click();
    assert.deepEqual([p.$("nWx").textContent, drops(p.$("nIcon"))], ["多雲", false], "a dry gauge takes the rain away");
    assert.match(p.$("nGuess").textContent, new RegExp(`^「多雲」是推測的：氣象署 ${hm(at)} 的描述是「多雲有雨」，但這個測站 ${hm(at + 600e3)} 的 10 分鐘雨量是 0\\.0 mm。`));
  });
  await openGauge("陰", "0.0", async (p) => {
    p.$("goFc").click();
    assert.deepEqual([p.$("nWx").textContent, p.$("nTip").hidden, p.$("nGuess").hidden, p.$("nGuess").textContent], ["陰", true, true, ""], "CWA's own word has no button");
    assert.ok(!p.$("info").textContent.includes("推測"));
  });
});

test("weather word: an answer that came later brings every copy of a station up to date", async () => {
  await openGauge("陰", "0.0", async (p, { at, hm, set }) => {
    assert.equal(p.$("obM").textContent, `屏東測站 ${hm(at)} · 陰`);
    set("陰", at, "0.5");
    p.$("goObs").click();
    await p.until(() => p.$("oWx").textContent === "陰有雨");
    assert.ok(drops(p.$("obsBody").querySelector('[data-c="屏東縣"] svg')), "the tile");
    p.$("toHome").click();
    assert.equal(p.$("obM").textContent, `屏東測站 ${hm(at)} · 陰有雨`);
    // CWA's own word of the same minute ends the guess, everywhere
    set("陰有雨", at + 600e3, "0.5");
    p.$("again").click();
    await p.until(() => p.$("obM").textContent === `屏東測站 ${hm(at + 600e3)} · 陰有雨`);
    p.$("goFc").click();
    assert.deepEqual([p.$("nTip").hidden, p.$("nGuess").textContent], [true, ""]);
  });
  await openGauge("陰", "0.5", async (p, { at, hm, set }) => {
    p.$("infoBtn").click();
    assert.match(p.$("info").textContent, /是推測的/);
    set("陰有雨", at + 600e3, "0.5");
    p.$("goObs").click();
    await p.until(() => p.$("oTime").textContent === `${hm(at + 600e3)} 觀測`);
    p.$("toHome").click();
    assert.equal(p.$("obM").textContent, `屏東測站 ${hm(at + 600e3)} · 陰有雨`);
    assert.ok(!p.$("info").textContent.includes("推測"), "the entry page's older answer is no guess any more either");
  });
});

test("weather word: looked at again after 5 minutes, the page asks for new observations", async () => {
  // Ten minutes earlier when it is almost midnight, as another day is a reason of its own to ask
  const early = (Date.now() + 8 * 3600e3) % 864e5 > 864e5 - 7 * 60e3 ? 10 * 60e3 : 0;
  let late = 0;
  await openGauge("陰", "0.0", async (p) => {
    const asked = () => p.requests.filter((u) => u.endsWith("/api/overview")).length, look = async (ms) => { late = ms; p.w.document.dispatchEvent(new p.w.Event("visibilitychange")); await p.settle(); };
    await look(4 * 60e3); assert.equal(asked(), 1);
    await look(6 * 60e3); assert.equal(asked(), 2);
  }, { now: () => Date.now() - early + late });
});

test("observation history: the line breaks at missing hours and nothing is filled in", async () => {
  const p = await openObs(series({ t: [18, 19, null, 21, 22, null, 17.4], ws: [1, 1, 1, 0, 1, null, 2], wd: [10, 350, 20, 0, 30, null, 200] }));
  const line = p.$("hist").querySelector("path").getAttribute("d");
  assert.equal(line.match(/M/g).length, 3);
  assert.deepEqual(p.stats(), ["22.0°C", "17.4°C", "19.5°C"], "the mean uses the five known hours only");
  assert.match(p.$("hStat").textContent, /缺測 2 小時/);
  assert.match(p.$("hRead").textContent, /^最新 .* 17\.4°C$/);
  p.$("hist").dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowLeft" }));
  p.$("hist").dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowLeft" }));
  assert.match(p.$("hRead").textContent, /缺測$/);
  assert.deepEqual([...p.$("hRange").querySelectorAll("button")].map((b) => b.disabled), [false, true, true, true], "longer ranges wait for enough history");
  p.tap("hEl", '[data-k="ws"]');
  assert.equal(p.$("hist").querySelectorAll('circle[fill="#8fc4ea"]').length + p.$("hist").querySelectorAll('circle[fill="#e6eef5"]').length, 5, "a dot per hour with wind; none when calm or missing");
  assert.equal(p.stats()[3], "北風", "directions either side of north count together");
  p.tap("hEl", '[data-k="uv"]');
  assert.match(p.$("hist").textContent, /沒有紫外線存檔/);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The rows above the wind chart, average wind and gust, and what the page says about gusts */
const windRows = (p) => ({ wind: p.$("hRead").textContent, gust: p.$("hGust").textContent.trim(), tiles: [...p.$("hStat").children].map((d) => d.textContent), line: p.$("hist").querySelector(".gust")?.getAttribute("d") ?? null, unit: p.$("hist").textContent.match(/m\/s[^0-9]*(?:\d+ 分鐘最大值)?/)[0], note: p.$("gustNote").hidden ? null : p.$("gustNote").textContent });
/** "12/31 09:23" for a time in ms */
const mdhm = (ms) => { const [, mo, d, t] = /-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(tIso(ms)); return `${+mo}/${+d} ${t}`; };

test("observation history: hourly gusts are steps over the hour before, with their own time; hours without one stay empty", async () => {
  const last = Math.floor(Date.now() / 3600e3) * 3600e3, p = await openObs(series({ ws: [1, 2, 1, 2, 3, 2], wd: [90, 90, 90, 90, 90, 90], gs: [4, 6.5, null, 5, 11.4, 7], gd: [90, 80, null, 90, 200, null], ga: [10, 0, null, 59, 24, 12] }));
  assert.ok(p.$("hGust").hidden, "only for wind");
  p.tap("hEl", '[data-k="ws"]');
  let r = windRows(p);
  assert.equal(r.wind, `平均風 ${mdhm(last)} 東風 2.0 m/s（90°）`);
  assert.equal(r.gust, `陣風 ${mdhm(last - 12 * 60e3)} 7.0 m/s`, "no direction: left out");
  assert.equal(r.tiles[0], `最大陣風（缺 1 小時）11.4 m/s南風 ${mdhm(last - 84 * 60e3)}`);
  assert.equal(r.tiles.length, 4);
  assert.deepEqual([r.line.match(/M/g).length, r.line.match(/H/g).length], [2, 5], "five steps, broken at the missing hour");
  assert.equal(r.unit, "m/s，陣風是每小時最大值");
  assert.equal(r.note, null, "closed at first");
  p.$("gustTip").click();
  assert.equal(windRows(p).note, "陣風是整點前一小時內最強的瞬間風，時間是發生的時刻。這段時間沒有這個測站每 10 分鐘的陣風。");
  assert.equal(p.$("gustTip").getAttribute("aria-expanded"), "true");
  for (let i = 0; i < 4; i++) p.$("hist").dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowLeft" }));
  r = windRows(p);
  assert.deepEqual([r.wind, r.gust], [`平均風 ${mdhm(last - 3 * 3600e3)} 東風 1.0 m/s（90°）`, "陣風 -"], "the hour without a gust");
  p.tap("hEl", '[data-k="t"]');
  assert.ok(p.$("hGust").hidden && p.$("gustNote").hidden);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("observation history: 10-minute gusts within 24 hours, picked every 10 minutes; longer ranges have the hourly ones", async () => {
  const n = 100, last = Math.floor(Date.now() / 3600e3) * 3600e3, S = series({ ws: Array(n).fill(2), wd: Array(n).fill(90), gs: [...Array(n - 30).fill(null), ...Array(30).fill(8)], gd: Array(n).fill(90), ga: Array(n).fill(30) });
  const gs = Array.from({ length: 150 }, (_, i) => (i === 140 ? null : i === 139 ? 9.5 : i === 149 ? 6 : 5)); // up to 30 minutes after the last hour
  S.g10 = { from: tIso(last + 30 * 60e3 - 149 * 600e3), gs, gd: gs.map((v) => v && 180), ga: gs.map((v) => v && 4) };
  const p = await openObs(S);
  p.tap("hEl", '[data-k="ws"]');
  let r = windRows(p);
  assert.equal(r.unit, "m/s，陣風是每 10 分鐘最大值");
  assert.equal(r.gust, `陣風 ${mdhm(last + 26 * 60e3)} 南風 6.0 m/s（180°）`, "the newest, ahead of the hourly wind");
  assert.equal(r.wind, `平均風 ${mdhm(last)} 東風 2.0 m/s（90°）`);
  assert.ok(p.$("hist").getAttribute("aria-label").includes(`到${mdhm(last)}，陣風到 ${mdhm(last + 30 * 60e3)}。`));
  const xs = (d) => d.match(/-?[\d.]+/g).map(Number), line = p.$("hist").querySelector('path[stroke="#5aaee8"]').getAttribute("d");
  assert.ok(Math.abs(Math.max(...[...r.line.matchAll(/H([\d.]+)/g)].map((m) => +m[1])) - 310) < 1, "gusts reach the right edge");
  assert.ok(xs(line).at(-2) < 306, "the hourly wind ends before it and is not drawn on");
  assert.equal(r.tiles[0], `最大陣風9.5 m/s南風 ${mdhm(last - 7 * 600e3 - 4 * 60e3)}`, "a single missing reading is not an hour");
  assert.equal(r.line.match(/H/g).length, 146);
  assert.match(p.$("hNote").textContent, new RegExp(`起有存檔，陣風自 ${mdhm(last - 29 * 3600e3)} 起。`));
  const back = (k) => { for (let i = 0; i < k; i++) p.$("hist").dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowLeft" })); return windRows(p); };
  assert.deepEqual([back(2).gust, windRows(p).wind], [`陣風 ${mdhm(last + 16 * 60e3)} 南風 5.0 m/s（180°）`, `平均風 ${mdhm(last)} 東風 2.0 m/s（90°）`], "past the last hourly wind: that one, with its time");
  assert.equal(back(3).gust, `陣風 ${mdhm(last - 600e3 - 4 * 60e3)} 南風 5.0 m/s（180°）`);
  assert.equal(windRows(p).wind, `平均風 ${mdhm(last)} 東風 2.0 m/s（90°）`, "the nearest hour");
  assert.deepEqual([back(5).gust, windRows(p).wind], ["陣風 -", `平均風 ${mdhm(last - 3600e3)} 東風 2.0 m/s（90°）`]);
  p.$("gustTip").click();
  assert.match(windRows(p).note, /^陣風是 10 分鐘內最強的瞬間風.*QPEplus/);
  p.tap("hRange", '[data-i="1"]');
  r = windRows(p);
  assert.equal(r.unit, "m/s，陣風是每小時最大值");
  assert.equal(r.tiles[0], `最大陣風（缺 42 小時）8.0 m/s東風 ${mdhm(last - 29.5 * 3600e3)}`);
  assert.match(r.note, /取每 10 分鐘陣風的最大值，來源是氣象署的 QPEplus/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("observation history: without gusts the page says that they are missing, not that there were none", async () => {
  const old = series({ ws: [1, 2, 1], wd: [90, 90, 90] });
  for (const k of ["gs", "gd", "ga"]) delete old.v[k]; // from a server without gusts yet
  for (const S of [old, series({ ws: [1, 2, 1], wd: [90, 90, 90] })]) {
    const p = await openObs(S);
    p.tap("hEl", '[data-k="ws"]');
    p.$("gustTip").click();
    const r = windRows(p);
    assert.deepEqual([r.gust, r.tiles[0], r.line, r.unit], ["陣風 -", "最大陣風-這段時間沒有資料", null, "m/s"]);
    assert.match(r.note, /不代表沒有陣風/);
    assert.ok(!/陣風自/.test(p.$("hNote").textContent));
    assert.deepEqual(p.errors, []);
    p.close();
  }
});

test("observation history: rain is added up per period, with trace and missing hours named", async () => {
  const n = 720, rain = Array(n).fill(0);
  rain[n - 1] = 2.5; rain[n - 2] = "T"; rain[n - 30] = 7; rain[n - 40] = null;
  const p = await openObs(series({ rain, t: Array(n).fill(20) }));
  p.tap("hEl", '[data-k="rain"]');
  assert.deepEqual(p.stats(), ["2.5 mm", "2.5 mm", "2 小時"]);
  p.tap("hRange", '[data-i="3"]');
  assert.deepEqual(p.stats(), ["9.5 mm", "7.0 mm", "3 小時"]);
  assert.match(p.$("hStat").textContent, /缺測 1 小時/);
  assert.match(p.$("hist").textContent, /每日合計/);
  assert.ok(p.$("hist").querySelectorAll('path[fill="#6fb7ef"]').length <= 3, "days without rain have no bar");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("observation history: a failed request is reported and the readings stay", async () => {
  const p = await openObs(undefined);
  assert.match(p.$("hist").textContent, /歷史觀測暫時抓不到/);
  assert.match(p.$("hist").getAttribute("aria-label"), /歷史觀測暫時抓不到/, "screen readers get the message, not the last chart's label");
  assert.equal(p.$("oT").textContent, "18.5°C");
  assert.deepEqual(p.errors, []);
  p.close();
});

/** /api/rain for 桃園市 at 2026-12-24 12:10: amounts are [largest from, to, average from, to] */
const RAIN_NOW = tpe("2026-12-24T12:10");
const rainPeriod = (k, s, e, v) => ({ k, issued: "2026-12-24T11:30:00+08:00", s: `${s}:00+08:00`, e: `${e}:00+08:00`, v });
const RAIN_PERIODS = [
  rainPeriod("radar", "2026-12-24T12:00", "2026-12-24T13:00", { 中壢區: [0, 0, 0, 0], 大溪區: [3.2, 3.2, 0.4, 0.4], 復興區: null }),
  rainPeriod("map", "2026-12-24T08:00", "2026-12-24T20:00", { 中壢區: [0, 0.5, 0, 0.5], 大溪區: [0, 0.5, 0, 0.5], 復興區: [2, 5, 0.1, 0.6] }),
  rainPeriod("map", "2026-12-24T20:00", "2026-12-25T08:00", { 中壢區: [15, 20, 6.1, 11], 大溪區: [300, null, 180.5, null], 復興區: [300, null, 210, null] }),
];
/** The forecast page of 中壢區 with these rain periods; an Error in their place makes /api/rain fail with its message */
async function openRain(rain, { town = "中壢區", now = () => RAIN_NOW } = {}) {
  const answer = (u) => {
    if (u.pathname !== "/api/rain") return undefined;
    const now = typeof rain === "function" ? rain(u) : rain;
    return now instanceof Error ? Response.json({ error: now.message }, { status: 502 }) : Response.json({ county: u.searchParams.get("county"), ...(Array.isArray(now) ? { periods: now } : now) });
  };
  const p = openPage({ local: { wxPick: { c: "桃園市", town } }, periods: periodsOf([["2026-12-24T12:00", "2026-12-24T18:00", 16, 25], ["2026-12-24T18:00", "2026-12-25T06:00", 12, 18]]), now, answer });
  await p.until(() => p.$("town").value === town && p.$("town").options.length > 1);
  p.$("goFc").click();
  await p.until(() => p.$("tmap").querySelector("path") && !p.$("rBox").classList.contains("stale"));
  return p;
}
const rainRows = (p) => [...p.$("rList").querySelectorAll(".rn")].map((r) => [...r.querySelectorAll(".w b, .w span, .v b, .v span")].map((x) => x.textContent));
const setVar = (p, v) => { p.$("mVar").value = v; p.$("mVar").dispatchEvent(new p.w.Event("change")); };

test("forecast rain: the township's largest and average amount for each period", async () => {
  const p = await openRain(RAIN_PERIODS);
  assert.deepEqual(rainRows(p), [
    ["未來 1 小時", "12:00–13:00", "0", ""],
    ["今天白天", "08:00–20:00", "<0.5", ""],
    ["今天晚上", "20:00–08:00", "15–20", "平均 6–11"],
  ]);
  assert.equal(p.$("rPlace").textContent, "中壢區");
  assert.match(p.$("rCap").textContent, /區內雨量最大的地方.*定量降水預報圖.*12\/24（四）11:30 發布.*雷達回波外延（11:30 起算）/);
  assert.equal(p.$("rList").querySelectorAll("i b").length, 1, "no bar for a dry period");
  const plates = () => [...p.$("rList").querySelectorAll(".key")].map((x) => x.textContent);
  assert.deepEqual(plates(), ["15–20"], "the most rain of the list stands on a light plate");
  // Another township: no data for the hour, and the open-ended top class
  p.$("town").value = "大溪區"; p.$("town").dispatchEvent(new p.w.Event("change"));
  await p.until(() => p.$("rPlace").textContent === "大溪區");
  assert.deepEqual(rainRows(p).map((r) => r.slice(2)), [["3.2", "平均 0.4"], ["<0.5", ""], ["≥300", "平均 ≥181"]]);
  assert.deepEqual(plates(), ["≥300"]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast rain: a whole county shows its wettest township; ended periods go away", async () => {
  let clock = RAIN_NOW;
  const p = await openRain(RAIN_PERIODS, { town: "", now: () => clock });
  assert.equal(p.$("rPlace").textContent, "全市最大");
  assert.deepEqual(rainRows(p).map((r) => r.slice(2)), [["3.2", "大溪區"], ["2–5", "復興區"], ["≥300", "復興區"]], "with equal classes the higher average counts");
  assert.deepEqual([...p.$("rList").querySelectorAll(".key")].map((x) => x.textContent), ["≥300"]);
  clock = tpe("2026-12-24T20:01");
  p.$("toHome").click(); p.$("goFc").click();
  assert.deepEqual(rainRows(p).map((r) => r[0]), ["今天晚上"]);
  assert.match(p.$("rCap").textContent, /1 小時雨量目前讀不到/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast rain: during a typhoon the 6-hour and 12-hour periods are listed apart, with separate map periods", async () => {
  const six = rainPeriod("typhoon", "2026-12-24T08:00", "2026-12-24T14:00", { 中壢區: [61.4, 61.4, 33.3, 33.3] });
  const p = await openRain([RAIN_PERIODS[0], six, ...RAIN_PERIODS.slice(1)]);
  assert.deepEqual([...p.$("rList").children].map((x) => x.className === "rh" ? x.textContent : x.querySelector(".w").textContent),
    ["未來 1 小時12:00–13:00", "每 6 小時（颱風警報期間）", "今天白天08:00–14:00", "每 12 小時", "今天白天08:00–20:00", "今天晚上20:00–08:00"]);
  assert.deepEqual(rainRows(p)[1].slice(2), ["61", "平均 33"]);
  assert.match(p.$("rCap").textContent, /颱風警報期間另有每 6 小時的網格預報/);
  setVar(p, "rain");
  assert.match(p.$("mPick").textContent, /08:00–14:00 最大 61 mm · 平均 33 mm$/);
  p.$("mNext").click();
  assert.match(p.$("mPick").textContent, /08:00–20:00 最大 <0.5 mm$/, "same start, another period");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast rain: a failed request is made again at the next look, not only on refresh", async () => {
  let rain = new Error("伺服器內部錯誤");
  const p = await openRain(() => rain), asked = () => p.requests.filter((r) => r.includes("/api/rain")).length;
  assert.equal(p.$("rList").textContent, "雨量預報暫時抓不到：伺服器內部錯誤");
  await p.settle();
  assert.equal(asked(), 1, "not by itself");
  // Another township of the same county
  pickIn(p, "town", "大溪區");
  assert.equal(p.$("rList").textContent, "雨量預報暫時抓不到：伺服器內部錯誤", "it stays until the new answer is in");
  await p.until(() => p.$("place").textContent === "桃園市大溪區");
  assert.equal(p.$("rList").textContent, "雨量預報暫時抓不到：伺服器內部錯誤");
  assert.equal(asked(), 2);
  // Another county and back
  rain = RAIN_PERIODS;
  pickIn(p, "cty", "臺北市"); await p.settle();
  pickIn(p, "cty", "桃園市");
  await p.until(() => rainRows(p).length === 3);
  assert.equal(asked(), 4);
  pickIn(p, "town", "中壢區"); await p.settle();
  assert.equal(asked(), 4, "an answer is kept");
  // From the entry page
  rain = new Error("伺服器內部錯誤");
  p.$("again").click();
  await p.until(() => /內部錯誤/.test(p.$("rList").textContent));
  rain = RAIN_PERIODS;
  p.$("toHome").click(); p.$("goFc").click();
  await p.until(() => rainRows(p).length === 3);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast rain: a failed request is explained and tried again on refresh", async () => {
  let rain = new Error("氣象署的雨量預報暫時讀不到，請稍後再試。");
  const p = await openRain(() => rain);
  assert.match(p.$("rList").textContent, /^雨量預報暫時抓不到：氣象署的雨量預報暫時讀不到/);
  assert.equal(p.$("rCap").textContent, "");
  setVar(p, "rain");
  assert.match(p.$("mMsg").textContent, /雨量預報暫時抓不到/);
  assert.ok(p.$("mLeg").hidden && p.$("mPrev").disabled && p.$("mNext").disabled);
  rain = RAIN_PERIODS;
  p.$("again").click();
  await p.until(() => rainRows(p).length === 3);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: rain has its own periods and CWA's colours", async () => {
  const p = await openRain(RAIN_PERIODS);
  const weatherMenu = [...p.$("mTime").options].map((o) => o.textContent), weatherPick = p.$("mTime").value;
  setVar(p, "rain");
  assert.deepEqual([...p.$("mTime").options].map((o) => o.textContent), ["未來 1 小時 12:00–13:00", "今天白天 08:00–20:00", "今天晚上 20:00–08:00"]);
  assert.match(p.$("mCap").textContent, /12\/24\(四\) 08:00–20:00 · 11:30 發布$/, "starts at the first 12 hours");
  const labels = () => Object.fromEntries([...p.$("tmap").querySelectorAll("g.lab")].map((g) => { const t = [...g.querySelectorAll("text")].map((x) => x.textContent); return [t.at(-1), t.length > 1 ? t[0] : ""]; }));
  const fill = (n) => p.$("tmap").querySelector(`path[data-n="${n}"]`).getAttribute("fill");
  assert.deepEqual([labels()["中壢"], labels()["復興"], labels()["新屋"]], ["", "2–5", "—"], "dry: the name only; no data: a dash");
  assert.notEqual(fill("中壢區"), fill("新屋區"));
  assert.match(p.$("mMsg").textContent, /有 10 個鄉鎮沒有這個時段的雨量資料/);
  const colours = legendColors(p);
  assert.equal(colours.length, 18);
  assert.match(p.$("mLeg").textContent, /^00\.5125/);
  assert.deepEqual([fill("中壢區"), fill("復興區")], [colours[0], colours[3]]);
  assert.ok(!colours.includes(fill("新屋區")), "no data has a colour of its own");
  assert.match([...p.$("tmap").querySelectorAll("g.lab")].find((g) => g.textContent === "中壢").getAttribute("class"), /ink/, "dark letters on white");
  p.$("mNext").click();
  assert.deepEqual([labels()["中壢"], labels()["大溪"]], ["15–20", "≥300"]);
  assert.equal(fill("大溪區"), colours[17]);
  assert.match(p.$("mPick").textContent, /^中壢區12\/24\(四\) 20:00–08:00 最大 15–20 mm · 平均 6–11 mm$/);
  assert.ok(p.$("mNext").disabled);
  // The other items keep their own periods and choice
  setVar(p, "t");
  assert.deepEqual([[...p.$("mTime").options].map((o) => o.textContent), p.$("mTime").value], [weatherMenu, weatherPick]);
  assert.ok(!p.$("mLeg").classList.contains("mm"));
  setVar(p, "rain");
  assert.match(p.$("mCap").textContent, /20:00–08:00/);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The distribution over 桃園市: class 1 everywhere, class 4 east of 121.2; x is 0.001 degrees from 120.9, y 0.001 degrees from 25.2 southwards */
const H_MAP = JSON.parse(readFileSync(new URL("geo/H.json", geoDir)));
const areaOf = (extra) => [{ towns: H_MAP.towns.map((t) => t.n), t: [120.9, 0.001, 25.2, -0.001], d: { 1: "M0 0l700 0 0 700 -700 0z", 4: "M300 0l400 0 0 700 -400 0z" }, ...extra }];
const LAND = { t: [120.8, 0.001, 25.3, -0.001], d: "M0 0l900 0 0 900 -900 0z" }, NO_DATA = "#33414f";
const modeButtons = (p) => [...p.$("mMode").querySelectorAll("button")];

test("forecast map: rain switches between one amount per township and the distribution", async () => {
  const asked = [];
  const hour = { ...RAIN_PERIODS[0], v: Object.fromEntries(H_MAP.towns.map((t) => [t.n, [0, 0, 0, 0]])) }, periods = [hour, ...RAIN_PERIODS.slice(1)];
  const p = await openRain((u) => {
    const full = u.searchParams.has("map"); asked.push(full);
    return full ? { land: LAND, periods: periods.map((x) => ({ ...x, a: areaOf(x === hour ? { none: "M0 0l9 0 0 9z" } : {}) })) } : periods;
  });
  assert.ok(p.$("mMode").hidden, "only for rain");
  setVar(p, "rain");
  assert.ok(!p.$("mMode").hidden);
  assert.deepEqual(modeButtons(p).map((b) => [b.textContent, b.getAttribute("aria-pressed")]), [["各區最大雨量", "true"], ["雨量分布", "false"]]);
  assert.deepEqual(asked, [false], "the distribution is fetched only when it is asked for");
  modeButtons(p)[1].click();
  assert.deepEqual([p.$("mMsg").textContent, ...turns(p, "mLogo")], ["", true]);
  assert.equal(rainRows(p).length, 3, "the amounts stay meanwhile, on the map too");
  assert.match(p.$("tmap").textContent, /2–5復興/);
  await p.until(() => p.$("tmap").querySelector("clipPath"));
  assert.deepEqual(asked, [false, true]);
  // Colours of the classes, clipped to the townships; the layers cover each other from the lowest up
  const layers = [...p.$("tmap").querySelectorAll("defs path")], colours = legendColors(p);
  assert.deepEqual(layers.map((x) => x.getAttribute("fill")), [colours[1], colours[4]]);
  // Below 0.5 mm: white under the layers, in the townships and, fainter, on the land around them
  const around = p.$("tmap").querySelector("g.fld[opacity] path");
  assert.deepEqual([around.getAttribute("d"), around.getAttribute("fill")], [LAND.d, colours[0]]);
  assert.ok([...p.$("tmap").querySelectorAll("path[data-n]")].every((x) => x.getAttribute("fill") === (/中壢|大溪|復興/.test(x.getAttribute("data-n")) ? colours[0] : NO_DATA)));
  assert.ok([...p.$("tmap").querySelectorAll("g.lab")].filter((g) => /中壢|大溪|復興/.test(g.textContent)).every((g) => /ink/.test(g.getAttribute("class"))));
  assert.equal(p.$("tmap").querySelectorAll("clipPath").length, 1);
  assert.match(p.$("tmap").querySelector("clipPath path").getAttribute("d"), /^M.*M/);
  // The place: longitude 120.9 and latitude 25.2 in the map's own units
  const [px, x0, py, y0] = H_MAP.p, m = p.$("tmap").querySelector("defs g").getAttribute("transform").match(/-?[\d.e-]+/g).map(Number);
  assert.ok(Math.abs(m[4] - (px * 120.9 + x0)) < 1e-6 && Math.abs(m[5] - (py * 25.2 + y0)) < 1e-6 && Math.abs(m[0] - px / 1000) < 1e-9 && Math.abs(m[3] + py / 1000) < 1e-9);
  // Names without amounts; the chosen township keeps its outline and its line below the map
  assert.deepEqual([...p.$("tmap").querySelectorAll("g.lab")].filter((g) => /復興|中壢/.test(g.textContent)).map((g) => g.textContent).sort(), ["中壢", "復興"]);
  assert.equal(p.$("tmap").querySelectorAll("path.on").length, 1);
  assert.match(p.$("tmap").getAttribute("aria-label"), /雨量分布地圖$/);
  assert.match(p.$("mPick").textContent, /^中壢區.*最大 <0.5 mm/);
  assert.match(p.$("mLeg").textContent, /顏色是各地的雨量（mm），依氣象署定量降水預報圖的分級重新繪製/);
  mapTap(p, "大溪區");
  await p.until(() => /^大溪區/.test(p.$("mPick").textContent));
  assert.ok(p.$("tmap").querySelector("clipPath"), "stays in this mode for another township");
  p.$("mPrev").click();
  assert.equal(p.$("mMsg").textContent, "深灰色的地方沒有資料。");
  assert.match(p.$("mLeg").textContent, /雷達外延的網格/);
  // Back, and to another item and back: no new request
  modeButtons(p)[0].click();
  assert.equal(p.$("tmap").querySelector("clipPath"), null);
  setVar(p, "t");
  assert.ok(p.$("mMode").hidden);
  setVar(p, "rain");
  modeButtons(p)[1].click();
  assert.ok(p.$("tmap").querySelector("clipPath"));
  assert.deepEqual(asked, [false, true]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: the next hour's rain is an item of its own, in both views", async () => {
  const p = await openRain((u) => (u.searchParams.has("map") ? { land: LAND, periods: RAIN_PERIODS.map((x) => ({ ...x, a: areaOf() })) } : RAIN_PERIODS));
  const steps = () => [p.$("mPrev"), p.$("mNext")];
  assert.deepEqual([...p.$("mVar").options].map((o) => o.textContent), ["天氣狀況", "溫度", "降雨機率", "雨量（mm）", "未來 1 小時雨量", "風勢（m/s）"]);
  setVar(p, "rain");
  const pick = p.$("mTime").value;
  setVar(p, "rain1");
  assert.deepEqual([...p.$("mTime").options].map((o) => o.textContent), ["12:00–13:00"]);
  assert.ok(p.$("mTime").disabled && steps().every((b) => b.hidden), "one period, nothing to choose");
  assert.equal(p.$("mCap").textContent, "累積 12/24(四) 12:00–13:00 · 雷達外延");
  assert.match(p.$("tmap").textContent, /3\.2大溪/);
  assert.match(p.$("tmap").getAttribute("aria-label"), /未來 1 小時預報雨量地圖$/);
  assert.match(p.$("mPick").textContent, /^中壢區12\/24\(四\) 12:00–13:00 最大 0 mm$/);
  assert.ok(!p.$("mMode").hidden);
  modeButtons(p)[1].click();
  await p.until(() => p.$("tmap").querySelector("clipPath"));
  assert.match(p.$("mLeg").textContent, /雷達外延的網格/);
  // The other items keep their own period
  setVar(p, "rain");
  assert.equal(p.$("mTime").value, pick);
  assert.equal(p.$("mTime").options.length, 3, "the hour stays among the rain periods too");
  assert.ok(!p.$("mTime").disabled && steps().every((b) => !b.hidden));
  assert.ok(p.$("tmap").querySelector("clipPath"), "both rain items share the view");
  setVar(p, "wx");
  assert.ok(p.$("mTime").options.length > 1 && !p.$("mTime").disabled);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: a next hour that is over or missing is explained, not replaced by another period", async () => {
  let clock = tpe("2026-12-24T13:00") - 300, periods = RAIN_PERIODS;
  const p = await openRain(() => periods, { now: () => clock });
  const amounts = () => [...p.$("tmap").querySelectorAll("g.lab")].map((g) => g.textContent).filter((t) => /\d/.test(t));
  setVar(p, "rain1");
  assert.deepEqual(amounts(), ["3.2大溪"]);
  // The hour ends with the page left open
  clock = tpe("2026-12-24T13:00") + 100;
  await p.until(() => /已經結束/.test(p.$("mMsg").textContent));
  assert.equal(p.$("mMsg").textContent, "12:00–13:00 的 1 小時預報已經結束，請按右上的 ↻ 更新。");
  assert.deepEqual([amounts(), p.$("mCap").textContent, p.$("mTime").textContent, p.$("mLeg").hidden], [[], "", "—", true]);
  // Asked again: this time without the hour, then with a new one
  periods = RAIN_PERIODS.slice(1);
  p.$("again").click();
  await p.until(() => /目前讀不到/.test(p.$("mMsg").textContent));
  assert.equal(p.$("mMsg").textContent, "未來 1 小時雨量目前讀不到，請過幾分鐘按右上的 ↻ 再看。");
  assert.equal(p.$("mVar").value, "rain1");
  periods = [rainPeriod("radar", "2026-12-24T13:00", "2026-12-24T14:00", RAIN_PERIODS[0].v), ...RAIN_PERIODS.slice(1)];
  p.$("again").click();
  await p.until(() => p.$("mTime").textContent === "13:00–14:00");
  assert.deepEqual(amounts(), ["3.2大溪"]);
  // The request itself fails
  periods = new Error("連線逾時");
  p.$("again").click();
  await p.until(() => /雨量預報暫時抓不到：連線逾時/.test(p.$("mMsg").textContent));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: without the distribution the amounts stay, and pressing the button again asks again", async () => {
  let full = () => new Error("連線逾時");
  const p = await openRain((u) => (u.searchParams.has("map") ? full() : RAIN_PERIODS));
  setVar(p, "rain");
  modeButtons(p)[1].click();
  await p.until(() => /暫時抓不到/.test(p.$("mMsg").textContent));
  assert.equal(p.$("mMsg").textContent, "雨量分布暫時抓不到：連線逾時");
  assert.match(p.$("mLeg").textContent, /數字是區內最大雨量/, "the map still shows the townships' amounts");
  assert.equal(rainRows(p).length, 3);
  full = () => RAIN_PERIODS; // a Worker that does not know map=1 yet, as in the minutes after an update
  modeButtons(p)[1].click();
  await p.until(() => /還沒準備好/.test(p.$("mMsg").textContent));
  full = () => RAIN_PERIODS.map((x) => ({ ...x, a: areaOf() }));
  p.$("again").click();
  await p.until(() => p.$("tmap").querySelector("clipPath"));
  assert.equal(p.$("mMsg").textContent, "有 10 個鄉鎮沒有這個時段的雨量資料（深灰色，標 —）。");
  assert.deepEqual(p.errors, []);
  p.close();
});

const F_TOWNS = JSON.parse(readFileSync(new URL("geo/F.json", geoDir))).towns.map((t) => t.n);
const WEST = ["五股", "蘆洲", "三重", "泰山", "新莊", "板橋", "永和", "中和", "土城", "樹林", "鶯歌"];
const REST = F_TOWNS.map((n) => n.slice(0, 2)).filter((n) => !WEST.includes(n));
/** The forecast page of 新北市 with the same values in every township; two periods */
async function openNewTaipei(town = "") {
  const period = (s, e, hi) => ({ s: `2026-12-${s}:00+08:00`, e: `2026-12-${e}:00+08:00`, wx: "晴", hi, lo: 15, pop: 30, ws: "3", bf: "2", wd: "偏東風" });
  const periods = [period("23T06:00", "23T18:00", 20), period("23T18:00", "24T06:00", 18)];
  const answer = async (u) => {
    if (u.pathname === "/api/rain") return Response.json({ county: "新北市", periods: RAIN_PERIODS.slice(1).map((p) => ({ ...p, v: Object.fromEntries(F_TOWNS.map((n) => [n, [5, 10, 2.1, 5.2]])) })) });
    const res = await newTaipei(u);
    return res && u.pathname === "/api/town" ? Response.json({ ...await res.json(), town: u.searchParams.get("town") || "", towns: F_TOWNS.map((n) => ({ n, lat: 25, lon: 121.4 })) }) : res;
  };
  const p = openPage({ local: { wxPick: { c: "新北市", town } }, now: () => Date.parse("2026-12-24T08:30:00+08:00"), towns: Object.fromEntries(F_TOWNS.map((n) => [n, { code: "1", periods }])), answer });
  await p.until(() => p.$("town").options.length === F_TOWNS.length + 1 && p.$("town").value === town);
  p.$("goFc").click();
  await p.until(() => p.$("tmap").querySelector("path[data-n]") && !p.$("rBox").classList.contains("stale"));
  return p;
}
const mapLabels = (p) => [...p.$("tmap").querySelectorAll("g.lab")].map((g) => [...g.querySelectorAll("text")].at(-1).textContent).sort();
const mapTap = (p, n) => p.$("tmap").querySelector(`path[data-n="${n}"]`).dispatchEvent(new p.w.MouseEvent("click", { bubbles: true }));
const zoomText = (p) => [...p.$("mZoom").querySelectorAll("button")].map((b) => b.textContent);

test("forecast map: the small townships of western 新北市 are one block; tapping it shows them enlarged with their labels", async () => {
  const p = await openNewTaipei();
  assert.equal(REST.length, 18);
  for (const v of ["wx", "t", "pop", "rain", "ws"]) {
    setVar(p, v);
    assert.deepEqual(mapLabels(p), [...REST].sort(), `${v}: the county map labels the others`);
    assert.equal(p.$("tmap").querySelectorAll("path[data-n]").length, F_TOWNS.length, "and still draws all townships");
    assert.equal(p.$("tmap").querySelectorAll("path.in").length, WEST.length);
    assert.deepEqual(zoomText(p), ["放大西側 11 區"]);
    mapTap(p, "板橋區");
    assert.deepEqual(mapLabels(p), [...WEST].sort(), `${v}: the enlarged map labels the block`);
    assert.equal(p.$("tmap").querySelectorAll("path[data-n]").length, WEST.length, "the townships around it cannot be tapped");
    assert.equal(p.$("town").value, "", "the first tap selects nothing");
    assert.deepEqual(zoomText(p), ["‹ 回新北市"]);
    p.$("mZoom").querySelector("button").click();
  }
  // The colours carry the data on the county map too
  setVar(p, "rain");
  assert.ok([...p.$("tmap").querySelectorAll("path.in")].every((x) => x.getAttribute("fill") === legendColors(p)[4]));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("forecast map: the enlarged part stays while its townships, items and periods are chosen, and closes for a place outside it", async () => {
  const p = await openNewTaipei("淡水區");
  setVar(p, "t");
  const county = p.$("tmap").getAttribute("viewBox"), button = p.$("mZoom").querySelector("button");
  button.focus(); button.click();
  assert.equal(p.w.document.activeElement, p.$("mZoom").querySelector("button"), "the keyboard focus stays on the button");
  const [x, y, w, h] = p.$("tmap").getAttribute("viewBox").split(" ").map(Number), [, , W, H] = county.split(" ").map(Number);
  assert.ok(x > 0 && y > 0 && x + w < W && y + h < H && w < W / 2.5, "about three times as large");
  p.$("mNext").click();
  assert.deepEqual(mapLabels(p), [...WEST].sort());
  mapTap(p, "板橋區");
  await p.until(() => p.$("mPick").textContent.startsWith("板橋區"));
  assert.equal(p.$("town").value, "板橋區");
  assert.equal(p.$("tmap").querySelector("path.on").dataset.n, "板橋區");
  pickIn(p, "town", "永和區");
  await p.settle();
  assert.deepEqual([zoomText(p), p.$("tmap").querySelector("path.on").dataset.n], [["‹ 回新北市"], "永和區"]);

  // Back on the county map the selected township keeps its outline and its name, without a value
  p.$("mZoom").querySelector("button").click();
  assert.equal(p.$("tmap").getAttribute("viewBox"), county);
  assert.deepEqual(mapLabels(p), [...REST, "永和"].sort());
  assert.deepEqual([...p.$("tmap").querySelectorAll("g.lab")].filter((g) => g.querySelectorAll("text").length === 1).map((g) => g.textContent), ["永和"]);
  mapTap(p, "永和區");
  assert.deepEqual(zoomText(p), ["‹ 回新北市"], "tapping the selected township enlarges the block too");

  pickIn(p, "town", "淡水區");
  await p.settle();
  assert.deepEqual([p.$("tmap").getAttribute("viewBox"), zoomText(p)], [county, ["放大西側 11 區"]]);
  p.$("mZoom").querySelector("button").click();
  pickIn(p, "cty", "桃園市");
  await p.until(() => p.$("mTitle").textContent === "桃園市各行政區" && !p.$("tmap").classList.contains("wait"));
  assert.deepEqual(zoomText(p), [], "a county without such a part has no button");
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The week from 2026-12-24 06:00 for one township: 14 periods of 12 hours, with rain chances for the first six */
const LAB_NOW = tpe("2026-12-24T12:10"), later = (ms) => new Date(ms + 8 * 36e5).toISOString().slice(0, 19) + "+08:00";
const labWeek = (lo, wind = (i) => ({ wd: "偏北風", ws: String(i % 5 + 1), bf: "2" })) => ({ periods: Array.from({ length: 14 }, (_, i) => {
  const s = tpe("2026-12-24T06:00") + i * 12 * 36e5;
  return { s: later(s), e: later(s + 12 * 36e5), lo: lo + i % 3, hi: lo + 5 + i % 3, wx: "多雲", pop: i < 6 ? i * 10 : null, ...wind(i) };
}) });
const LAB_TOWNS = { "桃園市": { 中壢區: labWeek(10) }, "宜蘭縣": { 蘇澳鎮: labWeek(14, () => ({ wd: "東北風", ws: ">=11", bf: ">=6" })) } };
/** Amounts from every source: the hour, two maps, and models that start before the maps end. v: one amount per township. */
const labRain = (v) => {
  const at = (k, i, x) => { const s = tpe("2026-12-24T08:00") + i * 12 * 36e5; return { k, issued: k === "map" ? "2026-12-24T05:30:00+08:00" : "2026-12-24T02:00:00+08:00", s: later(s), e: later(s + 12 * 36e5), v: v(k, x) }; };
  return { periods: [{ k: "radar", issued: "2026-12-24T12:00:00+08:00", s: "2026-12-24T12:00:00+08:00", e: "2026-12-24T13:00:00+08:00", v: v("radar", [2.5, 2.5, 1, 1]) },
    at("map", 0, [5, 10, 2, 4]), at("map", 1, [0, 0.5, 0, 0.5]), ...[0, 1, 2, 3].map((i) => at("region", i, [30 + i, 30 + i, 9, 9])), ...[4, 5, 6, 7, 8, 9].map((i) => at("globe", i, [i, i, 1, 1]))] };
};
const labAnswer = (rain) => (u) => {
  const c = u.searchParams.get("county");
  if (u.pathname === "/api/towns" && LAB_TOWNS[c]) return Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns: LAB_TOWNS[c] });
  if (u.pathname === "/api/rain") { const r = rain(c); return r instanceof Error ? Response.json({ error: r.message }, { status: 502 }) : Response.json({ county: c, ...r }); }
  return undefined;
};
const both = (c) => labRain((k, x) => (c === "桃園市" ? { 中壢區: x } : { 蘇澳鎮: k === "radar" ? null : x }));
const labRows = (p, i) => [...p.$("labBox").querySelectorAll("section")[i].querySelectorAll(".lr")];
/** What a chart says to a screen reader after the names of the township and the chart; the figures written on it */
const labSay = (p, i) => labRows(p, i).map((r) => r.querySelector("svg")).filter(Boolean).map((x) => x.getAttribute("aria-label").split("：")[1]);
/** The names of the sources of the rain, by the row that they stand above */
const labSources = (p) => labRows(p, 1).map((r) => (r.previousElementSibling?.matches(".from") ? [...r.previousElementSibling.querySelectorAll("text")].map((t) => t.textContent) : []));
/** The bars of a rain chart as [left edge, width, height, rain or not]; the columns of its half days as [left edge, width] */
const labBars = (p, j) => [...labRows(p, 1)[j].querySelectorAll(".wet,.dry")].map((b) => [...["x", "width", "height"].map((k) => +b.getAttribute(k)), b.matches(".wet")]);
const labColumns = (p) => [...p.$("labBox").querySelectorAll("section")[2].querySelectorAll(".days text.d")].flatMap((t, i, L) => {
  const x = +t.getAttribute("x"), half = (+L.at(-1).getAttribute("x") - +L.at(-2).getAttribute("x")) / 2;
  return t.textContent === "凌晨" ? [[x - half / 2, half]] : [[x - half, half], [x, half]];
});
const labFigures = (p, i) => labRows(p, i).map((r) => [...r.querySelectorAll("text.v,text.t")].map((t) => t.textContent));
/** What the rain section shows: hour, week or pop; then the rows of the next hour as [name, width of its bar, amount] */
const showRain = (p, k) => p.$("labBox").querySelector(`[data-rain="${k}"]`).click();
const nextHour = (p) => [...p.$("labBox").querySelectorAll(".hb tr")].map((r) => [r.cells[0].textContent, (r.querySelector("i i") || { style: {} }).style.width || "", r.cells[2].textContent]);
/** The charts are up to date: the time of the data stands beside the buttons */
const labReady = (p) => p.until(() => / 更新$/.test(p.$("labCap").textContent));
const LAB_PICKS = { wxLab: [["桃園市", "中壢區"], ["宜蘭縣", "蘇澳鎮"]] };
async function openLab(options = {}) {
  const p = openPage({ path: "lab", local: LAB_PICKS, now: () => LAB_NOW, answer: labAnswer(both), ...options });
  await labReady(p);
  return p;
}

test("research page: opened by its own address, it loads only what it shows; the entry page comes on request", async () => {
  const p = await openLab({ path: "lab/?v=abc" });
  assert.equal(p.w.location.href, `${base}/lab`);
  assert.deepEqual([p.$("vLab").hidden, p.$("vMain").hidden], [false, true]);
  assert.match(p.w.document.title, /研究/);
  assert.deepEqual(p.requests.filter((u) => u.includes("/api/")).sort(), [`${base}/api/overview`, `${base}/api/radar`,
    `${base}/api/rain?county=宜蘭縣&week=1`, `${base}/api/rain?county=桃園市&week=1`, `${base}/api/towns?county=宜蘭縣`, `${base}/api/towns?county=桃園市`]);
  p.$("labHome").click();
  await p.until(() => p.towns().length === TAOYUAN.length);
  assert.equal(p.w.location.href, `${base}/`);
  assert.deepEqual([p.$("vLab").hidden, p.$("vMain").hidden, p.$("vHome").hidden], [true, false, false]);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The view that is shown, and the links at its end as [words, whether it is the page shown] */
const shownView = (p) => ["vMain", "vLab", "vSources", "vPrivacy"].filter((id) => !p.$(id).hidden).join();
const footLinks = (p) => { const f = p.w.document.querySelector("footer"); assert.equal(f.closest("[hidden]"), null); return [...f.children].map((a) => [a.textContent, a.getAttribute("aria-current") === "page"]); };
const ISSUES = "https://github.com/mjay-atm/meteoron/issues";
const foot = (p, view) => p.w.document.querySelector(`footer [data-go="${view}"]`).click();
const backButton = (p) => p.w.document.querySelector(".doc:not([hidden]) .back");
/** The browser's Back, by itself or from the page's button */
const goBack = async (p, press = () => p.w.history.back()) => { const was = p.w.location.href; press(); await p.until(() => p.w.location.href !== was); };

test("sources and privacy: every page ends with the links to them and to the issues; the way back leads to the page they were opened from, where it was", async () => {
  const p = openPage({ local: { ...LAB_PICKS, wxPick: { c: "桃園市", town: "中壢區" } }, now: () => LAB_NOW, answer: labAnswer(both) });
  const scrolls = []; p.w.scrollTo = (...a) => scrolls.push(a);
  await p.until(() => loaded(p));
  const plain = [["資料來源", false], ["隱私政策", false], ["問題回報", false]];
  assert.deepEqual(footLinks(p), plain);
  // Reports go to a tab of their own, so the page with the problem stays open; the policy names the same place
  for (const a of [p.w.document.querySelector("footer a:last-child"), p.w.document.querySelector(`#vPrivacy a[href="${ISSUES}"]`)]) assert.deepEqual([a.href, a.target, a.rel], [ISSUES, "_blank", "noopener"]);
  p.$("goObs").click();
  assert.deepEqual(footLinks(p), plain);
  Object.defineProperty(p.w, "scrollY", { value: 640, configurable: true });
  foot(p, "privacy");
  assert.deepEqual([shownView(p), p.w.location.href, p.w.document.title, backButton(p).textContent], ["vPrivacy", `${base}/privacy`, "隱私政策 · metéōron", "‹ 返回"]);
  assert.deepEqual(footLinks(p), [["資料來源", false], ["隱私政策", true], ["問題回報", false]]);
  assertNotice(p, "privacy policy");
  foot(p, "sources");
  assert.deepEqual([shownView(p), p.w.location.href, p.w.document.title], ["vSources", `${base}/sources`, "資料來源 · metéōron"]);
  assertNotice(p, "data sources");
  await goBack(p, () => backButton(p).click());
  assert.equal(shownView(p), "vPrivacy");
  scrolls.length = 0;
  await goBack(p, () => backButton(p).click());
  assert.deepEqual([shownView(p), p.w.location.href, p.w.document.title, p.$("vDetail").hidden, p.$("pObs").hidden, scrolls], ["vMain", `${base}/`, "metéōron", false, false, [[0, 640]]]);
  p.$("toHome").click();
  p.$("goLab").click();
  await labReady(p);
  assert.deepEqual(footLinks(p), plain);
  foot(p, "sources");
  await goBack(p);
  assert.deepEqual([shownView(p), p.w.location.href], ["vLab", `${base}/lab`]);
  await goBack(p);
  assert.deepEqual([shownView(p), p.$("vHome").hidden], ["vMain", false]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("sources and privacy: opened by their own address, they ask for no data and no position; the entry page comes on request", async () => {
  for (const [path, view] of [["privacy/?v=abc", "vPrivacy"], ["sources", "vSources"]]) {
    const p = openPage({ path, pos: [24.965, 121.225], version: { page: "a", served: "a" } });
    await p.settle();
    assert.deepEqual([shownView(p), p.w.location.href, backButton(p).textContent], [view, `${base}/${path.split("/")[0]}`, "‹ 入口"]);
    assert.deepEqual(p.requests.map((u) => new URL(u).pathname), ["/version.json"]);
    backButton(p).click();
    await p.until(() => p.$("town").value === "中壢區");
    assert.deepEqual([shownView(p), p.w.location.href], ["vMain", `${base}/`]);
    assert.deepEqual(p.errors, []);
    p.close();
  }
});

test("sources: the page lists exactly the datasets that the Worker reads for it", () => {
  const read = new Set();
  for (const f of readdirSync(new URL("../src/", import.meta.url))) {
    if (["mcp.js", "winds.js"].includes(f)) continue; // the connector, and forecasts that are only kept for a comparison: the page shows nothing of either
    for (const [id] of readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").matchAll(/\b[A-Z]-[A-Z]\d{4}(-\d{3})?\b/g)) if (/-\d{3}$/.test(id) || id.startsWith("M-")) read.add(id);
  }
  const doc = new JSDOM(html.replace(/<script>[^]*<\/script>/, "<script></script>"), { url: base, virtualConsole: new VirtualConsole(), beforeParse() {} }).window.document;
  const listed = new Set();
  // "F-C0035-015、-017" are two codes; "F-C0041-001 到 -008" are all from the one to the other
  for (const [, id, rest] of doc.getElementById("vSources").textContent.matchAll(/([A-Z]-[A-Z]\d{4}(?:-\d{3})?)((?:(?:、| 到 )-\d{3})*)/g)) {
    listed.add(id);
    for (const [, by, n] of rest.matchAll(/(、| 到 )-(\d{3})/g)) for (let i = by === "、" ? +n : +id.slice(-3); i <= +n; i++) listed.add(id.slice(0, -3) + String(i).padStart(3, "0"));
  }
  // The townships' forecasts have every second number: 001 and 003 are the first county's, 005 and 007 the next one's
  const skipped = [...listed].filter((id) => /^F-D0047-0\d[02468]$/.test(id));
  assert.deepEqual([...listed].filter((id) => !skipped.includes(id)).sort(), [...read].sort());
  assert.match(doc.getElementById("vSources").textContent, /AHI-L2-FLDK-ISatSS/);
});

test("privacy: the policy names all that the page stores on the device, and every other host that it loads from", () => {
  const doc = new JSDOM(html.replace(/<script>[^]*<\/script>/, "<script></script>"), { url: base, virtualConsole: new VirtualConsole(), beforeParse() {} }).window.document, policy = doc.getElementById("vPrivacy");
  const keys = [...policy.querySelectorAll("[data-key]")].flatMap((x) => x.dataset.key.split(" "));
  const script = html.slice(html.indexOf("<script>")), used = new Set([...script.matchAll(/['"`](wx[A-Z]\w*)/g)].map((m) => m[1]));
  assert.deepEqual(keys.sort(), [...used].sort());
  assert.doesNotMatch(script, /document\.cookie|indexedDB/);
  assert.deepEqual([...new Set([...doc.head.querySelectorAll("link")].map((x) => new URL(x.href).host))], [new URL(base).host, "fonts.googleapis.com", "fonts.gstatic.com"]);
  assert.match(policy.textContent, /Google Fonts/);
});

test("research page: from the entry page, with any number of townships from any county, which are kept", async () => {
  const p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, now: () => LAB_NOW, answer: labAnswer(both) });
  await p.until(() => p.$("town").value === "中壢區");
  p.$("goLab").click();
  assert.equal(p.w.location.href, `${base}/lab`);
  const tags = () => [...p.$("labTags").querySelectorAll("button[data-n]")].map((b) => b.textContent);
  const list = () => [p.$("labAdd").textContent, p.$("labAdd").getAttribute("aria-expanded"), p.$("labMore").hidden];
  assert.deepEqual(tags(), ["桃園市中壢"], "starts with the township chosen before");
  assert.deepEqual(list(), ["已選 1 區", "false", true], "folded up while something is picked");
  p.$("labAdd").click();
  assert.deepEqual(list(), ["已選 1 區", "true", false]);
  assert.equal(p.$("labCty").options.length, 22);
  pickIn(p, "labCty", "宜蘭縣");
  const town = (n) => [...p.$("labTowns").children].find((b) => b.dataset.n === n);
  await p.until(() => town("蘇澳鎮"));
  town("蘇澳鎮").click(); town("羅東鎮").click();
  assert.deepEqual(tags(), ["桃園市中壢", "宜蘭縣蘇澳", "宜蘭縣羅東"]);
  assert.deepEqual([town("蘇澳鎮").textContent, p.$("labMore").hidden], ["蘇澳", false], "stays open for the next one");
  assert.equal(town("蘇澳鎮").getAttribute("aria-pressed"), "true");
  town("羅東鎮").click();
  await p.until(() => labRows(p, 0).length === 2);
  await labReady(p);
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxLab")), LAB_PICKS.wxLab);
  p.$("labTags").querySelector("button").click();
  assert.deepEqual([tags(), labRows(p, 0).length], [["宜蘭縣蘇澳"], 1]);
  p.$("labDone").click();
  assert.deepEqual(list(), ["已選 1 區", "false", true]);
  p.$("labAdd").click(); p.$("labTags").querySelector("button").click();
  assert.deepEqual([p.$("labAdd").hidden, p.$("labDone").hidden, p.$("labMore").hidden, p.$("labHint").hidden], [true, true, false, false], "with nothing picked the list is all there is");
  pickIn(p, "labCty", "臺中市");
  await p.until(() => town("西區"));
  assert.deepEqual([town("西區").textContent, town("東勢區").textContent], ["西區", "東勢"]);
  pickIn(p, "labCty", "宜蘭縣");
  await p.until(() => town("蘇澳鎮"));
  town("蘇澳鎮").click();
  p.w.history.back();
  await p.until(() => !p.$("vMain").hidden);
  assert.equal(p.$("labF").textContent, "已選 1 區：蘇澳");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: rain takes each period from the first source that has it, and the chances have a chart of their own", async () => {
  const p = await openLab();
  const [first, second] = labRows(p, 1), texts = (el) => [...el.querySelectorAll("svg text")].map((t) => t.textContent);
  assert.deepEqual(labSources(p), [["定量", "區域", "全球模式"], []], "the sources are named once while the rows have the same ones, shortly where two half days are all they have");
  assert.deepEqual([first, second].map((r) => r.querySelectorAll(".cut").length), [2, 2], "a line where the next source takes over");
  assert.ok(texts(second).includes("沒有資料"), "the models end before the week does");
  assert.deepEqual([labFigures(p, 0), labFigures(p, 1), labFigures(p, 2)], [[["2 級"], ["≥6 級"]], [["33"], ["33"]], [["17", "10"], ["21", "14"]]], "the extremes of the week stand at their marks");
  assert.deepEqual([first, second].map((r) => r.querySelector("svg").getAttribute("aria-label")), ["桃園市中壢區降雨：雨量最多 約 33 mm", "宜蘭縣蘇澳鎮降雨：雨量最多 約 33 mm"]);
  // Period by period: the maps, then the regional model although it starts earlier, then the global one, then nothing
  const seen = [];
  for (let i = 0; i < 14; i++) {
    p.$("labNext").click(); seen.push(labSay(p, 1)[0]);
    if (i === 1) assert.equal(p.$("labCap").textContent, "12/24（四）晚上", "the marked period, without hours: those of the rain are others");
    if (i === 1) assert.deepEqual([labFigures(p, 0), labFigures(p, 1), labFigures(p, 2)].map((x) => x[0]), [["2 級 2 m/s"], ["<0.5"], ["16", "10"]], "the figures of the marked period instead, and of its day for temperatures");
  }
  assert.deepEqual([0, 1, 2, 3, 4, 6, 9, 10, 13].map((i) => seen[i]), ["雨量 5–10 mm", "雨量 <0.5 mm", "雨量 約 32 mm", "雨量 約 33 mm", "雨量 約 4 mm", "雨量 約 6 mm", "雨量 約 9 mm", "雨量 —", "雨量 —"]);
  assert.equal(p.$("labNext").disabled, true);
  assert.deepEqual(labSay(p, 0), ["偏北風 4 m/s（2 級）", "東北風 ≥11 m/s（≥6 級）"]);
  assert.deepEqual(labSay(p, 2), ["週三 10–16°C", "週三 14–20°C"]);
  // The chances: the period stays marked, and nothing is shown after the third day
  showRain(p, "pop");
  assert.deepEqual([labSay(p, 1)[0], labFigures(p, 1)[0]], ["機率 —", []]);
  for (let i = 0; i < 10; i++) p.$("labPrev").click();
  assert.deepEqual([labSay(p, 1)[0], labFigures(p, 1)[0]], ["機率 30%", ["30%"]]);
  assert.deepEqual([labRows(p, 1).map((r) => texts(r).includes("沒有預報")), labSources(p)], [[true, false], [[], []]]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: every amount stands in the half day of its middle, and so do the lines between the sources, at any hour", async () => {
  const near = (a, b) => Math.abs(a - b) < .11, night = { ...labWeek(8).periods[0], s: "2026-12-24T00:00:00+08:00", e: "2026-12-24T06:00:00+08:00" };
  const open = (now, periods, rain) => openLab({ local: { wxLab: [["桃園市", "中壢區"]] }, now: () => tpe(now), answer: (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: later(tpe(now) - 3e5), towns: { 中壢區: { periods } } }) : u.pathname === "/api/rain" ? Response.json(rain) : undefined) });
  const last = { k: "map", issued: "2026-12-23T23:30:00+08:00", s: "2026-12-23T20:00:00+08:00", e: "2026-12-24T08:00:00+08:00", v: { 中壢區: [2, 5, 1, 2] } }, rain = both("桃園市");
  const week = labWeek(10).periods;
  /** Every bar in the middle of its column, from column i on, one beside the other */
  const inColumns = (p, i, n) => { const C = labColumns(p), B = labBars(p, 0); assert.equal(B.length, n); B.forEach(([x, w], j) => assert.ok(near(x + w / 2, C[i + j][0] + C[i + j][1] / 2) && w < C[i + j][1], `bar ${j}`)); return C; };
  const day = await open("2026-12-24T12:10", week, rain);
  const C = inColumns(day, 0, 10);
  assert.deepEqual([...labRows(day, 1)[0].querySelectorAll(".cut")].map((l) => C.findIndex(([x]) => near(x, +l.getAttribute("x1")))), [2, 4], "on the borders of the columns");
  day.$("labNext").click(); day.$("labNext").click();
  assert.ok(near(+labRows(day, 1)[0].querySelector(".lsel").getAttribute("x"), C[1][0]), "so is the marked period");
  // By 18:10 the amount of 08:00 to 20:00 is still running, but the forecast begins with the night
  const evening = await open("2026-12-24T18:10", week, rain);
  inColumns(evening, 1, 9);
  // After midnight the night has a column of its own; the amount in it is that of 20:00 to 08:00
  const early = await open("2026-12-24T01:10", [night, ...week], { periods: [last, ...rain.periods] });
  inColumns(early, 0, 11);
  assert.deepEqual([early.$("labBox").querySelectorAll("section")[1].querySelector("text.d").textContent, labSources(early)], ["凌晨", [["定量降水", "區域", "全球模式"]]]);
  early.$("labNext").click();
  assert.equal(labSay(early, 1)[0], "雨量 2–5 mm");
  assert.match(early.$("tip-rain").textContent, /，凌晨那格從昨晚 20:00 算到今天 08:00。/);
  // From 06:00 on it is over, although the amount itself runs until 08:00
  const morning = await open("2026-12-24T06:10", week, { periods: [last, ...rain.periods] });
  inColumns(morning, 0, 10);
  assert.doesNotMatch(morning.$("tip-rain").textContent, /凌晨/);
  // A single half day has room for a short name too, and a row with other sources names its own
  const short = await openLab({ answer: labAnswer((c) => { const r = both(c); return c === "桃園市" ? r : { periods: r.periods.filter((x, i) => x.k !== "map" || i === 1) }; }) });
  assert.deepEqual(labSources(short), [["定量", "區域", "全球模式"], ["定量", "區域模式", "全球模式"]]);
  for (const p of [day, evening, early, morning, short]) { assert.deepEqual(p.errors, []); p.close(); }
});

test("research page: the bars of the rain have one colour, and a figure stands clear of the bars beside its own", async () => {
  const mm = [[.5, 1], [20, 30], [0, .5], [70, 90]], at = (i) => { const s = tpe("2026-12-24T08:00") + i * 12 * 36e5; return { k: "map", issued: "2026-12-24T05:30:00+08:00", s: later(s), e: later(s + 12 * 36e5), v: { 中壢區: [...mm[i], 0, 0] } }; };
  const p = await openLab({ local: { wxLab: [["桃園市", "中壢區"]] }, answer: labAnswer(() => ({ periods: mm.map((_, i) => at(i)) })) });
  const bars = () => labBars(p, 0), figure = () => { const t = labRows(p, 1)[0].querySelector("text.v"); return [t.textContent, +t.getAttribute("y")]; };
  assert.deepEqual(bars().map((b) => b[3]), [true, true, false, true], "under 0.5 mm is a grey line");
  assert.ok(bars()[0][2] < bars()[1][2] && bars()[1][2] < bars()[3][2] && bars()[2][2] === 2, "the height is the amount");
  assert.ok([...labRows(p, 1)[0].querySelectorAll("rect")].every((r) => !r.hasAttribute("stroke")), "none is hollow");
  assert.equal(p.$("labBox").querySelectorAll("#wet").length, 1);
  assert.deepEqual([...labRows(p, 1)[0].querySelectorAll("text[text-anchor=end]")].map((t) => t.textContent), ["50", "0"], "a line at 50 mm once a full bar is more");
  p.$("labNext").click();
  assert.equal(figure()[0], "0.5–1");
  assert.ok(figure()[1] <= 52 - bars()[1][2] - 4, "above the higher bar that it reaches over");
  showRain(p, "pop");
  assert.ok(bars().length === 6 && bars().every((b) => b[3]));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: every section with charts over time has the row of dates, which stand over the days of its charts", async () => {
  let clock = LAB_NOW;
  const p = await openLab({ now: () => clock }), sections = () => [...p.$("labBox").querySelectorAll("section")];
  /** For each section, what stands before the first township: h for the heading, d for the dates */
  const order = () => sections().map((s) => [...s.children].slice(0, [...s.children].findIndex((x) => x.matches(".lr,table"))).map((x) => (x.matches(".lh") ? "h" : x.matches(".days") ? "d" : "")).join(""));
  const dates = () => [...p.$("labBox").querySelectorAll(".days svg")].map((s) => [...s.querySelectorAll("text")].map((t) => t.textContent).join(" "));
  const xs = () => [...p.$("labBox").querySelectorAll(".days")].map((s) => [...s.querySelectorAll("text.d")].map((t) => t.getAttribute("x")).join());
  const WEEK = "今天 12/24 明天 12/25 後天 12/26 週日 12/27 週一 12/28 週二 12/29 週三 12/30", weeks = (...units) => units.map((u) => `${u} ${WEEK}`);
  assert.deepEqual(order(), ["hd", "hd", "hd"], "below the heading of its section");
  assert.deepEqual(dates(), weeks("m/s", "mm", "°C"), "with the unit of the charts");
  assert.equal(new Set(xs()).size, 1, "a day stands in the same place in every section");
  assert.deepEqual([...p.$("labBox").querySelectorAll(".days .now")].map((t) => t.textContent), ["今天", "今天", "今天"]);
  for (const s of sections()) {
    const box = (svg) => svg.getAttribute("viewBox").split(" ")[2], [row, ...charts] = [...s.querySelectorAll(".days svg, .lr svg")];
    assert.ok(charts.length === 2 && charts.every((c) => box(c) === box(row)), "as wide as the charts, so that the days stand over their hours");
  }
  assert.ok([...p.$("labBox").querySelectorAll(".days")].every((x) => x.getAttribute("aria-hidden") === "true"), "not read out");
  showRain(p, "hour");
  assert.deepEqual(order(), ["hd", "h", "hd"], "the next hour has no days");
  showRain(p, "pop");
  assert.deepEqual([order(), dates()], [["hd", "hd", "hd"], weeks("m/s", "%", "°C")]);
  // The columns are whole days, so by the evening today keeps its place and its name; the hours that are over are left empty, not hatched
  const before = xs()[0], X = +before.split(",")[0];
  clock = tpe("2026-12-24T18:10");
  p.$("labAgain").click();
  await labReady(p);
  assert.deepEqual([dates(), xs()[0]], [weeks("m/s", "%", "°C"), before]);
  assert.ok([...labRows(p, 1)[0].querySelectorAll("svg .none")].every((x) => +x.getAttribute("x") > X));
  p.$("labNext").click();
  const mark = labRows(p, 0)[0].querySelector(".lsel");
  assert.ok(Math.abs(+mark.getAttribute("x") - X) < .11, "the night is the second half of its day");
  p.$("labTags").querySelector("button").click();
  assert.deepEqual([order(), dates().length], [["hd", "hd", "hd"], 3], "also with a single township");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: after midnight the rest of the night has a column of its own, named after the hours that are left", async () => {
  const night = (s) => ({ ...labWeek(8).periods[0], s, e: "2026-12-24T06:00:00+08:00" }), towns = { "桃園市": { 中壢區: { periods: [night("2026-12-24T00:00:00+08:00"), ...labWeek(10).periods] } }, "宜蘭縣": { 蘇澳鎮: { periods: [night("2026-12-23T18:00:00+08:00"), ...labWeek(14).periods] } } };
  const p = await openLab({ now: () => tpe("2026-12-24T01:10"), answer: (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: "2026-12-24T01:05:00+08:00", towns: towns[u.searchParams.get("county")] }) : undefined) });
  const dates = [...p.$("labBox").querySelector(".days").querySelectorAll("text")].map((t) => t.textContent);
  assert.deepEqual(dates.slice(0, 7), ["m/s", "凌晨", "今天", "12/24", "明天", "12/25", "後天"], "yesterday is over, so it is not named");
  const X = dayX(p), mark = (i) => { const b = labRows(p, i)[0].querySelector(".lsel"); return [+b.getAttribute("x"), +b.getAttribute("width")]; };
  assert.ok(Math.abs(X[1] - X[0] - (X[2] - X[1]) * .75) < .11, "half as wide as a day");
  const date = p.$("labBox").querySelector(".days text:not(.d):not([text-anchor=end])"), at = (+date.getAttribute("x") - X[0]) / (X[1] - X[0]);
  assert.ok(at > .5 && at < 1 && p.$("labBox").querySelector(".days path"), "the two share their date, on a bracket below both");
  assert.match(p.$("tip-ws").textContent, /晚上 18:00–06:00，凌晨剩下 00:00–06:00。/);
  p.$("labNext").click();
  assert.equal(p.$("labCap").textContent, "12/24（四）凌晨");
  assert.deepEqual(mark(0), mark(2), "the same column in the charts by 12 hours and by day");
  assert.ok(Math.abs(mark(0)[0] + mark(0)[1] / 2 - X[0]) < .11);
  assert.deepEqual([labSay(p, 0), labSay(p, 2)], [["偏北風 1 m/s（2 級）", "偏北風 1 m/s（2 級）"], ["凌晨 8–13°C", "凌晨 8–13°C"]], "also where the forecast still has the whole night");
  p.$("labNext").click();
  assert.equal(p.$("labCap").textContent, "12/24（四）白天", "one step further is the day");
  tapLab(p, 2, 0, X[0]);
  assert.equal(p.$("labCap").textContent, "12/24（四）凌晨", "not a whole day");
  p.$("labNext").click();
  assert.equal(p.$("labCap").textContent, "12/24（四）整天");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: the highest figure of the list stands on a light plate, but only where it matters", async () => {
  const wind = (...bf) => (i) => ({ wd: "偏北風", ws: String([0, 1, 3, 5, 7, 9, 12, 15][bf[i] || 2]), bf: String(bf[i] || 2) });
  const show = async (winds, mm) => {
    const names = LAB_THREE.slice(0, winds.length), towns = Object.fromEntries(names.map((n, i) => [n, labWeek(10, wind(...winds[i]))]));
    const at = (i, k) => { const s = tpe("2026-12-24T08:00") + i * 12 * 36e5; return { k, issued: "2026-12-24T05:30:00+08:00", s: later(s), e: later(s + 12 * 36e5), v: Object.fromEntries(names.map((n, j) => [n, mm[j][i]])) }; };
    const p = await openLab({ local: { wxLab: names.map((n) => ["桃園市", n]) }, answer: (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns }) : u.pathname === "/api/rain" ? Response.json({ periods: [at(0, "map"), at(1, "map"), at(2, "region")] }) : undefined) });
    return { p, plates: (i) => labRows(p, i).map((r) => [r.querySelectorAll(".plate").length, r.querySelector("text.key")?.textContent ?? ""]) };
  };
  const dry = [0, .5, 0, .5], none = [0, ""];
  // Level 6 and 7 in the week; the most rain twice in the same class, once from a map and once from a model
  const a = await show([[2, 6], [2, 3, 7], [2, 2]], [[dry, [20, 30, 9, 14], dry], [dry, dry, [23, 23, 9, 9]], [[10, 15, 2, 4], dry, dry]]);
  assert.deepEqual(a.plates(0), [none, [1, "7 級"], none], "the strongest wind of the list alone");
  assert.deepEqual(a.plates(1), [[1, "20–30"], [1, "23"], none], "both of the highest class");
  assert.deepEqual(a.plates(2), [none, none, none], "never at temperatures");
  a.p.$("labNext").click(); a.p.$("labNext").click();
  assert.deepEqual([a.plates(0), a.plates(1)[0]], [[[1, "6 級 12 m/s"], none, none], [1, "20–30"]], "for a marked period, its own highest");
  showRain(a.p, "pop");
  assert.deepEqual(a.plates(1), [none, none, none], "a chance of 10% is none to notice");
  a.p.close();
  // A calm week: level 5 and less than 10 mm
  const b = await show([[5, 3], [4, 2]], [[[5, 10, 2, 4], dry, dry], [dry, dry, [9, 9, 2, 2]]]);
  assert.deepEqual([b.plates(0), b.plates(1), labFigures(b.p, 0), labFigures(b.p, 1)], [[none, none], [none, none], [["5 級"], ["4 級"]], [["5–10"], ["9"]]], "the figures are there, without a plate");
  showRain(b.p, "pop");
  assert.deepEqual(b.plates(1), [[1, "50%"], [1, "50%"]], "from 50% on");
  assert.deepEqual([a.p.errors, b.p.errors], [[], []]);
  b.p.close();
});

/** A page with one township per list of [lowest, highest] by period, from 2026-12-24 06:00 on; null leaves the period out */
const LAB_THREE = ["中壢區", "新屋區", "大溪區"];
const openTemps = (lists, options) => {
  const town = (L) => ({ periods: labWeek(0).periods.flatMap((x, i) => (L[i] ? [{ ...x, lo: L[i][0], hi: L[i][1] }] : [])) });
  const towns = Object.fromEntries(lists.map((L, i) => [LAB_THREE[i], town(L)]));
  return openLab({ local: { wxLab: lists.map((_, i) => ["桃園市", LAB_THREE[i]]) }, answer: (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns }) : undefined), ...options });
};
/** A temperature chart: its capsules as [x of the middle, top, bottom], its figures as [x, y, text], the figures of its scale, and the pieces of the fill as corners "x y" */
const temps = (p, j) => {
  const r = labRows(p, 2)[j], n = (el, k) => +el.getAttribute(k);
  return { caps: [...r.querySelectorAll('rect[fill="url(#caps)"]')].map((c) => [+(n(c, "x") + n(c, "width") / 2).toFixed(1), n(c, "y"), +(n(c, "y") + n(c, "height")).toFixed(1)]),
    figures: [...r.querySelectorAll("text.t")].map((t) => [n(t, "x"), n(t, "y"), t.textContent]), scale: [...r.querySelectorAll("text[text-anchor=end]")].map((t) => t.textContent),
    fill: [...r.querySelectorAll(".fill")].flatMap((f) => f.getAttribute("d").split("Z").slice(0, -1).map((d) => d.slice(1).split("L"))),
    lines: [...r.querySelectorAll(".tl")].map((l) => l.getAttribute("d").split("M").slice(1).map((d) => d.split("L").length)), none: r.querySelectorAll(".none").length, height: n(r.querySelector("svg"), "height") };
};
const dayX = (p) => [...p.$("labBox").querySelectorAll("section")[2].querySelectorAll(".days text.d")].map((t) => +t.getAttribute("x"));
/** Touches chart i of township j at x; charts start at 0 here */
const tapLab = (p, i, j, x) => { const svg = labRows(p, i)[j].querySelector("svg"); for (const type of ["pointerdown", "pointerup"]) { const e = new p.w.Event(type, { bubbles: true }); Object.assign(e, { clientX: x, pointerType: "touch", isPrimary: true }); svg.dispatchEvent(e); } };

test("research page: a capsule per day from its lowest to its highest temperature, on one scale; the week's extremes stand at their marks", async () => {
  // By day: 12–20, 8–18, 12–26, 12–26, 12–20, 20–20, 12–20; the night counts with the day before it
  const a = [[14, 20], [12, 16], [12, 18], [8, 14], [14, 26], [12, 16], [14, 26], [12, 16], [14, 20], [12, 16], [20, 20], [20, 20], [14, 20], [12, 16]];
  const p = await openTemps([a, Array(14).fill([12, 20])]), X = dayX(p), [first, second] = [temps(p, 0), temps(p, 1)];
  assert.deepEqual(first.caps.map((c) => c[0]), X, "in the middle of the days");
  assert.ok(X.every((x, i) => !i || Math.abs(x - X[i-1] - (X[1] - X[0])) < .11), "columns equally wide");
  assert.deepEqual(first.caps[0], second.caps[0], "the same temperatures at the same height in every row");
  assert.ok(first.caps[2][1] < first.caps[0][1] && first.caps[1][2] > first.caps[0][2]);
  assert.equal(+(first.caps[5][2] - first.caps[5][1]).toFixed(1), 4, "a dot where the lowest is the highest");
  assert.deepEqual(first.figures.map((f) => [f[0], f[2]]), [[X[2], "26"], [X[1], "8"]], "equal days: the earliest");
  assert.ok(first.figures[0][1] < first.caps[2][1] && first.figures[1][1] > first.caps[1][2] + 9, "above and below the capsule");
  assert.deepEqual([first.lines, first.none, first.scale], [[[7], [7]], 0, ["25°", "10°"]]);
  assert.equal(p.$("labBox").querySelectorAll("#caps").length, 1);
  // The fill: a piece from each day to the next, its corners on the two lines, in the colours of the capsules and under everything else
  const row = labRows(p, 2)[0], [hi, lo] = [...row.querySelectorAll(".tl")].map((l) => l.getAttribute("d").slice(1).split("L"));
  assert.deepEqual(first.fill, X.slice(1).map((_, i) => [hi[i], hi[i+1], lo[i+1], lo[i]]));
  assert.equal(row.querySelector(".fill").getAttribute("fill"), "url(#caps)");
  assert.ok(row.querySelector(".fill").nextElementSibling.matches(".gr") && row.querySelector(".lsel").nextElementSibling.matches(".fill"), "over the marked day, under the lines and the capsules");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: a tap on a temperature chart marks the whole day; the charts by 12 hours mark its first half, and go on by halves once they are tapped", async () => {
  const p = await openTemps([Array.from({ length: 14 }, (_, i) => [10 + i % 3, 15 + i]), Array(14).fill([12, 20])]), X = dayX(p), cap = () => p.$("labCap").textContent;
  const mark = (i) => { const b = labRows(p, i)[0].querySelector(".lsel"); return [+b.getAttribute("x"), +b.getAttribute("width")]; };
  assert.deepEqual(labFigures(p, 2), [["28", "10"], ["20", "12"]]);
  tapLab(p, 2, 1, X[2]);
  assert.equal(cap(), "12/26（六）整天");
  assert.deepEqual([labFigures(p, 2), labSay(p, 2)], [[["20", "11"], ["20", "12"]], ["後天 11–20°C", "後天 12–20°C"]]);
  assert.ok(Math.abs(mark(2)[0] + mark(2)[1] / 2 - X[2]) < .11, "the column of the day");
  const wind = mark(0);
  assert.ok(wind[1] > 0 && wind[1] < mark(2)[1]);
  assert.ok(Math.abs(wind[0] + wind[1] - X[2]) < .11, "the first half of it");
  p.$("labNext").click();
  assert.deepEqual([cap(), labFigures(p, 2)[0]], ["12/27（日）整天", ["22", "10"]], "the buttons go by day");
  assert.ok(Math.abs(mark(0)[0] - wind[0] - (X[3] - X[2])) < .11, "to the same half in the charts by 12 hours");
  p.$("labPrev").click();
  tapLab(p, 0, 0, X[2] + 5);
  assert.deepEqual([cap(), labFigures(p, 2)], ["12/26（六）晚上", [["20", "11"], ["20", "12"]]], "half a day further the figures of the day stay");
  p.$("labNext").click();
  assert.equal(cap(), "12/27（日）白天", "and the buttons go by halves");
  p.$("labNext").click();
  tapLab(p, 2, 0, X[3]);
  assert.match(cap(), /更新$/, "a second tap on the day lets go, whichever half is marked");
  assert.deepEqual([labFigures(p, 2), mark(2)], [[["28", "10"], ["20", "12"]], [0, 0]]);
  tapLab(p, 0, 0, 357);
  assert.deepEqual([cap(), labSay(p, 2)[0]], ["12/30（三）晚上", "週三 10–28°C"], "a tap on the wind marks the day of that night");
  assert.deepEqual(p.errors, []);
  p.close();
});

/** The mouse over chart i of the first township at x, and pressed there; without i it leaves the charts */
const mouseLab = (p, i, x, press = false) => {
  const send = (el, type, bubbles = true) => el.dispatchEvent(Object.assign(new p.w.Event(type, { bubbles }), { clientX: x, pointerType: "mouse", isPrimary: true }));
  if (i === undefined) return send(p.$("labBox"), "pointerleave", false);
  for (const type of press ? ["pointermove", "pointerdown", "pointerup"] : ["pointermove"]) send(labRows(p, i)[0].querySelector("svg"), type);
};

test("research page: a chosen period stays while the mouse passes over the charts, whichever way it was chosen; without one the mouse previews", async () => {
  let now = LAB_NOW;
  const p = await openTemps([Array.from({ length: 14 }, (_, i) => [10 + i % 3, 15 + i])], { now: () => now }), X = dayX(p), cap = () => p.$("labCap").textContent;
  /** The row at the top, the figures and the marked columns of wind and temperature */
  const shown = () => [cap(), ...[0, 2].flatMap((i) => [labFigures(p, i)[0], labRows(p, i)[0].querySelector(".lsel").getAttribute("x")])];
  /** The same with the mouse on the wind of day d, on its temperature, and after it has left */
  const pass = (d) => [[0, X[d] - 5], [2, X[d]], []].map((at) => { mouseLab(p, ...at); return shown(); });
  const stays = (text, why) => { const now = shown(); assert.equal(now[0], text, why); assert.deepEqual(pass(5), [now, now, now], why); };
  const none = shown();
  assert.deepEqual(pass(2).map((x) => x[0]), ["12/26（六）白天", "12/26（六）整天", none[0]]);
  assert.deepEqual(shown(), none, "a preview goes with the mouse");
  p.$("labNext").click(); p.$("labNext").click();
  stays("12/25（五）整天", "chosen with the buttons, by day");
  p.$("labNext").click();
  stays("12/26（六）整天", "and they go on from there");
  mouseLab(p, 0, X[3] - 5, true);
  stays("12/27（日）白天", "clicked");
  p.$("labNext").click();
  stays("12/27（日）晚上", "chosen with the buttons, by halves");
  mouseLab(p, 0, X[3] + 5, true);
  assert.deepEqual(shown(), none, "a click on the chosen one lets go");
  mouseLab(p, 0, X[1] - 5);
  assert.equal(cap(), "12/25（五）白天", "and the mouse previews again");
  mouseLab(p, 0, X[1] - 5, true);
  stays("12/25（五）白天", "a click on the period in the preview chooses it");
  mouseLab(p, 0, X[1] - 5, true); mouseLab(p, 0, X[2] - 5);
  p.$("labNext").click();
  stays("12/26（六）晚上", "chosen from the keyboard while the mouse is on a chart");
  tapLab(p, 2, 0, X[3]);
  labRows(p, 2)[0].querySelector("svg").dispatchEvent(Object.assign(new p.w.Event("pointermove", { bubbles: true }), { clientX: X[4], pointerType: "touch", isPrimary: true }));
  stays("12/28（一）整天", "chosen with a finger");
  // The chosen day is over: the mouse previews again
  now = tpe("2026-12-29T12:10"); p.$("labAgain").click();
  await labReady(p);
  mouseLab(p, 2, dayX(p)[1]);
  assert.equal(cap(), "12/30（三）整天");
  mouseLab(p);
  assert.match(cap(), /更新$/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: the row at the top names the period or the whole day, whichever the block in view shows, and its buttons go by the same", async () => {
  const p = await openTemps([Array.from({ length: 13 }, (_, i) => [10, 15 + i])]), X = dayX(p), top = () => [p.$("labCap").textContent, p.$("labPrev").getAttribute("aria-label"), p.$("labNext").getAttribute("aria-label")];
  // The blocks are 300, 320 and 400 px high, the first one below the row at the top (48 px) until the page is scrolled; the middle of the screen is at 398 px
  let y = 0; const tops = [48, 348, 668, 1068];
  p.w.innerHeight = 748;
  p.w.Element.prototype.getBoundingClientRect = function () { const i = [...p.$("labBox").children].indexOf(this), [a, b] = this.id === "labBar" ? [0, 48] : i < 0 ? [0, 0] : [tops[i] - y, tops[i+1] - y]; return { left: 0, right: 0, width: 0, top: a, bottom: b, height: b - a }; };
  const scroll = (to) => new Promise((done) => { y = to; p.w.dispatchEvent(new p.w.Event("scroll")); p.w.requestAnimationFrame(() => done()); });
  const halves = ["上一個時段", "下一個時段"], days = ["前一天", "後一天"];
  p.$("labNext").click(); p.$("labNext").click();
  assert.deepEqual(top(), ["12/24（四）晚上", ...halves]);
  await scroll(300);
  assert.deepEqual(top(), ["12/24（四）整天", ...days], "temperatures in the middle of the screen");
  await scroll(0);
  assert.deepEqual(top(), ["12/24（四）晚上", ...halves], "scrolling alone does not change what is marked");
  await scroll(300);
  p.$("labNext").click();
  assert.equal(top()[0], "12/25（五）整天");
  await scroll(0);
  assert.equal(top()[0], "12/25（五）白天", "another day begins with its first half");
  // The last day has no night in this forecast
  await scroll(300);
  for (let i = 0; i < 4; i++) p.$("labNext").click();
  assert.deepEqual([top()[0], p.$("labNext").disabled], ["12/29（二）整天", false]);
  p.$("labNext").click();
  assert.deepEqual([top()[0], p.$("labNext").disabled, labSay(p, 2)], ["12/30（三）白天", true, ["週三 10–27°C"]], "a day with one half only is named after it");
  // A touch chooses its block, until less than half of that is in view
  await scroll(200);
  assert.equal(top()[1], halves[0], "the rain is in the middle");
  tapLab(p, 2, 0, X[1]);
  await scroll(190);
  assert.equal(top()[0], "12/25（五）整天");
  await scroll(100);
  assert.equal(top()[0], "12/25（五）白天");
  // The next hour has no periods: the block nearest to the middle
  await scroll(150);
  showRain(p, "hour");
  assert.deepEqual(top(), ["12/25（五）整天", ...days]);
  await scroll(20);
  assert.deepEqual(top(), ["12/25（五）白天", ...halves]);
  tapLab(p, 0, 0, X[1] - 5);
  assert.match(top()[0], /更新$/);
  await scroll(300);
  assert.match(top()[0], /更新$/, "nothing is marked");
  p.$("labNext").click();
  assert.deepEqual([top()[0], p.$("labPrev").disabled], ["12/24（四）整天", true]);
  assert.deepEqual(p.errors, []);
  p.close();
  // By the evening today has its night only
  const q = await openTemps([Array(14).fill([12, 20])], { now: () => tpe("2026-12-24T18:10") });
  tapLab(q, 2, 0, X[0]);
  assert.equal(q.$("labCap").textContent, "12/24（四）晚上");
  q.$("labNext").click();
  assert.equal(q.$("labCap").textContent, "12/25（五）整天");
  assert.deepEqual(q.errors, []);
  q.close();
});

test("research page: days without a temperature are hatched, and one value alone is a dot with its own figure", async () => {
  const full = Array(14).fill([12, 20]), a = [...full];
  a[2] = a[3] = a[6] = a[7] = null; a[8] = a[9] = [null, 24]; a[12] = a[13] = [9, null];
  const p = await openTemps([a, full, []]), one = temps(p, 0), X = dayX(p);
  assert.deepEqual([one.caps.length, one.none, one.lines], [5, 2, [[1, 1, 2], [1, 1, 2]]], "the lines stop where a day or its value is missing");
  assert.deepEqual([one.fill.length, labRows(p, 2)[0].querySelectorAll(".fill").length, temps(p, 1).fill.length], [0, 0, 6], "nothing is filled beside a day without both temperatures");
  assert.deepEqual(one.figures.map((f) => [f[0], f[2]]), [[X[4], "24"], [X[6], "9"]]);
  assert.match(labSay(p, 2)[0], /^今天 12–20°C、後天 12–20°C、週一 最高 24°C、週二 12–20°C、週三 最低 9°C$/);
  tapLab(p, 2, 1, X[4]);
  assert.deepEqual([labFigures(p, 2)[0], labSay(p, 2)], [["24"], ["週一 最高 24°C", "週一 12–20°C"]]);
  tapLab(p, 2, 1, X[1]);
  assert.deepEqual([labFigures(p, 2)[0], labSay(p, 2)], [[], ["—", "明天 12–20°C"]]);
  assert.match(labRows(p, 2)[2].textContent, /沒有大溪區的預報資料/);
  assert.deepEqual(p.errors, []);
  p.close();
  // Only the night of the first day is left
  const q = await openTemps([full.map((v, i) => (i === 1 ? [11, 14] : v))], { now: () => tpe("2026-12-24T18:10") });
  assert.match(labSay(q, 2)[0], /^今天 11–14°C、明天 12–20°C/);
  assert.deepEqual([temps(q, 0).caps.length, temps(q, 0).none], [7, 0]);
  q.close();
});

test("research page: the scale of the temperatures follows the forecast, and the rows grow for a wide one", async () => {
  const flat = (lo, hi) => Array(14).fill([lo, hi]), shown = async (...lists) => { const p = await openTemps(lists), t = temps(p, 0); assert.deepEqual(p.errors, []); p.close(); return t; };
  const [mild, summer, narrow, wide] = [await shown(flat(14, 27)), await shown(flat(26, 36), flat(24, 33)), await shown(flat(21, 23)), await shown(flat(-7, 3), flat(17, 28))];
  assert.deepEqual([mild, summer, narrow, wide].map((t) => t.scale), [["25°", "15°"], ["35°", "25°"], ["25°", "20°"], ["25°", "-5°"]]);
  assert.deepEqual([mild, summer, narrow].map((t) => t.height), [74, 74, 74]);
  assert.ok(wide.height > 100 && wide.caps[0][2] - wide.caps[0][1] >= 23, "a degree never gets less than 2.4 px");
  for (const t of [mild, summer, narrow, wide]) assert.ok(t.figures.every(([, y]) => y >= 10 && y <= t.height), "the figures stay inside the row");
});

test("research page: the next hour is a bar per township, in proportion to the largest in the list", async () => {
  let mm = { 中壢區: [2, 2, 1, 1], 桃園區: [.5, .5, .1, .1], 蘇澳鎮: null };
  const towns = { "桃園市": { 中壢區: labWeek(10), 桃園區: labWeek(10) }, "宜蘭縣": { 蘇澳鎮: labWeek(14) } };
  const answer = (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns: towns[u.searchParams.get("county")] }) : u.pathname === "/api/rain" ? Response.json(labRain((k, x) => (k === "radar" ? mm : { 中壢區: x, 桃園區: x, 蘇澳鎮: x }))) : undefined);
  const p = await openLab({ local: { wxLab: [["桃園市", "中壢區"], ["桃園市", "桃園區"], ["宜蘭縣", "蘇澳鎮"]] }, answer });
  const buttons = () => [...p.$("labBox").querySelectorAll("[data-rain]")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);
  assert.deepEqual(buttons(), [["未來1小時", "false"], ["未來一週", "true"], ["機率", "false"]], "opens on the week");
  showRain(p, "hour");
  assert.deepEqual(buttons().map((b) => b[1]), ["true", "false", "false"]);
  assert.deepEqual(nextHour(p), [["中壢", "100%", "2 mm"], ["桃園", "25%", "0.5 mm"], ["蘇澳", "", "沒有資料"]], "no data is not 0");
  assert.deepEqual([...p.$("labBox").querySelectorAll(".hb i i")].map((i) => /background:\s*(#\w+)/.exec(i.getAttribute("style"))[1]), ["#03c8ff", "#c2c2c2"], "in the colour of the class");
  assert.equal(p.$("labBox").querySelectorAll("section")[1].querySelector(".cap").textContent, "12:00–13:00");
  p.$("labNext").click();
  assert.deepEqual([labRows(p, 1).length, labSay(p, 0).length], [0, 3], "the marked period is for the charts over time");
  p.$("labTags").querySelector("button").click();
  assert.deepEqual(nextHour(p).map((r) => r[1]), ["100%", ""], "the scale follows the list");
  mm = { 桃園區: [0, 0, 0, 0], 蘇澳鎮: [0, 0, 0, 0] };
  p.$("labAgain").click();
  await p.until(() => nextHour(p)[1][2] === "0 mm");
  assert.deepEqual(nextHour(p), [["桃園", "", "0 mm"], ["蘇澳", "", "0 mm"]], "no bar is full when nothing falls");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: explanations open from the info buttons and stay open while the page is redrawn", async () => {
  const p = await openLab(), button = (k) => p.$("labBox").querySelector(`[data-tip="${k}"]`), panel = (k) => p.$(`tip-${k}`);
  assert.deepEqual(["ws", "rain"].map((k) => [panel(k).hidden, button(k).getAttribute("aria-expanded"), button(k).getAttribute("aria-label")]), [[true, "false", "風勢圖的說明"], [true, "false", "降雨圖的說明"]]);
  button("rain").click();
  const key = panel("rain").textContent;
  assert.match(key, /每 12 小時一段：白天 08:00–20:00，晚上 20:00–08:00。時間解析度 各產品不同：區域、全球模式：6 小時一筆，合成 12 小時定量降水：12 小時一張圖風勢、溫度、機率：12 小時一筆，同一格比雨量早 2 小時/);
  assert.match(key, /3 公里區域模式（12\/24 02:00 起算）、約 25 公里全球模式（12\/24 02:00 起算），是計算結果，不是鄉鎮預報/);
  assert.doesNotMatch(key, /實心|空心/);
  assert.match(panel("ws").textContent, /^平均風 每 12 小時一筆：白天 06:00–18:00，晚上 18:00–06:00。箭頭指向風吹去的方向。5 級以下6 級7 級8 級以上一週預報最高只寫「≥6 級」，圖上用 6 級的顏色。特報燈號 /, "every group of levels, also those that this forecast never writes");
  assert.equal(new Set([...panel("ws").querySelectorAll(".marks svg")].map((x) => x.innerHTML)).size, 4, "each with its own mark");
  assert.equal(panel("t").textContent, "溫度 每 12 小時一筆：白天 06:00–18:00，晚上 18:00–06:00。所以一天的最低和最高從 06:00 算到隔天 06:00。");
  assert.doesNotMatch(p.$("labBox").textContent, /讀不到/);
  p.$("labAgain").click();
  await labReady(p);
  assert.deepEqual(["ws", "rain"].map((k) => [panel(k).hidden, button(k).getAttribute("aria-expanded")]), [[true, "false"], [false, "true"]]);
  showRain(p, "pop");
  assert.match(panel("rain").textContent, /^機率 每 12 小時一筆：白天 06:00–18:00，晚上 18:00–06:00。只到 12\/27（日）06:00/, "the panel speaks of what is shown");
  showRain(p, "hour");
  assert.match(panel("rain").textContent, /QPESUMS.*顏色依雨量分級（mm）.*不要相加.*300$/);
  assert.equal(panel("rain").querySelectorAll(".legend.mm i").length, 18, "with the key of the colours");
  assert.equal(panel("rain").hidden, false);
  button("rain").click();
  assert.equal(panel("rain").hidden, true);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: names go without their suffix, except such as 西區; the county stands with a name only where two rows then share it", async () => {
  const same = { "臺中市": { 東勢區: labWeek(10), 西區: labWeek(9) }, "雲林縣": { 東勢鄉: labWeek(12) } };
  const answer = (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns: same[u.searchParams.get("county")] }) : u.pathname === "/api/rain" ? Response.json(labRain((k, x) => ({ 東勢區: x, 東勢鄉: x, 西區: x }))) : undefined);
  const p = await openLab({ local: { wxLab: [["臺中市", "東勢區"], ["雲林縣", "東勢鄉"], ["臺中市", "西區"]] }, answer });
  assert.deepEqual(labRows(p, 0).map((r) => { const b = r.querySelector("b"), c = b.querySelector("small"); return [c ? c.textContent : "", b.lastChild.textContent]; }), [["臺中", "東勢"], ["雲林", "東勢"], ["", "西區"]]);
  assert.match(labRows(p, 0)[1].querySelector("svg").getAttribute("aria-label"), /^雲林縣東勢鄉風勢：/, "screen readers get the full name");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("research page: a source that cannot be read is named, and a failed request leaves the other charts", async () => {
  let rain = () => labRain((k, x) => ({ 中壢區: x, 蘇澳鎮: x }));
  const p = await openLab({ answer: labAnswer((c) => rain(c)) });
  const notes = () => [...p.$("labBox").querySelectorAll("section > .cap")].map((x) => x.textContent);
  assert.deepEqual(notes(), []);
  rain = (c) => { const r = both(c); return { periods: r.periods.filter((x) => x.k === "region") }; };
  p.$("labAgain").click();
  await p.until(() => notes().length === 1);
  assert.deepEqual(notes(), ["目前讀不到定量降水預報、約 25 公里全球模式。"], "in view without opening the panel");
  p.$("labNext").click();
  assert.equal(labSay(p, 1)[0], "雨量 約 30 mm", "the regional model fills the maps' hours");
  showRain(p, "hour");
  assert.deepEqual(nextHour(p), [["中壢", "", "沒有資料"], ["蘇澳", "", "沒有資料"]], "no next hour");
  p.close();
  const q = await openLab({ answer: labAnswer(() => new Error("測試")) });
  assert.equal(q.$("labErr").textContent, "所選縣市的雨量預報暫時抓不到：測試。", "one sentence for both counties");
  assert.deepEqual(labRows(q, 2).map((r) => r.querySelector("svg").getAttribute("aria-label")), ["桃園市中壢區溫度：今天 10–16°C、明天 10–17°C、後天 11–17°C、週日 10–16°C、週一 10–17°C、週二 11–17°C、週三 10–16°C", "宜蘭縣蘇澳鎮溫度：今天 14–20°C、明天 14–21°C、後天 15–21°C、週日 14–20°C、週一 14–21°C、週二 15–21°C、週三 14–20°C"]);
  assert.ok(labRows(q, 1).every((r) => [...r.querySelectorAll("text")].some((t) => t.textContent === "暫時抓不到")));
  assert.deepEqual([...p.errors, ...q.errors], []);
  q.close();
});

test("research page: what failed is said once, with the counties it failed for", async () => {
  const wxLab = [...LAB_PICKS.wxLab, ["桃園市", "大溪區"], ["臺北市", "北投區"]], bad = { 桃園市: "伺服器內部錯誤", 宜蘭縣: "伺服器內部錯誤" };
  const answer = (u) => {
    const c = u.searchParams.get("county");
    if (u.pathname === "/api/rain" && bad[c]) return Response.json({ error: bad[c] }, { status: 500 });
    if (u.pathname === "/api/towns" && c === "臺北市") return Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns: { 北投區: labWeek(12) } });
    return labAnswer(() => labRain((k, x) => ({ 北投區: x })))(u);
  };
  const p = await openLab({ local: { wxLab }, answer });
  assert.equal(p.$("labErr").textContent, "桃園市、宜蘭縣的雨量預報暫時抓不到：伺服器內部錯誤。", "a county with two townships is named once");
  bad.宜蘭縣 = "氣象署的雨量預報暫時讀不到，請稍後再試。";
  p.$("labAgain").click();
  await p.until(() => /試/.test(p.$("labErr").textContent));
  await labReady(p);
  assert.equal(p.$("labErr").textContent, "桃園市的雨量預報暫時抓不到：伺服器內部錯誤。宜蘭縣的雨量預報暫時抓不到：氣象署的雨量預報暫時讀不到，請稍後再試。");
  delete bad.宜蘭縣; delete bad.桃園市;
  p.$("labAgain").click();
  await p.until(() => p.$("labErr").hidden);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** /api/overview with strong wind warnings: by county, a list of [lamp, ...townships], or null where CWA names no township */
const galeAnswer = (s, e, counties, sources = { warnings: true }) => Response.json({ fetched: "2026-12-24T12:00:00+08:00", sources, warnText: {}, counties: Object.fromEntries(["桃園市", "宜蘭縣", "臺北市"].map((c) => [c, { periods: [], warnings: counties[c] === undefined ? [] : [
  { name: "低溫特報", start: s, end: e, lamp: "紅色", levels: [{ lamp: "紅色", start: s, end: e, towns: LAB_THREE }] },
  { name: "陸上強風特報", start: s, end: e, ...(counties[c] && { lamp: counties[c][0][0], levels: counties[c].map(([lamp, ...towns]) => ({ lamp, start: s, end: e, towns })) }) }] }])) });
const withGales = (overview) => { const rest = labAnswer(both); return (u) => (u.pathname === "/api/overview" ? overview() : rest(u)); };
/** The lamps of the wind chart by row: [colour, left edge, width, its name and whether that stands inside, what is written beside it], or null */
const labLamps = (p) => labRows(p, 0).map((r) => { const b = r.querySelector("rect.lamp"), t = r.querySelector("text.on,text.by"); return b && [b.classList[1], +b.getAttribute("x"), +b.getAttribute("width"), t.textContent, t.matches(".on"), r.querySelector("text.gale")?.textContent ?? ""]; });
const windNotes = (p) => [...p.$("labBox").querySelector("section").querySelectorAll(":scope > .cap")].map((x) => x.textContent);

test("research page: the strong wind warning is a bar over its hours with the township's own lamp, in the wind chart alone", async () => {
  const near = (a, b) => Math.abs(a - b) < .11, wxLab = [["桃園市", "大溪區"], ["桃園市", "中壢區"], ["宜蘭縣", "蘇澳鎮"], ["桃園市", "新屋區"]];
  const answer = withGales(() => galeAnswer("2026-12-24T10:00:00+08:00", "2026-12-25T23:00:00+08:00", { 桃園市: [["橙色", "中壢區"], ["黃色", "新屋區"]], 宜蘭縣: [["紅色", "蘇澳鎮"]] }));
  const p = await openLab({ local: { wxLab }, answer: (u) => (u.pathname === "/api/towns" && u.searchParams.get("county") === "桃園市" ? Response.json({ fetched: "2026-12-24T12:05:00+08:00", towns: Object.fromEntries(LAB_THREE.map((n) => [n, labWeek(10)])) }) : answer(u)) });
  await p.until(() => p.$("labBox").querySelector("svg .lamp.red"));
  const [[x0, half]] = labColumns(p), L = labLamps(p);
  assert.deepEqual(L.map((l) => l && [l[0], ...l.slice(3)]), [null, ["orange", "橙燈", true, "強風特報 到 12/25 23:00"], ["red", "紅燈", true, ""], ["yellow", "黃燈", true, ""]], "the end stands once for all rows that share it");
  for (const [, x, w] of L.slice(1)) assert.ok(near(x, x0 + half * 4 / 12) && near(w, half * 37 / 12), "from 10:00 to 23:00 of the next day, by the hour");
  assert.deepEqual(labRows(p, 0).map((r) => r.querySelector("svg").getAttribute("height")), ["60", "78", "78", "78"], "a row without a lamp stays as it is");
  assert.equal(p.$("labBox").querySelectorAll(".lr .lamp").length, 3, "none in the other charts");
  assert.deepEqual(labSay(p, 0).slice(0, 3), ["最強 2 級", "最強 2 級，強風特報橙燈到 12/25 23:00", "最強 ≥6 級，強風特報紅燈到 12/25 23:00"]);
  p.$("labNext").click();
  assert.deepEqual(labLamps(p).map((l) => l && l[5]), [null, "平均 9 或陣風 11 級以上", "平均 12 或陣風 14 級以上", "平均 6 或陣風 8 級以上"], "what the lamp means, while a period of the warning is marked");
  const svg = labRows(p, 0)[2].querySelector("svg");
  assert.equal(svg.getAttribute("aria-label"), "宜蘭縣蘇澳鎮風勢：東北風 ≥11 m/s（≥6 級），強風特報紅燈：平均 12 或陣風 14 級以上");
  for (let i = 0; i < 4; i++) p.$("labNext").click();
  assert.equal(p.$("labCap").textContent, "12/26（六）白天");
  assert.deepEqual(labLamps(p).map((l) => l && l[5]), [null, "強風特報 到 12/25 23:00", "", ""], "after its end the forecast stands alone");
  assert.equal(labSay(p, 0)[2], "東北風 ≥11 m/s（≥6 級）");
  assert.match(p.$("tip-ws").textContent, /橫條是陸上強風特報的時段，只在發布期間出現。平均風或陣風有一項可能達到就算，是整段時間的最高燈號，不是每個時段的預報。黃燈平均 6 或陣風 8 級以上橙燈平均 9 或陣風 11 級以上紅燈平均 12 或陣風 14 級以上$/);
  assert.deepEqual([windNotes(p), p.errors], [[], []]);
  p.close();
});

test("research page: a short warning has its lamp named beside the bar, and after midnight the bar starts with the hours that are left", async () => {
  const near = (a, b) => Math.abs(a - b) < .11, wxLab = [["桃園市", "中壢區"]];
  const open = async (now, s, e, periods = labWeek(10).periods) => {
    const p = await openLab({ local: { wxLab }, now: () => tpe(now), answer: (u) => (u.pathname === "/api/towns" ? Response.json({ fetched: later(tpe(now) - 3e5), towns: { 中壢區: { periods } } }) : withGales(() => galeAnswer(`${s}:00+08:00`, `${e}:00+08:00`, { 桃園市: [["黃色", "中壢區"]] }))(u)) });
    await p.until(() => p.$("labBox").querySelector(".lr .lamp"));
    return p;
  };
  // Not begun yet: three hours of tomorrow evening
  const a = await open("2026-12-24T12:10", "2026-12-25T19:00", "2026-12-25T22:00"), C = labColumns(a), [[, x, w, ...words]] = labLamps(a);
  assert.ok(near(x, C[3][0] + C[3][1] / 12) && near(w, C[3][1] / 4));
  assert.deepEqual(words, ["黃燈", false, "強風特報 到 12/25 22:00"]);
  // 凌晨 is the six hours from midnight, and the warning began before it
  const night = { ...labWeek(8).periods[0], s: "2026-12-24T00:00:00+08:00", e: "2026-12-24T06:00:00+08:00" };
  const b = await open("2026-12-24T01:10", "2026-12-23T22:00", "2026-12-24T03:00", [night, ...labWeek(10).periods]), [[x1, half]] = labColumns(b), [[, x2, w2, , , until]] = labLamps(b);
  assert.ok(near(x2, x1) && near(w2, half / 2));
  assert.equal(until, "強風特報 到 03:00");
  for (const p of [a, b]) { assert.deepEqual(p.errors, []); p.close(); }
});

test("research page: a strong wind warning that is over goes, also while the page stays open", async () => {
  let clock = LAB_NOW; const end = later(LAB_NOW + 1000), answer = withGales(() => galeAnswer("2026-12-24T10:00:00+08:00", end, { 桃園市: [["黃色", "中壢區"]] }));
  const p = await openLab({ now: () => clock, answer });
  await p.until(() => labLamps(p)[0]);
  assert.equal(labLamps(p)[1], null, "not for a county without the warning");
  clock = Date.parse(end) + 50;
  await p.until(() => !labLamps(p)[0]);
  const q = await openLab({ now: () => clock, answer });
  await q.settle();
  assert.deepEqual([labLamps(q), windNotes(q)], [[null, null], []], "CWA can go on listing it");
  assert.deepEqual([...p.errors, ...q.errors], []);
  p.close(); q.close();
});

test("research page: where the lamps cannot be known the wind chart says so, and a failure keeps the last ones", async () => {
  const s = "2026-12-24T10:00:00+08:00", e = "2026-12-25T23:00:00+08:00", bad = () => Response.json({ error: "測試" }, { status: 500 });
  let overview = bad;
  const p = await openLab({ answer: withGales(() => overview()) }), again = async (f, done) => { overview = f; p.$("labAgain").click(); await p.until(done); await labReady(p); };
  await p.until(() => windNotes(p).length);
  assert.deepEqual([windNotes(p), labLamps(p), p.$("labErr").hidden], [["目前讀不到強風特報。"], [null, null], true], "the forecast is there all the same");
  await again(() => galeAnswer(s, e, { 桃園市: [["黃色", "中壢區"]], 宜蘭縣: null }), () => labLamps(p)[0]);
  assert.deepEqual([windNotes(p), labLamps(p)[1]], [[], null], "a county in the warning of which CWA names no township");
  await again(bad, () => windNotes(p).length);
  assert.deepEqual([windNotes(p), labLamps(p)[0][0]], [["強風特報更新失敗，用的是 12:00 的資料。"], "yellow"]);
  await again(() => galeAnswer(s, e, { 桃園市: null }), () => /燈號/.test(windNotes(p)[0]));
  assert.deepEqual([windNotes(p), labLamps(p)], [["有陸上強風特報，但目前讀不到鄉鎮的燈號。"], [null, null]], "no list of townships at all");
  await again(() => galeAnswer(s, e, { 臺北市: null }), () => !windNotes(p).length);
  await again(() => galeAnswer(s, e, {}, { warnings: false }), () => windNotes(p).length);
  assert.deepEqual(windNotes(p), ["強風特報更新失敗，用的是 12:00 的資料。"], "CWA's list of warnings could not be read");
  assert.deepEqual(p.errors, []);
  p.close();
});

// ---------- Radar echoes on the research page ----------
/** /api/radar for a grid of 0.05 degrees over 118 to 123 E and 21 to 27 N; value(lon, lat) in dBZ, -99 no echo, -999 no data */
const radar = (value, time = LAB_NOW - 600e3) => {
  const nx = 101, ny = 121, content = Array.from({ length: nx * ny }, (_, k) => value(118 + (k % nx) * .05, 21 + Math.floor(k / nx) * .05)).join(",");
  const { v } = readEcho({ cwaopendata: { dataset: { datasetInfo: { parameterSet: { DateTime: tIso(time), StartPointLongitude: "118", StartPointLatitude: "21", GridResolution: "0.05", GridDimensionX: "101", GridDimensionY: "121", Reflectivity: "dBZ" } }, contents: { content } } } });
  return Response.json({ time: tIso(time), lon: 118, lat: 21, step: .05, nx, ny, v });
};
const near = (lon, lat, x, y, d) => Math.abs(lon - x) < d && Math.abs(lat - y) < d;
/** 35 dBZ around 中壢, 52 around 蘇澳, no echo elsewhere */
const twoEchoes = (lon, lat) => (near(lon, lat, 121.22, 24.96, .06) ? 35.9 : near(lon, lat, 121.85, 24.55, .06) ? 52 : -99);
const labRadar = (value, time) => { const rest = labAnswer(both); return (u) => (u.pathname === "/api/radar" ? radar(value, time) : rest(u)); };
/** The two buttons and the townships in the menu; * is the area on the map */
const areaButtons = (p) => [...p.$("echoPick").querySelectorAll("button")], areaMenu = (p) => [...p.$("echoTown").options].slice(1);
const areas = (p) => [...areaButtons(p).map((b) => b.textContent + (b.getAttribute("aria-pressed") === "true" ? "*" : "")), ...areaMenu(p).map((o) => o.textContent + (o.value === p.$("echoTown").value ? "*" : ""))];
function area(p, name) {
  const b = areaButtons(p).find((b) => b.textContent === name);
  if (b) return b.click();
  p.$("echoTown").value = areaMenu(p).find((o) => o.textContent === name).value;
  p.$("echoTown").dispatchEvent(new p.w.Event("change", { bubbles: true }));
}
/** The two lines above the map: the time of the picture, and what the area shows */
const capLines = (p) => p.$("echoCap").innerHTML.split("<br>").map((h) => h.replace(/<[^>]*>/g, ""));
const caption = (p) => capLines(p).at(-1), taken = (p) => (capLines(p).length > 1 ? capLines(p)[0] : "");
const written = (p) => p.drawn.filter((c) => c[0] === "fillText").map((c) => c[1]);

test("radar: opens on all of Taiwan, also once my position is known; the buttons change the area at once, without a new request", async () => {
  let asked = 0, give = null;
  const p = await openLab({ answer: labRadar(twoEchoes), browser: { geolocation: { getCurrentPosition: (ok) => { asked++; give = () => ok({ coords: { latitude: 24.965, longitude: 121.225 } }); } } } });
  await p.until(() => caption(p) === "全臺：最大 52 dBZ");
  const pins = () => p.drawn.filter((c) => c[0] === "arc").length, before = pins();
  assert.deepEqual([areas(p), asked], [["所在地", "全臺*", "中壢", "蘇澳"], 1], "the position is asked for when the page opens");
  give();
  await p.until(() => pins() > before);
  assert.deepEqual([areas(p)[1], caption(p)], ["全臺*", "全臺：最大 52 dBZ"], "the map only gets the pin");
  area(p, "所在地");
  await p.until(() => caption(p) === "所在地周圍 40×40 公里：最大 35 dBZ" && written(p).includes("平鎮"));
  assert.deepEqual(areas(p), ["所在地*", "全臺", "中壢", "蘇澳"]);
  assert.equal(taken(p), "12:00 觀測 最新");
  assert.equal(p.$("echoCap").querySelector(".key"), null, "a weak echo has no light plate");
  assert.equal(p.$("echoMap").getAttribute("aria-label"), "雷達回波圖，所在地周圍，12:00 觀測，最大 35 dBZ");
  // 40 km across the picture: the grid's step of 0.05 degrees is 5.53 km from south to north
  const [, , , , , rows, , , , height] = p.drawn.find((c) => c[0] === "drawImage");
  assert.ok(Math.abs(height / rows / p.$("echoMap").width - 5.53 / 40) < .001);
  assert.ok(written(p).includes("中壢") && written(p).includes("10 km") && !written(p).includes("蘇澳"));
  await p.until(() => p.requests.filter((r) => r.includes("/geo/")).length === 22);
  const n = p.requests.length;
  area(p, "蘇澳");
  assert.match(caption(p), /^蘇澳鎮 (\d+)×\1 公里：最大 52 dBZ$/);
  assert.equal(p.$("echoCap").querySelector(".key").textContent, "最大 52 dBZ", "one from 40 dBZ has");
  assert.deepEqual([areas(p), p.$("echoTown").className], [["所在地", "全臺", "中壢", "蘇澳*"], "on"]);
  assert.ok(written(p).includes("蘇澳") && !written(p).includes("中壢"));
  area(p, "全臺");
  assert.equal(caption(p), "全臺：最大 52 dBZ");
  assert.deepEqual([p.$("echoTown").value, p.$("echoTown").className, p.$("echoTown").options[0].textContent], ["", "", "關注行政區"], "closed, the menu has its own name again");
  assert.deepEqual(written(p).sort(), ["100 km", "中壢", "蘇澳"], "the picked townships only");
  assert.equal(p.requests.length, n);
  assert.ok(!p.requests.some((r) => /24\.96|121\.2/.test(r)), "the position is in no request");
  p.w.navigator.geolocation.getCurrentPosition = (ok, err) => err({ code: 2 });
  area(p, "所在地");
  await p.until(() => /先前/.test(caption(p)));
  assert.equal(caption(p), "所在地周圍 40×40 公里：最大 35 dBZ。沒有取得位置，沿用先前的位置。");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: without a position, or far from the radars, it shows all of Taiwan and says why", async () => {
  const p = await openLab({ answer: labRadar(() => -99) });
  await p.until(() => /最大/.test(caption(p))); await p.settle();
  assert.equal(caption(p), "全臺：最大 0 dBZ", "nothing to say as long as nobody asks for 所在地");
  area(p, "所在地");
  await p.until(() => /位置權限/.test(caption(p)));
  assert.equal(caption(p), "全臺：最大 0 dBZ。沒有拿到位置權限，先顯示全臺。允許定位後再按「所在地」。");
  assert.deepEqual(areas(p), ["所在地", "全臺*", "中壢", "蘇澳"]);
  area(p, "中壢");
  assert.equal(caption(p), "中壢區 20×20 公里：最大 0 dBZ", "a small township is shown with what is around it");
  p.close();
  const far = await openLab({ pos: [35.68, 139.76], answer: labRadar(() => -99) });
  await far.until(() => /最大/.test(caption(far)));
  area(far, "所在地");
  await far.until(() => /位置附近沒有雷達資料/.test(caption(far)));
  assert.deepEqual(areas(far)[1], "全臺*");
  assert.deepEqual([...p.errors, ...far.errors], []);
  far.close();
});

test("radar: the buttons follow the list of townships, and the map leaves one that is taken off", async () => {
  const p = await openLab({ pos: [24.965, 121.225], answer: labRadar(twoEchoes) });
  await p.until(() => /52 dBZ/.test(caption(p)));
  area(p, "蘇澳");
  await p.until(() => /^蘇澳鎮/.test(caption(p)));
  p.$("labTags").querySelector('[data-n="蘇澳鎮"]').click();
  assert.deepEqual(areas(p), ["所在地", "全臺*", "中壢"]);
  assert.match(caption(p), /^全臺/);
  p.$("labTags").querySelector("button").click();
  assert.deepEqual([areas(p), p.$("echoTown").hidden], [["所在地", "全臺*"], true], "the map stays with nothing picked");
  assert.deepEqual([p.$("labEcho").closest("[hidden]"), p.$("labCharts").hidden], [null, true]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: no data is not shown as no echo; an old picture and a failure are named", async () => {
  // The radars see nothing north of 24.9 N
  let answer = labRadar((lon, lat) => (lat > 24.9 ? -999 : -99), LAB_NOW - 50 * 60e3);
  const p = await openLab({ pos: [24.965, 121.225], answer: (u) => answer(u) });
  await p.until(() => /^全臺/.test(caption(p)));
  area(p, "所在地");
  await p.until(() => /^所在地/.test(caption(p)));
  assert.equal(caption(p), "所在地周圍 40×40 公里：最大 0 dBZ。這是約 50 分鐘前的回波。灰色是沒有雷達資料的地方。");
  answer = (u) => (u.pathname === "/api/radar" ? Response.json({ error: "測試" }, { status: 502 }) : labAnswer(both)(u));
  p.$("labAgain").click();
  await p.until(() => /抓不到/.test(caption(p)));
  assert.match(caption(p), /^所在地周圍 40×40 公里：最大 0 dBZ。雷達回波暫時抓不到：測試/, "the last picture stays");
  p.close();
  const none = await openLab({ pos: [24.965, 121.225], answer: (u) => answer(u) });
  await none.until(() => /^雷達回波暫時抓不到：測試。$/.test(caption(none)));
  assert.deepEqual([taken(none), ...turns(none, "eLogo"), none.$("echoPrev").disabled, none.$("echoNext").disabled], ["", false, true, true]);
  assert.ok(!none.drawn.some((c) => c[0] === "drawImage"));
  assert.deepEqual([...p.errors, ...none.errors], []);
  none.close();
});

/** Past times: the strongest echo is 40 dBZ at 12:00 and one less for each 10 minutes before; special(clock) can answer otherwise */
const labPast = (special = () => {}, newest = () => LAB_NOW - 600e3) => {
  const rest = labAnswer(both);
  return (u) => {
    if (u.pathname !== "/api/radar") return rest(u);
    const time = u.searchParams.get("time"), ms = time ? Date.parse(time) : newest();
    return special(tIso(ms).slice(11, 16), time) || radar(() => Math.max(0, 40 - (LAB_NOW - 600e3 - ms) / 600e3), ms);
  };
};
const strongest = (n) => `中壢區 20×20 公里：最大 ${n} dBZ`;
const pasts = (p) => p.requests.filter((r) => r.includes("/api/radar?time=")).map((r) => r.split("time=")[1]);

test("radar: ‹ and › move 10 minutes in the same area, and the time is always that of the picture", async () => {
  let open = null, now = LAB_NOW - 600e3;
  const p = await openLab({ answer: labPast((clock) => (clock === "11:50" && !open ? new Promise((r) => { open = () => r(radar(() => 39, LAB_NOW - 1200e3)); }) : null), () => now) });
  await p.until(() => /40 dBZ/.test(caption(p)));
  area(p, "中壢");
  assert.deepEqual([taken(p), caption(p), p.$("echoPrev").disabled, p.$("echoNext").disabled], ["12:00 觀測 最新", strongest(40), false, true]);
  assert.deepEqual(pasts(p), [], "nothing is loaded before it is asked for");
  p.$("echoPrev").click();
  await p.until(() => open);
  assert.deepEqual([taken(p), caption(p)], ["12:00 觀測 正在載入 11:50", strongest(40)], "the last picture with its own time");
  open();
  await p.until(() => taken(p) === "11:50 觀測 最新是 12:00");
  assert.deepEqual([caption(p), areas(p), p.$("echoNext").disabled], [strongest(39), ["所在地", "全臺", "中壢*", "蘇澳"], false]);
  assert.match(p.$("echoMap").getAttribute("aria-label"), /中壢區，11:50 觀測，最大 39 dBZ/);
  await p.until(() => pasts(p).length === 2);
  assert.deepEqual(pasts(p), ["2026-12-24T11:50:00+08:00", "2026-12-24T11:40:00+08:00"], "and the one before it, for the next tap");
  p.$("echoPrev").click();
  await p.until(() => taken(p) === "11:40 觀測 最新是 12:00");
  assert.equal(caption(p), strongest(38));
  await p.until(() => pasts(p).length === 3);
  p.$("echoNext").click(); p.$("echoNext").click();
  assert.deepEqual([taken(p), caption(p), p.$("echoNext").disabled], ["12:00 觀測 最新", strongest(40), true]);
  assert.equal(pasts(p).length, 3, "each time is asked for once");
  // ↻ goes back to the latest, which may be a new one
  p.$("echoPrev").click();
  now += 600e3;
  p.$("labAgain").click();
  await p.until(() => taken(p) === "12:10 觀測 最新");
  assert.equal(caption(p), strongest(41));
  p.$("echoPrev").click();
  assert.deepEqual([taken(p), pasts(p).length], ["12:00 觀測 最新是 12:10", 3], "the one that was the latest");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: a missing time is shown as missing and a failure is named; neither shows another time's echoes", async () => {
  let down = true;
  const p = await openLab({ answer: labPast((clock, time) => (clock === "11:50" ? Response.json({ time, v: null }) : clock === "11:40" && down ? Response.json({ error: "測試" }, { status: 502 }) : null)) });
  await p.until(() => /40 dBZ/.test(caption(p)));
  area(p, "中壢");
  p.$("echoPrev").click();
  await p.until(() => taken(p) === "11:50 觀測 最新是 12:00");
  assert.deepEqual([caption(p), p.$("echoMap").className], ["中壢區 20×20 公里：沒有雷達資料", "wait"]);
  assert.ok(!p.drawn.some((c) => c[0] === "drawImage"));
  await p.until(() => pasts(p).length === 2);
  p.$("echoPrev").click();
  await p.until(() => /11:40 暫時抓不到/.test(taken(p)));
  assert.deepEqual([taken(p), caption(p)], ["11:50 觀測 11:40 暫時抓不到，請再按一次", "中壢區 20×20 公里：沒有雷達資料"]);
  down = false;
  p.$("echoPrev").click();
  await p.until(() => taken(p) === "11:40 觀測 最新是 12:00");
  assert.deepEqual([caption(p), p.$("echoMap").className], [strongest(38), ""]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: quick taps go straight to the time asked for, and end 24 hours back", async () => {
  const p = await openLab({ answer: labPast() });
  await p.until(() => /40 dBZ/.test(caption(p)));
  for (let i = 0; i < 80; i++) p.$("echoPrev").click();
  assert.equal(taken(p), "12:00 觀測 正在載入 12/23 22:40");
  await p.until(() => taken(p) === "12/23 22:40 觀測 最新是 12:00");
  assert.ok(pasts(p).length <= 3, "the times in between are not loaded");
  while (!p.$("echoPrev").disabled) p.$("echoPrev").click();
  await p.until(() => taken(p) === "12/23 12:10 觀測 最新是 12:00");
  assert.equal(p.$("echoNext").disabled, false);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: the menu keeps the townships in one row, with the county where two have the same name", async () => {
  const picks = [["新竹市", "東區"], ["嘉義市", "東區"], ["桃園市", "中壢區"], ["宜蘭縣", "蘇澳鎮"]];
  // The radars see nothing north of 24.7 N
  const p = await openLab({ local: { wxLab: picks }, answer: labRadar((lon, lat) => (lat > 24.7 ? -999 : -99)) });
  await p.until(() => /最大/.test(caption(p)));
  assert.deepEqual(areas(p), ["所在地", "全臺*", "新竹東區", "嘉義東區", "中壢", "蘇澳"]);
  assert.equal(p.$("echoPick").children.length, 3);
  area(p, "中壢");
  assert.equal(caption(p), "中壢區 20×20 公里：沒有雷達資料", "no data is not 0");
  area(p, "全臺");
  assert.equal(caption(p), "全臺：最大 0 dBZ。灰色是沒有雷達資料的地方。");
  area(p, "中壢");
  assert.deepEqual(areas(p).filter((x) => x.endsWith("*")), ["中壢*"], "the same township again");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("radar: the colours are those of CWA's radar map, and places without an echo stay clear", async () => {
  // Colours read from CWA's O-A0058-005 picture of 2026-12-26 21:50, beside the values of O-A0059-001 for the same time
  const seen = { 0: [0, 255, 255], 1: [0, 236, 255], 7: [0, 127, 255], 14: [0, 0, 255], 15: [0, 255, 0], 19: [0, 211, 0], 23: [0, 170, 0], 26: [51, 171, 0], 29: [204, 234, 0], 33: [255, 222, 0], 37: [255, 168, 0], 41: [255, 96, 0], 56: [171, 0, 51], 63: [192, 0, 255] };
  const values = [-999, -99, -3, ...Object.keys(seen).map((v) => +v + .9), 75];
  let time = LAB_NOW - 1200e3;
  const p = await openLab({ answer: (u) => labRadar((lon, lat) => (lat < 21.01 ? values[Math.round((lon - 118) / .05)] ?? -99 : -99), time)(u) });
  await p.until(() => taken(p) === "11:50 觀測 最新");
  let img = null;
  const make = p.w.document.createElement.bind(p.w.document);
  p.w.document.createElement = (n) => { const el = make(n); if (n === "canvas") img = el; return el; };
  time += 600e3;
  p.$("labAgain").click();
  await p.until(() => img && img.img);
  const at = (i) => [...img.img.slice((120 * 101 + i) * 4, (120 * 101 + i) * 4 + 4)];      // the southern row is the last one
  assert.deepEqual(at(0), [70, 84, 98, 255], "grey without data");
  assert.deepEqual([at(1)[3], at(2)[3]], [0, 0]);
  Object.values(seen).forEach((c, i) => assert.deepEqual(at(3 + i), [...c, 255], `${values[3 + i]} dBZ`));
  assert.deepEqual(at(values.length - 1), [255, 255, 255, 255]);
  p.close();
});

// ---------- Infrared cloud picture on the research page ----------
/** /api/clouds as src/clouds.js packs it: `at` °C everywhere, and cold: [[lat, lon, °C]] at the points nearest to these places; null is no data */
const picture = (area, at = 10, { cold = [], min = -44.4, time = LAB_NOW - 50 * 60e3, source = "noaa" } = {}) => {
  const { c0, r0, nx, ny } = cut(AREAS[area]), { every } = AREAS[area], [c, r] = straightDown, v = new Uint8Array(nx * ny).fill(at === null ? 0 : at + 110);
  for (const [lat, lon, t] of cold) { const [x, y] = gridPoint(lat, lon); v[Math.round((y - r0) / every) * nx + Math.round((x - c0) / every)] = t === null ? 0 : t + 110; }
  return new Response(Buffer.concat([Buffer.from(JSON.stringify({ time: tIso(time), source, min, ...AREAS[area], down: [c - c0, r - r0], nx, ny }) + "\n"), v]));
};
const straightDown = gridPoint(0, 140.7);
const QUIET = (area) => (area === "taiwan" ? picture(area, 10, { cold: [[23.7, 121, -10]], time: LAB_NOW - 40 * 60e3 }) : picture(area));
/** A page whose cloud picture is answered by reply(area, time, look), without a time for the latest and with the look "colour" for the true colour one.
 * near: the section is already in view. start: what is pressed before anything of it is loaded; [] for what the page itself starts with */
async function openClouds(reply, { near = true, start = ["東亞", "色調強化"], answer = labAnswer(both), ...options } = {}) {
  const p = await openLab({ answer: async (u) => (u.pathname === "/api/clouds" ? reply(u.searchParams.get("area"), u.searchParams.get("time"), u.searchParams.get("look")) : answer(u)), ...options });
  for (const name of start) cloudPress(p, name);
  if (near) p.near();
  return p;
}
const cloudAll = (p) => p.$("cloudCap").innerHTML.split("<br>").map((h) => h.replace(/<[^>]*>/g, ""));
/** The lines above the map without that of the source, which follows the time */
const cloudLines = (p) => cloudAll(p).filter((x) => !x.startsWith("來源"));
const cloudSource = (p) => cloudAll(p)[1]?.replace(/^(?!來源).*/, "");
const cloudCap = (p) => cloudLines(p).join(" / ");
const cloudMenu = (p) => [...p.$("cloudTown").options].slice(1);
const cloudOn = (p) => [...["cloudPick", "cloudLook"].map((id) => [...p.$(id).querySelectorAll("button")].filter((b) => b.getAttribute("aria-pressed") === "true" && b.classList.contains("on")).map((b) => b.textContent).join()), ...cloudMenu(p).filter((o) => o.value === p.$("cloudTown").value).map((o) => o.textContent)];
function cloudPress(p, name) {
  const b = [...p.$("labCloud").querySelectorAll(".chips button")].find((b) => b.textContent === name);
  if (b) return b.click();
  p.$("cloudTown").value = cloudMenu(p).find((o) => o.textContent === name).value;
  p.$("cloudTown").dispatchEvent(new p.w.Event("change", { bubbles: true }));
}
const cloudAsked = (p) => p.requests.filter((r) => r.includes("/api/clouds")).map((r) => r.split("area=")[1]);
const cloudWritten = (p) => p.clouds.filter((c) => c[0] === "fillText").map((c) => c[1]);
const allCounties = (p) => p.until(() => p.requests.filter((r) => /geo\/[A-Z]\.json/.test(r)).length === 22).then(p.settle);
/** The picture on the cloud map: (km east of its middle, km north of it) -> its colour there, [r, g, b, a] */
const cloudColour = (p, r) => { const { img, width: S } = p.clouds.find((c) => c[0] === "drawImage")[1]; return (x, y) => { const k = (Math.floor((r - y) / (2 * r) * S) * S + Math.floor((r + x) / (2 * r) * S)) * 4; return [...img.slice(k, k + 4)]; }; };

test("clouds: loaded only once the section is within a screen of the view; the time is that of the picture and the temperature is named", async () => {
  const p = await openClouds(QUIET, { near: false });
  assert.deepEqual([cloudAsked(p), cloudCap(p), frames(p, "#cloudCap"), ...turns(p, "sLogo"), p.requests.some((r) => r.includes("coast"))], [[], " /  / 東亞", 2, true, false]);
  assert.deepEqual(p.eyes.map((e) => e.rootMargin), ["0px 0px 100%"], "a screen below counts too");
  p.near();
  await p.until(() => cloudWritten(p).includes("120°E") && p.requests.some((r) => r.endsWith("/geo/coast.json")));
  assert.equal(cloudCap(p), "11:20 觀測 約 50 分鐘前 / 東亞：最低亮溫 -44°C");
  assert.equal(p.$("cloudMap").getAttribute("aria-label"), "衛星雲圖，東亞，11:20 觀測，最低亮溫 -44°C");
  assert.deepEqual([cloudOn(p), p.$("cloudMap").className], [["東亞", "色調強化"], ""]);
  assert.equal(p.$("cloudLeg").querySelector("p").textContent, "亮溫，不是氣溫", "in view without opening the panel");
  assert.ok(p.$("tip-cloud").hidden);
  p.$("cloudTip").click();
  assert.deepEqual([p.$("tip-cloud").hidden, p.$("cloudTip").getAttribute("aria-expanded")], [false, "true"]);
  await p.settle();
  assert.deepEqual(cloudAsked(p), ["asia"], "asked for once");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: the colours change without a request, and each file has a picture and a time of its own", async () => {
  const p = await openClouds(QUIET);
  await p.until(() => /觀測/.test(cloudCap(p)));
  const scale = () => p.$("cloudLeg").querySelector("i").getAttribute("style"), first = scale();
  cloudPress(p, "紅外光");
  assert.deepEqual([cloudOn(p), cloudAsked(p)], [["東亞", "紅外光"], ["asia"]]);
  assert.notEqual(scale(), first);
  assert.match(cloudCap(p), /^11:20/);
  cloudPress(p, "全臺");
  assert.deepEqual([cloudCap(p), ...turns(p, "sLogo")], [" /  / 全臺", true], "never the other area's picture or time");
  await p.until(() => cloudCap(p) === "11:30 觀測 約 40 分鐘前 / 全臺：最低亮溫 -10°C");
  await allCounties(p);
  assert.deepEqual([cloudWritten(p).sort(), cloudOn(p)], [["100 km", "中壢", "蘇澳"], ["全臺", "紅外光"]], "the picked townships, as on the radar map");
  cloudPress(p, "東亞");
  assert.match(cloudCap(p), /^11:20/);
  assert.deepEqual(cloudAsked(p), ["asia", "taiwan", "asia"], "asked for again, as the other file is ahead of it");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: around me and for a township, the area is that of the radar map, cut out on the device", async () => {
  const me = [24.965, 121.225], cold = [[me[0] + 5 / 110.6, me[1], -62], [me[0], me[1] + 30 / 100.9, -75]];
  const p = await openClouds((area) => (area === "taiwan" ? picture(area, 10, { cold }) : picture(area)), { pos: me, answer: labRadar(twoEchoes) });
  await p.until(() => /觀測/.test(cloudCap(p)) && /全臺：/.test(caption(p)));
  cloudPress(p, "所在地"); area(p, "所在地");
  await p.until(() => /所在地周圍/.test(caption(p)));
  await p.until(() => /所在地/.test(cloudCap(p)));
  await allCounties(p);
  assert.equal(cloudCap(p), "11:20 觀測 約 50 分鐘前 / 所在地周圍 40×40 公里：最低亮溫 -62°C", "not the colder point outside the area");
  assert.equal(p.$("cloudMap").getAttribute("aria-label"), "衛星雲圖，所在地周圍，11:20 觀測，最低亮溫 -62°C");
  assert.deepEqual(cloudWritten(p), written(p), "the same names at the same scale");
  assert.ok(cloudWritten(p).includes("10 km") && cloudWritten(p).includes("中壢"));
  assert.deepEqual(p.clouds.filter((c) => c[0] === "fillText"), p.drawn.filter((c) => c[0] === "fillText"), "and at the same places");
  const at = cloudColour(p, 20), mild = at(0, 0);
  assert.notDeepEqual(at(0, 5), mild, "the cold point is 5 km north of the middle");
  for (const [x, y] of [[0, 9], [0, 1], [4, 5], [-4, 5]]) assert.deepEqual(at(x, y), mild, "and about 2 km wide");
  const n = p.requests.length;
  cloudPress(p, "蘇澳"); area(p, "蘇澳");
  assert.equal(cloudLines(p)[1].split("：")[0], caption(p).split("：")[0], "the same size");
  assert.deepEqual([cloudOn(p), p.$("cloudTown").className], [["", "色調強化", "蘇澳"], "on"]);
  assert.deepEqual(p.clouds.filter((c) => c[0] === "fillText"), p.drawn.filter((c) => c[0] === "fillText"));
  assert.equal(p.requests.length, n, "no new request");
  assert.ok(!p.requests.some((r) => /24\.96|121\.2/.test(r)), "the position is in no request");
  p.$("labAdd").click();
  p.$("labTags").querySelector('[data-n="蘇澳鎮"]').click();
  assert.deepEqual([cloudOn(p), cloudMenu(p).map((o) => o.textContent), cloudLines(p)[1]], [["全臺", "色調強化"], ["中壢"], "全臺：最低亮溫 -75°C"], "a township taken off the list");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: 全臺 lies exactly as on the radar map, so the two can be compared", async () => {
  // The radar map's 全臺 is 540 km wide around 24.1 N, 120.35 E
  const inside = [26.4, 122.8], p = await openClouds((area) => picture(area, 10, area === "taiwan" ? { cold: [[...inside, -62], [27, 120.35, -75], [24.1, 124, -75]] } : {}), { answer: labRadar(twoEchoes) });
  await p.until(() => /全臺：/.test(caption(p)) && /觀測/.test(cloudCap(p)));
  assert.ok(["echoPick", "cloudPick"].every((id) => p.$(id).querySelector('[data-v="all"]').textContent === "全臺"), "the same name");
  cloudPress(p, "全臺");
  await p.until(() => /全臺：/.test(cloudCap(p)));
  await allCounties(p);
  assert.equal(cloudLines(p)[1], "全臺：最低亮溫 -62°C", "not the colder points outside the area");
  const lines = (drawn) => drawn.filter((c) => ["fillText", "setTransform"].includes(c[0])).map(String), radar = new Set(lines(p.drawn));
  assert.ok(written(p).includes("100 km") && written(p).includes("中壢"));
  assert.deepEqual(p.clouds.filter((c) => c[0] === "fillText"), p.drawn.filter((c) => c[0] === "fillText"), "names and scale at the same places");
  assert.deepEqual([p.$("cloudMap").width, p.$("cloudMap").height], [p.$("echoMap").width, p.$("echoMap").height]);
  assert.ok([...radar].every((l) => lines(p.clouds).includes(l)), "every outline at the same place and scale");
  const at = cloudColour(p, 270), x = (inside[1] - 120.35) * 111.3 * Math.cos(24.1 * Math.PI / 180), y = (inside[0] - 24.1) * 110.6, mild = String(at(0, 0));
  assert.ok([-1, 0, 1].some((i) => [-1, 0, 1].some((j) => String(at(x + i, y + j)) !== mild)), "the cold point is where the radar map has its place");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: without a position it shows 全臺, far from Taiwan East Asia, and says why", async () => {
  const p = await openClouds(QUIET);
  await p.until(() => /觀測/.test(cloudCap(p)));
  assert.deepEqual(cloudOn(p), ["東亞", "色調強化"], "a refused position does not change another view");
  cloudPress(p, "所在地");
  await p.until(() => /全臺：/.test(cloudCap(p)) && /權限/.test(cloudCap(p)));
  assert.equal(cloudLines(p)[1], "全臺：最低亮溫 -10°C。沒有拿到位置權限，先顯示全臺。允許定位後再按「所在地」。");
  assert.deepEqual(cloudOn(p), ["全臺", "色調強化"]);
  cloudPress(p, "東亞");
  assert.equal(cloudLines(p)[1], "東亞：最低亮溫 -44°C");
  assert.deepEqual(p.errors, []);
  p.close();
  const far = await openClouds(QUIET, { pos: [35.68, 139.76] });
  await far.until(() => /觀測/.test(cloudCap(far)));
  cloudPress(far, "所在地");
  await far.until(() => /不在/.test(cloudCap(far)));
  assert.deepEqual([cloudLines(far)[1], cloudOn(far)], ["東亞：最低亮溫 -44°C。你的位置不在臺灣附近，先顯示東亞。", ["東亞", "色調強化"]]);
  assert.deepEqual(far.errors, []);
  far.close();
});

test("clouds: the source of the picture shown is named; an old one is called old, and an older one never replaces it", async () => {
  let reply = () => picture("asia", 10, { source: "cwa" }), now = LAB_NOW;
  const p = await openClouds(() => reply(), { now: () => now }), source = () => cloudSource(p), late = () => !!p.$("cloudCap").querySelector(".late");
  assert.equal(source(), "", "not before there is one");
  const again = async (next) => { reply = next; const n = cloudAsked(p).length; p.$("labAgain").click(); await p.until(() => cloudAsked(p).length > n); await p.settle(); };
  await p.until(() => /觀測/.test(cloudCap(p)));
  assert.deepEqual([source(), late()], ["來源：氣象署", false]);
  await again(() => picture("asia", 10, { time: LAB_NOW - 20 * 60e3 }));
  assert.deepEqual([cloudCap(p), source()], ["11:50 觀測 約 20 分鐘前 / 東亞：最低亮溫 -44°C", "來源：NOAA、日本氣象廳"]);
  await again(() => picture("asia", 10, { source: "cwa" }));
  assert.deepEqual([cloudLines(p)[0], source()], ["11:50 觀測 約 20 分鐘前", "來源：NOAA、日本氣象廳"]);
  // The sources stand still at 11:50
  now = LAB_NOW + 55 * 60e3;
  await again(() => picture("asia", 10, { time: LAB_NOW - 20 * 60e3 }));
  assert.deepEqual([cloudCap(p), late()], ["11:50 觀測 約 80 分鐘前 / 東亞：最低亮溫 -44°C", false]);
  now += 60e3;
  await again(() => picture("asia", 10, { time: LAB_NOW - 20 * 60e3 }));
  assert.deepEqual([cloudCap(p), late()], ["11:50 觀測 約 80 分鐘前 / 東亞：最低亮溫 -44°C。這張雲圖是舊的，目前讀不到更新的資料。", true]);
  assert.deepEqual(p.errors, []);
  p.close();
});

/** Every time of the last day, 1 °C colder every 10 minutes back from the latest, which is of 11:20 and 0 °C at its coldest; answer(clock, area) may give something else */
const cloudPast = (answer = () => null, latest = () => LAB_NOW - 50 * 60e3) => async (area, time) => {
  const ms = time ? Date.parse(time) : latest(), t = (ms - (LAB_NOW - 50 * 60e3)) / 600e3;
  return (time && await answer(time.slice(11, 16), area, time)) || picture(area, 10, { min: t, cold: [[23.7, 121, t]], time: ms });
};
const cloudTimes = (p) => cloudAsked(p).filter((x) => x.includes("time=")).map((x) => { const [area, time] = x.split("&time="); return `${area} ${decodeURIComponent(time).slice(11, 16)}`; });

test("clouds: ‹ and › move 10 minutes in the same area, apart from the radar map; the time and the source are always those of the picture", async () => {
  let open = null, now = LAB_NOW;
  const p = await openClouds(cloudPast((clock, area) => (clock === "11:10" && !open ? new Promise((r) => { open = () => r(picture(area, 10, { min: -1, time: LAB_NOW - 3600e3, source: "cwa" })); }) : null), () => now - 50 * 60e3), { now: () => now });
  await p.until(() => /觀測/.test(cloudCap(p)));
  const radarTime = taken(p), off = () => [p.$("cloudPrev").disabled, p.$("cloudNext").disabled];
  assert.deepEqual([cloudCap(p), off(), cloudTimes(p)], ["11:20 觀測 約 50 分鐘前 / 東亞：最低亮溫 0°C", [false, true], []], "nothing is loaded before it is asked for");
  p.$("cloudPrev").click();
  await p.until(() => open);
  assert.deepEqual([cloudCap(p), cloudSource(p)], ["11:20 觀測 正在載入 11:10 / 東亞：最低亮溫 0°C", "來源：NOAA、日本氣象廳"], "the last picture with its own time and source");
  open();
  await p.until(() => cloudLines(p)[0] === "11:10 觀測 最新是 11:20");
  assert.deepEqual([cloudLines(p)[1], cloudSource(p), off()], ["東亞：最低亮溫 -1°C", "來源：氣象署", [false, false]]);
  assert.match(p.$("cloudMap").getAttribute("aria-label"), /東亞，11:10 觀測，最低亮溫 -1°C/);
  await p.until(() => cloudTimes(p).length === 2);
  assert.deepEqual(cloudTimes(p), ["asia 11:10", "asia 11:00"], "and the one before it, for the next tap");
  p.$("cloudPrev").click();
  await p.until(() => cloudCap(p) === "11:00 觀測 最新是 11:20 / 東亞：最低亮溫 -2°C");
  assert.equal(taken(p), radarTime, "the radar map keeps its own time");
  // The other file, at the same time
  cloudPress(p, "全臺");
  await p.until(() => cloudCap(p) === "11:00 觀測 最新是 11:20 / 全臺：最低亮溫 -2°C");
  await p.until(() => cloudTimes(p).includes("taiwan 10:50"));
  p.$("cloudNext").click();
  await p.until(() => cloudCap(p) === "11:10 觀測 最新是 11:20 / 全臺：最低亮溫 -1°C");
  p.$("cloudNext").click();
  assert.deepEqual([cloudCap(p), off()], ["11:20 觀測 約 50 分鐘前 / 全臺：最低亮溫 0°C", [false, true]]);
  await p.settle();
  assert.equal(new Set(cloudTimes(p)).size, cloudTimes(p).length, "each time is asked for once");
  // ↻ goes back to the latest, which may be a new one; the one before is still here
  p.$("cloudPrev").click();
  now += 600e3;
  const n = cloudTimes(p).length;
  p.$("labAgain").click();
  await p.until(() => cloudCap(p) === "11:30 觀測 約 50 分鐘前 / 全臺：最低亮溫 1°C");
  p.$("cloudPrev").click();
  assert.deepEqual([cloudLines(p)[0], cloudTimes(p).length], ["11:20 觀測 最新是 11:30", n]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: a time without a picture is shown as such and a failure is named; neither shows another time's clouds", async () => {
  let down = true;
  const none = (area, time) => new Response(JSON.stringify({ time, ...AREAS[area] }) + "\n");
  const p = await openClouds(cloudPast((clock, area, time) => (clock === "11:10" ? none(area, time) : clock === "11:00" && down ? Response.json({ error: "測試" }, { status: 502 }) : null)));
  await p.until(() => /觀測/.test(cloudCap(p)) && cloudWritten(p).includes("120°E"));
  p.$("cloudPrev").click();
  await p.until(() => cloudLines(p)[0] === "11:10 最新是 11:20");
  assert.deepEqual([cloudAll(p), p.$("cloudMap").className, p.$("cloudMap").getAttribute("aria-label")], [["11:10 最新是 11:20", "東亞：沒有衛星雲圖"], "wait", "衛星雲圖，東亞，11:10，沒有衛星雲圖"], "no source either");
  assert.ok(cloudWritten(p).includes("120°E") && !p.clouds.some((c) => c[0] === "drawImage"), "the map without a picture");
  await p.until(() => cloudTimes(p).length === 2);
  p.$("cloudPrev").click();
  await p.until(() => /11:00 暫時抓不到/.test(cloudCap(p)));
  assert.equal(cloudCap(p), "11:10 11:00 暫時抓不到，請再按一次 / 東亞：沒有衛星雲圖");
  down = false;
  p.$("cloudPrev").click();
  await p.until(() => cloudCap(p) === "11:00 觀測 最新是 11:20 / 東亞：最低亮溫 -2°C");
  assert.equal(p.$("cloudMap").className, "");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: quick taps go straight to the time asked for, end 24 hours back, and an old time is not called old", async () => {
  const p = await openClouds(cloudPast());
  await p.until(() => /觀測/.test(cloudCap(p)));
  for (let i = 0; i < 80; i++) p.$("cloudPrev").click();
  assert.equal(cloudLines(p)[0], "11:20 觀測 正在載入 12/23 22:00");
  await p.until(() => cloudCap(p) === "12/23 22:00 觀測 最新是 11:20 / 東亞：最低亮溫 -80°C");
  assert.equal(p.$("cloudCap").querySelector(".late"), null);
  assert.ok(cloudTimes(p).length <= 3, "the times in between are not loaded");
  while (!p.$("cloudPrev").disabled) p.$("cloudPrev").click();
  await p.until(() => cloudLines(p)[0] === "12/23 12:10 觀測 最新是 11:20");
  assert.equal(p.$("cloudNext").disabled, false);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("clouds: missing points are hatched and named; a failure is named and keeps the last picture with its own time", async () => {
  // A pixel is over 9 km here and a point 4 to 5 km, so a few points around the middle are missing
  const gap = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => [25 + i * .04, 123 + j * .04, null]));
  let reply = () => picture("asia", 10, { cold: gap }), now = LAB_NOW;
  const p = await openClouds(() => reply(), { now: () => now });
  await p.until(() => /觀測/.test(cloudCap(p)));
  assert.equal(cloudCap(p), "11:20 觀測 約 50 分鐘前 / 東亞：最低亮溫 -44°C。斜線是沒有資料的地方。");
  const order = p.clouds.map((c) => c[0]);
  assert.ok(order.indexOf("stroke") < order.indexOf("drawImage"), "the hatching lies under the picture, which is clear there");
  assert.equal(cloudColour(p, 1640)(0, 0)[3], 0);
  reply = () => Response.json({ error: "測試。" }, { status: 502 });
  now += 100 * 60e3;
  p.$("labAgain").click();
  await p.until(() => /抓不到/.test(cloudCap(p)));
  assert.equal(cloudCap(p), "11:20 觀測 約 3 小時前 / 東亞：最低亮溫 -44°C。衛星雲圖暫時抓不到：測試。斜線是沒有資料的地方。");
  reply = () => picture("asia", null, { min: null, time: now - 50 * 60e3 });
  p.$("labAgain").click();
  await p.until(() => /沒有衛星資料/.test(cloudCap(p)));
  assert.equal(cloudCap(p), "13:00 觀測 約 50 分鐘前 / 東亞：沒有衛星資料。斜線是沒有資料的地方。");
  assert.deepEqual(p.errors, []);
  p.close();
  for (const [bad, why] of [[() => Response.json({ error: "測試" }, { status: 502 }), "測試"], [() => new Response('{"nx":5,"ny":5}\nabc'), "資料不完整"]]) {
    const q = await openClouds(bad);
    await q.until(() => /抓不到/.test(cloudCap(q)));
    assert.deepEqual([cloudCap(q), ...turns(q, "sLogo"), q.errors], [`衛星雲圖暫時抓不到：${why}。`, false, []]);
    q.close();
  }
});

test("clouds: the colours stand at the temperatures the scale gives, and nothing above -20 °C is coloured on the second one", async () => {
  // Medians read from CWA's enhanced globe (O-C0042-005) of 2026-12-26 23:40 beside the temperatures of the same scan
  const cwa = { 24: [1, 3, 241], 20: [1, 59, 254], 10: [2, 117, 253], 5: [1, 146, 253], 1: [2, 169, 253], [-2]: [2, 153, 2], [-10]: [0, 194, 1], [-19]: [6, 242, 1], [-23]: [195, 156, 2], [-28]: [252, 253, 5], [-38]: [251, 2, 2], [-49]: [255, 253, 249], [-57]: [2, 4, 5], [-62]: [11, 193, 199], [-71]: [250, 114, 250], [-75]: [253, 167, 250], [-85]: [255, 249, 255] };
  const at = Object.keys(cwa).map(Number), more = [-20, -21, -25, -26, -31, -32, -42, -43, -53, -54, -59, -60, -64, -65, 45, -105], temps = [...at, ...more];
  // One point for each temperature, 100 km apart along 22 and 28 N
  const place = (i) => [i % 2 ? 22 : 28, 110 + Math.floor(i / 2)], km = ([lat, lon]) => [(lon - 123) * 111.3 * Math.cos(25 * Math.PI / 180), (lat - 25) * 110.6];
  const p = await openClouds((area) => picture(area, 15, { cold: temps.map((t, i) => [...place(i), t]) }));
  // Each point is 4 to 5 km wide, a pixel over 9 km here, so the colours are looked for around the place
  Object.defineProperty(p.$("cloudMap"), "clientWidth", { value: 1640 });
  await p.until(() => /觀測/.test(cloudCap(p)));
  const colours = () => { const look = cloudColour(p, 1640), mild = String(look(0, 0)); return (t) => { const [x, y] = km(place(temps.indexOf(t))); for (const dx of [0, -2, 2]) for (const dy of [0, -2, 2]) { const c = look(x + dx, y + dy); if (String(c) !== mild) return c.slice(0, 3); } return null; }; };
  cloudPress(p, "紅外光"); cloudPress(p, "色調強化");
  const a = colours();
  for (const t of at) assert.ok(a(t).every((v, i) => Math.abs(v - cwa[t][i]) <= 14), `${t} °C: ${a(t)} for ${cwa[t]}`);
  const steps = more.slice(0, 14);
  for (let i = 0; i < steps.length; i += 2) assert.ok(a(steps[i]).some((v, k) => Math.abs(v - a(steps[i + 1])[k]) > 60), `a step between ${steps[i]} and ${steps[i + 1]} °C`);
  assert.deepEqual([a(45), a(-105)], [[0, 0, 55], [255, 255, 255]], "beyond the scale: its ends");
  cloudPress(p, "紅外光");
  const b = colours(), grey = ([r, g, x]) => r === g && g === x;
  for (const t of temps.filter((t) => t > -90)) assert.equal(grey(b(t)), t > -20, `${t} °C`);
  assert.deepEqual(p.errors, []);
  p.close();
});

// ---------- True colour cloud picture on the research page ----------
/** /api/clouds?look=colour as src/truecolour.js packs it: cell(lat, lon) gives the bytes of a place, [brightness, blue, red] */
async function truePicture(area, time, cell = () => [100, 64, 64], marks = true) {
  const { c0, r0, nx, every, fine } = cells(area), [mid, line] = straightDown, asked = new Map();
  // Places are worked out for blocks of about 8 km, by the flat map of the page around the middle of the area
  const { at: [lat0, lon0] } = TRUE_AREAS[area], [cx, cy] = gridPoint(lat0, lon0), [ex, ey] = gridPoint(lat0, lon0 + 1), [sx, sy] = gridPoint(lat0 + 1, lon0), a = ex - cx, b = sx - cx, c = ey - cy, d = sy - cy, det = a * d - b * c;
  const at = (i, j) => { const key = `${Math.floor(i * every / 4)} ${Math.floor(j * every / 4)}`; if (!asked.has(key)) { const x = c0 + i * every - cx, y = r0 + j * every - cy; asked.set(key, cell(lat0 + (a * y - c * x) / det, lon0 + (d * x - b * y) / det)); } return asked.get(key); };
  assert.ok(mid > 0 && line > 0);
  return new Response(gunzipSync(await packTrue(time, area, tileRows(area).map(({ from, to }) => {
    const fill = (part, step) => { const w = nx / step, v = new Uint8Array(w * (to - from) / step); for (let k = 0; k < v.length; k++) v[k] = at(k % w * step, from + Math.floor(k / w) * step)[part]; return v; };
    return { light: fill(0, 1), blue: fill(1, fine), red: fill(2, fine), marks };
  }))));
}
const noTrue = async (area, time) => new Response(gunzipSync(await packTrue(time, area, null)));
/** Infrared pictures of every 10 minutes, and true colour ones from answer(clock, area, time), or an even grey one */
const inColour = (answer = () => null, latest = () => LAB_NOW - 50 * 60e3) => async (area, time, look) => (look === "colour" ? (await answer(time.slice(11, 16), area, time)) || truePicture(area, time) : cloudPast(() => null, latest)(area, time));
const colourAsked = (p) => cloudTimes(p).filter((x) => x.includes("look=colour")).map((x) => x.replace("&look=colour", ""));

test("true colour: the map starts with it, for all of Taiwan, and only a tap changes that; its colours are those sent, without the scale and the temperature of the infrared ones", async () => {
  // Green land in the west, sea in the east, a red cell in the middle
  const p = await openClouds(inColour((clock, area, time) => (area === "taiwan" ? truePicture(area, time, (lat, lon) => (Math.hypot(lat - 24.1, lon - 120.35) < .15 ? [60, 40, 110] : lon < 120.35 ? [50, 60, 55] : [25, 80, 58])) : null)), { start: [] });
  await p.until(() => turns(p, "sLogo")[0] && cloudAsked(p).length);
  assert.deepEqual(cloudOn(p), ["全臺", "真實色"], "also before there is a picture");
  assert.deepEqual([...p.$("cloudLook").querySelectorAll("button")].map((b) => b.textContent), ["色調強化", "紅外光", "真實色"]);
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  assert.deepEqual([cloudOn(p), cloudSource(p), cloudAsked(p).length, colourAsked(p)], [["全臺", "真實色"], "來源：NOAA、日本氣象廳", 2, ["taiwan 11:20"]], "nothing of East Asia or another look is loaded");
  assert.deepEqual([p.$("cloudLeg").textContent, p.$("cloudMap").getAttribute("aria-label"), p.$("cloudMap").className], ["", "衛星雲圖，真實色，全臺，11:20 觀測", ""]);
  const at = cloudColour(p, 270), want = ([light, blue, red]) => { const y = (light - 1) / 125 * 255, b = (blue - 64) / 110 * 255, r = (red - 64) / 110 * 255; return [y + 1.402 * r, y - .344 * b - .714 * r, y + 1.772 * b].map((v) => Math.max(0, Math.min(255, v))); };
  for (const [x, y, bytes] of [[0, 0, [60, 40, 110]], [-150, 0, [50, 60, 55]], [-150, 200, [50, 60, 55]], [150, 0, [25, 80, 58]], [150, -200, [25, 80, 58]]]) assert.ok(at(x, y).every((v, i) => Math.abs(v - [...want(bytes), 255][i]) <= 1.5), `${x}, ${y}: ${at(x, y)} for ${want(bytes)}`);
  // Outlines and names lie as on the radar map
  await allCounties(p);
  assert.ok(cloudWritten(p).includes("100 km") && !cloudWritten(p).some((x) => /沒有|載入/.test(x)));
  cloudPress(p, "紅外光");
  assert.match(cloudCap(p), /^11:20 觀測.*全臺：最低亮溫/);
  assert.match(p.$("cloudLeg").textContent, /°C/);
  const n = p.requests.length;
  cloudPress(p, "真實色");
  assert.deepEqual([cloudCap(p), p.requests.length], ["11:20 觀測 約 50 分鐘前 / 全臺", n], "kept");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: at night it is the one shown too and stays, and what red means stands behind the info button only; the arrows lead to the day and back", async () => {
  // From 17:30 on infrared, of which a part is marked, but not at 17:40; at 17:50 it could not be
  const night = (clock) => (lat, lon) => (clock !== "17:40" && lon > 121.5 ? [60, 53 + 128, 89 + 128] : [20, 64 + 128, 64]);
  const evening = () => tpe("2026-12-24T18:40"), p = await openClouds(inColour((clock, area, time) => (clock >= "17:30" ? truePicture(area, time, clock === "17:50" ? () => [20, 64 + 128, 64] : night(clock), clock !== "17:50") : null), () => tpe("2026-12-24T18:20")), { now: evening, start: [] });
  await p.until(() => cloudCap(p) === "18:20 觀測 約 20 分鐘前 / 全臺");
  assert.match(p.$("tip-cloud").textContent, /晚上沒有陽光，改畫 10\.4 微米紅外線.*夜間的紅色可能是低雲或霧/s);
  assert.deepEqual([cloudOn(p), cloudSource(p), p.$("cloudMap").className, p.$("cloudLeg").textContent], [["全臺", "真實色"], "來源：NOAA、日本氣象廳", "", ""]);
  // The highest bits do not change the colours: grey in the west, red in the east
  const at = cloudColour(p, 270);
  assert.deepEqual([at(-100, 0), at(200, 0).map((v) => Math.round(v / 10))], [[39, 39, 39, 255], [20, 9, 8, 26]]);
  await p.settle();
  assert.deepEqual([cloudOn(p), cloudLines(p)[0]], [["全臺", "真實色"], "18:20 觀測 約 20 分鐘前"], "neither the look nor the time changes by itself");
  for (const [clock, note] of [["17:50", "這次無法標出低雲或霧。"], ["17:40", ""], ["17:20", ""]]) {
    while (!cloudCap(p).startsWith(clock)) { const before = cloudCap(p); p.$("cloudPrev").click(); await p.until(() => cloudCap(p) !== before && !/正在載入/.test(cloudCap(p))); }
    assert.equal(cloudCap(p), `${clock} 觀測 最新是 18:20 / 全臺${note && `。${note}`}`);
  }
  // The other looks have a picture of the same time
  cloudPress(p, "色調強化");
  await p.until(() => /^17:20 觀測 最新是 18:20 \/ 全臺：最低亮溫/.test(cloudCap(p)));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: with the sun down in a part of the picture, only a view that shows it tells that low cloud could not be marked", async () => {
  // Night east of 121.5 E: 蘇澳 lies there, 中壢 does not
  const p = await openClouds(inColour((clock, area, time) => truePicture(area, time, (lat, lon) => (lon > 121.5 ? [20, 64 + 128, 64] : [90, 64, 64]), false)));
  await p.until(() => /觀測/.test(cloudCap(p)));
  await allCounties(p);
  cloudPress(p, "真實色");
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 東亞。這次無法標出低雲或霧。");
  cloudPress(p, "蘇澳");
  await p.until(() => /觀測.+蘇澳鎮/.test(cloudCap(p)));
  assert.match(cloudCap(p), /^11:20 觀測 約 50 分鐘前 \/ 蘇澳鎮 \d+×\d+ 公里。這次無法標出低雲或霧。$/);
  cloudPress(p, "中壢");
  assert.match(cloudCap(p), /^11:20 觀測 約 50 分鐘前 \/ 中壢區 \d+×\d+ 公里$/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: without the latest picture the map starts with the one before, which has its own time", async () => {
  // NOAA has the infrared picture of 11:20 but not yet the other channels; 11:10 cannot be read
  let down = true;
  const p = await openClouds(inColour((clock, area, time) => (!down ? null : clock === "11:20" ? noTrue(area, time) : clock === "11:10" ? Response.json({ error: "測試" }, { status: 502 }) : null)), { start: [] });
  await p.until(() => cloudCap(p) === "11:00 觀測 約 70 分鐘前 / 全臺");
  await p.settle();
  assert.deepEqual([colourAsked(p), p.$("cloudNext").disabled, cloudWritten(p).filter((x) => /沒有|抓不到/.test(x))], [["taiwan 11:20", "taiwan 11:10", "taiwan 11:00"], true, []], "each time is asked for once");
  p.$("cloudPrev").click();
  await p.until(() => cloudCap(p) === "10:50 觀測 最新是 11:00 / 全臺");
  p.$("cloudNext").click();
  assert.equal(cloudCap(p), "11:00 觀測 約 70 分鐘前 / 全臺");
  cloudPress(p, "色調強化");
  await p.until(() => /^11:20 觀測 約 50 分鐘前 .*亮溫/.test(cloudCap(p)));
  cloudPress(p, "真實色");
  down = false;
  p.$("labAgain").click();
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: when nothing can be read for over an hour back, the map says so and does not go on asking", async () => {
  for (const [answer, cap, said] of [[() => Response.json({ error: "測試" }, { status: 502 }), "11:20 暫時抓不到，請按 ↻ 再試 / 全臺", "真實色雲圖暫時抓不到"], [(clock, area, time) => noTrue(area, time), "11:20 約 50 分鐘前 / 全臺：沒有真實色雲圖", "NOAA 沒有這個時間的資料"]]) {
    const p = await openClouds(inColour(answer), { start: [] });
    await p.until(() => cloudCap(p) === cap);
    await p.settle();
    assert.deepEqual([colourAsked(p).length, colourAsked(p).at(-1), cloudWritten(p).includes(said)], [7, "taiwan 10:20", true]);
    cloudPress(p, "色調強化");
    await p.until(() => /^11:20 觀測 約 50 分鐘前 .*亮溫/.test(cloudCap(p)));
    assert.deepEqual(p.errors, []);
    p.close();
  }
});

test("true colour: a time that NOAA does not have is told, and a failure only asks again on a tap", async () => {
  let down = false;
  const p = await openClouds(inColour((clock, area, time) => (clock === "11:00" && down ? Response.json({ error: "測試" }, { status: 502 }) : clock === "11:10" ? noTrue(area, time) : null)), { start: [] });
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  down = true;
  p.$("cloudPrev").click();
  await p.until(() => cloudCap(p) === "11:10 最新是 11:20 / 全臺：沒有真實色雲圖");
  p.$("cloudPrev").click();
  await p.until(() => /11:00 暫時抓不到/.test(cloudCap(p)));
  const n = colourAsked(p).length;
  await p.settle();
  assert.equal(colourAsked(p).length, n, "not asked for over and over");
  assert.ok(cloudWritten(p).includes("NOAA 沒有這個時間的資料"));
  // The words stand above the middle, where the pin or the township is, and no name lies under them
  await allCounties(p);
  cloudPress(p, "蘇澳");
  await p.until(() => /蘇澳/.test(cloudCap(p)));
  const texts = p.clouds.filter((c) => c[0] === "fillText"), said = texts.find((c) => c[1] === "NOAA 沒有這個時間的資料");
  assert.ok(said && said[3] < p.$("cloudMap").width / 3 && texts.length > 3);
  assert.deepEqual(texts.filter((c) => c !== said && Math.abs(c[3] - said[3]) < 25 && Math.abs(c[2] - said[2]) < 110).map((c) => c[1]), []);
  cloudPress(p, "全臺");
  down = false;
  p.$("labAgain").click();
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: East Asia can take longer, which is said, and keeps no other view waiting; the time before is loaded ahead there too", async () => {
  let open = null;
  const p = await openClouds(inColour((clock, area, time) => (area === "asia" && !open ? new Promise((r) => { open = () => r(truePicture(area, time)); }) : null)));
  await p.until(() => /觀測/.test(cloudCap(p)));
  cloudPress(p, "真實色");
  await p.until(() => open);
  assert.equal(cloudCap(p), "11:20 /  / 東亞。東亞的檔案比較大，請稍候。");
  assert.ok(turns(p, "sLogo")[0] && !p.clouds.some((c) => c[0] === "drawImage"), "never the infrared picture under this name");
  cloudPress(p, "全臺");
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  p.$("cloudPrev").click();
  await p.until(() => colourAsked(p).includes("taiwan 11:00"));
  cloudPress(p, "東亞"); open();
  await p.until(() => cloudCap(p) === "11:10 觀測 最新是 11:20 / 東亞");
  await p.settle();
  assert.deepEqual(colourAsked(p).filter((x) => x.startsWith("asia")), ["asia 11:20", "asia 11:10", "asia 11:00"]);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: another area's picture is asked for together with its latest infrared one, not after it", async () => {
  let give = null;
  const reply = inColour(), p = await openClouds(async (area, time, look) => { if (area === "taiwan" && !time) await new Promise((r) => { give = r; }); return reply(area, time, look); });
  await p.until(() => /觀測/.test(cloudCap(p)));
  cloudPress(p, "真實色");
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 東亞");
  cloudPress(p, "全臺");
  assert.equal(cloudCap(p), "11:20 /  / 全臺");
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 全臺");
  assert.deepEqual([colourAsked(p), !!give], [["asia 11:20", "taiwan 11:20"], true], "shown while the infrared one is still on its way");
  give();
  await p.settle();
  assert.equal(cloudCap(p), "11:20 觀測 約 50 分鐘前 / 全臺");
  cloudPress(p, "紅外光");
  assert.match(cloudCap(p), /^11:20 觀測.*全臺：最低亮溫/);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("true colour: around me the picture is cut out on the device; far from Taiwan it shows East Asia", async () => {
  const p = await openClouds(inColour(), { pos: [24.965, 121.225] });
  await p.until(() => /觀測/.test(cloudCap(p)));
  cloudPress(p, "真實色"); cloudPress(p, "所在地");
  await p.until(() => cloudCap(p) === "11:20 觀測 約 50 分鐘前 / 所在地周圍 40×40 公里");
  assert.ok(!p.requests.some((r) => /24\.96|121\.2/.test(r)), "the position is in no request");
  p.close();
  const far = await openClouds(inColour(), { pos: [35.68, 139.76] });
  await far.until(() => /觀測/.test(cloudCap(far)));
  cloudPress(far, "真實色"); cloudPress(far, "所在地");
  await far.until(() => cloudCap(far) === "11:20 觀測 約 50 分鐘前 / 東亞。你的位置不在臺灣附近，先顯示東亞。");
  assert.deepEqual([cloudOn(far), far.errors], [["東亞", "真實色"], []]);
  far.close();
});

/* ---------- Without a connection ---------- */
const storageOf = (p) => Object.fromEntries(Object.entries(p.w.localStorage).map(([k, v]) => [k, JSON.parse(v)]));
const noNet = (u) => { if (u.pathname.startsWith("/api/") || u.pathname === "/version.json") throw new TypeError("Failed to fetch"); };
const setOnline = (p, on) => { Object.defineProperty(p.w.navigator, "onLine", { value: on, configurable: true }); p.w.dispatchEvent(new p.w.Event(on ? "online" : "offline")); };
/** What the device has stored after the entry and forecast pages were seen with a connection */
async function visited(town = "中壢區", now = Date.now) {
  const v = { 中壢區: [5, 10, 2, 4] }, issued = later(now()), part = (k, from, to) => ({ k, issued, s: later(now() + from * H), e: later(now() + to * H), v });
  const rain = () => Response.json({ county: "桃園市", fetched: new Date(now()).toISOString(), periods: [part("radar", 0, 1), part("map", 1, 13)] });
  const p = openPage({ local: { wxPick: { c: "桃園市", town } }, now, answer: (u) => (u.pathname === "/api/rain" ? rain() : loadedNow(now)(u)) });
  await p.until(() => loaded(p) && p.$("town").value === town);
  p.$("goFc").click();
  await p.until(() => Object.keys(p.w.localStorage).filter((k) => /^wxKept:.*(towns|rain)/.test(k)).length === 2);
  await p.settle();
  const kept = storageOf(p); p.close();
  return kept;
}

test("offline: the page opens on the forecast loaded last, says when that was, and shows no warning and no observation", async () => {
  const at = Date.now(), local = await visited("中壢區", () => at), text = JSON.stringify(Object.entries(local).filter(([k]) => k.startsWith("wxKept:")));
  assert.match(text, /"p36"/);
  assert.doesNotMatch(text, /"(obs|warnings|stations)":[[{]/, "neither is kept");
  assert.doesNotMatch(text, /低溫特報/);
  const p = openPage({ local, browser: { onLine: false }, answer: noNet });
  await p.until(() => !p.$("offNote").hidden);
  await p.settle();
  assert.match(p.$("offNote").textContent, new RegExp(`^連不上網路，這是 .+${hhmm(at)} 載入的預報。警特報和觀測連上網路才會顯示。$`));
  assert.equal(p.$("place").textContent, "桃園市中壢區");
  assert.ok(cellsOf(p).length && cellsOf(p).every(([, hi, lo]) => /\d°$/.test(hi) && /\d°$/.test(lo)), "the cells of the township are kept as well");
  assert.match(p.$("homeSub").textContent, /^\d+\/\d+（.）預報 \d\d:\d\d 起$/, "the date of the forecast, no observation and no time of loading: that is in the note above");
  assert.deepEqual([p.$("goObs").disabled, p.$("obM").textContent, p.$("warnHome").innerHTML, p.$("stat").textContent], [true, "連上網路才會顯示", "", "先顯示上次選的地點"]);
  p.$("goFc").click();
  await p.until(() => /10/.test(p.$("rList").textContent) && /載入/.test(p.$("mCap").textContent));
  assert.match(p.$("rCap").textContent, new RegExp(`這是 .+${hhmm(at)} 載入的。$`));
  p.$("tabObs").click();
  assert.equal(p.$("nBox").hidden, true);
  assert.ok(p.$("pObs").classList.contains("gone"));
  assert.deepEqual(p.errors, []);
  p.close();
});

test("offline: everything is loaded anew once there is a connection", async () => {
  const local = await visited();
  let on = false;
  const p = openPage({ local, browser: { onLine: false }, answer: (u) => (on ? undefined : noNet(u)) });
  await p.until(() => !p.$("offNote").hidden);
  on = true; setOnline(p, true);
  await p.until(() => p.$("offNote").hidden && loaded(p));
  assert.match(p.$("homeSub").textContent, /觀測 .+ 更新於 \d/);
  assert.equal(p.$("goObs").disabled, false);
  assert.equal(warnings(p).length, 1);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("offline: periods that are over are left out, and a forecast is not shown after its end or after a week", async () => {
  const at = Date.now(), local = await visited(), first = local["wxKept:/api/town?county=%E6%A1%83%E5%9C%92%E5%B8%82&town=%E4%B8%AD%E5%A3%A2%E5%8D%80"].d.slots;
  const later = at + 9 * H, p = openPage({ local, now: () => later, browser: { onLine: false }, answer: noNet });
  await p.until(() => !p.$("offNote").hidden);
  const next = first.find((x) => Date.parse(x.e) > later);
  assert.ok(next && next !== first[0]);
  p.$("goFc").click();
  await p.until(() => !frames(p, "#threeH"));
  assert.match(p.$("sumTxt").textContent, new RegExp(` ${next.s.slice(11, 13)}–`));
  p.close();
  const old = openPage({ local, now: () => at + 8 * 24 * H, browser: { onLine: false }, answer: noNet });
  await old.until(() => /資料載入失敗：目前沒有網路/.test(old.w.document.body.textContent));
  assert.equal(old.$("offNote").hidden, true);
  assert.deepEqual(Object.keys(old.w.localStorage).filter((k) => k.startsWith("wxKept:")), []);
  old.close();
});

test("offline: a township that was never loaded says so and does not replace the saved place", async () => {
  const local = await visited(), p = openPage({ local, browser: { onLine: false }, answer: noNet });
  await p.until(() => !p.$("offNote").hidden && p.$("town").value === "中壢區");
  pickIn(p, "town", "大溪區");
  await p.settle();
  assert.match(p.w.document.body.textContent, /目前沒有網路/);
  assert.deepEqual(JSON.parse(p.w.localStorage.getItem("wxPick")), { c: "桃園市", town: "中壢區" });
  assert.deepEqual(p.errors, []);
  p.close();
});

test("offline: an error that the server reports is shown as such, not covered by the kept forecast", async () => {
  const local = await visited(), p = openPage({ local, answer: (u) => (u.pathname === "/api/overview" ? Response.json({ error: "氣象署暫時沒有回應" }, { status: 502 }) : undefined) });
  await p.until(() => /氣象署暫時沒有回應/.test(p.w.document.body.textContent));
  assert.equal(p.$("offNote").hidden, true);
  p.close();
});

test("offline: the research page shows the kept forecasts with their time", async () => {
  const online = await openLab(), local = storageOf(online); online.close();
  const p = openPage({ path: "lab", local, now: () => LAB_NOW + 36e5, browser: { onLine: false }, answer: noNet });
  await p.until(() => !p.$("labOff").hidden && labRows(p, 0).length === 2);
  assert.match(p.$("labOff").textContent, /^連不上網路，這是先前載入的預報（.*12:05）。雷達回波、衛星雲圖和強風特報連上網路才會更新。$/);
  assert.equal(labRows(p, 1).length, 2);
  assert.deepEqual(p.errors, []);
  p.close();
});

test("offline: the lamps of the strong wind warning go, both from an open research page and from one opened again", async () => {
  let on = true, at = LAB_NOW;
  const overview = async () => { const d = await galeAnswer("2026-12-24T10:00:00+08:00", "2026-12-25T23:00:00+08:00", { 桃園市: [["橙色", "中壢區"]] }).json(); for (const c of Object.values(d.counties)) c.periods = labWeek(10).periods; return Response.json(d); };
  const rest = withGales(overview), answer = (u) => (on ? rest(u) : noNet(u));
  const p = await openLab({ now: () => at, answer });
  await p.until(() => labLamps(p).some(Boolean));
  assert.ok(p.w.localStorage.getItem("wxKept:/api/overview"));
  on = false; at += 36e5;
  p.$("labAgain").click();
  await p.until(() => !p.$("labOff").hidden && windNotes(p).length);
  assert.deepEqual([windNotes(p), labLamps(p)], [["目前讀不到強風特報。"], [null, null]]);
  const local = storageOf(p); p.close();
  const again = openPage({ path: "lab", local, now: () => at, browser: { onLine: false }, answer });
  await again.until(() => !again.$("labOff").hidden && windNotes(again).length);
  assert.deepEqual([windNotes(again), labLamps(again)], [["目前讀不到強風特報。"], [null, null]]);
  on = true; setOnline(again, true);
  await again.until(() => labLamps(again).some(Boolean));
  assert.deepEqual([again.$("labOff").hidden, windNotes(again), again.errors], [true, [], []]);
  again.close();
});

/* ---------- The guide to install the page ---------- */
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)", DROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)";
const guide = (p) => (p.$("inst").hidden ? null : p.$("inst").textContent.replace(/\s+/g, ""));
const keysIn = (p) => [...p.$("inst").querySelectorAll("li")].map((li) => [...li.querySelectorAll("kbd")].map((k) => k.textContent || k.querySelector("svg").getAttribute("aria-label")));

test("install: the first visit shows the steps of the browser in use, and none where there is nothing to do", async () => {
  const open = (userAgent, more) => openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: { userAgent, ...more } });
  const last = [["檢視較多"], ["加入主畫面"], ["加入"]];
  for (const [ua, steps] of [
    [`${IPHONE} Version/26.7 Mobile/15E148 Safari/604.1`, [["分享", "更多", "頁面選單"], ...last]],
    [`${IPHONE} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, [["分享"], ...last]],
    [`${DROID} Firefox/146.0`, [["選單"], ["安裝", "加到主畫面"]]],
  ]) {
    const p = open(ua);
    assert.match(guide(p), /^把metéōron加到主畫面沒網路也能看上次的預報/, ua);
    assert.deepEqual(keysIn(p), steps, ua);
    assert.equal(p.$("inst").querySelector("a, .go"), null, ua);
    p.close();
  }
  const line = open(`${IPHONE} Safari Line/15.20.0`);
  assert.match(guide(line), /^LINE裡不能安裝/);
  assert.equal(line.$("inst").querySelector("a").href, `${base}/?openExternalBrowser=1`);
  line.close();
  for (const [ua, more] of [["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"], [`${IPHONE} Mobile/15E148 [FBAN/FBIOS]`], [`${IPHONE} Version/26.7 Mobile/15E148 Safari/604.1`, { standalone: true }]]) {
    const p = open(ua, more);
    assert.deepEqual([guide(p), p.$("instAgain").hidden], [null, true], ua);
    p.close();
  }
});

test("install: once closed the guide stays away, and the button in the info panel opens it again", async () => {
  const userAgent = `${IPHONE} Version/26.7 Mobile/15E148 Safari/604.1`, p = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: { userAgent } });
  await p.until(() => loaded(p));
  p.$("inst").querySelector(".x").click();
  assert.deepEqual([guide(p), p.w.localStorage.getItem("wxInstall")], [null, "1"]);
  p.close();
  const again = openPage({ local: { wxPick: { c: "桃園市", town: "中壢區" }, wxInstall: 1 }, browser: { userAgent } });
  await again.until(() => again.$("obT").textContent !== "—");
  assert.equal(guide(again), null);
  again.$("infoBtn").click();
  assert.equal(again.$("instAgain").hidden, false);
  again.$("instAgain").click();
  assert.equal(again.$("info").hidden, true);
  assert.equal(keysIn(again).length, 4);
  assert.equal(again.w.document.activeElement.textContent, "把 metéōron 加到主畫面");
  assert.deepEqual(again.errors, []);
  again.close();
});

const CHROME = { local: { wxPick: { c: "桃園市", town: "中壢區" } }, browser: { userAgent: `${DROID} Chrome/143.0.0.0 Mobile Safari/537.36` }, prompts: true };

test("install: the button is there before the browser offers its install window, and lists the steps of its menu until then", async () => {
  const p = openPage(CHROME), text = "把metéōron加到主畫面沒網路也能看上次的預報";
  assert.equal(guide(p), `${text}安裝`);
  p.$("instGo").click();
  assert.deepEqual(keysIn(p), [["選單"], ["安裝", "加到主畫面"]]);
  assert.equal(p.w.document.activeElement.textContent, "把 metéōron 加到主畫面");
  const e = new p.w.Event("beforeinstallprompt", { cancelable: true }); e.prompt = () => {}; p.w.dispatchEvent(e);
  assert.equal(guide(p), `${text}安裝`, "the button is back once it can open the window");
  p.close();
});

test("install: where the browser has an install window, one button opens it, once", async () => {
  const p = openPage(CHROME);
  let asked = 0, say;
  const offer = () => { const e = new p.w.Event("beforeinstallprompt", { cancelable: true }); e.prompt = () => { asked++; }; e.userChoice = new Promise((f) => { say = f; }); p.w.dispatchEvent(e); return e; };
  assert.equal(offer().defaultPrevented, true);
  assert.match(guide(p), /安裝$/);
  p.$("instGo").click();
  assert.equal(asked, 1);
  say({ outcome: "accepted" }); await p.settle();
  assert.deepEqual([guide(p), p.w.localStorage.getItem("wxInstall")], [null, "1"]);
  offer();
  assert.equal(guide(p), null, "an offer after that does not bring the card back");
  p.$("infoBtn").click(); p.$("instAgain").click();
  assert.equal(asked, 2, "the button in the info panel opens the window directly");
  assert.deepEqual(p.errors, []);
  p.close();
});
