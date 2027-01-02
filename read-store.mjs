/**
 * Reads every wind forecast kept at /api/winds once, one after the other, and prints what a comparison with the observations needs.
 * Temporary, on a branch of its own: nothing here belongs to the site.
 *
 * Log lines: LIST (what the store says it has), READ (one per answer), TOTAL, and DATA <name> <part>/<parts> <base64 of deflated JSON>.
 */
import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

const BASE = process.env.STORE || "https://cwa-mcp.9zscstyjnt.workers.dev/api/winds";
const GAP_MS = Number(process.env.GAP_MS ?? 1500); // from one request to the next: 40 a minute, where the site allows 60
const PARTS = 8000; // characters of a DATA line
const STEP = 12; // every 12th cell of the grid in both directions is printed, to compare with CWA's own file
const HOUR = 3600e3, TAIPEI = 8 * HOUR;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha = (data) => createHash("sha256").update(data).digest("hex").slice(0, 16);
const print = (kind, what) => console.log(kind, typeof what === "string" ? what : JSON.stringify(what));

let last = 0, requests = 0, bytes = 0, waiting = 0;
/** One answer. A busy answer (429) is asked for once more after the time it names; any other refusal ends the run. */
async function read(query, again = true) {
  await sleep(Math.max(0, last + GAP_MS - Date.now()));
  const start = last = Date.now(), res = await fetch(BASE + query, { headers: { "User-Agent": "meteoron-read-store" } }), text = await res.text(), ms = Date.now() - start;
  requests++; bytes += text.length; waiting += ms;
  if (res.status === 429 && again) { print("BUSY", { query, after: res.headers.get("Retry-After") }); await sleep(1000 * (Number(res.headers.get("Retry-After")) || 60)); return read(query, false); }
  if (!res.ok) { print("REFUSED", { query, status: res.status, server: res.headers.get("server"), mitigated: res.headers.get("cf-mitigated"), text: text.slice(0, 200) }); process.exit(1); }
  return { body: JSON.parse(text), ms, size: text.length };
}

/** The times of day (Taipei) that should be there, from the first one kept to the newest that is out by now */
function missing(kept, hours, lateMs) {
  const have = new Set(kept.map((t) => Date.parse(t))), out = [];
  let due = 0;
  for (let t = Math.min(...have); t + lateMs <= Date.now(); t += HOUR) {
    if (!hours.includes(new Date(t + TAIPEI).getUTCHours())) continue;
    due++;
    if (!have.has(t)) out.push(new Date(t).toISOString());
  }
  return { due, have: have.size, missing: out };
}

function data(name, value) {
  const text = deflateSync(JSON.stringify(value)).toString("base64"), n = Math.ceil(text.length / PARTS);
  for (let i = 0; i < n; i++) print("DATA", `${name} ${i + 1}/${n} ${text.slice(i * PARTS, (i + 1) * PARTS)}`);
  return text.length;
}

const begin = Date.now(), { body: list } = await read("");
print("LIST", list);
let printed = 0;
const problems = [];

// CWA publishes an issue twice, some 10 and some 75 minutes after its time, so the time of publication tells two entries apart
for (const { id, kind, published, issued, towns } of list.towns) {
  const { body, ms, size } = await read(`?towns=${id}&kind=${kind}`), all = body.counties.flatMap((c) => Object.values(c.towns).map((town) => [c, town]));
  const whole = body.counties.length === 22 && all.length === towns && all.every(([c, town]) => [town.speed, town.direction].every((text) => text.split(" ").length === c.times.length));
  if (!whole) problems.push(`towns ${published} ${kind}`);
  print("READ", { issued, published, kind, ms, size, counties: body.counties.length, towns: all.length, times: body.counties[0].times.length, whole, sha: sha(JSON.stringify(body.counties)) });
  printed += data(`towns-${published.slice(0, 16)}-${kind}`, body);
}

for (const { id, run, hours, strongest } of list.model) {
  const { body, ms, size } = await read(`?model=${id}`), n = body.nx * body.ny, hashes = {}, cells = {};
  let whole = hours.length === 14;
  for (const [i, hour] of hours.entries()) {
    const raw = inflateSync(Buffer.from(body.wind[hour], "base64")), v = new Int32Array(2 * n);
    if (raw.length !== 4 * n) { whole = false; continue; }
    let top = 0;
    for (let k = 0, sum = 0; k < 2 * n; k++) v[k] = sum += raw.readInt16LE(2 * k);
    for (let k = 0; k < n; k++) top = Math.max(top, Math.hypot(v[k], v[k + n]));
    if (Math.abs(top / 10 - strongest[i]) > 0.11) whole = false; // the store rounds after taking the strongest, here it is the other way round
    hashes[hour] = sha(raw);
    cells[hour] = [];
    for (let y = 0; y < body.ny; y += STEP) for (let x = 0; x < body.nx; x += STEP) { const k = y * body.nx + x; cells[hour].push([v[k], v[k + n]]); }
  }
  if (!whole) problems.push(`model ${run}`);
  print("READ", { run, ms, size, hours: hours.length, whole, sha: hashes });
  printed += data(`model-${run.slice(0, 13)}`, { run, x0: body.x0, y0: body.y0, nx: body.nx, ny: body.ny, step: STEP, cells });
}

const issues = (kind) => list.towns.filter((t) => t.kind === kind).map((t) => t.issued);
print("TOTAL", {
  seconds: Math.round((Date.now() - begin) / 1000), requests, megabytes: +(bytes / 1e6).toFixed(2), waited: Math.round(waiting / 1000), printed, problems,
  "3h": missing(issues("3h"), [5, 11, 17, 23], 2 * HOUR), "12h": missing(issues("12h"), [5, 11, 17, 23], 2 * HOUR), model: missing(list.model.map((m) => m.run), [2, 8, 14, 20], 7 * HOUR),
});
if (problems.length) process.exitCode = 1;
