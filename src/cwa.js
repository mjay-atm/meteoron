/**
 * CWA open-data API client and response parsing, shared by the MCP connector and the page API.
 * CWA_API_KEY is sent only to CWA, and never appears in responses, logs or error messages.
 */

export const CWA_BASE = "https://opendata.cwa.gov.tw/api/v1/rest/datastore/";
const HISTORY_BASE = "https://opendata.cwa.gov.tw/historyapi/v1/";
const HISTORY_TIMEOUT_MS = 20000; // a file of radar echoes has 9 MB
export const SERVER_INFO = { name: "cwa-opendata", version: "1.1.0" };
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const MAX_TEXT = 60000;

// Township forecast dataset IDs: [3-day (3-hourly), 1-week], checked against the CWA API docs
export const TOWNSHIP_DATASETS = {
  宜蘭縣: ["F-D0047-001", "F-D0047-003"], 桃園市: ["F-D0047-005", "F-D0047-007"],
  新竹縣: ["F-D0047-009", "F-D0047-011"], 苗栗縣: ["F-D0047-013", "F-D0047-015"],
  彰化縣: ["F-D0047-017", "F-D0047-019"], 南投縣: ["F-D0047-021", "F-D0047-023"],
  雲林縣: ["F-D0047-025", "F-D0047-027"], 嘉義縣: ["F-D0047-029", "F-D0047-031"],
  屏東縣: ["F-D0047-033", "F-D0047-035"], 臺東縣: ["F-D0047-037", "F-D0047-039"],
  花蓮縣: ["F-D0047-041", "F-D0047-043"], 澎湖縣: ["F-D0047-045", "F-D0047-047"],
  基隆市: ["F-D0047-049", "F-D0047-051"], 新竹市: ["F-D0047-053", "F-D0047-055"],
  嘉義市: ["F-D0047-057", "F-D0047-059"], 臺北市: ["F-D0047-061", "F-D0047-063"],
  高雄市: ["F-D0047-065", "F-D0047-067"], 新北市: ["F-D0047-069", "F-D0047-071"],
  臺中市: ["F-D0047-073", "F-D0047-075"], 臺南市: ["F-D0047-077", "F-D0047-079"],
  連江縣: ["F-D0047-081", "F-D0047-083"], 金門縣: ["F-D0047-085", "F-D0047-087"],
};
export const COUNTIES = Object.keys(TOWNSHIP_DATASETS);

export class UserError extends Error {}

// ===================== CWA API client =====================

function requireKey(env) {
  if (!env.CWA_API_KEY) throw new UserError("伺服器還沒設定氣象署授權碼。請在 Cloudflare 的 Worker 設定 Secret「CWA_API_KEY」。");
  return env.CWA_API_KEY;
}

/** Query one dataset. The key goes in the Authorization header (a documented option), never in the URL. */
export async function cwaFetch(env, ctx, datasetId, params, cacheSeconds) {
  const apiKey = requireKey(env);
  if (!/^[A-Z]-[A-Z]\d{4}-\d{3}$/.test(datasetId)) throw new UserError(`資料代碼格式不正確：${datasetId}`);

  const url = new URL(CWA_BASE + datasetId);
  url.searchParams.set("format", "JSON");
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === "") continue;
    if (k.toLowerCase() === "authorization") continue; // Never accept the key via params
    url.searchParams.set(k, Array.isArray(v) ? v.join(",") : String(v));
  }

  // The cache key is the URL without the key, so it is safe to share and saves CWA quota.
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache && cacheSeconds > 0) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit.json();
  }

  let res;
  try {
    res = await fetch(url.toString(), { headers: { Authorization: apiKey, Accept: "application/json" } });
  } catch {
    throw new UserError("連不上氣象署 API，請稍後再試。");
  }
  if (res.status === 401 || res.status === 403) {
    throw new UserError(`氣象署拒絕了這個授權碼（HTTP ${res.status}）。請確認 CWA_API_KEY 是否正確、仍有效。`);
  }
  if (!res.ok) throw new UserError(`氣象署 API 回應錯誤：HTTP ${res.status}`);
  const bodyText = await res.text();
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch {
    throw new UserError("氣象署回傳的內容不是 JSON。");
  }
  const success = get(data, "success");
  if (success !== undefined && String(success) !== "true") {
    // Fixed text for users; CWA's own message goes only to the log, with the key removed
    const err = new UserError("氣象署回應失敗，請確認資料代碼和查詢參數，或稍後再試。");
    err.detail = JSON.stringify(get(data, "message") ?? success).replaceAll(apiKey, "[key]").slice(0, 200);
    throw err;
  }
  if (cache && cacheSeconds > 0) {
    const put = cache.put(cacheKey, new Response(bodyText, {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${cacheSeconds}` },
    }));
    if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  }
  return data;
}

/**
 * GET from the short-term history API; returns the body text, or null when there is no such file.
 * This API documents the key only as a URL parameter, so the URL must never reach a log or an error message.
 * A file is a redirect to CWA's public storage, followed here by hand so that the key stays with CWA.
 */
async function historyGet(env, path) {
  const url = new URL(HISTORY_BASE + path);
  url.searchParams.set("Authorization", requireKey(env));
  let res, stored = false;
  try {
    res = await fetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("Location") : null;
    if (location) {
      stored = true;
      res = await fetch(new URL(location, HISTORY_BASE).toString(), { signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS) });
    }
  } catch {
    throw new UserError("連不上氣象署歷史 API。");
  }
  // The storage answers 403 for a file that is gone
  if (res.status === 404 || (stored && res.status === 403)) return null;
  if (!res.ok) throw new UserError(`氣象署歷史 API 回應錯誤：HTTP ${res.status}`);
  return res.text();
}

/** Times of a dataset's past files, as CWA writes them ("2026-12-23T10:00:00+08:00") */
export async function cwaHistoryTimes(env, datasetId) {
  const body = await historyGet(env, `getMetadata/${datasetId}`);
  let list;
  try {
    list = arr(get(JSON.parse(body), "dataset", "resources", "resource", "data", "time"));
  } catch {
    throw new UserError("氣象署歷史 API 的檔案清單不是 JSON。"); // no detail: the list can hold URLs with the key
  }
  return list.map((t) => get(t, "DateTime"));
}

/** The past file of one time ("yyyy-MM-ddTHH:mm:ss", Taiwan time), always XML; null when CWA no longer has it */
export async function cwaHistoryFile(env, datasetId, time) {
  const xml = await historyGet(env, `getData/${datasetId}/${time.replace(/[-T:]/g, "/")}`);
  return xml == null ? null : parseXml(xml);
}

// ===================== Response parsing =====================

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** CWA's XML files -> the same shape as its JSON: text stays a string, repeated tags become an array, attributes are dropped */
export function parseXml(xml) {
  const root = {}, stack = [{ node: root }];
  let text = "";
  for (const [, comment, close, name, empty, chars] of xml.matchAll(/(<!--[^]*?-->|<[?!][^>]*>)|<(\/?)([\w:.-]+)[^>]*?(\/?)>|([^<]+)/g)) {
    if (comment) continue;
    if (chars !== undefined) { text += chars; continue; }
    if (!close) { stack.push({ name, node: {} }); text = ""; }
    if (!close && !empty) continue;
    const { name: tag, node } = stack.pop();
    if (tag !== name || !stack.length) throw new UserError("氣象署回傳的內容不是完整的 XML。");
    const value = Object.keys(node).length ? node : text.trim().replace(/&(\w+);/g, (m, e) => ENTITIES[e] ?? m);
    const parent = stack[stack.length - 1].node;
    if (!Object.hasOwn(parent, tag)) parent[tag] = value;
    else if (Array.isArray(parent[tag])) parent[tag].push(value);
    else parent[tag] = [parent[tag], value];
    text = "";
  }
  if (stack.length !== 1) throw new UserError("氣象署回傳的內容不是完整的 XML。");
  return root;
}

/** Case-insensitive field lookup: get(obj, "records", "Locations") */
export function get(obj, ...path) {
  let cur = obj;
  for (const key of path) {
    if (cur == null || typeof cur !== "object") return undefined;
    if (key in cur) { cur = cur[key]; continue; }
    const lower = key.toLowerCase();
    const found = Object.keys(cur).find((k) => k.toLowerCase() === lower);
    cur = found === undefined ? undefined : cur[found];
  }
  return cur;
}
export function arr(x) { return x == null ? [] : Array.isArray(x) ? x : [x]; }

export const MISSING = new Set(["-99", "-99.0", "-99.00", "-990", "-990.0", "-999", "-999.0", "-9999", "-9999.0", "X", "x", ""]);
/** Turn CWA missing-value codes (-99, -990, etc.) into null */
export function clean(v) {
  if (v == null) return null;
  if (typeof v === "number" || typeof v === "string") return MISSING.has(String(v).trim()) ? null : v;
  if (Array.isArray(v)) return v.map(clean);
  if (typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = clean(val);
    return out;
  }
  return v;
}
export function num(v) { const n = typeof v === "number" ? v : parseFloat(v); return Number.isFinite(n) ? n : null; }
export function numClean(v) { const c = clean(v); return c == null ? null : num(c); }
export function round(n, d) { const f = 10 ** d; return Math.round(n * f) / f; }

export function normalizeName(s) { return String(s || "").trim().replace(/\s+/g, "").replace(/台/g, "臺"); }
export function normalizeCounty(input) {
  const s = normalizeName(input);
  if (Object.hasOwn(TOWNSHIP_DATASETS, s)) return s;
  if (s.length === 2) return COUNTIES.find((c) => c.startsWith(s) && !(s === "新竹" || s === "嘉義")) ;
  return undefined;
}

export function parseTownshipForecast(data, opts) {
  const now = opts.now || new Date();
  const until = opts.hours ? now.getTime() + opts.hours * 3600000 : undefined;
  let county = null;
  const locations = [];
  for (const g of arr(get(data, "records", "Locations"))) {
    county = county || get(g, "LocationsName") || null;
    for (const loc of arr(get(g, "Location"))) {
      const name = get(loc, "LocationName");
      if (opts.townships && !opts.townships.some((t) => name === t || String(name).startsWith(t))) continue;
      const elements = {};
      for (const el of arr(get(loc, "WeatherElement"))) {
        const elName = get(el, "ElementName");
        if (opts.elements && !opts.elements.includes(elName)) continue;
        const slots = [];
        for (const t of arr(get(el, "Time"))) {
          const start = get(t, "StartTime"), end = get(t, "EndTime"), time = get(t, "DataTime");
          const startMs = Date.parse(start || time || "");
          const endMs = end ? Date.parse(end) : startMs + 3600000;
          if (!Number.isNaN(endMs) && endMs <= now.getTime()) continue; // period already over
          if (until && !Number.isNaN(startMs) && startMs > until) continue; // beyond the time window
          const values = {};
          for (const ev of arr(get(t, "ElementValue"))) Object.assign(values, clean(ev));
          const slot = {};
          if (time) slot.time = time;
          if (start) slot.start = start;
          if (end) slot.end = end;
          slot.values = values;
          slots.push(slot);
        }
        elements[elName] = slots;
      }
      locations.push({
        township: name,
        geocode: get(loc, "Geocode") ?? null,
        lat: num(get(loc, "Latitude")),
        lon: num(get(loc, "Longitude")),
        elements,
      });
    }
  }
  return { county, locations };
}

export function parseStations(data) {
  return arr(get(data, "records", "Station")).map((s) => {
    const geo = get(s, "GeoInfo") || {};
    const coords = arr(get(geo, "Coordinates"));
    const wgs = coords.find((c) => /wgs84/i.test(String(get(c, "CoordinateName")))) || coords[coords.length - 1] || {};
    const we = get(s, "WeatherElement") || {};
    return {
      station_id: get(s, "StationId") ?? null,
      station_name: get(s, "StationName") ?? null,
      county: get(geo, "CountyName") ?? null,
      township: get(geo, "TownName") ?? null,
      lat: num(get(wgs, "StationLatitude")),
      lon: num(get(wgs, "StationLongitude")),
      altitude_m: num(get(geo, "StationAltitude")),
      obs_time: get(s, "ObsTime", "DateTime") ?? null,
      weather: clean(get(we, "Weather")),
      air_temperature_c: numClean(get(we, "AirTemperature")),
      relative_humidity_pct: numClean(get(we, "RelativeHumidity")),
      wind_speed_ms: numClean(get(we, "WindSpeed")),
      wind_direction_deg: numClean(get(we, "WindDirection")),
      air_pressure_hpa: numClean(get(we, "AirPressure")),
      precipitation_today_mm: numClean(get(we, "Now", "Precipitation")),
      peak_gust_ms: numClean(get(we, "GustInfo", "PeakGustSpeed")),
      daily_high_c: numClean(get(we, "DailyExtreme", "DailyHigh", "TemperatureInfo", "AirTemperature")),
      daily_low_c: numClean(get(we, "DailyExtreme", "DailyLow", "TemperatureInfo", "AirTemperature")),
      daily_high_time: clean(get(we, "DailyExtreme", "DailyHigh", "TemperatureInfo", "Occurred_at", "DateTime")),
      daily_low_time: clean(get(we, "DailyExtreme", "DailyLow", "TemperatureInfo", "Occurred_at", "DateTime")),
      peak_gust_direction_deg: numClean(get(we, "GustInfo", "Occurred_at", "WindDirection")),
      peak_gust_time: clean(get(we, "GustInfo", "Occurred_at", "DateTime")),
      max10_wind_ms: numClean(get(we, "Max10MinAverage", "WindSpeed")),
      max10_direction_deg: numClean(get(we, "Max10MinAverage", "Occurred_at", "WindDirection")),
      max10_time: clean(get(we, "Max10MinAverage", "Occurred_at", "DateTime")),
      uv_index: numClean(get(we, "UVIndex")),
      visibility: clean(get(we, "VisibilityDescription")),
      sunshine_hours: numClean(get(we, "SunshineDuration")),
    };
  });
}

/** O-A0002-001 -> [{ id, time, mm }], the rain of the 10 minutes before that time; mm is null when missing: negative values are CWA's codes */
export function parseGauges(data) {
  return arr(get(data, "records", "Station")).map((s) => {
    const mm = numClean(get(s, "RainfallElement", "Past10Min", "Precipitation"));
    return { id: get(s, "StationId") ?? null, time: get(s, "ObsTime", "DateTime") ?? null, mm: mm < 0 ? null : mm };
  });
}

export function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function parseCountyHazards(data) {
  return arr(get(data, "records", "location")).map((l) => ({
    county: get(l, "locationName"),
    hazards: arr(get(l, "hazardConditions", "hazards")).map((h) => ({
      phenomena: get(h, "info", "phenomena") ?? null,
      significance: get(h, "info", "significance") ?? null,
      start: get(h, "validTime", "startTime") ?? null,
      end: get(h, "validTime", "endTime") ?? null,
    })),
  }));
}

export function parseHazardDetails(data) {
  return arr(get(data, "records", "record")).map((r) => ({
    description: get(r, "datasetInfo", "datasetDescription") ?? null,
    issue_time: get(r, "datasetInfo", "issueTime") ?? null,
    start: get(r, "datasetInfo", "validTime", "startTime") ?? null,
    end: get(r, "datasetInfo", "validTime", "endTime") ?? null,
    text: String(get(r, "contents", "content", "contentText") ?? "").trim() || null,
    hazards: arr(get(r, "hazardConditions", "hazards", "hazard")).map((h) => ({
      phenomena: get(h, "info", "phenomena") ?? null,
      significance: get(h, "info", "significance") ?? null,
      areas: arr(get(h, "info", "affectedAreas", "location")).map((a) => get(a, "locationName")).filter(Boolean),
    })),
  }));
}

/**
 * Warnings that CWA issues per township as CAP files: heavy rain (W-C0033-003), low temperature (-004), high
 * temperature (-005) and strong wind on land (-006). One entry per lamp level:
 * { name, lamp, start, end, text, places: [{ county, town }] }. A file can stay online after its warning is over or
 * lifted, so those are left out.
 */
export function parseTownAlerts(data, now = Date.now()) {
  return arr(get(data, "records", "info")).map((x) => ({
    name: String(get(x, "headline") ?? "").trim().replace(/[(（].色燈號[)）]$/, ""), // strong wind: 陸上強風特報(黃色燈號)
    lamp: arr(get(x, "parameter")).filter((p) => get(p, "valueName") === "alert_color").map((p) => get(p, "value"))[0] ?? null,
    start: get(x, "onset") ?? get(x, "effective") ?? null,
    end: get(x, "expires") ?? null,
    text: String(get(x, "description") ?? "").trim().replace(/\s+/g, " "),
    places: arr(get(x, "area")).map((a) => normalizeName(get(a, "areaDesc")))
      .map((s) => ({ county: s.slice(0, 3), town: s.slice(3) })).filter((p) => COUNTIES.includes(p.county) && p.town),
    past: get(x, "urgency") === "Past",
  })).filter((x) => x.name && !x.name.startsWith("解除") && !x.past && Date.parse(x.end) > now)
    .map(({ past, ...x }) => x);
}

export function parseCounty36h(data) {
  return arr(get(data, "records", "location")).map((l) => {
    const elements = {};
    for (const el of arr(get(l, "weatherElement"))) {
      elements[get(el, "elementName")] = arr(get(el, "time")).map((t) => ({
        start: get(t, "startTime") ?? null,
        end: get(t, "endTime") ?? null,
        name: get(t, "parameter", "parameterName") ?? null,
        value: get(t, "parameter", "parameterValue") ?? null,
        unit: get(t, "parameter", "parameterUnit") ?? null,
      }));
    }
    return { county: get(l, "locationName"), elements };
  });
}

