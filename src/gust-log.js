/**
 * Log of the requests to QPEplus (src/archive.js writes it), to see afterwards how a file that was not there was dealt with.
 * One row for each request, kept for 31 days. No visitor causes a request, so there is nothing about visitors in it.
 * public/gust-log.html shows the report made here.
 */
import { SHORT, STEP_MS } from "./gusts.js";

/** at: when the file was asked for (ms); t: its reading (step); again: 1 when it was there before and is checked; wait: minutes from a reading
 *  to asking for its file, as it was then; usual: stations a whole file has; got: "ok", why there was none (gusts.js), or null while nothing
 *  is known; n: stations in it; quit: 1 when it is not asked for any more; next: the wait afterwards; fails: requests in a row without a file */
export const LOG_COLS = ["at", "t", "again", "wait", "usual", "got", "n", "quit", "next", "fails"];
export const LOG_TABLE = `CREATE TABLE IF NOT EXISTS gust_log (at INTEGER PRIMARY KEY, ${LOG_COLS.slice(1).map((c) => `${c} ${c === "got" ? "TEXT" : "INTEGER"}`).join(", ")})`;
export const LOG_DAYS = 31;

const DAY_MS = 864e5, TAIPEI_MS = 288e5, STEP_MIN = STEP_MS / 60e3;
const CLOSE = 5; // minutes between two requests at least
const SILENT = 12; // minutes: a longer time without a request is not by design, unless there is a pause
const LISTED = 200; // newest entries of each list
const REFUSAL = /^HTTP (401|403|429|451)$/;

const minute = (ms) => Math.floor(ms / 60e3);
const iso = (ms) => new Date(ms + TAIPEI_MS).toISOString().slice(0, 19) + "+08:00";
const fileAt = (t) => iso(t * STEP_MS);
const dayOf = (ms) => Math.floor((ms + TAIPEI_MS) / DAY_MS);
const age = (r) => minute(r.at) - r.t * STEP_MIN;
const span = (list) => (list.length ? [Math.min(...list), Math.max(...list)] : null);

/**
 * Rows in the order of `at` -> what happened. pauseOf(fails): minutes without requests after so many failures in a row, 0 for none;
 * refusedFor: the same after a refusal.
 *   total:  files due and read since the log began; those not there the first time, and how many of them came later, were given up or are still asked for
 *   days:   for each day: requests made; files due and read; files not there the first time, given up; refusals, pauses, files short of stations;
 *           minutes between two requests, from a reading to having its file, and the wait, each as [least, most]
 *   missed: each file that could not be read at some time, with every request for it, how it ended and whether the file after it was asked for on time
 *   waits:  each change of the wait
 *   other:  refused, paused, a request without a known answer, a file that was read but not saved, one short of stations, two requests too close, none for too long
 */
export function gustReport(all, now, { pauseOf, refusedFor }) {
  const waiting = all.length && all.at(-1).got == null && minute(now) - minute(all.at(-1).at) <= 1, rows = waiting ? all.slice(0, -1) : all; // still waiting for an answer
  if (!rows.length) return { now: iso(now), since: null, last: null, total: null, days: [], missed: [], waits: [], other: [] };
  const files = Map.groupBy(rows.filter((r) => !r.again), (r) => r.t), newest = rows[rows.length - 1];
  const dueFirst = Math.floor((minute(rows[0].at) - rows[0].wait) / STEP_MIN), from = rows[0].t < dueFirst ? dueFirst + 1 : rows[0].t; // files read before the log began do not count
  const pause = (r) => (REFUSAL.test(r.got) ? refusedFor : pauseOf(r.fails ?? 0)), has = (t) => files.get(t)?.some((r) => r.got === "ok");
  const due = Math.max(newest.t, Math.floor((minute(now) - 2 - newest.wait) / STEP_MIN)); // the last one may be asked for just now
  const other = [], waits = [], gaps = [];

  rows.forEach((r, i) => {
    const gap = (rows[i + 1] ? minute(rows[i + 1].at) : minute(now)) - minute(r.at), stop = pause(r), add = (what, more) => other.push({ at: iso(r.at), what, ...more });
    if (rows[i + 1]) gaps.push([dayOf(rows[i + 1].at), gap]);
    if (REFUSAL.test(r.got)) add("refused", { file: fileAt(r.t), got: r.got, minutes: stop });
    else if (stop) add("paused", { fails: r.fails, minutes: stop });
    if (r.got == null) add("no answer known", { file: fileAt(r.t) });
    if (r.got === "not saved") add("not saved", { file: fileAt(r.t) });
    if (r.got === "ok" && !r.again && r.n < r.usual * (1 - SHORT)) add("few stations", { file: fileAt(r.t), n: r.n, usual: r.usual, then: rows.slice(i + 1).find((x) => x.t === r.t && x.got === "ok")?.n ?? null });
    if (rows[i + 1] && gap < CLOSE) add("too close", { minutes: gap });
    if (gap > Math.max(SILENT, stop + 1)) add("silent", { minutes: gap, paused: stop });
    if (r.next != null && r.next !== r.wait) waits.push({ at: iso(r.at), file: fileAt(r.t), got: r.got, from: r.wait, to: r.next });
  });

  const missed = [...files.values()].filter((list) => list.some((r) => r.got !== "ok")).map((list) => {
    const end = list.find((r) => r.got === "ok"), [next] = files.get(list[0].t + 1) ?? [];
    return {
      file: fileAt(list[0].t), asked: list.map((r) => ({ at: iso(r.at), age: age(r), got: r.got })), end: end ? "read" : list.some((r) => r.quit) ? "given up" : "open",
      wait: [list[0].wait, list[0].next], next: next ? { file: fileAt(next.t), at: iso(next.at), age: age(next), late: age(next) - next.wait, got: next.got } : null,
    };
  });

  const days = [];
  for (let d = Math.min(dayOf(rows[0].at), dayOf(from * STEP_MS)); d <= dayOf(now); d++) {
    const asked = rows.filter((r) => dayOf(r.at) === d), of = (what) => other.filter((o) => o.what === what && dayOf(Date.parse(o.at)) === d).length;
    const list = [], first = (d * DAY_MS - TAIPEI_MS) / STEP_MS; // readings of this day whose files were due since the log began
    for (let t = Math.max(from, first); t < first + DAY_MS / STEP_MS && t <= due; t++) list.push(t);
    const firstAsked = list.map((t) => files.get(t)?.[0]).filter(Boolean);
    days.push({
      day: iso(d * DAY_MS - TAIPEI_MS).slice(0, 10), asked: asked.length, due: list.length, read: list.filter(has).length,
      missed: firstAsked.filter((r) => r.got !== "ok").length, quit: firstAsked.filter((r) => files.get(r.t).some((x) => x.quit)).length,
      refused: of("refused"), paused: of("paused"), few: of("few stations"),
      gap: span(gaps.filter(([at]) => at === d).map(([, gap]) => gap)), age: span(list.filter(has).map((t) => age(files.get(t).find((r) => r.got === "ok")))), wait: span(asked.map((r) => r.wait)),
    });
  }
  const sum = (k) => days.reduce((n, d) => n + d[k], 0), ended = (end) => missed.filter((m) => m.end === end).length;
  const total = { due: sum("due"), read: sum("read"), missed: missed.length, came: ended("read"), quit: ended("given up"), open: ended("open") };
  const latest = (list) => list.reverse().slice(0, LISTED), stop = pause(newest);
  return {
    now: iso(now), since: iso(rows[0].at),
    last: { at: iso(newest.at), file: fileAt(newest.t), got: newest.got, wait: newest.next ?? newest.wait, until: stop && minute(newest.at) + stop > minute(now) ? iso((minute(newest.at) + stop) * 60e3) : null },
    total, days: days.reverse(), missed: latest(missed), waits: latest(waits), other: latest(other),
  };
}
