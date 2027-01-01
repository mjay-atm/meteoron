/**
 * Hourly observation archive for every CWA weather station, kept in one Durable Object (SQLite).
 *
 * CWA's open data has 30 days of hourly history for staffed stations only and just short-term past
 * files for all others, so their readings are saved here as they are published.
 *
 *  - collect: run by the cron trigger (wrangler.toml). Saves the on-the-hour reading of each station.
 *  - files:   copies CWA's past hourly files of all stations (history API, O-A0001-001) into the gaps.
 *  - import:  copies CWA's 30-day hourly history of staffed stations (C-B0024-001), one day at a time.
 *  - gusts:   run by the other cron trigger. Saves the 10-minute gusts of some 500 automatic stations (src/gusts.js).
 *  - history: returns one station's saved hours.
 *  - pressure: returns the pressure of the last 24 hours at some stations.
 *  - gust-log: returns what became of each request for gusts (src/gust-log.js).
 *
 * A row holds one station's own readings for one hour. A missing value stays NULL: it is never
 * estimated or taken from another station.
 */
import { UserError, arr, cwaFetch, cwaHistoryFile, cwaHistoryTimes, get, numClean, parseStations } from "./cwa.js";
import { LOG_COLS, LOG_DAYS, LOG_TABLE, gustReport } from "./gust-log.js";
import { NotThere, PACE, Refused, STEP_MS, WHOLE, gustFile, nextPace } from "./gusts.js";

const HOUR_MS = 3600000;
const TAIPEI_H = 8; // Taiwan is UTC+8 all year
const RETENTION_H = 400 * 24; // older hours are deleted; keeps the archive far below the free storage limit
const HISTORY_H = 31 * 24; // longest span returned
const PRESSURE_H = 24; // hours of pressure returned for the entry page
const IMPORT_DAYS = 30; // days CWA keeps in C-B0024-001
const IMPORT_BATCH = 10; // days per request while catching up
const IMPORT_SETTLED = 3; // a day this old is not asked for again, even if CWA had no data for it
const FILE_DATASET = "O-A0001-001"; // the history API has no other dataset with temperature, humidity, wind and pressure
const FILE_RECENT_H = 24; // other users saw CWA list about this many hourly files (2026-09); its documentation gives no number
const FILE_BATCH = 4; // files per run while recent hours are missing; one file holds every station
const TRACE = -1; // rain below 0.1 mm
const STEPS = HOUR_MS / STEP_MS; // 10-minute readings in an hour
const STEP_MIN = STEP_MS / 60e3;
const GUST_PAUSE = 5; // minutes between two requests at least
const GUST_KEEP = HISTORY_H * STEPS; // 10-minute gusts are kept this long, their hourly maximum as long as all readings
const GUST_SHOWN = 26 * STEPS; // 10-minute gusts returned: those of the page's 24 hours
const GUST_SITE = 70 * STEPS; // the site offers its files for 3 days
const GUST_GIVE_UP = 3 * STEPS; // a file that fails when it is older than this is not asked for again
const GUST_AGAIN = (tries) => Math.min(60, GUST_PAUSE * 2 ** (tries - 1)); // minutes until a file that could not be read is asked for again
const GUST_FAILS = 4; // requests in a row without a file before the site is left alone for longer
const GUST_STOP = (fails) => (fails < GUST_FAILS ? 0 : Math.min(360, 10 * 2 ** (fails - GUST_FAILS))); // minutes until the next request then
const REFUSED_MS = 24 * HOUR_MS;

const WEATHER_PARAMS = {
  WeatherElement: ["Now", "WindDirection", "WindSpeed", "AirTemperature", "RelativeHumidity", "AirPressure", "UVIndex", "SunshineDuration", "GustInfo"],
  GeoInfo: ["CountyName"],
};
const RAIN_PARAMS = { RainfallElement: ["Past1hr"], GeoInfo: ["CountyName"] };

// Tenths of the unit, except wd and gd (degrees) and ga (minutes). r1/s1 cover the past hour; rd/sd are totals since midnight.
// gs, gd, ga: speed and direction of the highest gust in the past hour, and how long before the full hour it blew.
const COLS = ["ta", "rh", "ws", "wd", "pa", "uv", "r1", "rd", "s1", "sd", "gs", "gd", "ga"];
const GUST_COLS = ["gs", "gd", "ga"]; // added on 2026-12-31: an older table gets them when the object starts
const PACE_COLS = Object.keys(PACE);
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS obs (sid TEXT NOT NULL, h INTEGER NOT NULL, ${COLS.map((c) => `${c} INTEGER`).join(", ")}, PRIMARY KEY (sid, h)) WITHOUT ROWID`,
  "CREATE TABLE IF NOT EXISTS done (job TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (job, at)) WITHOUT ROWID",
  // One row per 10-minute reading for all stations, { station: [gs, gd, ga] }: a row for each would come close to the free plan's daily write limit
  "CREATE TABLE IF NOT EXISTS gust10 (t INTEGER PRIMARY KEY, v TEXT NOT NULL)",
  // One row: the minute of the last request, and how soon files are asked for (PACE in gusts.js)
  `CREATE TABLE IF NOT EXISTS gust_pace (one INTEGER PRIMARY KEY CHECK (one = 1), asked INTEGER NOT NULL, ${PACE_COLS.map((c) => `${c} INTEGER NOT NULL`).join(", ")})`,
  // Files that could not be read: how often they were asked for, and the minute of the last time
  "CREATE TABLE IF NOT EXISTS gust_missed (t INTEGER PRIMARY KEY, tries INTEGER NOT NULL, asked INTEGER NOT NULL)",
  LOG_TABLE,
  "DROP TABLE IF EXISTS gust_file", // of 2026-12-31: the wait learnt from Last-Modified, which did not get shorter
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
// The highest 10-minute gust of an hour, its three values together
const UPSERT_GUST = `INSERT INTO obs (sid, h, ${GUST_COLS.join(", ")}) VALUES (?, ?, ?, ?, ?) ` +
  `ON CONFLICT (sid, h) DO UPDATE SET ${GUST_COLS.map((c) => `${c} = excluded.${c}`).join(", ")} WHERE obs.gs IS NULL OR excluded.gs > obs.gs`;

const tenths = (v) => (v == null ? null : Math.round(v * 10));
const positive = (v) => (v == null || v < 0 ? null : v); // negative rain and sunshine are CWA codes, not readings
const hourOf = (iso) => { const ms = Date.parse(iso); return ms % HOUR_MS === 0 ? ms / HOUR_MS : null; };
/** Taiwan calendar day, as days since the Unix epoch */
const dayOf = (h) => Math.floor((h + TAIPEI_H) / 24);
/** Hour -> "yyyy-MM-ddTHH:00:00" in Taiwan time */
const isoHour = (h) => new Date((h + TAIPEI_H) * HOUR_MS).toISOString().slice(0, 13) + ":00:00";

// ===================== CWA response -> rows =====================

/**
 * CWA's gust is the highest of the last full hour, also in the 10-minute dataset, which renews it once an hour. So the reading
 * taken on the hour holds the gust of the hour before it; one from another time, or without a time, is not that hour's.
 */
function pastHourGust(s) {
  const ago = (Date.parse(s.obs_time) - Date.parse(s.peak_gust_time)) / 60e3;
  return s.peak_gust_ms >= 0 && ago >= 0 && ago < 60 ? { gs: tenths(positive(s.peak_gust_ms)), gd: positive(s.peak_gust_direction_deg), ga: Math.round(ago) } : {};
}

/** O-A0001-001 / O-A0003-001 -> [{ sid, time, ta, ... }] */
export function weatherRows(data) {
  return parseStations(data).map((s) => ({
    sid: s.station_id, time: s.obs_time,
    ta: tenths(s.air_temperature_c), rh: tenths(positive(s.relative_humidity_pct)),
    ws: tenths(positive(s.wind_speed_ms)), wd: positive(s.wind_direction_deg),
    pa: tenths(positive(s.air_pressure_hpa)), uv: tenths(positive(s.uv_index)),
    rd: tenths(positive(s.precipitation_today_mm)), sd: tenths(positive(s.sunshine_hours)), ...pastHourGust(s),
  }));
}

/** One row per station and time, so that a station in both datasets is written once; a later value wins, a missing one never does */
function merged(rows) {
  const out = new Map();
  for (const r of rows) {
    const key = `${r.sid} ${r.time}`, old = out.get(key);
    out.set(key, old ? { ...old, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v != null)) } : r);
  }
  return [...out.values()];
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
  const out = Object.fromEntries(["t", "rh", "ws", "wd", "p", "rain", "uv", "sun", ...GUST_COLS].map((k) => [k, Array(n).fill(null)]));
  const unit = (v) => (v == null ? null : v / 10);
  rows.forEach((r, j) => {
    const i = r.h - from;
    if (i < 0 || i >= n) return;
    const rain = hourly(r, rows[j - 1], "r1", "rd");
    out.t[i] = unit(r.ta); out.rh[i] = unit(r.rh); out.ws[i] = unit(r.ws); out.wd[i] = r.wd;
    out.p[i] = unit(r.pa); out.uv[i] = unit(r.uv);
    out.gs[i] = unit(r.gs); out.gd[i] = r.gd ?? null; out.ga[i] = r.ga ?? null;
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
    const has = this.sql.exec("PRAGMA table_info(obs)").toArray().map((c) => c.name);
    for (const c of GUST_COLS) if (!has.includes(c)) this.sql.exec(`ALTER TABLE obs ADD COLUMN ${c} INTEGER`);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/collect") return Response.json(await this.collect());
    if (request.method === "POST" && url.pathname === "/gusts") return Response.json(await this.collectGusts());
    if (url.pathname === "/gust-log") return Response.json(this.gustLog());
    if (url.pathname === "/history") return Response.json(this.history(url.searchParams.get("station") || ""));
    if (url.pathname === "/pressure") return Response.json(this.pressure((url.searchParams.get("stations") || "").split(",").filter(Boolean)));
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
        return merged([...weatherRows(all), ...weatherRows(staffed)]);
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

  /**
   * Run every minute. Ask for one file of 10-minute gusts at most: the newest one due, else the newest one missing since the
   * first, else one to be checked. So while all goes well that is one request in 10 minutes, and never two within 5.
   *
   * A file that cannot be read does not hold up the next one. It is asked for again after 5 minutes, then between the later
   * files, after 10, 20, 40 and then every 60 minutes. After two failures in a row only files not asked for before are due.
   * After four the wait doubles, from 10 minutes up to 6 hours, and until a file is read again none is asked for early.
   */
  async collectGusts(now = Date.now()) {
    const minute = Math.floor(now / 60e3), ageOf = (t) => minute - t * STEP_MIN, dueAfter = (wait) => Math.floor((minute - wait) / STEP_MIN);
    const marks = (job) => this.sql.exec("SELECT COUNT(*) AS n, MIN(at) AS first, MAX(at) AS last FROM done WHERE job = ?", job).toArray()[0];
    const [{ asked, ...pace } = { asked: -Infinity, ...PACE }] = this.sql.exec(`SELECT asked, ${PACE_COLS.join(", ")} FROM gust_pace`).toArray();
    const fail = marks("gust-fail"), no = marks("gust-refused"), stopped = fail.n >= GUST_FAILS;
    if (no.n && now < no.last * 60e3 + REFUSED_MS) return { gusts: "refused" };
    if (stopped && minute < fail.last + GUST_STOP(fail.n)) return { gusts: "waiting" };
    if (minute < asked + GUST_PAUSE) return { gusts: "waiting" };
    const due = dueAfter(stopped ? WHOLE : pace.wait);
    const got = new Set(this.sql.exec("SELECT at FROM done WHERE job = 'gust' AND at > ?", due - GUST_SITE).toArray().map((r) => r.at));
    const missed = new Map(this.sql.exec("SELECT t, tries, asked FROM gust_missed").toArray().map((r) => [r.t, r]));
    const askable = (t) => { const m = missed.get(t); return !got.has(t) && (!m || stopped || (fail.n < 2 && minute >= m.asked + GUST_AGAIN(m.tries))); };
    const first = got.size ? Math.min(...got) : due, check = marks("gust-again");
    let t = due;
    while (t >= first && !askable(t)) t--;
    const again = t < first;
    if (again) {
      if (fail.n || !check.n || check.first > dueAfter(WHOLE)) return { gusts: 0 };
      t = check.first;
      this.sql.exec("DELETE FROM done WHERE job = 'gust-again' AND at = ?", t); // once, whatever the answer
    }
    const entry = { at: now, t, again: +again, wait: pace.wait, usual: pace.usual, got: null, n: null, quit: 0, next: null, fails: null };
    this.logGust(() => entry); // before the request: if the object is stopped while it waits for the answer, the request is still known
    try { return await this.askGusts(entry, { minute, ageOf, dueAfter, pace, got, missed, check }); } finally {
      this.logGust(() => ({ ...entry, next: this.sql.exec("SELECT wait FROM gust_pace").toArray()[0]?.wait, fails: marks("gust-fail").n }));
    }
  }

  /** One request, and what follows from its answer, which is noted in `entry` for the log */
  async askGusts(entry, { minute, ageOf, dueAfter, pace, got, missed, check }) {
    const { t } = entry, again = !!entry.again;
    let rows;
    try { rows = await gustFile(t); } catch (e) {
      entry.got = e.why ?? (e.name === "TimeoutError" ? "no answer" : "no connection");
      console.error({ where: "archive:gusts", age: ageOf(t), message: String((e && e.message) || e) });
      if (e instanceof Refused) {
        this.setDone("gust-refused", minute);
        this.setPace(minute, { ...pace, wait: WHOLE, sure: WHOLE, files: 0, found: 1 }); // perhaps for asking early
        return { gusts: "failed" };
      }
      this.setDone("gust-fail", minute);
      this.setPace(minute, e instanceof NotThere && !missed.has(t) && ageOf(t) < WHOLE ? nextPace(pace, { age: ageOf(t) })[0] : pace);
      if (again) return { gusts: "failed" };
      if (dueAfter(0) - t > GUST_GIVE_UP) {
        entry.quit = 1;
        this.setDone("gust", t);
        this.sql.exec("DELETE FROM gust_missed WHERE t = ?", t);
        this.saveHourlyGust(Math.ceil(t / STEPS));
      } else this.sql.exec("INSERT OR REPLACE INTO gust_missed (t, tries, asked) VALUES (?, ?, ?)", t, (missed.get(t)?.tries ?? 0) + 1, minute);
      return { gusts: "failed" };
    }
    entry.got = "not saved"; // unless the next line comes to an end
    const changed = this.saveGusts(rows, t, Math.max(t, ...got), again);
    entry.got = "ok";
    entry.n = rows.filter((r) => r.t === t).length;
    const [next, recheck] = nextPace(pace, { age: ageOf(t), stations: entry.n, changed, again, pending: check.n > 0 });
    this.setPace(minute, next);
    if (recheck) this.setDone("gust-again", t);
    return { gusts: rows.length, wait: next.wait };
  }

  /** Write or complete a row of the log. A failure here must not stop the gusts. */
  logGust(row) {
    try {
      const entry = row();
      this.sql.exec(`INSERT OR REPLACE INTO gust_log (${LOG_COLS.join(", ")}) VALUES (${LOG_COLS.map(() => "?").join(", ")})`, ...LOG_COLS.map((c) => entry[c] ?? null));
      this.sql.exec("DELETE FROM gust_log WHERE at < ?", entry.at - LOG_DAYS * 24 * HOUR_MS);
    } catch (e) { console.error({ where: "archive:gust-log", message: String((e && e.message) || e) }); }
  }

  /** What became of the requests of the last days */
  gustLog(now = Date.now()) {
    return gustReport(this.sql.exec(`SELECT ${LOG_COLS.join(", ")} FROM gust_log ORDER BY at`).toArray(), now, { pauseOf: GUST_STOP, refusedFor: REFUSED_MS / 60e3 });
  }

  setPace(asked, pace) {
    this.sql.exec(`INSERT OR REPLACE INTO gust_pace (one, asked, ${PACE_COLS.join(", ")}) VALUES (1, ?, ${PACE_COLS.map(() => "?").join(", ")})`, asked, ...PACE_COLS.map((c) => pace[c]));
  }

  /** Save the gusts in the file of reading t, then the hourly maximum of the hours that are over at the newest reading. Returns how many stations are new or different at t. */
  saveGusts(rows, t, newest, again) {
    let changed = 0;
    this.storage.transactionSync(() => {
      const over = Math.floor((newest - 1) / STEPS), hours = new Set([over]); // one reading later, as a few stations report late
      for (const [at, list] of Map.groupBy(rows, (r) => r.t)) {
        const [old] = this.sql.exec("SELECT v FROM gust10 WHERE t = ?", at).toArray(), v = old ? JSON.parse(old.v) : {};
        let n = 0;
        for (const r of list) {
          const gust = [r.gs, r.gd, r.ga];
          if (v[r.sid] && !(again && at === t && String(v[r.sid]) !== String(gust))) continue; // only the reading's own file, read again, replaces a value
          v[r.sid] = gust;
          n++;
        }
        if (at === t) changed = n;
        if (!n) continue;
        this.sql.exec("INSERT OR REPLACE INTO gust10 (t, v) VALUES (?, ?)", at, JSON.stringify(v));
        if (Math.ceil(at / STEPS) <= over) hours.add(Math.ceil(at / STEPS));
      }
      this.setDone("gust", t);
      for (const h of hours) this.saveHourlyGust(h);
      this.sql.exec("DELETE FROM gust10 WHERE t < ?", t - GUST_KEEP);
      this.sql.exec("DELETE FROM done WHERE job = 'gust' AND at < ?", t - GUST_SITE);
      this.sql.exec("DELETE FROM done WHERE job IN ('gust-early', 'gust-fail', 'gust-refused')"); // gust-early: written until 2027-01-01
      this.sql.exec("DELETE FROM gust_missed WHERE t = ? OR t < ?", t, t - GUST_SITE);
    });
    return changed;
  }

  /** The highest of the 10-minute gusts measured in the hour that ends at h, once each of its files is here or given up; readings a station lacks are left out */
  saveHourlyGust(h) {
    const [files] = this.sql.exec("SELECT COUNT(*) AS n FROM done WHERE job = 'gust' AND at > ? AND at <= ?", (h - 1) * STEPS, h * STEPS).toArray();
    if (files.n < STEPS) return;
    const best = new Map();
    for (const { t, v } of this.sql.exec("SELECT t, v FROM gust10 WHERE t > ? AND t <= ? ORDER BY t", (h - 1) * STEPS, h * STEPS).toArray()) {
      for (const [sid, [gs, gd, ga]] of Object.entries(JSON.parse(v))) {
        if (!(best.get(sid)?.[0] >= gs)) best.set(sid, [gs, gd, ga == null ? null : (h * STEPS - t) * STEP_MIN + ga]);
      }
    }
    for (const [sid, gust] of best) this.sql.exec(UPSERT_GUST, sid, h, ...gust);
  }

  /** One station's latest 10-minute gusts, a column entry per reading, null where there was none; null for a station without any */
  gusts(sid, now) {
    const rows = this.sql.exec("SELECT t, json_extract(v, '$.' || ?) AS g FROM gust10 WHERE t > ? ORDER BY t", sid, Math.floor(now / STEP_MS) - GUST_SHOWN).toArray().filter((r) => r.g);
    if (!rows.length) return null;
    const from = rows[0].t, n = rows[rows.length - 1].t - from + 1, out = Object.fromEntries(GUST_COLS.map((c) => [c, Array(n).fill(null)]));
    for (const { t, g } of rows) { const [gs, gd, ga] = JSON.parse(g); out.gs[t - from] = gs / 10; out.gd[t - from] = gd; out.ga[t - from] = ga; }
    return { from: new Date(from * STEP_MS + TAIPEI_H * HOUR_MS).toISOString().slice(0, 19) + "+08:00", ...out };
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
    return { station: sid, since: `${isoHour(first.h)}+08:00`, from: `${isoHour(from)}+08:00`, hours: to - from + 1, v: toColumns(rows, from, to), g10: this.gusts(sid, now) };
  }

  /** Hourly pressure (hPa) of the last 24 hours: { from, stations: { station: [one value per hour since from, null where none is saved] } }. A station without any is left out. */
  pressure(sids, now = Date.now()) {
    const from = Math.floor(now / HOUR_MS) - PRESSURE_H, stations = {};
    for (const sid of sids) {
      const rows = this.sql.exec("SELECT h, pa FROM obs WHERE sid = ? AND h BETWEEN ? AND ? AND pa IS NOT NULL", sid, from, from + PRESSURE_H).toArray();
      if (!rows.length) continue;
      stations[sid] = Array(PRESSURE_H + 1).fill(null);
      for (const r of rows) stations[sid][r.h - from] = r.pa / 10;
    }
    return { from: `${isoHour(from)}+08:00`, stations };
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

/** Ask for the next file of 10-minute gusts; QPEPLUS_GUSTS (wrangler.toml) turns this off */
export async function collectGusts(env) {
  if (env.QPEPLUS_GUSTS !== "on") return null;
  const res = await archive(env).fetch("https://archive/gusts", { method: "POST" });
  if (!res.ok) throw new Error(`archive gusts: HTTP ${res.status}`);
  return res.json();
}

export async function gustLog(env) {
  const res = await archive(env).fetch("https://archive/gust-log");
  if (!res.ok) throw new Error(`archive gust-log: HTTP ${res.status}`);
  return res.json();
}

export async function stationHistory(env, sid) {
  const res = await archive(env).fetch(`https://archive/history?station=${encodeURIComponent(sid)}`);
  if (!res.ok) throw new Error(`archive history: HTTP ${res.status}`);
  return res.json();
}

export async function pressureDay(env, sids) {
  const res = await archive(env).fetch(`https://archive/pressure?stations=${sids.map(encodeURIComponent).join(",")}`);
  if (!res.ok) throw new Error(`archive pressure: HTTP ${res.status}`);
  return res.json();
}
