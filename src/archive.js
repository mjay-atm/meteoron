/**
 * Hourly observation archive for every CWA weather station, kept in one Durable Object (SQLite).
 *
 * CWA's open data has 30 days of hourly history for staffed stations only and just short-term past
 * files for all others, so their readings are saved here as they are published.
 *
 *  - collect: run by the cron trigger (wrangler.toml). Saves the on-the-hour reading of each station.
 *  - files:   copies CWA's past hourly files of all stations (history API, O-A0001-001) into the gaps.
 *  - import:  copies CWA's 30-day hourly history of staffed stations (C-B0024-001), one day at a time.
 *  - history: returns one station's saved hours.
 *
 * A row holds one station's own readings for one hour. A missing value stays NULL: it is never
 * estimated or taken from another station.
 */
import { UserError, arr, cwaFetch, cwaHistoryFile, cwaHistoryTimes, get, numClean, parseStations } from "./cwa.js";

const HOUR_MS = 3600000;
const TAIPEI_H = 8; // Taiwan is UTC+8 all year
const RETENTION_H = 400 * 24; // older hours are deleted; keeps the archive far below the free storage limit
const HISTORY_H = 31 * 24; // longest span returned
const IMPORT_DAYS = 30; // days CWA keeps in C-B0024-001
const IMPORT_BATCH = 10; // days per request while catching up
const IMPORT_SETTLED = 3; // a day this old is not asked for again, even if CWA had no data for it
const FILE_DATASET = "O-A0001-001"; // the history API has no other dataset with temperature, humidity, wind and pressure
const FILE_RECENT_H = 24; // other users saw CWA list about this many hourly files (2026-09); its documentation gives no number
const FILE_BATCH = 4; // files per run while recent hours are missing; one file holds every station
const TRACE = -1; // rain below 0.1 mm

const WEATHER_PARAMS = {
  WeatherElement: ["Now", "WindDirection", "WindSpeed", "AirTemperature", "RelativeHumidity", "AirPressure", "UVIndex", "SunshineDuration"],
  GeoInfo: ["CountyName"],
};
const RAIN_PARAMS = { RainfallElement: ["Past1hr"], GeoInfo: ["CountyName"] };

// Tenths of the unit, except wd (degrees). r1/s1 cover the past hour; rd/sd are totals since midnight.
const COLS = ["ta", "rh", "ws", "wd", "pa", "uv", "r1", "rd", "s1", "sd"];
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS obs (sid TEXT NOT NULL, h INTEGER NOT NULL, ${COLS.map((c) => `${c} INTEGER`).join(", ")}, PRIMARY KEY (sid, h)) WITHOUT ROWID`,
  "CREATE TABLE IF NOT EXISTS done (job TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (job, at)) WITHOUT ROWID",
];

/** Insert or merge one row. NULL never replaces a value, and an unchanged row is not written again. */
const upsertSql = (keep = []) => {
  const pick = (c) => (keep.includes(c) ? `COALESCE(obs.${c}, excluded.${c})` : `COALESCE(excluded.${c}, obs.${c})`);
  return `INSERT INTO obs (sid, h, ${COLS.join(", ")}) VALUES (?, ?, ${COLS.map(() => "?").join(", ")}) ` +
    `ON CONFLICT (sid, h) DO UPDATE SET ${COLS.map((c) => `${c} = ${pick(c)}`).join(", ")} ` +
    `WHERE ${COLS.map((c) => `${pick(c)} IS NOT obs.${c}`).join(" OR ")}`;
};
const UPSERT = upsertSql();
// Imported wind directions are 16-point names, so a saved direction in degrees is kept
const UPSERT_IMPORT = upsertSql(["wd"]);
// A file only fills gaps: values collected live or published as staffed history are kept
const UPSERT_FILE = upsertSql(COLS);

const tenths = (v) => (v == null ? null : Math.round(v * 10));
const positive = (v) => (v == null || v < 0 ? null : v); // negative rain and sunshine are CWA codes, not readings
const hourOf = (iso) => { const ms = Date.parse(iso); return ms % HOUR_MS === 0 ? ms / HOUR_MS : null; };
/** Taiwan calendar day, as days since the Unix epoch */
const dayOf = (h) => Math.floor((h + TAIPEI_H) / 24);
/** Hour -> "yyyy-MM-ddTHH:00:00" in Taiwan time */
const isoHour = (h) => new Date((h + TAIPEI_H) * HOUR_MS).toISOString().slice(0, 13) + ":00:00";

// ===================== CWA response -> rows =====================

/** O-A0001-001 / O-A0003-001 -> [{ sid, time, ta, ... }] */
export function weatherRows(data) {
  return parseStations(data).map((s) => ({
    sid: s.station_id, time: s.obs_time,
    ta: tenths(s.air_temperature_c), rh: tenths(positive(s.relative_humidity_pct)),
    ws: tenths(positive(s.wind_speed_ms)), wd: positive(s.wind_direction_deg),
    pa: tenths(positive(s.air_pressure_hpa)), uv: tenths(positive(s.uv_index)),
    rd: tenths(positive(s.precipitation_today_mm)), sd: tenths(positive(s.sunshine_hours)),
  }));
}

/** O-A0002-001 -> [{ sid, time, r1 }] */
export function rainRows(data) {
  return arr(get(data, "records", "Station")).map((s) => ({
    sid: get(s, "StationId") ?? null, time: get(s, "ObsTime", "DateTime") ?? null,
    r1: tenths(positive(numClean(get(s, "RainfallElement", "Past1hr", "Precipitation")))),
  }));
}

const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
/** "東北東,ENE" -> 68, "靜風,Calm" -> 0, "X,X" -> null; north is 360, because 0 means calm in the live data */
function pointDegrees(text) {
  const code = String(text ?? "").split(",").pop().trim().toUpperCase();
  if (code === "CALM") return 0;
  const i = POINTS.indexOf(code);
  return i < 0 ? null : Math.round(i * 22.5) || 360;
}
const importedRain = (v) => (String(v ?? "").trim() === "T" ? TRACE : tenths(positive(numClean(v))));

/** C-B0024-001 -> [{ sid, time, ta, ... }] */
export function importRows(data) {
  return arr(get(data, "records", "location")).flatMap((l) => {
    const sid = get(l, "station", "StationID") ?? null;
    return arr(get(l, "stationObsTimes", "stationObsTime")).map((o) => {
      const v = (name) => get(o, "weatherElements", name);
      const n = (name) => positive(numClean(v(name)));
      return {
        sid, time: get(o, "DateTime") ?? null,
        ta: tenths(numClean(v("AirTemperature"))), rh: tenths(n("RelativeHumidity")),
        ws: tenths(n("WindSpeed")), wd: pointDegrees(v("WindDirection")), pa: tenths(n("AirPressure")),
        r1: importedRain(v("Precipitation")), s1: tenths(n("SunshineDuration")),
      };
    });
  });
}

// ===================== Rows -> history =====================

/**
 * Amount in one hour: the station's own past-hour value, or the rise of its total since midnight.
 * At midnight a total can already have been reset, so only a rise counts there.
 */
function hourly(row, prev, one, total) {
  if (row[one] != null) return row[one];
  if (row[total] == null) return null;
  const clock = (row.h + TAIPEI_H) % 24;
  if (clock === 1) return row[total];
  if (!prev || prev.h !== row.h - 1 || prev[total] == null) return null;
  const rise = row[total] - prev[total];
  return rise > 0 || (rise === 0 && clock !== 0) ? rise : null;
}

/** Rows of one station, in time order -> columns with one entry per hour, null where nothing was saved */
export function toColumns(rows, from, to) {
  const n = Math.max(0, to - from + 1);
  const out = Object.fromEntries(["t", "rh", "ws", "wd", "p", "rain", "uv", "sun"].map((k) => [k, Array(n).fill(null)]));
  const unit = (v) => (v == null ? null : v / 10);
  rows.forEach((r, j) => {
    const i = r.h - from;
    if (i < 0 || i >= n) return;
    const rain = hourly(r, rows[j - 1], "r1", "rd");
    out.t[i] = unit(r.ta); out.rh[i] = unit(r.rh); out.ws[i] = unit(r.ws); out.wd[i] = r.wd;
    out.p[i] = unit(r.pa); out.uv[i] = unit(r.uv);
    out.rain[i] = rain === TRACE ? "T" : unit(rain);
    out.sun[i] = unit(hourly(r, rows[j - 1], "s1", "sd"));
  });
  return out;
}

// ===================== Durable Object =====================

export class ObservationArchive {
  static UPSERT = UPSERT;
  static UPSERT_IMPORT = UPSERT_IMPORT;
  static UPSERT_FILE = UPSERT_FILE;

  constructor(state, env) {
    this.env = env;
    this.storage = state.storage;
    this.sql = state.storage.sql;
    for (const s of SCHEMA) this.sql.exec(s);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/collect") return Response.json(await this.collect());
    if (url.pathname === "/history") return Response.json(this.history(url.searchParams.get("station") || ""));
    return new Response("Not found", { status: 404 });
  }

  isDone(job, at) { return this.sql.exec("SELECT 1 FROM done WHERE job = ? AND at = ?", job, at).toArray().length > 0; }
  setDone(job, at) { this.sql.exec("INSERT OR IGNORE INTO done (job, at) VALUES (?, ?)", job, at); }

  /** One cron run. The jobs are independent: a failure is logged and tried again on the next run. */
  async collect(now = Date.now()) {
    const h = Math.floor(now / HOUR_MS), result = {};
    const jobs = {
      weather: () => this.collectHour("weather", h, async () => {
        const [all, staffed] = await Promise.all([
          cwaFetch(this.env, null, "O-A0001-001", WEATHER_PARAMS, 0),
          cwaFetch(this.env, null, "O-A0003-001", WEATHER_PARAMS, 0),
        ]);
        return [...weatherRows(all), ...weatherRows(staffed)];
      }),
      rain: () => this.collectHour("rain", h, async () => rainRows(await cwaFetch(this.env, null, "O-A0002-001", RAIN_PARAMS, 0))),
      files: () => this.importFiles(h, new Date(now).getUTCMinutes()),
      import: () => this.importStaffed(h, new Date(now).getUTCMinutes()),
    };
    for (const [name, job] of Object.entries(jobs)) {
      try { result[name] = await job(); } catch (e) {
        result[name] = "failed";
        console.error({ where: `archive:${name}`, message: String((e && e.message) || e), detail: (e && e.detail) || undefined });
      }
    }
    return result;
  }

  /**
   * Save the readings taken exactly at hour h. CWA publishes a new reading about every 10 minutes and
   * stations are not all in step, so this repeats until most of them have moved past the hour.
   */
  async collectHour(job, h, load) {
    if (this.isDone(job, h)) return 0;
    const rows = await load();
    const saved = this.save(rows.filter((r) => hourOf(r.time) === h), UPSERT);
    const later = rows.filter((r) => Date.parse(r.time) > h * HOUR_MS).length;
    if (later > rows.length / 2) {
      this.setDone(job, h);
      this.sql.exec("DELETE FROM done WHERE job = ? AND at < ?", job, h);
    }
    return saved;
  }

  /**
   * Copy past hourly files not copied yet, each one once. This fills the hours before the archive started and
   * any the live collection missed. The last day goes first, oldest hour first, before CWA drops it. If CWA
   * lists older files too, they follow at one an hour, to stay within the daily write limit of the free plan.
   */
  async importFiles(h, minute) {
    const recent = Array.from({ length: FILE_RECENT_H }, (_, i) => h - FILE_RECENT_H + i).filter((t) => !this.isDone("file", t));
    if (!recent.length && minute >= 10) return 0;
    const listed = new Set((await cwaHistoryTimes(this.env, FILE_DATASET)).map(hourOf));
    let batch = recent.filter((t) => listed.has(t)).slice(0, FILE_BATCH);
    if (!batch.length && minute < 10) {
      batch = [...listed].filter((t) => t != null && t < h - FILE_RECENT_H && !this.isDone("file", t)).sort((a, b) => b - a).slice(0, 1);
    }
    let saved = 0;
    for (const t of batch) {
      const file = await cwaHistoryFile(this.env, FILE_DATASET, isoHour(t));
      if (file) {
        const rows = weatherRows({ records: get(file, "cwaopendata", "dataset") });
        if (!rows.length) throw new Error("no stations in the hourly file");
        saved += this.save(rows.filter((r) => hourOf(r.time) === t), UPSERT_FILE);
      }
      this.setDone("file", t); // also when the file is gone: it will not come back
    }
    this.sql.exec("DELETE FROM done WHERE job = 'file' AND at < ?", h - HISTORY_H);
    return saved;
  }

  /** Copy days of C-B0024-001 not copied yet: older ones in batches, the latest ones once an hour until CWA publishes them */
  async importStaffed(h, minute) {
    const today = dayOf(h), days = [];
    for (let d = today - IMPORT_DAYS; d < today; d++) if (!this.isDone("import", d)) days.push(d);
    const old = days.filter((d) => d <= today - IMPORT_SETTLED);
    const batch = old.length ? old.filter((d) => d < old[0] + IMPORT_BATCH) : minute >= 35 ? days : [];
    if (!batch.length) return 0;
    const first = batch[0], last = batch[batch.length - 1];
    // A CWA day runs from 01:00 to 00:00 of the next day
    const startH = first * 24 - TAIPEI_H + 1, endH = (last + 1) * 24 - TAIPEI_H;
    const rows = importRows(await cwaFetch(this.env, null, "C-B0024-001", { timeFrom: isoHour(startH), timeTo: isoHour(endH) }, 0))
      .filter((r) => { const at = hourOf(r.time); return at != null && at >= startH && at <= endH; });
    const saved = this.save(rows, UPSERT_IMPORT);
    const ended = new Set(rows.map((r) => hourOf(r.time)));
    for (const d of batch) if (d <= today - IMPORT_SETTLED || ended.has((d + 1) * 24 - TAIPEI_H)) this.setDone("import", d);
    this.sql.exec("DELETE FROM done WHERE job = 'import' AND at < ?", today - IMPORT_DAYS);
    return saved;
  }

  /** Returns how many rows held at least one value */
  save(rows, sql) {
    let n = 0;
    this.storage.transactionSync(() => {
      for (const r of rows) {
        const values = COLS.map((c) => r[c] ?? null);
        if (!r.sid || values.every((v) => v == null)) continue;
        const h = hourOf(r.time);
        this.sql.exec(sql, r.sid, h, ...values);
        this.sql.exec("DELETE FROM obs WHERE sid = ? AND h < ?", r.sid, h - RETENTION_H);
        n++;
      }
    });
    return n;
  }

  /** The last HISTORY_H hours of one station; `since` is its first saved hour, null when nothing is saved */
  history(sid, now = Date.now()) {
    const [first] = this.sql.exec("SELECT MIN(h) AS h FROM obs WHERE sid = ?", sid).toArray();
    if (!first || first.h == null) return { station: sid, since: null, from: null, hours: 0, v: {} };
    const cutoff = Math.floor(now / HOUR_MS) - HISTORY_H + 1;
    // One extra hour before the span, so its first hourly amount can be worked out
    const rows = this.sql.exec("SELECT * FROM obs WHERE sid = ? AND h >= ? ORDER BY h", sid, cutoff - 1).toArray();
    const inSpan = rows.filter((r) => r.h >= cutoff);
    if (!inSpan.length) return { station: sid, since: `${isoHour(first.h)}+08:00`, from: null, hours: 0, v: {} };
    const from = inSpan[0].h, to = inSpan[inSpan.length - 1].h;
    return { station: sid, since: `${isoHour(first.h)}+08:00`, from: `${isoHour(from)}+08:00`, hours: to - from + 1, v: toColumns(rows, from, to) };
  }
}

// ===================== Access from the Worker =====================

function archive(env) {
  if (!env.ARCHIVE) throw new UserError("伺服器還沒設定觀測存檔。");
  return env.ARCHIVE.get(env.ARCHIVE.idFromName("taiwan"), { locationHint: "apac" });
}

export async function collectObservations(env) {
  const res = await archive(env).fetch("https://archive/collect", { method: "POST" });
  if (!res.ok) throw new Error(`archive collect: HTTP ${res.status}`);
  return res.json();
}

export async function stationHistory(env, sid) {
  const res = await archive(env).fetch(`https://archive/history?station=${encodeURIComponent(sid)}`);
  if (!res.ok) throw new Error(`archive history: HTTP ${res.status}`);
  return res.json();
}
