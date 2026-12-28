/**
 * The cloud pictures of the research page, infrared (src/clouds.js) and true colour (src/truecolour.js): one every 10 minutes, kept for a day.
 *
 * NOAA's bucket is in the east of the United States. Read from East Asia, a picture took 3 to 15 seconds, and over 80 % of that was waiting for the network.
 * So the work is shared among Durable Objects of one class (RainForecast in src/rain.js), told apart by their names:
 *  - "clouds", near the visitors, keeps the finished pictures and hands them out. It also reads ahead: once a minute it looks for what is new, so that a
 *    picture is there before anyone asks for it, see ahead().
 *  - "noaa-...", near the bucket, read the files, up to 140 MB for one time, and send back at most 1 MB. They keep nothing.
 */
import { CLOUD_RANGE, CLOUDS, cutAreas, packArea, readCwa, readNoaa, scanFiles, scanPath } from "./clouds.js";
import { UserError } from "./cwa.js";
import { HOUR_MS, PAST_KEEP_MS, PAST_STEP_MS, TIMEOUT_MS, call, cwaPublicFile, iso, within } from "./shared.js";
import { bandFiles, bandPath, bandsFor, cells, colours, keepLines, keptLines, packTrue, readTile, room, tileRows } from "./truecolour.js";

const NOAA = "https://noaa-himawari9.s3.amazonaws.com/";
const KEEPER = { name: "clouds", region: "apac" };
const LOOK_MS = 50000; // how long the last look for a new picture is good for; less than the minute between two runs of the cron trigger
const LOOK_WAIT_MS = 8000; // how long a visitor waits for a newer picture when there is one
const SCAN_READY_MS = 12 * 60000; // NOAA has no scan whole before that; it takes some 15 minutes
const SCAN_BACK_MS = 2 * HOUR_MS; // how far back NOAA is asked for the newest one
const LATE_MS = { noaa: 40 * 60000, cwa: 75 * 60000 }; // a source whose newest picture is older than this is late; CWA takes some 50 minutes
const TRUE_MS = 60000; // the longest wait for a file of a true colour picture, which has up to 6 MB and is read while others are
const TRUE_FILES = 6; // how many of these are read at a time, as many as Cloudflare lets one request have open
const TRUE_ROWS = 2; // how many rows of tiles are read at a time, each by an object of its own; the runtime may put these together in the 128 MB of one
const CLOUD_FORMAT = 3; // of the stored infrared pictures; raise it when they change, so that they are made again
const TRUE_FORMAT = 1; // the same for the true colour ones

// Reading ahead, see ahead()
const SEEN_MS = 10 * 60000; // a visitor's look is written down at most that often
const AHEAD_MS = 48 * HOUR_MS; // for how long after a visitor's last look
const AHEAD_BACK_MS = 24 * HOUR_MS; // as far as the page goes back
const LARGE_MS = HOUR_MS; // the same as AHEAD_MS for the true colour of East Asia by day
const LARGE_BACK_MS = 2 * HOUR_MS; // how far back that one is read
const AHEAD_JOBS = 9; // most pictures in one run
const AHEAD_TRIES = 10; // a picture that cannot be read is given up after that many runs

const key = (time, name) => `cloud:${iso(time)}:${name}`; // of a picture in the storage; sorts by time
const failure = (where, e) => console.error({ where: `rain:clouds:${where}`, message: String((e && e.message) || e) });

// ===================== Near NOAA's bucket =====================

/** Reads a file of the bucket, or a list of some, with read(response). The timer is cleared, because an object with one still running counts as working, and its time is limited on the free plan. */
async function noaa(what, read, ms = TIMEOUT_MS) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(new Error(`${what}: no answer in time`)), ms);
  try {
    const res = await fetch(NOAA + what, { cache: "no-store", signal: stop.signal });
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    return await read(res);
  } finally { clearTimeout(timer); }
}
const list = (prefix) => noaa(`?list-type=2&prefix=${prefix}`, (res) => res.text());

/** Both areas of a scan as the page gets them: { name: bytes } */
async function packAreas({ time, value }, source) {
  const out = {};
  for (const [name, area] of Object.entries(cutAreas(value))) out[name] = await packArea(iso(time), source, name, area);
  return out;
}

/** The first whole scan of these times (ms): { time, areas }, or null. A scan that is missing or not whole yet is passed over. */
async function readScan(times) {
  const tiles = await Promise.all(times.map(async (t) => scanFiles(await list(scanPath(t))))), i = tiles.findIndex(Boolean);
  if (i < 0) return null;
  // All of them are on their way at once, and each is let go once it is unpacked
  const files = tiles[i].map((name) => noaa(name, async (res) => new Uint8Array(await res.arrayBuffer())));
  for (const f of files) f.catch(() => {}); // one that fails while another is unpacked is told below
  const scan = await readNoaa((async function* () { while (files.length) yield await files.shift(); })());
  if (scan.time !== times[i]) throw new Error("the satellite scan is from another time");
  return { time: scan.time, areas: await packAreas(scan, "noaa") };
}

/**
 * The lines of a true colour picture that lie in one row of tiles, see tileRows(); null when NOAA has no whole scan of that time. The files are unpacked while they
 * arrive, so they take little memory. The picture is also made without the 3.9 micrometres, which only mark low cloud: NOAA has them before the others that the
 * night needs, so when they are missing, they do not come later either.
 */
async function readLines(time, name, row) {
  const all = await Promise.all(bandsFor(name, row, time).map(async (band) => [band, bandFiles(band, await list(bandPath(band, time)), row.tiles)]));
  const bands = all.filter(([band, names]) => names || band !== "drops");
  if (!bands.every(([, names]) => names)) return null;
  const rooms = Object.fromEntries(bands.map(([band]) => [band, room(band, name, row)]));
  const files = bands.flatMap(([band, names]) => names.map((file, k) => ({ file, tile: row.tiles[k], band }))); // the red ones, which are the largest, first
  await Promise.all(Array.from({ length: TRUE_FILES }, async () => {
    try { for (let f; (f = files.shift());) await noaa(f.file, (res) => readTile(res.body, time, f.tile, rooms[f.band]), TRUE_MS); } catch (e) { files.length = 0; throw e; }
  }));
  return colours(rooms, name, row, time);
}

/**
 * Answers the object that keeps the pictures: /noaa/scan?times= with both areas of readScan() one behind the other and their sizes in the header X-Scan, or
 * /noaa/lines?area=&time=&row= with keepLines(). 204: there is no whole scan; 500: the reason why it cannot be read.
 */
async function readNoaaFor(url) {
  const q = url.searchParams;
  try {
    if (url.pathname === "/noaa/scan") {
      const got = await readScan(q.get("times").split(",").map(Number));
      return got ? new Response(new Blob(Object.values(got.areas)), { headers: { "X-Scan": JSON.stringify({ time: got.time, sizes: Object.entries(got.areas).map(([name, b]) => [name, b.length]) }) } }) : new Response(null, { status: 204 });
    }
    const lines = await readLines(+q.get("time"), q.get("area"), tileRows(q.get("area"))[q.get("row")]);
    return lines ? new Response(await keepLines(lines)) : new Response(null, { status: 204 });
  } catch (e) { return new Response(String((e && e.message) || e), { status: 500 }); }
}

// ===================== Near the visitors =====================

export class CloudPictures {
  constructor(storage, env) {
    this.env = env;
    this.storage = storage;
    this.latest = null; // the newest infrared picture: { format, source, time, areas: { name: bytes }, etag: of CWA's file last read }
    this.nextLook = 0;
    this.looking = null;
    this.last = Promise.resolve(); // the last turn, see turn()
    this.seen = 0; // when a visitor last looked (ms), see SEEN_MS
    this.running = null; // the run of ahead() that is going on
  }

  /** /clouds?area= is the latest infrared picture, with &time= that of a past time, with &look=colour too the true colour one; /clouds/ahead reads ahead */
  async fetch(url) {
    if (url.pathname.startsWith("/noaa/")) return readNoaaFor(url);
    if (url.pathname === "/clouds/ahead") { await this.startAhead(); return new Response(null, { status: 204 }); }
    const area = url.searchParams.get("area"), time = Date.parse(url.searchParams.get("time")), colour = url.searchParams.has("look");
    this.see();
    try {
      if (colour) return new Response(await this.colour(time, area) || await packTrue(iso(time), area, null));
      if (time) return new Response(await this.past(time, area) || await packArea(iso(time), null, area, null));
      await this.recall();
      const looking = this.look();
      // A source that hangs does not keep the picture from the visitors
      if (looking) await (this.latest ? within(LOOK_WAIT_MS, looking) : looking);
      if (this.latest) return new Response(this.latest.areas[area]);
    } catch (e) { failure(colour ? "colour" : "past", e); }
    return new Response("No picture", { status: 503 });
  }

  /** Asks an object near NOAA's bucket; null when there is no whole scan */
  async near(name, what, read) {
    const got = await call(this.env, `noaa/${what}`, async (res) => (res.status === 204 ? null : res.ok ? read(res) : { error: await res.text() }), { name: `noaa-${name}`, region: "enam" });
    if (got && got.error) throw new Error(got.error);
    return got;
  }

  /** Runs a job once all those before it are done, whoever asked for them: NOAA's files are read for one picture at a time, so that they take little memory. The job before may have been for the same picture. */
  turn(job) {
    const done = this.last.then(job);
    this.last = done.catch(() => {});
    return done;
  }

  /** readScan() there */
  scan(times) {
    return this.near("scan", `scan?times=${times}`, async (res) => {
      const { time, sizes } = JSON.parse(res.headers.get("X-Scan")), b = new Uint8Array(await res.arrayBuffer());
      let from = 0;
      return { time, areas: Object.fromEntries(sizes.map(([name, n]) => [name, b.slice(from, from += n)])) };
    });
  }

  // --------------------- The latest infrared picture ---------------------

  /** The one kept in the storage, after a start */
  async recall() {
    if (this.latest) return;
    const kept = await this.storage.get(CLOUDS);
    if (kept && kept.format === CLOUD_FORMAT) this.latest ||= kept;
  }

  /** Looks for a newer picture, unless that was done just now; one look for all who ask meanwhile. null when there is nothing to wait for */
  look() {
    if (Date.now() >= this.nextLook) this.looking ||= this.refresh().finally(() => { this.looking = null; });
    return this.looking;
  }

  /**
   * Looks for a newer picture at the first source (CLOUD_FIRST in wrangler.toml), and at the other one too while the first is
   * late. Only a newer one replaces the picture kept, so its time never goes back when the source changes. After a failure it stays,
   * with its own time.
   */
  async refresh() {
    for (const source of this.env.CLOUD_FIRST === "cwa" ? ["cwa", "noaa"] : ["noaa", "cwa"]) {
      try {
        const old = this.latest, got = await (source === "cwa" ? this.newestCwa(old) : this.newestNoaa(old));
        if (got) {
          // The ETag of CWA's file last read is kept with either picture, so that the file is read only once
          const file = { ...old, format: CLOUD_FORMAT, ...(got.etag && { etag: got.etag }) };
          if (!old || got.time > Date.parse(old.time)) {
            Object.assign(file, { source, time: iso(got.time), areas: got.areas || await packAreas(got, source) });
            await this.keepAreas(got.time, file.areas);
          }
          this.latest = file;
          await this.storage.put(CLOUDS, file);
        }
      } catch (e) { failure(source, e); }
      if (this.latest && Date.now() - Date.parse(this.latest.time) <= LATE_MS[source]) break;
    }
    this.nextLook = Date.now() + LOOK_MS;
  }

  /** CWA's file, unless it is the one last read: { etag, time, value } */
  async newestCwa(old) {
    const res = await cwaPublicFile(`Observation/${CLOUDS}.hdf`, old && old.etag, CLOUD_RANGE);
    return res.status === 304 ? null : { etag: res.headers.get("ETag"), ...readCwa(new Uint8Array(await res.arrayBuffer())) };
  }

  /** NOAA's newest whole scan after the picture kept: { time, areas }, or null */
  newestNoaa(old, now = Date.now()) {
    const times = [], from = Math.max(now - SCAN_BACK_MS, old ? Date.parse(old.time) + 1 : 0);
    for (let t = Math.floor((now - SCAN_READY_MS) / PAST_STEP_MS) * PAST_STEP_MS; t >= from; t -= PAST_STEP_MS) times.push(t);
    return times.length ? this.turn(() => this.scan(times)) : null;
  }

  // --------------------- Pictures of the last day ---------------------

  async keep(time, name, format, area) { await this.storage.put(key(time, name), { format, area }); }
  async kept(time, name, format) { const file = await this.storage.get(key(time, name)); return file && file.format === format ? file.area : null; }
  async keepAreas(time, areas) {
    for (const [name, area] of Object.entries(areas)) await this.keep(time, name, CLOUD_FORMAT, area);
    await this.drop();
  }

  /** Deletes pictures that can no longer be asked for */
  async drop(now = Date.now()) {
    const old = await this.storage.list({ start: "cloud:", end: key(now - PAST_KEEP_MS, ""), limit: 20 });
    if (old.size) await this.storage.delete([...old.keys()]);
  }

  /** One area of the infrared picture of a time (ms), kept from an earlier look or read from NOAA's bucket; null without a whole scan of that time */
  async past(time, name) {
    const kept = () => this.kept(time, name, CLOUD_FORMAT), area = await kept();
    if (area) return area;
    return this.turn(async () => {
      const again = await kept(), got = again ? null : await this.scan([time]);
      if (got) await this.keepAreas(time, got.areas);
      return again || got && got.areas[name];
    });
  }

  /** One area of the true colour picture of a time (ms), likewise. Each row of tiles takes a request of its own: East Asia has 4 rows with up to 24 files each, and Cloudflare's free plan allows 50 requests to other sites for each request to an object. */
  async colour(time, name) {
    const whole = `colour-${name}`, kept = () => this.kept(time, whole, TRUE_FORMAT), picture = await kept();
    if (picture) return picture;
    return this.turn(async () => {
      const again = await kept();
      if (again) return again;
      const rows = tileRows(name), lines = [], left = [...rows.keys()];
      await Promise.all(Array.from({ length: TRUE_ROWS }, async (_, k) => {
        try {
          for (let i; (i = left.shift()) !== undefined;) {
            lines[i] = await this.near(k, `lines?area=${name}&time=${time}&row=${i}`, async (res) => new Uint8Array(await res.arrayBuffer()));
            if (!lines[i]) left.length = 0; // no whole scan, so the other rows are not needed
          }
        } catch (e) { left.length = 0; throw e; }
      }));
      if (rows.some((_, i) => !lines[i])) return null;
      const out = await packTrue(iso(time), name, await Promise.all(lines.map((bytes, i) => keptLines(bytes, name, rows[i]))));
      await this.keep(time, whole, TRUE_FORMAT, out);
      await this.drop();
      return out;
    });
  }

  // --------------------- Reading ahead ---------------------

  /** A visitor looks at a picture: written down, and what is likely to be asked for next is read meanwhile */
  see() {
    const now = Date.now();
    if (this.env.CLOUD_AHEAD !== "on" || now - this.seen < SEEN_MS) return;
    this.seen = now;
    this.storage.put("seen", now).then(() => this.startAhead()).catch((e) => failure("seen", e));
  }

  startAhead() { return this.running ||= this.ahead().catch((e) => failure("ahead", e)).finally(() => { this.running = null; }); }

  /**
   * Reads the pictures of the last day that are not kept yet, the newest first, some in each run; the cron trigger starts one every minute. That takes 17 MB for a time at
   * night and 22 MB by day, and stops when nobody has looked for two days. The true colour of East Asia by day takes 140 MB more. It is read only within an
   * hour of a visitor's look, and only for the last two hours.
   */
  async ahead(now = Date.now()) {
    if (this.env.CLOUD_AHEAD !== "on") return;
    this.seen ||= await this.storage.get("seen") || 0;
    if (now - this.seen > AHEAD_MS) return;
    await this.recall();
    await this.look();
    if (!this.latest) return;
    // "time kind" -> how many runs have tried it; AHEAD_TRIES when it is done or given up
    const format = `${CLOUD_FORMAT} ${TRUE_FORMAT}`, last = await this.storage.get("ahead"), tries = last && last.format === format ? last.tries : {}, jobs = [];
    const newest = Date.parse(this.latest.time), day = (t) => bandsFor("asia", { from: 0, to: cells("asia").ny }, t).includes("red");
    for (let t = newest; t > now - AHEAD_BACK_MS; t -= PAST_STEP_MS) {
      jobs.push([`${t} infrared`, () => this.past(t, "asia")], [`${t} taiwan`, () => this.colour(t, "taiwan")]);
      if ((now - this.seen < LARGE_MS && newest - t < LARGE_BACK_MS) || !day(t)) jobs.push([`${t} asia`, () => this.colour(t, "asia")]);
    }
    for (const [id, read] of jobs.filter(([id]) => !(tries[id] >= AHEAD_TRIES)).slice(0, AHEAD_JOBS)) {
      let done = null;
      try { done = await read(); } catch (e) { failure("ahead", e); }
      tries[id] = done ? AHEAD_TRIES : (tries[id] || 0) + 1;
      await this.storage.put("ahead", { format, tries: Object.fromEntries(Object.entries(tries).filter(([k]) => parseInt(k) > now - PAST_KEEP_MS)) });
    }
  }
}

// ===================== Access from the Worker =====================

/** One area of the latest cloud picture, or of that of a past time from pastTime(), compressed with gzip, see packArea() */
export async function cloudPicture(env, area, time) {
  const picture = await ask(env, `area=${area}${time ? `&time=${encodeURIComponent(time)}` : ""}`);
  if (!picture) throw new UserError(time ? "NOAA 的衛星雲圖暫時讀不到，請稍後再試。" : "NOAA 和氣象署的資料都讀不到，請稍後再試。");
  return picture;
}

/** One area of the true colour picture of a time from pastTime(), compressed with gzip, see packTrue() */
export async function trueColour(env, area, time) {
  const picture = await ask(env, `look=colour&area=${area}&time=${encodeURIComponent(time)}`);
  if (!picture) throw new UserError("NOAA 的真實色資料暫時讀不到，請稍後再試。");
  return picture;
}

function ask(env, query) {
  if (!env.RAIN) throw new UserError("伺服器還沒設定衛星雲圖。");
  return call(env, `clouds?${query}`, (res) => (res.ok ? res.arrayBuffer() : null), KEEPER);
}

/** Has the pictures read ahead of the visitors, see CloudPictures.ahead() */
export async function readAhead(env) {
  if (!env.RAIN || env.CLOUD_AHEAD !== "on") return;
  try { await call(env, "clouds/ahead", () => {}, KEEPER); } catch (e) { failure("cron", e); }
}
