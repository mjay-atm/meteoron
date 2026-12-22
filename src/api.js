/**
 * 天氣頁面用的資料 API（/api/overview、/api/town）。
 *
 * 保護方式：
 *  1. 來源檢查：只接受本站頁面（或 ALLOWED_ORIGINS 列出的網域）發出的請求。
 *  2. 次數限制：每個 IP 每分鐘最多 RATE_LIMIT_PER_MIN 次（預設 60）。
 *     有設定 API_LIMITER（Cloudflare Rate Limiting 綁定）就用它，否則用 Worker 記憶體計數。
 *  3. 快取：整理好的結果先放記憶體與 Cloudflare 快取幾分鐘，氣象署原始資料也有快取。
 *     查詢參數只接受固定的縣市與鄉鎮名稱，所以不管多少人打開，打到氣象署的次數都有上限。
 */
import {
  TOWNSHIP_DATASETS, COUNTIES, UserError, cwaFetch, get, arr, num, numClean,
  normalizeCounty, normalizeName, parseStations, parseCountyHazards, parseHazardDetails,
  parseCounty36h, distanceKm, round,
} from "./cwa.js";

const RESULT_TTL = 300; // 秒：整理好的 API 結果
const OBS_PARAMS = {
  WeatherElement: ["Weather", "Now", "WindDirection", "WindSpeed", "AirTemperature", "RelativeHumidity", "AirPressure", "DailyHigh", "DailyLow", "GustInfo", "Max10MinAverage"],
  GeoInfo: ["Coordinates", "CountyName", "TownName"],
};
const WEEK_ELEMENTS = ["天氣現象", "最高溫度", "最低溫度", "12小時降雨機率"];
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
  if (!isAllowedRequest(request, allowed)) return jsonRes({ error: "forbidden" }, 403);
  if (!(await underLimit(request, env))) return jsonRes({ error: "請求太頻繁，請稍後再試。" }, 429, { ...cors, "Retry-After": "60" });

  const route = url.pathname.replace(/\/+$/, "");
  try {
    let key, build;
    if (route === "/api/overview") {
      key = "overview";
      build = () => buildOverview(env, ctx);
    } else if (route === "/api/town") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      const townParam = url.searchParams.get("town");
      const town = townParam ? normalizeName(townParam) : "";
      if (town && !/^[\u4e00-\u9fff]{1,8}$/.test(town)) return jsonRes({ error: "鄉鎮名稱不正確" }, 400, cors);
      key = `town:${county}:${town}`;
      build = () => buildTown(env, ctx, county, town);
    } else if (route === "/api/towns") {
      const county = normalizeCounty(url.searchParams.get("county") || "");
      if (!county) return jsonRes({ error: "縣市名稱不正確" }, 400, cors);
      key = `towns:${county}`;
      build = () => buildTowns(env, ctx, county);
    } else {
      return jsonRes({ error: "not found" }, 404, cors);
    }
    const body = await cached(key, build, ctx);
    return new Response(body, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, max-age=60", ...cors },
    });
  } catch (e) {
    const message = e instanceof UserError ? e.message : "伺服器內部錯誤";
    const status = e instanceof UserError ? (e.status || 502) : 500;
    return jsonRes({ error: message }, status, cors);
  }
}

function jsonRes(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

// ===================== 來源檢查 =====================

/** 本站網址 + ALLOWED_ORIGINS（以逗號或空白分隔，例如 "https://weather.example.com"） */
export function allowedOrigins(env, url) {
  const extra = String(env.ALLOWED_ORIGINS || "")
    .split(/[\s,]+/).map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
  return [url.origin, ...extra];
}

/**
 * 瀏覽器發出的請求會帶 Origin、Sec-Fetch-Site 或 Referer。
 * - 帶了 Origin 就必須在允許清單裡。
 * - Sec-Fetch-Site 是 cross-site／same-site 時，Origin 必須在清單裡。
 * - 至少要有一個訊號證明來自允許的頁面；完全沒有的（例如別人寫的程式直接呼叫）拒絕。
 * 程式可以偽造標頭，所以這只擋掉其他網站直接嵌用；真正的上限靠次數限制與快取。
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

// ===================== 次數限制 =====================

const hits = new Map(); // ip -> { count, reset }

async function underLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.API_LIMITER && typeof env.API_LIMITER.limit === "function") {
    try {
      const { success } = await env.API_LIMITER.limit({ key: ip });
      return success;
    } catch { /* 綁定出錯時改用記憶體計數 */ }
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

// ===================== 快取（記憶體 + Cloudflare 快取） =====================

const memory = new Map(); // key -> { expires, body }
const inflight = new Map();

async function cached(key, build, ctx) {
  const now = Date.now();
  const m = memory.get(key);
  if (m && m.expires > now) return m.body;

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request(`https://meteoron.internal/api-cache/${encodeURIComponent(key)}?v=1`);
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.text();
        remember(key, body, now + 60000);
        return body;
      }
    } catch { /* 快取不可用時直接重算 */ }
  }

  // 同一時間同一份資料只算一次
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const body = JSON.stringify(await build());
    remember(key, body, Date.now() + RESULT_TTL * 1000);
    if (cache) {
      const put = cache.put(cacheKey, new Response(body, {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${RESULT_TTL}` },
      })).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
    }
    return body;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

function remember(key, body, expires) {
  memory.set(key, { expires, body });
  if (memory.size > 300) memory.delete(memory.keys().next().value);
}

/** 測試用：清掉記憶體裡的快取與計數 */
export function _resetForTests() { memory.clear(); hits.clear(); inflight.clear(); }

// ===================== 全台總覽 =====================

export async function buildOverview(env, ctx) {
  const [week, p36, warn, warnDetail, obs] = await Promise.allSettled([
    cwaFetch(env, ctx, "F-D0047-091", { ElementName: WEEK_ELEMENTS }, 600),
    cwaFetch(env, ctx, "F-C0032-001", {}, 600),
    cwaFetch(env, ctx, "W-C0033-001", {}, 120),
    cwaFetch(env, ctx, "W-C0033-002", {}, 120),
    fetchStations(env, ctx),
  ]);
  if (week.status !== "fulfilled") throw week.reason;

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
  const warnText = {};
  if (warnDetail.status === "fulfilled") {
    for (const d of parseHazardDetails(warnDetail.value)) {
      const names = d.hazards.map((h) => `${h.phenomena || ""}${h.significance || ""}`).filter(Boolean);
      if (d.description) names.push(d.description);
      const summary = summarizeWarning(d.text);
      for (const n of names) if (summary && !warnText[n]) warnText[n] = { text: summary, issued: d.issue_time, end: d.end };
    }
  }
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

/** F-D0047-091：每個縣市的逐12小時預報 */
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

/** 特報全文只取「概述」那段 */
export function summarizeWarning(text) {
  if (!text) return null;
  let t = String(text).trim();
  const first = t.split(/\n\s*\n/)[0].trim();
  return first.replace(/^一、\s*概述[：:]\s*/, "").replace(/\s+/g, " ").slice(0, 300) || null;
}

/** 自動站（O-A0001-001）加上有人站（O-A0003-001，有最大十分鐘平均風與陣風）；有人站失敗時只用自動站 */
async function fetchStations(env, ctx) {
  const [auto, manned] = await Promise.allSettled([
    cwaFetch(env, ctx, "O-A0001-001", OBS_PARAMS, 300),
    cwaFetch(env, ctx, "O-A0003-001", OBS_PARAMS, 300),
  ]);
  if (auto.status !== "fulfilled" && manned.status !== "fulfilled") throw auto.reason;
  const seen = new Set(), out = [];
  for (const r of [manned, auto]) {
    if (r.status !== "fulfilled") continue;
    for (const s of parseStations(r.value)) {
      if (s.air_temperature_c == null || s.lat == null || seen.has(s.station_id)) continue;
      seen.add(s.station_id); out.push(s);
    }
  }
  return out;
}

const WIND_KM = 25; // 測站本身沒有陣風或十分鐘平均風時，借用這個距離內最近、有資料的測站

function windOf(s, kind) {
  return kind === "gust"
    ? (s.peak_gust_ms != null ? { ms: s.peak_gust_ms, wd: s.peak_gust_direction_deg, t: s.peak_gust_time } : null)
    : (s.max10_wind_ms != null ? { ms: s.max10_wind_ms, wd: s.max10_direction_deg, t: s.max10_time } : null);
}
function borrowWind(stations, s, kind) {
  let best = null;
  for (const o of stations) {
    const w = windOf(o, kind); if (!w) continue;
    const d = distanceKm(s.lat, s.lon, o.lat, o.lon);
    if (d <= WIND_KM && (!best || d < best.km)) best = { ...w, from: o.station_name, km: round(d, 1) };
  }
  return best;
}

function nearestStations(stations, lat, lon, n) {
  if (lat == null || lon == null) return [];
  return stations
    .map((s) => ({ s, d: distanceKm(lat, lon, s.lat, s.lon) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map(({ s, d }) => ({
      st: s.station_name, id: s.station_id, county: s.county, tw: s.township,
      wx: s.weather || null, t: s.air_temperature_c, rh: s.relative_humidity_pct,
      ws: s.wind_speed_ms, wd: s.wind_direction_deg, p: s.air_pressure_hpa,
      rain: s.precipitation_today_mm, hi: s.daily_high_c, lo: s.daily_low_c,
      hiT: s.daily_high_time, loT: s.daily_low_time,
      gust: windOf(s, "gust") || borrowWind(stations, s, "gust"),
      m10: windOf(s, "m10") || borrowWind(stations, s, "m10"),
      km: round(d, 1), time: s.obs_time,
    }));
}

// ===================== 縣市內各鄉鎮（逐 12 小時，畫地圖用） =====================

export async function buildTowns(env, ctx, county) {
  const ds = TOWNSHIP_DATASETS[county][1];
  const data = await cwaFetch(env, ctx, ds, { ElementName: WEEK_ELEMENTS }, 600);
  const byTown = parseWeek(data);
  const towns = {};
  for (const [n, t] of Object.entries(byTown)) {
    towns[n] = { code: t.code, periods: t.periods.map(({ s, e, wx, hi, lo, pop }) => ({ s, e, wx, hi, lo, pop })) };
  }
  if (Object.keys(towns).length === 0) throw new UserError("氣象署沒有回傳這個縣市的鄉鎮預報。");
  return { fetched: new Date().toISOString(), county, dataset: ds, towns };
}

// ===================== 鄉鎮逐三小時 =====================

export async function buildTown(env, ctx, county, town) {
  const ds = TOWNSHIP_DATASETS[county][0];
  const list = await cwaFetch(env, ctx, ds, { ElementName: ["天氣現象"] }, 600);
  const towns = [];
  for (const g of arr(get(list, "records", "Locations"))) {
    for (const loc of arr(get(g, "Location"))) {
      towns.push({ n: get(loc, "LocationName"), lat: num(get(loc, "Latitude")), lon: num(get(loc, "Longitude")) });
    }
  }
  if (towns.length === 0) throw new UserError("氣象署沒有回傳這個縣市的鄉鎮資料。");

  let pick = town ? towns.find((t) => t.n === town) : null;
  if (town && !pick) { const e = new UserError(`在${county}找不到「${town}」。`); e.status = 404; throw e; }
  if (!pick) {
    // 沒指定鄉鎮：用縣市預報點最近的鄉鎮（通常是縣市政府所在地）
    let point = null;
    try {
      const w = parseWeek(await cwaFetch(env, ctx, "F-D0047-091", { LocationName: county, ElementName: ["天氣現象"] }, 3600));
      point = w[county];
    } catch { /* 拿不到就用第一個 */ }
    pick = point && point.lat != null
      ? towns.reduce((best, t) => (distanceKm(point.lat, point.lon, t.lat, t.lon) < distanceKm(point.lat, point.lon, best.lat, best.lon) ? t : best), towns[0])
      : towns[0];
  }

  const [detail, obs, sun] = await Promise.allSettled([
    cwaFetch(env, ctx, ds, { LocationName: pick.n, ElementName: TOWN_ELEMENTS }, 600),
    fetchStations(env, ctx),
    cwaFetch(env, ctx, "A-B0062-001", { CountyName: county, Date: taipeiDate() }, 3600),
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
    sun: sun.status === "fulfilled" ? parseSun(sun.value) : null,
  };
}

export function taipeiDate(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/** F-D0047-0xx（3天）：逐小時溫度 + 每三小時一格 */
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
    // 今天已經過去的時段也保留（頁面用半透明顯示當時最後一版預報），昨天以前的拿掉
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
        wd: d ? String(d.v || "").replace(/風$/, "") || null : null,
        ws: w ? w.v : null,
        bf: w ? String(w.bf ?? "").replace(/\s+/g, "") || null : null,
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
