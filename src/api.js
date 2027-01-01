/**
 * Data API for the weather page (/api/overview, /api/town, /api/towns, /api/rain, /api/radar, /api/clouds, /api/stations, /api/points, /api/history, /api/pressure),
 * for the log of the requests for gusts (/api/gust-log, public/gust-log.html) and for the winds kept to compare with observations (/api/winds).
 *
 * /api/rain gives the townships' amounts; with map=1 the distribution too, as outlines to draw on the map;
 * with week=1 the periods of CWA's numerical models as well.
 * /api/radar gives the latest radar echoes; with time=2026-12-26T21:50:00+08:00 those of a time in the last day.
 * /api/clouds?area=asia (or taiwan) gives the latest infrared cloud picture: a line of JSON, then a byte per point (src/clouds.js);
 * with a time as for the radar echoes that of this time. With look=colour and a time, the true colour picture (src/truecolour.js).
 *
 * Protection:
 *  1. Origin check: only requests from this site's page (or origins in ALLOWED_ORIGINS).
 *     Not for /api/winds, which no page uses: it is read by scripts and opened by its address, and holds only CWA's public forecasts.
 *  2. Rate limit: at most RATE_LIMIT_PER_MIN requests per client per minute (default 60).
 *     A client is an IPv4 address or an IPv6 /64 network.
 *     Uses the API_LIMITER binding (Cloudflare Rate Limiting) if set, else an in-memory counter.
 *  3. Cache: results, and the CWA data shared between townships, stay in memory for a few minutes
 *     (and in the Cloudflare cache where available). A result with observations goes together with the
 *     station list it was made from, within a minute, so the waits do not add up. Failures are remembered
 *     briefly too. Only known county and township names reach CWA, so its traffic stays bounded per Worker instance.
 */
import {
  TOWNSHIP_DATASETS, COUNTIES, UserError, cwaFetch, get, arr, num, clean, numClean,
  normalizeCounty, normalizeName, parseStations, parseGauges, parseCountyHazards, parseHazardDetails,
  parseTownAlerts, parseCounty36h, distanceKm, round,
} from "./cwa.js";
import { gustLog, pressureDay, stationHistory } from "./archive.js";
import { AREAS } from "./clouds.js";
import { cloudPicture, trueColour } from "./pictures.js";
import { radarEchoes, rainForecast } from "./rain.js";
import { pastTime } from "./shared.js";
import { keptWinds } from "./winds.js";

const RESULT_TTL = 300; // seconds: parsed API results
const RADAR_TTL = 60; // seconds: radar echoes. New ones come every 10 minutes, and past ones are kept by the Durable Object
const CLOUDS_TTL = 60; // seconds: cloud pictures, likewise
const STATIONS_TTL = 60; // seconds: station observations shared by all townships
const HISTORY_TTL = 60; // seconds: one station's saved observations, so that a new gust soon shows; the log of the requests for gusts likewise
const LIVE_TTL = 30; // seconds: CWA's 10-minute observations and gauges in the Cloudflare cache. The gauges are about 5 minutes ahead of the weather words, so waits must stay short
const STATIC_TTL = 3600; // seconds: township lists, county forecast points, sunrise/sunset
const FAIL_TTL = 20; // seconds: a failed build is remembered, so retries do not each reach CWA
const BREAK_TTL = 3; // seconds: the same for an error of this site's own, so that ↻ soon tries again; the Durable Object was asked twice by then
const INFLIGHT_MAX_MS = 15000; // stop sharing a build that has run this long
const OBS_PARAMS = {
  WeatherElement: ["Weather", "Now", "WindDirection", "WindSpeed", "AirTemperature", "RelativeHumidity", "AirPressure", "DailyHigh", "DailyLow", "GustInfo", "Max10MinAverage", "UVIndex", "VisibilityDescription", "SunshineDuration"],
  GeoInfo: ["Coordinates", "CountyName", "TownName"],
};
const GAUGE_PARAMS = { RainfallElement: ["Past10Min"], GeoInfo: ["CountyName"] };
const WEEK_ELEMENTS = ["天氣現象", "最高溫度", "最低溫度", "12小時降雨機率"];
const TOWN_WEEK_ELEMENTS = [...WEEK_ELEMENTS, "風向", "風速"];
const TOWN_ELEMENTS = ["溫度", "天氣現象", "3小時降雨機率", "風向", "風速", "相對濕度"];

export async function handleApi(request, env, ctx, url) {
  const origin = request.headers.get("Origin");
  const allowed = allowedOrigins(env, url);
  const cors = origin && allowed.includes(origin) && origin !== url.origin
    ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};

  if (request.method === "OPTIONS") {
    if (!cors["Access-Control-Allow-Origin"]) return jsonRes({ error: "forbidden" }, 403);
    return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400" } });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return jsonRes({ error: "method not allowed" }, 405, { Allow: "GET" });
  const route = url.pathname.replace(/\/+$/, "");
  if (route !== "/api/winds" && !isAllowedRequest(request, allowed)) return jsonRes({ error: "forbidden" }, 403);
  if (!(await underLimit(request, env))) return jsonRes({ error: "請求太頻繁，請稍後再試。" }, 429, { ...cors, "Retry-After": "60" });

  const withStations = () => Math.min(RESULT_TTL, Math.max(1, left("stations")));
  try {
    let key, build, ttl = RESULT_TTL;
    if (route === "/api/overview") {
      key = "overview";
      build = () => buildOverview(env, ctx);
      ttl = withStations;
    } else if (route === "/api/town") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      const townParam = url.searchParams.get("town");
      const town = townParam ? normalizeName(townParam) : "";
      if (town && !/^[\u4e00-\u9fff]{1,8}$/.test(town)) return jsonRes({ error: "鄉鎮名稱不正確" }, 400, cors);
      // Check against the cached list first, so unknown names neither reach CWA nor fill the cache
      if (town && !(await townList(env, ctx, county)).some((t) => t.n === town)) {
        return jsonRes({ error: `在${county}找不到「${town}」。` }, 404, cors);
      }
      key = `town:${county}:${town}`;
      build = () => buildTown(env, ctx, county, town);
      ttl = withStations;
    } else if (route === "/api/towns") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      key = `towns:${county}`;
      build = () => buildTowns(env, ctx, county);
    } else if (route === "/api/rain") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      const map = url.searchParams.has("map"), week = url.searchParams.has("week");
      key = `rain:${county}:${map}:${week}`;
      build = () => rainForecast(env, county, { map, week });
    } else if (route === "/api/radar") {
      // The whole grid: the page picks the area to show, so a visitor's position stays on the device
      const asked = url.searchParams.get("time"), time = asked && pastTime(asked);
      if (asked && !time) return jsonRes({ error: "時間不正確：只有最近一天、每 10 分鐘一次的雷達回波。" }, 400, cors);
      key = `radar:${time || ""}`;
      build = () => radarEchoes(env, time);
      ttl = RADAR_TTL;
    } else if (route === "/api/clouds") {
      const area = url.searchParams.get("area") || "", asked = url.searchParams.get("time"), time = asked && pastTime(asked), look = url.searchParams.get("look");
      if (look !== null && !(look === "colour" && asked)) return jsonRes({ error: "雲圖的種類不正確" }, 400, cors);
      if (!Object.hasOwn(AREAS, area)) return jsonRes({ error: "雲圖的範圍不正確" }, 400, cors);
      if (asked && !time) return jsonRes({ error: "時間不正確：只有最近一天、每 10 分鐘一次的衛星雲圖。" }, 400, cors);
      // Handed on as the Durable Object compressed it, so it costs this request no CPU time
      return new Response(await once(`clouds:${look || ""}:${area}:${time || ""}`, CLOUDS_TTL, () => (look ? trueColour : cloudPicture)(env, area, time), ctx), {
        encodeBody: "manual",
        headers: { "Content-Type": "application/octet-stream", "Content-Encoding": "gzip", "Cache-Control": "private, max-age=60", ...cors },
      });
    } else if (route === "/api/stations") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      key = `stations:${county}`;
      build = () => buildStations(env, ctx, county);
      ttl = withStations;
    } else if (route === "/api/points") {
      key = "points";
      build = () => buildPoints(env, ctx);
    } else if (route === "/api/history") {
      const id = url.searchParams.get("station") || "";
      if (!/^[A-Z0-9]{4,8}$/.test(id)) return jsonRes({ error: "測站代碼不正確" }, 400, cors);
      // Only stations CWA lists now, so made-up IDs neither reach the archive nor fill the cache
      if (!(await stationList(env, ctx)).some((s) => s.station_id === id)) return jsonRes({ error: "找不到這個測站。" }, 404, cors);
      key = `history:${id}`;
      build = () => stationHistory(env, id);
      ttl = HISTORY_TTL;
    } else if (route === "/api/pressure") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      key = `pressure:${county}`;
      build = async () => pressureDay(env, (await stationList(env, ctx)).filter((s) => normalizeName(s.county) === county).map((s) => s.station_id));
    } else if (route === "/api/gust-log") {
      key = "gust-log";
      build = () => gustLog(env);
      ttl = HISTORY_TTL;
    } else if (route === "/api/winds") {
      const res = await keptWinds(env, url.searchParams); // not cached: an entry can have 1 MB
      return new Response(res.body, { status: res.status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors } });
    } else {
      return jsonRes({ error: "not found" }, 404, cors);
    }
    const body = await cached(key, build, ctx, ttl);
    return new Response(body, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": `private, max-age=${Math.min(60, left(key))}`, ...cors },
    });
  } catch (e) {
    const message = e instanceof UserError ? e.message : "伺服器內部錯誤";
    const status = e instanceof UserError ? 502 : 500;
    return jsonRes({ error: message }, status, cors);
  }
}

function jsonRes(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

// ===================== Origin check =====================

/** This site's origin + ALLOWED_ORIGINS (comma- or space-separated, e.g. "https://weather.example.com") */
export function allowedOrigins(env, url) {
  const extra = String(env.ALLOWED_ORIGINS || "")
    .split(/[\s,]+/).map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return [url.origin, ...extra];
}

/**
 * Browser requests carry Origin, Sec-Fetch-Site or Referer.
 * - If Origin is present it must be allowed.
 * - If Sec-Fetch-Site is cross-site or same-site, Origin must be allowed.
 * - At least one signal must show an allowed page; requests with none (e.g. scripts) are rejected.
 * Scripts can forge headers, so this only stops other sites embedding the API; the real cap is
 * the rate limit plus caching.
 */
export function isAllowedRequest(request, allowed) {
  const origin = request.headers.get("Origin");
  if (origin && !allowed.includes(origin)) return false;
  const site = request.headers.get("Sec-Fetch-Site");
  if ((site === "cross-site" || site === "same-site") && !(origin && allowed.includes(origin))) return false;
  if (origin && allowed.includes(origin)) return true;
  if (site === "same-origin") return true;
  const referer = request.headers.get("Referer");
  if (referer) {
    try { return allowed.includes(new URL(referer).origin); } catch { return false; }
  }
  return false;
}

// ===================== Rate limit =====================

const hits = new Map(); // client key -> { count, reset }

/** Rate-limit key: the IPv4 address, or the /64 network for IPv6 (one subscriber usually holds a whole /64) */
export function clientKey(ip) {
  if (!ip) return "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [], right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

async function underLimit(request, env) {
  const ip = clientKey(request.headers.get("CF-Connecting-IP"));
  if (env.API_LIMITER && typeof env.API_LIMITER.limit === "function") {
    try {
      const { success } = await env.API_LIMITER.limit({ key: ip });
      return success;
    } catch { /* fall back to the in-memory counter if the binding fails */ }
  }
  const limit = Number(env.RATE_LIMIT_PER_MIN) > 0 ? Number(env.RATE_LIMIT_PER_MIN) : 60;
  const now = Date.now();
  let h = hits.get(ip);
  if (!h || h.reset <= now) {
    h = { count: 0, reset: now + 60000 };
    hits.set(ip, h);
    if (hits.size > 5000) for (const [k, v] of hits) { if (v.reset <= now || hits.size > 5000) hits.delete(k); }
  }
  h.count++;
  return h.count <= limit;
}

// ===================== Cache (memory + Cloudflare cache) =====================

const memory = new Map(); // key -> { expires, value } or { expires, error }
const inflight = new Map(); // key -> { at, promise }

function remember(key, entry, ttl) {
  memory.delete(key); // re-insert, so the oldest entry is dropped first
  const now = Date.now();
  for (const [k, m] of memory) if (m.expires <= now) memory.delete(k); // radar echoes are large, so nothing stays longer than needed
  memory.set(key, { ...entry, expires: now + ttl * 1000 });
  if (memory.size > 500) memory.delete(memory.keys().next().value);
}

/** Seconds until a value in memory is dropped */
const left = (key) => Math.max(0, Math.floor(((memory.get(key)?.expires ?? 0) - Date.now()) / 1000));

/** Compute a value once per key: concurrent callers share one build, and results and failures stay in memory for a while. ttl: seconds, or a function that gives them once the value is there */
async function once(key, ttl, build, ctx) {
  const m = memory.get(key);
  if (m && m.expires > Date.now()) {
    if (m.error) throw m.error;
    return m.value;
  }
  const running = inflight.get(key);
  if (running && Date.now() - running.at < INFLIGHT_MAX_MS) return running.promise;

  const promise = (async () => {
    try {
      const value = await build();
      remember(key, { value }, typeof ttl === "function" ? ttl() : ttl);
      return value;
    } catch (error) {
      logFailure(key, error);
      remember(key, { error }, error instanceof UserError ? FAIL_TTL : BREAK_TTL);
      throw error;
    }
  })();
  const entry = { at: Date.now(), promise };
  inflight.set(key, entry);
  const done = promise.catch(() => {}).finally(() => { if (inflight.get(key) === entry) inflight.delete(key); });
  if (ctx && ctx.waitUntil) ctx.waitUntil(done); // finish for the other callers even if this client leaves
  return promise;
}

/** Cache a result as JSON text, in memory and in the Cloudflare cache */
async function cached(key, build, ctx, ttl) {
  const m = memory.get(key);
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request(`https://meteoron.internal/api-cache/${encodeURIComponent(key)}?v=4`); // raise v when a result gains or loses fields
  if (cache && !(m && m.expires > Date.now())) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.text();
        remember(key, { value: body }, Math.min(60, (Number(hit.headers.get("X-Until")) - Date.now()) / 1000));
        return body;
      }
    } catch { /* recompute when the cache is unavailable */ }
  }
  return once(key, ttl, async () => {
    const body = JSON.stringify(await build());
    if (cache) {
      const seconds = typeof ttl === "function" ? ttl() : ttl;
      const put = cache.put(cacheKey, new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${seconds}`, "X-Until": String(Date.now() + seconds * 1000) },
      })).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return body;
  }, ctx);
}

/** Request logs are off (wrangler.toml), so log failures here, without the request URL or client address */
function logFailure(where, e) {
  console.error({ where, message: String((e && e.message) || e), detail: (e && e.detail) || undefined });
}

/** For tests: clear the in-memory cache and counters */
export function _resetForTests() { memory.clear(); hits.clear(); inflight.clear(); }

// ===================== Nationwide overview =====================

// Township files with lamp colours
const LAMP_FILES = ["W-C0033-003", "W-C0033-006"]; // heavy rain and strong wind on land, also in W-C0033-001/-002
const TEMP_FILES = ["W-C0033-004", "W-C0033-005"]; // low and high temperature, in no other dataset
const TOWN_FILES = [...LAMP_FILES, ...TEMP_FILES];
const LAMPS = ["黃色", "橙色", "紅色"]; // lowest first

export async function buildOverview(env, ctx) {
  const [week, p36, warn, warnDetail, obs, ...town] = await Promise.allSettled([
    cwaFetch(env, ctx, "F-D0047-091", { ElementName: WEEK_ELEMENTS }, 600),
    cwaFetch(env, ctx, "F-C0032-001", {}, 600),
    cwaFetch(env, ctx, "W-C0033-001", {}, 120),
    cwaFetch(env, ctx, "W-C0033-002", {}, 120),
    stationList(env, ctx),
    ...TOWN_FILES.map((id) => cwaFetch(env, ctx, id, {}, 120)),
  ]);
  if (week.status !== "fulfilled") throw week.reason;
  const townFiles = Object.fromEntries(TOWN_FILES.map((id, i) => [id, town[i]]));
  for (const [name, r] of Object.entries({ p36, warn, warnDetail, ...townFiles })) if (r.status !== "fulfilled") logFailure(`overview:${name}`, r.reason);

  const weekByCounty = parseWeek(week.value);
  const p36ByCounty = {};
  if (p36.status === "fulfilled") for (const c of parseCounty36h(p36.value)) p36ByCounty[normalizeName(c.county)] = shapeP36(c.elements);
  const warnByCounty = {};
  if (warn.status === "fulfilled") {
    for (const c of parseCountyHazards(warn.value)) {
      warnByCounty[normalizeName(c.county)] = c.hazards
        .filter((h) => h.phenomena)
        .map((h) => ({ name: `${h.phenomena}${h.significance || ""}`, start: toIso(h.start), end: toIso(h.end) }));
    }
  }
  const warnText = {}; // by warning name: CWA's text for all counties
  if (warnDetail.status === "fulfilled") {
    for (const d of parseHazardDetails(warnDetail.value)) {
      const names = d.hazards.map((h) => `${h.phenomena || ""}${h.significance || ""}`).filter(Boolean);
      if (d.description) names.push(d.description);
      const summary = summarizeWarning(d.text);
      for (const n of names) if (summary && !warnText[n]) warnText[n] = { text: summary, issued: d.issue_time, end: d.end };
    }
  }
  const alertsOf = (ids) => ids.flatMap((id) => (townFiles[id].status === "fulfilled" ? parseTownAlerts(townFiles[id].value) : []));
  // Heavy rain and strong wind: W-C0033-001 decides what is in force. The township file can be an issue behind, so its
  // lamp colours are used only when its text is the one shown.
  const lamps = townWarnings(alertsOf(LAMP_FILES).filter((a) => warnText[a.name] && a.text.startsWith(warnText[a.name].text)));
  for (const [county, list] of Object.entries(warnByCounty)) {
    for (const w of list) {
      const x = lamps[county]?.find((l) => l.name === w.name && Date.parse(l.end) === Date.parse(w.end));
      if (x) Object.assign(w, { lamp: x.lamp, levels: x.levels });
    }
  }
  const temps = alertsOf(TEMP_FILES);
  for (const a of temps) warnText[a.name] ??= { text: a.text, end: a.end };
  for (const [county, list] of Object.entries(townWarnings(temps))) (warnByCounty[county] ??= []).push(...list);
  const stations = obs.status === "fulfilled" ? obs.value : [];

  const counties = {};
  for (const name of COUNTIES) {
    const w = weekByCounty[name];
    if (!w) continue;
    counties[name] = {
      lat: w.lat, lon: w.lon,
      periods: w.periods,
      p36: p36ByCounty[name] || [],
      obs: nearestStations(stations, w.lat, w.lon, 1)[0] || null,
      warnings: warnByCounty[name] || [],
    };
  }
  return {
    fetched: new Date().toISOString(),
    issued: firstStart(weekByCounty),
    sources: {
      week: week.status === "fulfilled", p36: p36.status === "fulfilled",
      warnings: warn.status === "fulfilled", observations: obs.status === "fulfilled",
    },
    counties,
    warnText,
  };
}

function firstStart(weekByCounty) {
  for (const c of Object.values(weekByCounty)) if (c.periods[0]) return c.periods[0].s;
  return null;
}

/** CWA's own words for a wind value, without spaces ("3", ">=11", "<=1", "東北風"); null when missing */
function windText(v) {
  const s = String(clean(v) ?? "").replace(/\s+/g, "");
  return s && s !== "-" ? s : null;
}

/** Week forecast, 12-hourly, per county (F-D0047-091) or township; ws (m/s), bf (Beaufort) and wd are set only when wind was asked for */
export function parseWeek(data, now = new Date()) {
  const out = {};
  for (const g of arr(get(data, "records", "Locations"))) {
    for (const loc of arr(get(g, "Location"))) {
      const name = normalizeName(get(loc, "LocationName"));
      const byStart = new Map();
      for (const el of arr(get(loc, "WeatherElement"))) {
        const elName = get(el, "ElementName");
        for (const t of arr(get(el, "Time"))) {
          const s = get(t, "StartTime"), e = get(t, "EndTime");
          if (!s) continue;
          if (e && Date.parse(e) <= now.getTime()) continue;
          const p = byStart.get(s) || { s, e: e || null, wx: null, hi: null, lo: null, pop: null };
          const ev = arr(get(t, "ElementValue"))[0] || {};
          if (elName === "天氣現象") { p.wx = get(ev, "Weather") ?? null; p.code = get(ev, "WeatherCode") ?? null; }
          else if (elName === "最高溫度") p.hi = numClean(get(ev, "MaxTemperature"));
          else if (elName === "最低溫度") p.lo = numClean(get(ev, "MinTemperature"));
          else if (elName === "12小時降雨機率") p.pop = numClean(get(ev, "ProbabilityOfPrecipitation"));
          else if (elName === "風速") { p.ws = windText(get(ev, "WindSpeed")); p.bf = windText(get(ev, "BeaufortScale")); }
          else if (elName === "風向") p.wd = windText(get(ev, "WindDirection"));
          byStart.set(s, p);
        }
      }
      const periods = [...byStart.values()].sort((a, b) => Date.parse(a.s) - Date.parse(b.s));
      out[name] = { lat: num(get(loc, "Latitude")), lon: num(get(loc, "Longitude")), code: get(loc, "Geocode") ?? null, periods };
    }
  }
  return out;
}

function shapeP36(elements) {
  const wx = elements.Wx || [];
  return wx.map((t, i) => ({
    s: toIso(t.start), e: toIso(t.end), wx: t.name,
    pop: num(elements.PoP?.[i]?.name), lo: num(elements.MinT?.[i]?.name), hi: num(elements.MaxT?.[i]?.name),
    ci: elements.CI?.[i]?.name ?? null,
  }));
}

/** "2026-12-22 06:00:00" → "2026-12-22T06:00:00+08:00" */
export function toIso(s) {
  if (!s) return null;
  const str = String(s).trim();
  if (/T.*[+-]\d\d:\d\d$|Z$/.test(str)) return str;
  return str.replace(" ", "T") + "+08:00";
}

/** From the advisory text, keep only the summary section (概述), in full */
export function summarizeWarning(text) {
  if (!text) return null;
  const first = String(text).trim().split(/\n\s*\n/)[0].trim();
  return first.replace(/^一、\s*概述[：:]\s*/, "").replace(/\s+/g, " ") || null;
}

/**
 * Warnings per county from the township alerts of parseTownAlerts:
 * { name, start, end, lamp, levels: [{ lamp, start, end, towns }] }, with the county's highest lamp first in levels.
 */
export function townWarnings(alerts) {
  const out = {};
  for (const list of Map.groupBy(alerts, (a) => a.name).values()) {
    for (const county of new Set(list.flatMap((a) => a.places.map((p) => p.county)))) {
      const levels = [];
      for (const a of list) {
        const towns = a.places.filter((p) => p.county === county).map((p) => p.town);
        if (!towns.length) continue;
        const same = levels.find((l) => l.lamp === a.lamp && l.end === a.end && l.start === a.start); // one lamp can have two criteria
        if (same) same.towns = [...new Set([...same.towns, ...towns])];
        else levels.push({ lamp: a.lamp, start: a.start, end: a.end, towns });
      }
      levels.sort((a, b) => LAMPS.indexOf(b.lamp) - LAMPS.indexOf(a.lamp));
      const byTime = (key) => levels.map((l) => l[key]).sort((a, b) => Date.parse(a) - Date.parse(b));
      (out[county] ??= []).push({ name: list[0].name, start: byTime("start")[0], end: byTime("end").at(-1), lamp: levels[0].lamp, levels });
    }
  }
  return out;
}

/**
 * Every station once: those that report every 10 minutes (O-A0003-001, staffed ones among them, which add max 10-min mean wind and gust), then the
 * hourly ones (O-A0001-001). One of the two is enough. The rain gauges (O-A0002-001) only bring weather words up to date; without them the words stay CWA's.
 */
async function fetchStations(env, ctx) {
  const [auto, live, gauges] = await Promise.allSettled([
    cwaFetch(env, ctx, "O-A0001-001", OBS_PARAMS, 300),
    cwaFetch(env, ctx, "O-A0003-001", OBS_PARAMS, LIVE_TTL),
    cwaFetch(env, ctx, "O-A0002-001", GAUGE_PARAMS, LIVE_TTL),
  ]);
  if (auto.status !== "fulfilled" && live.status !== "fulfilled") throw auto.reason;
  if (gauges.status !== "fulfilled") logFailure("stations:gauges", gauges.reason);
  const rain = new Map(gauges.status === "fulfilled" ? parseGauges(gauges.value).map((g) => [g.id, g]) : []);
  const [often, hourly] = [live, auto].map((r) => (r.status === "fulfilled" ? parseStations(r.value) : []));
  const onTheHour = new Map(hourly.map((s) => [s.station_id, s]));
  const seen = new Set(), out = [];
  for (const list of [often, hourly]) {
    for (const s of list) {
      if (s.lat == null || s.lon == null || seen.has(s.station_id)) continue;
      seen.add(s.station_id);
      out.push(list === often ? { ...withPressure(s, onTheHour.get(s.station_id)), guess: guessWeather(s, rain.get(s.station_id)) } : s);
    }
  }
  return out;
}

const PRESSURE_MAX_MS = 2 * 3600e3; // the hourly file comes some 15 minutes late, and sometimes skips an hour

/**
 * In the 10-minute data only staffed stations have a pressure (seen on CWA's files of 2027-01-01); the others report it on the hour.
 * Such a station gets its own pressure of the last full hour, with that time as pressure_time. Nothing comes from another station.
 */
export function withPressure(s, hourly) {
  if (s.air_pressure_hpa != null || hourly?.air_pressure_hpa == null) return s;
  const apart = Date.parse(s.obs_time) - Date.parse(hourly.obs_time);
  if (!(Math.abs(apart) <= PRESSURE_MAX_MS)) return s;
  return { ...s, air_pressure_hpa: hourly.air_pressure_hpa, ...(apart && { pressure_time: hourly.obs_time }) };
}

const GUESS_MAX_MS = 30 * 60000; // how much newer than the word a gauge may be, and how old

/**
 * The weather word that CWA will write next for a station that reports every 10 minutes, as far as the station's own gauge tells it.
 *
 * CWA's word is the sky (晴, 多雲 or 陰), then 有雨 exactly when the station's gauge caught rain in the 10 minutes before (seen on CWA's files of
 * 2026-12-29). The gauges are published about 5 minutes before the words, so 有雨 is known earlier; the sky stays that of the latest word.
 *
 * Returns { weather, time, mm }: the word, and the time and amount of the gauge. Null when CWA's word stands as written: the gauge has nothing
 * newer or no reading, says the same, or one of the two is old; the station is staffed (46...), where the rule does not hold; or the word holds
 * something that a gauge cannot tell, such as thunder.
 */
export function guessWeather(station, gauge, now = Date.now()) {
  const [, sky, more] = /^(晴|多雲|陰)(有雨|有靄|有霧|有霾)?$/.exec(station.weather || "") || [];
  if (!sky || !gauge || gauge.mm == null || String(station.station_id).startsWith("46")) return null;
  const at = Date.parse(gauge.time), ahead = at - Date.parse(station.obs_time);
  if (!(ahead > 0 && ahead <= GUESS_MAX_MS && now - at <= GUESS_MAX_MS)) return null;
  const weather = gauge.mm > 0 ? `${sky}有雨` : more === "有雨" ? sky : station.weather;
  return weather === station.weather ? null : { weather, time: gauge.time, mm: gauge.mm };
}

const stationList = (env, ctx) => once("stations", STATIONS_TTL, () => fetchStations(env, ctx), ctx);

function windOf(s, kind) {
  return kind === "gust"
    ? (s.peak_gust_ms != null ? { ms: s.peak_gust_ms, wd: s.peak_gust_direction_deg, t: s.peak_gust_time } : null)
    : (s.max10_wind_ms != null ? { ms: s.max10_wind_ms, wd: s.max10_direction_deg, t: s.max10_time } : null);
}

/** One station's own readings, in the short field names the page uses; null when missing. pT is there only when the pressure is of another time than the rest. wx is the word to show; guess is there only when it is not CWA's own: { wx: CWA's word, t, mm: the gauge that changed it } */
const shapeStation = (s) => ({
  st: s.station_name, id: s.station_id, county: s.county, tw: s.township,
  wx: s.guess?.weather || s.weather || null, ...(s.guess && { guess: { wx: s.weather, t: s.guess.time, mm: s.guess.mm } }), t: s.air_temperature_c, rh: s.relative_humidity_pct,
  ws: s.wind_speed_ms, wd: s.wind_direction_deg, p: s.air_pressure_hpa, ...(s.pressure_time && { pT: s.pressure_time }),
  rain: s.precipitation_today_mm, hi: s.daily_high_c, lo: s.daily_low_c,
  hiT: s.daily_high_time, loT: s.daily_low_time,
  gust: windOf(s, "gust"), m10: windOf(s, "m10"),
  uv: s.uv_index, vis: s.visibility, sun: s.sunshine_hours, time: s.obs_time,
});

/** The n nearest stations that report a temperature */
function nearestStations(stations, lat, lon, n) {
  if (lat == null || lon == null) return [];
  return stations
    .filter((s) => s.air_temperature_c != null)
    .map((s) => ({ s, d: distanceKm(lat, lon, s.lat, s.lon) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map(({ s, d }) => ({ ...shapeStation(s), km: round(d, 1) }));
}

// ===================== All stations in a county (for the observation map) =====================

/** Stations without any reading are kept, so the map can show that they are missing */
export async function buildStations(env, ctx, county) {
  const [obs, sun] = await Promise.allSettled([stationList(env, ctx), sunTimes(env, ctx, county)]);
  if (obs.status !== "fulfilled") throw obs.reason;
  return {
    fetched: new Date().toISOString(), county,
    stations: obs.value.filter((s) => normalizeName(s.county) === county)
      .map((s) => ({ ...shapeStation(s), lat: s.lat, lon: s.lon })),
    sun: sun.status === "fulfilled" ? sun.value : null,
  };
}

// ===================== Station positions nationwide (to find the nearest one on the device) =====================

/** Stations that report a temperature, as in nearestStations(): { county: [[id, lat, lon], ...] }. The page compares them with its own position, so that never has to be sent. */
export async function buildPoints(env, ctx) {
  const counties = {};
  for (const s of await stationList(env, ctx)) {
    const county = normalizeCounty(s.county);
    if (county && s.air_temperature_c != null) (counties[county] ||= []).push([s.station_id, round(s.lat, 4), round(s.lon, 4)]);
  }
  return { fetched: new Date().toISOString(), counties };
}

// ===================== All townships in a county (12-hourly, for the map) =====================

export async function buildTowns(env, ctx, county) {
  const ds = TOWNSHIP_DATASETS[county][1];
  const data = await cwaFetch(env, ctx, ds, { ElementName: TOWN_WEEK_ELEMENTS }, 600);
  const byTown = parseWeek(data);
  const towns = {};
  for (const [n, t] of Object.entries(byTown)) {
    towns[n] = { code: t.code, periods: t.periods.map(({ s, e, wx, hi, lo, pop, ws = null, bf = null, wd = null }) => ({ s, e, wx, hi, lo, pop, ws, bf, wd })) };
  }
  if (Object.keys(towns).length === 0) throw new UserError("氣象署沒有回傳這個縣市的鄉鎮預報。");
  return { fetched: new Date().toISOString(), county, dataset: ds, towns };
}

// ===================== Township 3-hourly =====================

/** Townships of a county with their forecast points: [{ n, lat, lon }] */
function townList(env, ctx, county) {
  return once(`list:${county}`, STATIC_TTL, async () => {
    const list = await cwaFetch(env, ctx, TOWNSHIP_DATASETS[county][0], { ElementName: ["天氣現象"] }, 600);
    const towns = [];
    for (const g of arr(get(list, "records", "Locations"))) {
      for (const loc of arr(get(g, "Location"))) {
        towns.push({ n: get(loc, "LocationName"), lat: num(get(loc, "Latitude")), lon: num(get(loc, "Longitude")) });
      }
    }
    if (towns.length === 0) throw new UserError("氣象署沒有回傳這個縣市的鄉鎮資料。");
    return towns;
  }, ctx);
}

/** County forecast point (usually the county seat): { lat, lon } */
function countyPoint(env, ctx, county) {
  return once(`point:${county}`, STATIC_TTL, async () => {
    const w = parseWeek(await cwaFetch(env, ctx, "F-D0047-091", { LocationName: county, ElementName: ["天氣現象"] }, 3600));
    return w[county] ? { lat: w[county].lat, lon: w[county].lon } : null;
  }, ctx);
}

function sunTimes(env, ctx, county) {
  const date = taipeiDate();
  return once(`sun:${county}:${date}`, STATIC_TTL, async () =>
    parseSun(await cwaFetch(env, ctx, "A-B0062-001", { CountyName: county, Date: date }, 3600)), ctx);
}

/** town must be in townList(); empty means the township nearest the county forecast point */
export async function buildTown(env, ctx, county, town) {
  const ds = TOWNSHIP_DATASETS[county][0];
  const towns = await townList(env, ctx, county);
  let pick = town ? towns.find((t) => t.n === town) : null;
  if (!pick) {
    let point = null;
    try { point = await countyPoint(env, ctx, county); } catch { /* fall back to the first one */ }
    pick = point && point.lat != null
      ? towns.reduce((best, t) => (distanceKm(point.lat, point.lon, t.lat, t.lon) < distanceKm(point.lat, point.lon, best.lat, best.lon) ? t : best), towns[0])
      : towns[0];
  }

  const [detail, obs, sun] = await Promise.allSettled([
    cwaFetch(env, ctx, ds, { LocationName: pick.n, ElementName: TOWN_ELEMENTS }, 600),
    stationList(env, ctx),
    sunTimes(env, ctx, county),
  ]);
  if (detail.status !== "fulfilled") throw detail.reason;
  const fc = parseTownDetail(detail.value, pick.n);
  const stations = obs.status === "fulfilled" ? obs.value : [];

  return {
    fetched: new Date().toISOString(),
    county, town: pick.n, lat: pick.lat, lon: pick.lon,
    towns: towns.map((t) => ({ n: t.n, lat: t.lat, lon: t.lon })),
    dataset: ds,
    ...fc,
    stations: nearestStations(stations, pick.lat, pick.lon, 2),
    sun: sun.status === "fulfilled" ? sun.value : null,
  };
}

export function taipeiDate(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/** F-D0047-0xx (3-day): hourly temperature + 3-hourly slots */
export function parseTownDetail(data, townName, now = new Date()) {
  let loc = null;
  for (const g of arr(get(data, "records", "Locations"))) {
    for (const l of arr(get(g, "Location"))) if (!loc || get(l, "LocationName") === townName) loc = l;
  }
  if (!loc) throw new UserError("氣象署沒有回傳這個鄉鎮的預報。");
  const points = {}; // ElementName -> [{ t, v }]
  const ranges = {}; // ElementName -> [{ s, e, v }]
  for (const el of arr(get(loc, "WeatherElement"))) {
    const name = get(el, "ElementName");
    for (const t of arr(get(el, "Time"))) {
      const ev = arr(get(t, "ElementValue"))[0] || {};
      const dt = get(t, "DataTime");
      if (dt) (points[name] ||= []).push({ t: dt, ms: Date.parse(dt), v: ev });
      else (ranges[name] ||= []).push({ s: get(t, "StartTime"), e: get(t, "EndTime"), ms: Date.parse(get(t, "StartTime")), v: ev });
    }
  }
  const nowMs = now.getTime();
  const todayStartMs = Date.parse(`${taipeiDate(now)}T00:00:00+08:00`);
  const temps = (points["溫度"] || []).map((p) => ({ t: p.t, ms: p.ms, v: numClean(get(p.v, "Temperature")) })).filter((p) => p.v != null);
  const rh = (points["相對濕度"] || []).map((p) => ({ ms: p.ms, v: numClean(get(p.v, "RelativeHumidity")) })).filter((p) => p.v != null);
  const ws = (points["風速"] || []).map((p) => ({ ms: p.ms, v: numClean(get(p.v, "WindSpeed")), bf: get(p.v, "BeaufortScale") ?? null }));
  const wd = (points["風向"] || []).map((p) => ({ ms: p.ms, v: get(p.v, "WindDirection") ?? null }));
  const popBy = new Map((ranges["3小時降雨機率"] || []).map((r) => [r.ms, numClean(get(r.v, "ProbabilityOfPrecipitation"))]));

  const within = (list, s, e) => list.filter((p) => p.ms >= s && p.ms < e);
  const at = (list, s, e) => within(list, s, e)[0] || [...list].reverse().find((p) => p.ms <= s) || null;
  const span = (vals) => {
    if (!vals.length) return null;
    const lo = Math.min(...vals), hi = Math.max(...vals);
    return lo === hi ? `${lo}` : `${lo}–${hi}`;
  };

  const slots = (ranges["天氣現象"] || [])
    // Keep today's past slots (the page dims them, showing the last forecast issued); drop anything before today
    .filter((r) => Date.parse(r.e) > todayStartMs)
    .sort((a, b) => a.ms - b.ms)
    .map((r) => {
      const s = r.ms, e = Date.parse(r.e);
      const w = at(ws, s, e), d = at(wd, s, e);
      return {
        s: r.s, e: r.e,
        wx: get(r.v, "Weather") ?? null,
        pop: popBy.has(s) ? popBy.get(s) : null,
        t: span(within(temps, s, e).map((p) => p.v)),
        rh: span(within(rh, s, e).map((p) => p.v)),
        wd: d ? (windText(d.v) || "").replace(/風$/, "") || null : null,
        ws: w ? w.v : null,
        bf: w ? windText(w.bf) : null,
      };
    });
  const firstMs = slots.length ? Date.parse(slots[0].s) : nowMs;
  return {
    issued: (ranges["天氣現象"] || [])[0]?.s || null,
    temps: temps.filter((p) => p.ms >= firstMs).map((p) => [p.t, p.v]),
    slots,
  };
}

function parseSun(data) {
  const loc = arr(get(data, "records", "locations", "location"))[0];
  const t = arr(get(loc, "time"))[0];
  if (!t) return null;
  return { rise: get(t, "SunRiseTime") ?? null, set: get(t, "SunSetTime") ?? null };
}
