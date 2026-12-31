// Tests for the service worker, run with a small stand-in for the browser's cache and network
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ROOT = "https://mjay-atm.github.io/meteoron/", code = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const file = (path) => readFileSync(new URL(`../public/${path || "index.html"}`, import.meta.url));

/** net: (url) => a Response, or a promise of one; it throws without a connection */
function start(net) {
  const on = {}, stored = new Map(), asked = [];
  const addr = (r) => (typeof r === "string" ? r : r.url);
  const fetch = async (r) => { asked.push(addr(r)); return net(addr(r)); };
  const cache = {
    match: async (k) => stored.get(k)?.clone(), put: async (k, res) => { stored.set(k, res); },
    add: async (r) => { const res = await fetch(r); if (!res.ok) throw new TypeError("not ok"); stored.set(addr(r), res); },
  };
  const self = { registration: { scope: ROOT }, addEventListener: (type, f) => { on[type] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  vm.runInNewContext(code, { self, caches: { open: async () => cache }, fetch, Request, Response, URL, Promise, setTimeout: (f) => setTimeout(f, 30) });      // the wait for a weak signal is 30 ms here
  const waits = [], event = (more) => ({ waitUntil: (x) => waits.push(x), ...more });
  return {
    stored, asked,
    install: async () => { on.install(event()); await Promise.all(waits); },
    /** What the page gets, or undefined when the request is left to the browser */
    get: (path, mode = "cors", method = "GET") => { let answer; on.fetch(event({ request: { url: new URL(path, ROOT).href, method, mode }, respondWith: (x) => { answer = x; } })); return answer; },
    done: () => Promise.allSettled(waits),
  };
}
const site = (url) => { const path = url.slice(ROOT.length).split("?")[0]; try { return new Response(file(path)); } catch { return new Response("", { status: 404 }); } };
const down = () => { throw new TypeError("Failed to fetch"); };

test("service worker: after the installation every page address, the icons and all outlines open without a connection", async () => {
  let net = site;
  const sw = start((u) => net(u));
  await sw.install();
  net = down;
  for (const path of ["", "?v=abc-1", "index.html", "lab", "lab/", "sources", "privacy?x"]) assert.equal(await (await sw.get(path, "navigate")).text(), file("").toString(), path);
  const outlines = Object.values(JSON.parse(file("geo/index.json"))).map((id) => `geo/${id}.json`);
  assert.equal(outlines.length, 22);
  for (const path of [...outlines, "geo/index.json", "geo/coast.json", "icons/icon.svg", "manifest.webmanifest"]) assert.deepEqual(Buffer.from(await (await sw.get(path)).arrayBuffer()), file(path), path);
});

test("service worker: with a connection the newest page is shown, and stored for later", async () => {
  let net = site;
  const sw = start((u) => net(u));
  await sw.install();
  net = () => new Response("the new version");
  assert.equal(await (await sw.get("?v=2", "navigate")).text(), "the new version");
  await sw.done();
  net = down;
  assert.equal(await (await sw.get("lab", "navigate")).text(), "the new version");
});

test("service worker: the data, the version check, other sites and other pages of this host are left to the browser", async () => {
  const sw = start(site);
  await sw.install();
  for (const path of ["version.json?t=1", "sw.js", "api/overview", "/api/overview", "https://cwa-mcp.example.workers.dev/api/overview", "/other/"]) assert.equal(sw.get(path), undefined, path);
  for (const path of ["mcp/x", "other", "/other/"]) assert.equal(sw.get(path, "navigate"), undefined, path);
  assert.equal(sw.get("geo/H.json", "cors", "POST"), undefined);
});

test("service worker: a weak signal or a failing server gives the stored page; a missing page or a redirect is not stored", async () => {
  let net = site;
  const sw = start((u) => net(u)), page = file("").toString();
  await sw.install();
  net = () => new Promise(() => {});
  assert.equal(await (await sw.get("", "navigate")).text(), page, "no answer in time");
  net = () => new Response("oops", { status: 503 });
  assert.equal(await (await sw.get("", "navigate")).text(), page, "server error");
  net = () => new Response("not here", { status: 404 });
  assert.equal(await (await sw.get("", "navigate")).text(), "not here");
  net = () => Object.defineProperty(new Response("sign in"), "redirected", { value: true });      // the page of a public Wi-Fi
  assert.equal(await (await sw.get("", "navigate")).text(), "sign in");
  await new Promise((r) => setTimeout(r, 60));
  net = down;
  assert.equal(await (await sw.get("", "navigate")).text(), page);
});

test("service worker: without a stored copy it waits for the network, and the fonts are not waited for long", async () => {
  const sw = start((u) => new Promise((r) => setTimeout(() => r(new Response(u)), 80)));
  assert.equal(await (await sw.get("geo/H.json")).text(), `${ROOT}geo/H.json`);
  assert.equal((await sw.get("https://fonts.googleapis.com/css2?family=X", "no-cors")).type, "error");
  const fast = start(() => new Response("css"));
  assert.equal(await (await fast.get("https://fonts.googleapis.com/css2?family=X", "no-cors")).text(), "css");
});

test("service worker: a file that is missing does not stop the installation, a missing page does", async () => {
  await start((u) => (/geo|icon/.test(u) ? new Response("", { status: 404 }) : site(u))).install();
  await assert.rejects(start(down).install());
});
