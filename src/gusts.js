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

/** The site answered that it does not want this request */
export class Refused extends Error {}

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

/** Minutes from reading t until the site had written its file, null if it does not say. The file's age is taken by the site's own clock. */
function fileLag(t, headers, now) {
  const age = (Date.parse(headers.get("Date")) || now) - Date.parse(headers.get("Last-Modified"));
  const lag = Math.ceil((now - age - t * STEP_MS) / 60e3);
  return age >= 0 && lag > 0 ? lag : null;
}

/** The file of reading t: { rows: its gusts, lag: see fileLag }. Throws Refused, or another error when there is no such file or no answer. */
export async function gustFile(t, now = Date.now()) {
  const res = await fetch(gustUrl(t), { headers: { "User-Agent": "weather-archive (automated, one file per 10 minutes)" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if ([401, 403, 429, 451].includes(res.status)) throw new Refused(`QPEplus: HTTP ${res.status}`);
  if (!res.ok) throw new Error(`QPEplus: HTTP ${res.status}`);
  const lag = fileLag(t, res.headers, now), rows = gustRows(await res.json()).filter((r) => r.t <= t && r.t > t - LATE);
  if (!rows.length) throw new Error("QPEplus: no gusts in the file");
  return { rows, lag };
}
