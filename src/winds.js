/**
 * Keeps the winds that CWA forecasts in one Durable Object (SQLite), to find out later how well they agreed with the average winds
 * and gusts that the stations measured (src/archive.js). CWA replaces its files with every issue, so what is not kept is gone.
 *
 *  - towns: the township forecast (F-D0047-093, one archive for all counties): wind of the 3-day forecast every 3 hours and of the
 *           week forecast every 12 hours, speed, Beaufort level and direction in CWA's own words.
 *  - model: the 3 km regional model (M-A0064, every 6 hours to 84 hours): wind 10 m above the ground on the whole grid around Taiwan,
 *           so that the nearest cell of a station as well as the strongest one in a township can be looked at.
 *
 * ECMWF's forecasts are not kept: its open data archive still has every past run.
 *
 * Run by a cron trigger, never by a visitor. The page shows nothing of it. The files are public and need no key. /api/winds hands out what is kept.
 */
import { COUNTIES, UserError } from "./cwa.js";
import { MODELS, WIND_RANGES, readRegionWind, startOf } from "./model.js";
import { HOUR_MS, cwaPublicFile, iso } from "./shared.js";

const KEEP_MS = 35 * 24 * HOUR_MS; // a little more than the 31 days of observations that /api/history gives
const TOWNS = "Forecast/F-D0047-093.zip";
const KINDS = { "3h": "_72hr_CH.xml", "12h": "_Weekday_CH.xml" }; // the endings of its files; there is one of each per county
const HOURS = Array.from({ length: 14 }, (_, i) => 6 * (i + 1)); // forecast hours of the model; hour 0 is no forecast
const NEXT_RUN_MS = 11.5 * HOUR_MS; // a run starts 6 hours after the last one and is complete 6 hours later
const BATCH = 4; // files of the model per run of the trigger, 3 MB each, so that little memory is in use at any time; they stay for hours
const TRIES = 8; // times a run of the model is asked for again while some of its files cannot be read

const SCHEMA = [
  // id: when CWA published the archive (ms). v: compressed JSON, a list of what townWinds() returns
  "CREATE TABLE IF NOT EXISTS towns (id INTEGER NOT NULL, kind TEXT NOT NULL, issued TEXT NOT NULL, n INTEGER NOT NULL, v BLOB NOT NULL, PRIMARY KEY (id, kind))",
  // run: its start (ms). top: the strongest wind on the grid in tenths of m/s, to check by. v: see packWind()
  "CREATE TABLE IF NOT EXISTS model (run INTEGER NOT NULL, hour INTEGER NOT NULL, top INTEGER NOT NULL, v BLOB NOT NULL, PRIMARY KEY (run, hour))",
  "CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL)",
];

// ===================== Township forecast =====================

/** ZIP archive -> name of each file -> { method, size, at }, from the list at its end */
function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u16 = (p) => view.getUint16(p, true), u32 = (p) => view.getUint32(p, true), out = new Map();
  let end = bytes.length - 22;
  while (end >= 0 && u32(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("the township archive is not complete");
  for (let p = u32(end + 16), n = u16(end + 10); n > 0; n--) {
    if (u32(p) !== 0x02014b50) throw new Error("unexpected list of files in the township archive");
    const name = p + 46, rest = name + u16(p + 28);
    out.set(new TextDecoder().decode(bytes.subarray(name, rest)), { method: u16(p + 10), size: u32(p + 20), at: u32(p + 42) });
    p = rest + u16(p + 30) + u16(p + 32);
  }
  return out;
}

const through = (bytes, stream) => new Blob([bytes]).stream().pipeThrough(stream);
const all = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());

/** One file of the archive as a stream of text */
function unzipped(bytes, { method, size, at }) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), from = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  if (view.getUint32(at, true) !== 0x04034b50 || method !== 8 || from + size > bytes.length) throw new Error("unexpected packing in the township archive");
  return through(bytes.subarray(from, from + size), new DecompressionStream("deflate-raw")).pipeThrough(new TextDecoderStream());
}

const ENTITIES = { "&gt;": ">", "&lt;": "<" };
/** The text of every <tag>; CWA writes the ends of its scale as "&gt;= 11", which becomes ">=11" */
const texts = (xml, tag) => [...xml.matchAll(new RegExp(`<(?:${tag})>([^<]*)</`, "g"))].map(([, text]) => text.replace(/&[gl]t;/g, (e) => ENTITIES[e]).replace(/\s/g, ""));

const ELEMENT_END = "</WeatherElement>";
const WIND = [["風速", { speed: "WindSpeed", level: "BeaufortScale" }], ["風向", { direction: "WindDirection" }]]; // names of the elements, and the tags of their values

/**
 * The winds in the forecast of one county:
 * { county, issued, times, ends, towns: { code: { speed, level, direction } } }, in m/s, Beaufort and words, each a text with one entry per time.
 * ends: of the periods, left out when the forecast is for points in time.
 * Read element by element as the text arrives, because a file has up to 4 MB and only a tenth of it is about the wind.
 */
export async function townWinds(stream) {
  const reader = stream.getReader(), out = { county: null, issued: null, times: null, ends: undefined, towns: {} };
  let code = null, rest = "";
  const same = (list, other) => list.join() === other.join();
  const read = (xml) => {
    if (!out.county) [[out.issued], [out.county]] = [texts(xml, "IssueTime"), texts(xml, "LocationsName")];
    if (xml.includes("<Geocode>")) { [code] = texts(xml, "Geocode"); out.towns[code] = {}; } // stands before the township's first element
    const wind = WIND.find(([name]) => xml.includes(`<ElementName>${name}</ElementName>`));
    if (!wind) return;
    const times = texts(xml, "DataTime|StartTime"), ends = texts(xml, "EndTime");
    out.times ||= times;
    if (ends.length) out.ends ||= ends;
    if (!code || !times.length || !same(times, out.times) || !same(ends, out.ends || [])) throw new Error("unexpected times in the township forecast");
    for (const [key, tag] of Object.entries(wind[1])) {
      const list = texts(xml, tag);
      if (list.filter(Boolean).length !== times.length) throw new Error(`no ${tag} for some times in the township forecast`);
      out.towns[code][key] = list.join(" ");
    }
  };
  for (let r; !(r = await reader.read()).done;) {
    rest += r.value;
    for (let i; (i = rest.indexOf(ELEMENT_END)) >= 0; rest = rest.slice(i + ELEMENT_END.length)) read(rest.slice(0, i));
  }
  if (!out.issued || !out.county || !code || !rest.includes("</cwaopendata>")) throw new Error("incomplete township forecast");
  if (Object.values(out.towns).some((town) => !town.speed || !town.direction)) throw new Error("no wind for some townships");
  return out;
}

// ===================== Model =====================

/**
 * The wind on the grid as compressed 16-bit numbers, lowest byte first: all values towards the east, then all towards the north, each
 * from west to east and south to north, in tenths of m/s and as the difference to the number before it. MODELS.region.at() gives a place on the grid.
 */
async function packWind(east, north) {
  const n = east.length, out = new DataView(new ArrayBuffer(4 * n));
  for (let i = 0, last = 0; i < 2 * n; i++) {
    const v = Math.round((i < n ? east[i] : north[i - n]) * 10);
    out.setInt16(2 * i, v - last, true); last = v;
  }
  return all(through(out.buffer, new CompressionStream("deflate")));
}

const base64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); };

// ===================== Durable Object =====================

export class WindForecasts {
  constructor(state, env) {
    this.env = env;
    this.sql = state.storage.sql;
    for (const s of SCHEMA) this.sql.exec(s);
    this.running = null;
  }

  async fetch(request) {
    const url = new URL(request.url), id = Number(url.searchParams.get("id"));
    if (request.method === "POST" && url.pathname === "/collect") {
      this.running ||= this.collect().finally(() => { this.running = null; });
      return Response.json(await this.running);
    }
    const found = url.pathname === "/list" ? this.list() : url.pathname === "/towns" ? await this.towns(id, url.searchParams.get("kind")) : url.pathname === "/model" ? this.model(id) : null;
    return found ? Response.json(found) : Response.json({ error: "not found" }, { status: 404 });
  }

  get(k) { const [row] = this.sql.exec("SELECT v FROM state WHERE k = ?", k).toArray(); return row ? JSON.parse(row.v) : null; }
  set(k, v) { this.sql.exec("INSERT OR REPLACE INTO state (k, v) VALUES (?, ?)", k, JSON.stringify(v)); }

  /** One cron run. A source that fails does not stop the other one, and is asked again on the next run. KEEP_WINDS (wrangler.toml) turns the reading off. */
  async collect(now = Date.now()) {
    const result = {};
    for (const [name, job] of Object.entries(this.env.KEEP_WINDS === "on" ? { towns: () => this.readTowns(), model: () => this.readModel(now) } : {})) {
      try { result[name] = await job(); } catch (e) {
        const message = String((e && e.message) || e);
        result[name] = "failed";
        this.set(`failed:${name}`, { at: iso(now), message });
        console.error({ where: `winds:${name}`, message });
      }
    }
    this.sql.exec("DELETE FROM towns WHERE id < ?", now - KEEP_MS);
    this.sql.exec("DELETE FROM model WHERE run < ?", now - KEEP_MS);
    return result;
  }

  /** Keep the township forecasts when CWA has published them anew. Returns how many were saved. */
  async readTowns() {
    const res = await cwaPublicFile(TOWNS, this.get("etag"));
    if (res.status === 304) return 0;
    const id = Date.parse(res.headers.get("Last-Modified")), bytes = await all(res.body), entries = [...zipEntries(bytes)];
    let saved = 0;
    try {
      for (const [kind, ending] of Object.entries(KINDS)) {
        const files = [];
        for (const [name, entry] of entries) if (name.endsWith(ending) && !name.startsWith("TAIWAN")) files.push(await townWinds(unzipped(bytes, entry))); // TAIWAN: the counties as a whole
        if (files.length !== COUNTIES.length) throw new Error(`${files.length} counties in the township archive`);
        const n = files.reduce((sum, f) => sum + Object.keys(f.towns).length, 0), v = await all(through(new TextEncoder().encode(JSON.stringify(files)), new CompressionStream("deflate")));
        this.sql.exec("INSERT OR REPLACE INTO towns (id, kind, issued, n, v) VALUES (?, ?, ?, ?, ?)", id, kind, files.map((f) => f.issued).sort().at(-1), n, v);
        saved++;
      }
    } finally {
      this.set("etag", res.headers.get("ETag")); // also when it could not be understood: reading the same file again would not help
    }
    return saved;
  }

  /** Keep the wind of a new run of the model once its last file is there. Returns how many hours were saved; the others follow on the next runs of the trigger. */
  async readModel(now) {
    const [last] = this.sql.exec("SELECT run, COUNT(*) AS n FROM model GROUP BY run ORDER BY run DESC LIMIT 1").toArray();
    if (last && last.n === HOURS.length && now < last.run + NEXT_RUN_MS) return 0;
    const path = (hour, type) => `Model/${MODELS.region.id}-${String(hour).padStart(3, "0")}.${type}`;
    const run = startOf(await (await cwaPublicFile(path(HOURS.at(-1), "json"))).json()), before = this.get("tries"), tries = before?.run === run ? before.n : 0;
    const kept = this.sql.exec("SELECT hour FROM model WHERE run = ?", run).toArray().map((r) => r.hour), hours = HOURS.filter((h) => !kept.includes(h)).slice(0, BATCH);
    if (!hours.length || tries >= TRIES) return 0;
    this.set("tries", { run, n: tries + 1 }); // before reading, so that it counts when the object is reset meanwhile
    let error = null;
    for (const hour of hours) {
      try { await this.readHour(run, hour, path(hour, "grb2")); } catch (e) { error ||= e; } // one that fails does not hold up the others
    }
    if (error) throw error;
    this.set("tries", { run, n: tries });
    return hours.length;
  }

  async readHour(run, hour, path) {
    const parts = [];
    for (const [part, range] of WIND_RANGES.entries()) parts.push(readRegionWind(await all((await cwaPublicFile(path, null, range)).body), part));
    if (parts.some((w) => w.run !== run || w.hour !== hour)) throw new Error("the model files are being replaced");
    const [east, north] = parts.map((w) => w.v), top = Math.round(east.reduce((most, u, i) => Math.max(most, Math.hypot(u, north[i])), 0) * 10);
    this.sql.exec("INSERT OR REPLACE INTO model (run, hour, top, v) VALUES (?, ?, ?, ?)", run, hour, top, await packWind(east, north));
  }

  /** What is kept, newest first. strongest: m/s on the whole grid, for each hour of a run */
  list(now = Date.now()) {
    const towns = this.sql.exec("SELECT id, kind, issued, n, LENGTH(v) AS bytes FROM towns ORDER BY id DESC, kind").toArray();
    const runs = Map.groupBy(this.sql.exec("SELECT run, hour, top, LENGTH(v) AS bytes FROM model ORDER BY run DESC, hour").toArray(), (r) => r.run);
    return {
      now: iso(now), days: KEEP_MS / (24 * HOUR_MS),
      bytes: [...towns, ...[...runs.values()].flat()].reduce((sum, r) => sum + r.bytes, 0),
      failed: { towns: this.get("failed:towns"), model: this.get("failed:model") }, // the last time each
      towns: towns.map(({ id, kind, issued, n, bytes }) => ({ id, kind, published: iso(id), issued, towns: n, bytes })),
      model: [...runs].map(([id, list]) => ({ id, run: iso(id), hours: list.map((r) => r.hour), strongest: list.map((r) => r.top / 10), bytes: list.reduce((sum, r) => sum + r.bytes, 0) })),
    };
  }

  async towns(id, kind) {
    const [row] = this.sql.exec("SELECT v FROM towns WHERE id = ? AND kind = ?", id, kind).toArray();
    return row ? { id, kind, published: iso(id), counties: JSON.parse(new TextDecoder().decode(await all(through(row.v, new DecompressionStream("deflate"))))) } : null;
  }

  /** wind: hour -> see packWind(), in base64. x0 and y0: where the grid kept here starts on the model's own */
  model(id) {
    const rows = this.sql.exec("SELECT hour, v FROM model WHERE run = ? ORDER BY hour", id).toArray(), { x0, y0, nx, ny } = MODELS.region;
    return rows.length ? { id, run: iso(id), x0, y0, nx, ny, wind: Object.fromEntries(rows.map((r) => [r.hour, base64(new Uint8Array(r.v))])) } : null;
  }
}

// ===================== Access from the Worker =====================

const winds = (env) => env.WINDS.get(env.WINDS.idFromName("taiwan"), { locationHint: "apac" });

/** Has the object look for new forecasts. A failure must not disturb the other jobs of the cron trigger. */
export async function keepWinds(env) {
  if (!env.WINDS) return;
  try {
    const res = await winds(env).fetch("https://winds/collect", { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) { console.error({ where: "winds:cron", message: String((e && e.message) || e) }); }
}

/** The list of what is kept, or one entry of it: ?towns=<id>&kind=3h (or 12h), ?model=<id>. The answer is handed on as it arrives, so it takes no memory in the Worker. */
export async function keptWinds(env, params) {
  if (!env.WINDS) throw new UserError("伺服器還沒設定風的預報存檔。");
  const what = ["towns", "model"].find((k) => params.has(k)) || "list";
  return winds(env).fetch(`https://winds/${what}?${new URLSearchParams({ id: params.get(what) || "", kind: params.get("kind") || "" })}`);
}
