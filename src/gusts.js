/**
 * Gusts every 10 minutes from the automatic station layer of CWA's QPEplus site (https://qpeplus.cwa.gov.tw).
 *
 * CWA's open data only has the highest gust of an hour. This layer has a public file per 10 minutes for some 500 automatic
 * stations. They are the same readings: on 2026-12-29 19:00 the highest of six equalled the hourly gust at 78 of 78 stations.
 *
 * The site allows use with the source named, but advises against automated fetching. So src/archive.js asks for one file at a
 * time, never because of a visitor, waits longer after each failure and stops for a day when refused.
 */
import { arr, get, numClean } from "./cwa.js";

const BASE = "https://qpeplus.cwa.gov.tw/static/data/station/15M_json/";
const TIMEOUT_MS = 20000;
const LATE = 6; // how many readings back a file may still bring news of; a few stations report late
const CLOCK_MIN = 20; // a gust time further than this (minutes) from its reading is not believed
export const STEP_MS = 600e3; // readings are counted in these steps since the Unix epoch

/** An answer without a usable file. why: in a few words, for the log of requests (src/gust-log.js) */
class NoFile extends Error { constructor(why) { super(`QPEplus: ${why}`); this.why = why; } }
/** The site answered that it does not want this request */
export class Refused extends NoFile {}
/** There is no such file, or only a part of one: early on that means that it is not written yet */
export class NotThere extends NoFile {}

// When the site writes a file could not be learnt from its answers (Last-Modified, 2026-12-31). So each file is asked for a minute sooner than the last, until one is not there.
export const WHOLE = 30; // minutes after a reading by which its file is there with all stations
const LEAST = 3; // minutes, no sooner than this
const DAY = 144; // files that have to be there before another minute is tried, once the limit was found
const LATE_FILE = 36; // a file that was not there takes this many off that count; with fewer on it, the wait gets longer
export const SHORT = 0.03; // a file with this share of the usual stations missing may be unfinished; whole ones differ by less
const GREW = 0.01; // more stations than this new or changed when a file is read again: it was not whole
/** wait: minutes from a reading to asking for its file; files: read at that wait, less those that were not there; found: 1 once a file was not there;
 *  sure: a file read after this wait was whole; usual: how many stations a whole file has */
export const PACE = { wait: WHOLE, files: 0, found: 0, sure: WHOLE, usual: 0 };

/** Reading (step) -> address of its file; the path is in UTC */
export function gustUrl(t) {
  const [, y, mo, d, h, mi] = new Date(t * STEP_MS).toISOString().match(/^(\d+)-(\d+)-(\d+)T(\d+):(\d+)/);
  return `${BASE}${y}/${mo}/${d}/${h}/${y}${mo}${d}${h}${mi}.QPESUMS_STATION.15M.geojson`;
}

const known = (v) => { const n = numClean(v); return n == null || n < 0 ? null : n; }; // -9.7, -97 and -997 mean none

/**
 * One file -> [{ sid, t, gs, gd, ga }]: the station's highest gust in the 10 minutes up to reading t, in tenths of m/s, its
 * direction in degrees and how many minutes before t it blew. Despite the layer's name (15M), gust times lie within 10 minutes.
 */
export function gustRows(file) {
  return arr(get(file, "features")).flatMap(({ properties: p }) => {
    const [, day, h, mi] = /^(\d{4}-\d\d-\d\d)_(\d\d)(\d\d)$/.exec(p?.OBS_TIME) || [], speed = known(p?.WS15M);
    if (!day || speed == null || !/^\w+$/.test(p.STID)) return [];
    const at = /^\d{4}$/.test(p.WS15T) ? h * 60 + +mi - (p.WS15T.slice(0, 2) * 60 + +p.WS15T.slice(2)) : NaN;
    const ago = ((at + 2160) % 1440) - 720; // over midnight, too; some clocks run a minute ahead
    return [{
      sid: p.STID, t: Date.parse(`${day}T${h}:${mi}:00+08:00`) / STEP_MS,
      gs: Math.round(speed * 10), gd: known(p.WD15M), ga: Math.abs(ago) <= CLOCK_MIN ? ago : null,
    }];
  });
}

/** The gusts in the file of reading t. Throws Refused, NotThere, or another error when there is no answer. */
export async function gustFile(t) {
  const res = await fetch(gustUrl(t), { headers: { "User-Agent": "weather-archive (automated, one file per 10 minutes)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if ([401, 403, 429, 451].includes(res.status)) throw new Refused(`HTTP ${res.status}`);
  if (res.status === 404) throw new NotThere("HTTP 404");
  if (!res.ok) throw new NoFile(`HTTP ${res.status}`);
  const file = await res.json().catch((e) => { throw e instanceof SyntaxError ? new NotThere("not readable") : e; });
  const rows = gustRows(file).filter((r) => r.t <= t && r.t > t - LATE);
  if (!rows.length) throw new NotThere("no gusts");
  return rows;
}

/**
 * The pace after asking for a file `age` minutes after its reading. stations: how many it had, null when it was not there the
 * first time it was asked for. One late file now and then does not change the wait, several do.
 * again: it was read before, and `changed` stations are new or different now. pending: another file is still to be read again.
 * Returns [pace, whether to read this file again when it is WHOLE minutes old].
 */
export function nextPace(pace, { age, stations = null, changed = 0, again = false, pending = false }) {
  const p = { ...pace }, onTime = age <= p.wait + 1; // a run of the cron trigger may be left out
  const later = () => { p.wait = Math.min(WHOLE, p.wait + 1); p.files = 0; p.found = 1; };
  if (stations == null) { if (p.files >= LATE_FILE) p.files -= LATE_FILE; else later(); return [p, false]; }
  if (again) {
    if (changed > p.usual * GREW) later(); else p.sure = p.wait;
    p.usual = stations;
    return [p, false];
  }
  if (age >= WHOLE || stations > p.usual) p.usual = stations;
  if (age < WHOLE && stations < p.usual * (1 - SHORT)) return [p, true];
  if (!onTime || pending) return [p, false];
  if (p.found && p.wait < p.sure) return [p, true]; // before a wait is kept, one of its files is checked
  if (++p.files >= (p.found ? DAY : 1)) { p.wait = Math.max(LEAST, p.wait - 1); p.files = 0; }
  return [p, false];
}
