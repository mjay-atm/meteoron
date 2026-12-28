// The cloud pictures' Durable Objects (src/pictures.js): the ones near NOAA's bucket read, the one near the visitors keeps, and what is likely to be asked for is read ahead.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { RainForecast } from "../src/rain.js";
import { bucket } from "./satellite.mjs";

const HOUR = 3600e3, STEP = 600e3, GREY = Object.assign(() => 0.2, { same: true }), warm = { value: () => 2, drops: () => -2, light: GREY };
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

/** All the objects, each with a storage of its own, at a Taiwan time of 2026-12-26. asked: "05:20 C13" for each list or file of NOAA's, once each */
function setup(t, now, noaa, { ahead = "on" } = {}) {
  const at = (clock) => Date.parse(`2026-12-26T${clock}:00+08:00`), asked = new Set(), self = { noaa }, objects = new Map(), used = [];
  mock.timers.enable({ apis: ["Date"], now: at(now) });
  t.after(() => mock.timers.reset());
  globalThis.fetch = async (u) => {
    const url = new URL(u);
    if (url.host !== "noaa-himawari9.s3.amazonaws.com") return new Response("", { status: 503 });
    const [, y, m, d, h, min, band] = /ISatSS\/(\d+)\/(\d+)\/(\d+)\/(\d\d)(\d\d)\/.*M1(C\d+)/.exec(url.href);
    asked.add(`${new Date(Date.UTC(y, m - 1, d, +h + 8, min)).toISOString().slice(11, 16)} ${band}`);
    const body = await self.noaa(url);
    return new Response(body, { status: body == null ? 404 : 200 });
  };
  const start = () => {
    const saved = new Map(), storage = {
      get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); }, delete: async (keys) => { for (const k of keys) saved.delete(k); },
      list: async ({ start, end, limit }) => new Map([...saved].filter(([k]) => k >= start && k < end).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
    };
    return { saved, it: new RainForecast({ storage }, env) };
  };
  const env = { CLOUD_AHEAD: ahead, RAIN: { idFromName: (n) => n, get: (n, { locationHint }) => ({ fetch: (u) => {
    if (!objects.has(n)) objects.set(n, start());
    used.push(`${n} ${locationHint} ${new URL(u).pathname}`);
    return objects.get(n).it.fetch(new Request(u));
  } }) } };
  const kept = () => objects.get("clouds")?.saved || new Map();
  const get = (query) => { _resetForTests(); return worker.fetch(new Request(`https://w.example/api/clouds?${query}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  /** What is asked of NOAA while a job runs, up to the end of the reading ahead that it starts */
  const during = async (job) => { asked.clear(); await job(); await objects.get("clouds")?.it.clouds.running; return [...asked].sort(); };
  return Object.assign(self, { at, env, get, during, used, kept, objects, cron: () => during(() => worker.scheduled({ cron: "* * * * *" }, env)), look: (area = "asia") => during(async () => assert.equal((await get(`area=${area}`)).status, 200)),
    pictures: () => [...kept().keys()].filter((k) => k.startsWith("cloud:")).map((k) => `${k.slice(17, 22)} ${k.slice(32)}`).sort() });
}
const four = (clock) => ["asia", "colour-asia", "colour-taiwan", "taiwan"].map((name) => `${clock} ${name}`);

test("reading ahead: once a visitor has looked, every minute the newest pictures come first and then some of the day before, so that nobody waits for them", async (t) => {
  const S = setup(t, "05:35", null), times = Array.from({ length: 12 }, (_, i) => S.at("05:20") - i * STEP);
  S.noaa = bucket({ times, ...warm });
  // Nobody has looked yet, so nothing is read
  assert.deepEqual([await S.cron(), S.pictures()], [[], []]);
  // A visitor gets the latest picture. The others of that time and of the two before are read meanwhile.
  await S.look();
  assert.deepEqual(S.pictures(), ["05:00", "05:10", "05:20"].flatMap(four));
  assert.deepEqual([...new Set(S.used)].sort(), ["clouds apac /clouds", "clouds apac /clouds/ahead", ...[0, 1, 2, 3].map((i) => `noaa-${i} enam /noaa/lines`), "noaa-scan enam /noaa/scan"]);
  assert.deepEqual([...S.objects].filter(([n]) => n !== "clouds").map(([, o]) => o.saved.size), [0, 0, 0, 0, 0], "the objects near the bucket keep nothing");
  assert.deepEqual(await S.during(async () => { for (const q of ["area=taiwan", ...["05:20", "05:00"].flatMap((c) => ["asia", "taiwan"].flatMap((a) => ["", "&look=colour"].map((look) => `area=${a}${look}&time=2026-12-26T${c}:00%2B08:00`)))]) assert.equal((await S.get(q)).status, 200, q); }), [], "all of them are there");
  // The next minutes go on with the older ones; each is read once
  mock.timers.setTime(S.at("05:36"));
  assert.deepEqual(await S.cron(), ["04:30 C07", "04:30 C13", "04:40 C07", "04:40 C13", "04:50 C07", "04:50 C13"]);
  // A new scan is read before the rest, at most a minute after it is whole
  mock.timers.setTime(S.at("05:45"));
  S.noaa = bucket({ times: [S.at("05:30"), ...times], ...warm });
  await S.cron();
  assert.deepEqual([S.pictures().filter((k) => k.startsWith("05:30")), S.pictures().at(0)], [four("05:30"), "04:10 asia"]);
  assert.ok(!(await S.look()).some((x) => x.startsWith("05:3")), "it is there for the visitor");
});

test("reading ahead: the true colour of East Asia by day, 140 MB a time, only within an hour of a look and only for two hours back", async (t) => {
  const S = setup(t, "13:35", null), times = ["13:20", "11:30", "11:20"].map(S.at);
  S.noaa = bucket({ times, ...warm });
  await S.look();
  // The times without a scan in between are given up after ten runs
  for (let i = 1; i < 45; i++) { mock.timers.setTime(S.at("13:35") + i * 60e3); await S.cron(); }
  assert.deepEqual(S.pictures(), [...four("11:20").filter((k) => k !== "11:20 colour-asia"), ...four("11:30"), ...four("13:20")]);
  // An hour later nobody has looked again: the newest one without it, until the next look
  mock.timers.setTime(S.at("14:36"));
  S.noaa = bucket({ times: [S.at("14:20"), ...times], ...warm });
  await S.cron();
  assert.deepEqual(S.pictures().filter((k) => k.startsWith("14:20")), ["14:20 asia", "14:20 colour-taiwan", "14:20 taiwan"]);
  await S.look();
  assert.deepEqual(S.pictures().filter((k) => k.startsWith("14:20")), four("14:20"));
});

test("reading ahead: it stops two days after the last look, and is off unless CLOUD_AHEAD says on", async (t) => {
  const S = setup(t, "05:35", null);
  S.noaa = bucket({ times: [S.at("05:20")], ...warm });
  await S.look();
  mock.timers.setTime(S.at("05:35") + 48 * HOUR + 60e3);
  S.objects.get("clouds").it = new RainForecast({ storage: S.objects.get("clouds").it.storage }, S.env); // started again, as after every pause
  assert.deepEqual(await S.cron(), []);
  mock.timers.reset();
  const off = setup(t, "05:35", null, { ahead: "off" });
  off.noaa = bucket({ times: [off.at("05:20")], ...warm });
  assert.deepEqual([await off.cron(), off.used], [[], []]);
  assert.deepEqual([await off.look(), off.pictures()], [["03:40 C13", "03:50 C13", "04:00 C13", "04:10 C13", "04:20 C13", "04:30 C13", "04:40 C13", "04:50 C13", "05:00 C13", "05:10 C13", "05:20 C13"], ["05:20 asia", "05:20 taiwan"]]);
});

test("reading ahead: what cannot be read holds nothing up, is tried again in the next runs and then given up", async (t) => {
  const S = setup(t, "05:35", null), good = bucket({ times: [S.at("05:20"), S.at("05:00")], ...warm });
  // 05:10 is missing, and one file of 05:20 breaks off
  S.noaa = (url) => (/2120.*C07-T036/.test(url.pathname) ? null : good(url));
  const { log } = await quiet(() => S.look());
  assert.match(log, /rain:clouds:ahead.*C07-T036.*HTTP 404/);
  assert.deepEqual(S.pictures(), [...four("05:20").filter((k) => k !== "05:20 colour-asia"), ...four("05:00")].sort());
  let runs = 0;
  await quiet(async () => { for (let i = 1; i < 14; i++) { mock.timers.setTime(S.at("05:35") + i * 1000); if ((await S.cron()).some((x) => x.startsWith("05:10"))) runs++; } });
  assert.equal(runs, 9, "ten times with the first one");
  S.noaa = bucket({ times: [S.at("05:20")], ...warm });
  assert.equal((await S.get("area=asia&look=colour&time=2026-12-26T05:20:00%2B08:00")).status, 200);
  assert.ok(S.pictures().includes("05:20 colour-asia"), "given up only here: a visitor's look still reads it");
});

test("the object for the rain deletes the cloud pictures that it kept before", async () => {
  const saved = new Map([["O-A0043-004", {}], ["echo:2026-12-26T05:20:00+08:00", {}], ...Array.from({ length: 30 }, (_, i) => [`cloud:2026-12-26T05:20:00+08:00:${i}`, {}])]);
  const storage = { get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, v); }, delete: async (keys) => { for (const k of keys) saved.delete(k); }, list: async ({ start, end, limit }) => new Map([...saved].filter(([k]) => k >= start && k < end).slice(0, limit)) };
  globalThis.fetch = async () => new Response("", { status: 503 });
  await quiet(async () => { for (let i = 0; i < 2; i++) { const rain = new RainForecast({ storage }, {}); await rain.fetch(new Request("https://rain/model?county=")); } });
  assert.deepEqual([...saved.keys()], ["echo:2026-12-26T05:20:00+08:00"]);
});
