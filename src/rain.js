/**
 * Forecast rain amounts (mm) per township, worked out from CWA's maps and grids in one Durable Object.
 *
 *  - map:     12-hour rain maps for the next 48 hours (F-C0035-015, -017, -023, -024). CWA publishes these as
 *             pictures only, so the colours are read back as classes, such as 10 to 15 mm.
 *  - radar:   the next hour, extrapolated from radar (F-B0046-001), a grid of about 1.3 km.
 *  - typhoon: 6-hour totals for 48 hours (F-C0041-001 to -008), a grid of about 5 km, issued only during
 *             land typhoon warnings.
 *  - region, globe: 12-hour totals for a week from CWA's numerical models (src/model.js), given only when asked for.
 *
 * Every township is covered with points about 300 m apart (src/rain-points.js). A point takes the class of its map
 * pixel, or the grid value interpolated between the four grid points around it. The township's amount is the largest
 * of its points; the average of its points is given beside it. So a township smaller than a grid cell still gets a
 * value, and a cell that only touches a township counts for no more than it adds there.
 *
 * The distribution itself is kept too (class or amount per point) and handed out per county as outlines, which the page
 * draws in its own way.
 *
 * Whatever cannot be read with certainty is left out, never estimated. The files are public and need no key.
 *
 * The same object also keeps the radar echoes (src/echo.js) for the research page: the latest ones, and those of the last
 * day that a visitor asked for, which come from CWA's history API and need the key. And it keeps the infrared cloud pictures
 * (src/clouds.js), cut to the areas the page shows: the latest one, from NOAA's public bucket or from CWA, and those of the
 * last day that were the latest once or that a visitor asked for, from NOAA's bucket. True colour pictures (src/truecolour.js)
 * are only made when a visitor asks for one, from NOAA's bucket, and kept for a day too.
 */
import { CLOUD_RANGE, CLOUDS, cutAreas, packArea, readCwa, readNoaa, scanFiles, scanPath } from "./clouds.js";
import { outline } from "./contours.js";
import { UserError, cwaHistoryFile } from "./cwa.js";
import { readEcho } from "./echo.js";
import { MODELS, modelHours, periodsOf } from "./model.js";
import { POINTS, ZONES } from "./rain-points.js";
import { bandFiles, bandPath, bandsFor, colours, keepLines, keptLines, packTrue, readTile, room, tileRows } from "./truecolour.js";

const FILES = "https://cwaopendata.s3.ap-northeast-1.amazonaws.com/";
const NOAA = "https://noaa-himawari9.s3.amazonaws.com/";
const MAPS = ["F-C0035-015", "F-C0035-017", "F-C0035-023", "F-C0035-024"];
const TYPHOON = ["F-C0041-001", "F-C0041-002", "F-C0041-003", "F-C0041-004", "F-C0041-005", "F-C0041-006", "F-C0041-007", "F-C0041-008"];
const ECHO = "O-A0059-001";
const HOUR_MS = 3600000;
const RECHECK_MS = 120000; // how long the last look at the files is good for
const ECHO_MS = 60000; // the same for the radar echoes
const CLOUD_MS = 60000; // the same for the cloud picture
const SCAN_READY_MS = 12 * 60000; // NOAA has no scan whole before that; it takes some 15 minutes
const SCAN_BACK_MS = 2 * HOUR_MS; // how far back NOAA is asked for one
const CLOUD_LATE_MS = { noaa: 40 * 60000, cwa: 75 * 60000 }; // a source whose newest picture is older than this is late; CWA takes some 50 minutes
const CLOUD_WAIT_MS = 8000; // how long a visitor waits for a newer picture when there is one
const PAST_STEP_MS = 600000; // radar echoes and cloud pictures come every 10 minutes
const PAST_KEEP_MS = 25 * HOUR_MS; // how far back they can be asked for; older ones are deleted
const RETRY_MS = 60000; // the same after a failure
const TIMEOUT_MS = 20000;
const TRUE_MS = 60000; // the same for a file of a true colour picture, which has up to 6 MB and is read while others are
const TRUE_FILES = 6; // how many of these are read at a time, as many as Cloudflare lets one request have open
const TRUE_STEPS = 6; // most requests for one true colour picture; East Asia takes 4
const AGAIN_MS = 1000; // least pause before the Durable Object is asked again, at most twice that

// ===================== Township points =====================

const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Packed text -> { zone, runs: [y, first x, length, y, ...] }; written by scripts/build-rain-points.mjs */
export function unpack(text) {
  let i = 0;
  const read = () => { let n = 0, shift = 0, d; do { d = DIGITS.indexOf(text[i++]); n |= (d & 31) << shift; shift += 5; } while (d > 31); return n; };
  const zone = read(), runs = [];
  let y = 0, x = 0;
  while (i < text.length) {
    y += read();
    const v = read(); x += v & 1 ? -(v + 1) / 2 : v / 2;
    runs.push(y, x, read());
  }
  return { zone, runs };
}

/** Works out one entry per township: { county: { township: value } } */
function perTown(value) {
  const out = {};
  for (const [county, towns] of Object.entries(POINTS)) {
    out[county] = {};
    for (const [town, text] of Object.entries(towns)) out[county][town] = value(unpack(text));
  }
  return out;
}

const tenth = (v) => Math.round(v * 10) / 10;

/** The county's townships by zone, with the box around their points: [{ zone, towns, box: [left, top, right, bottom] }] */
function zonesOf(county) {
  const out = [];
  for (const [town, text] of Object.entries(POINTS[county] || {})) {
    const { zone, runs } = unpack(text);
    let z = out.find((o) => o.zone === zone);
    if (!z) out.push(z = { zone, towns: [], box: [Infinity, Infinity, -Infinity, -Infinity] });
    z.towns.push(town);
    for (let r = 0; r < runs.length; r += 3) {
      z.box = [Math.min(z.box[0], runs[r + 1]), Math.min(z.box[1], runs[r]), Math.max(z.box[2], runs[r + 1] + runs[r + 2] - 1), Math.max(z.box[3], runs[r])];
    }
  }
  // Room around the townships: the page's map has a margin of 2.4 %
  for (const z of out) { const m = Math.ceil(Math.max(z.box[2] - z.box[0], z.box[3] - z.box[1]) * 0.05) + 3; z.box = [z.box[0] - m, z.box[1] - m, z.box[2] + m, z.box[3] + m]; }
  return out;
}

const deflated = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
const inflated = async (bytes) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());

// ===================== 12-hour maps =====================

const WIDTH = 1245, HEIGHT = 1500;
/** Lower bounds of the classes in mm. Class 0 is anything below 0.5, which CWA does not forecast; the last one has no upper bound. */
export const BOUNDS = [0, 0.5, 1, 2, 5, 10, 15, 20, 30, 40, 50, 70, 90, 110, 130, 150, 200, 300];
/** The map's colour of each class; class 0 is the background */
export const COLOURS = [
  [237, 249, 254], [194, 194, 194], [156, 252, 255], [3, 200, 255], [5, 155, 255], [3, 99, 255], [5, 153, 2], [57, 255, 3], [255, 251, 3],
  [255, 200, 0], [255, 149, 0], [255, 0, 0], [204, 0, 0], [153, 0, 0], [150, 0, 153], [201, 0, 204], [251, 0, 255], [253, 201, 255],
];
const NEAR = 8; // largest difference per channel from a class colour; the edge between two classes is a blend, which belongs to neither
const DARK = 110; // border lines are black, with a shaded rim one pixel wide; the darkest class colour is 153
// In the rim a shaded colour can look like another class: the background like 0.5 to 1 mm, red and purple like their darker neighbours
const SHADES = new Set([1, 12, 13, 14, 15]);
const NONE = 255;
const MIN_POINTS = 3; // points a class needs before it can be the largest, about 0.25 km²: a stray pixel cannot set the value
// The colour bar with its numbers is the same in every map, so any change of colours or amounts shows here
const BAR = { box: [1070, 685, 1200, 1470], sha256: "d2d572686c9cd3261a98160f32d0371c" };
// Points on the coast and the county borders, black on every map: they show whether the map is still drawn in the same place
const BORDER = [[933,202],[234,251],[403,260],[1044,264],[862,280],[759,294],[956,324],[216,356],[1082,363],[404,403],[850,409],[732,414],[140,431],[631,470],[893,531],[1017,557],[678,562],[564,566],[277,594],[785,598],[122,619],[500,664],[658,664],[826,725],[948,735],[263,779],[433,780],[615,801],[789,842],[921,859],[137,910],[467,910],[723,934],[266,935],[611,946],[892,982],[393,996],[676,1076],[808,1084],[563,1088],[450,1094],[920,1153],[710,1247],[509,1270],[631,1327],[920,1356],[692,1422],[1045,1467]];

/** 8-bit RGBA PNG -> { at: (x, y) => offset, px: Uint8Array } */
export async function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), parts = [];
  if (bytes.length < 33 || view.getUint32(0) !== 0x89504e47) throw new Error("not a PNG");
  const w = view.getUint32(16), h = view.getUint32(20);
  if (w !== WIDTH || h !== HEIGHT || view.getUint32(24) !== 0x08060000 || bytes[28] !== 0) throw new Error(`unexpected PNG format: ${w} x ${h}`);
  for (let p = 8; p + 8 <= bytes.length;) {
    const n = view.getUint32(p);
    if (view.getUint32(p + 4) === 0x49444154) parts.push(bytes.subarray(p + 8, p + 8 + n)); // IDAT
    p += 12 + n;
  }
  // Unpacked piece by piece into its place, as collecting the pieces first would take the 7.5 MB twice
  const size = w * 4, stride = size + 1, px = new Uint8Array(stride * h), unpacked = new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let got = 0;
  for (let r; !(r = await unpacked.read()).done; got += r.value.length) if (got + r.value.length <= px.length) px.set(r.value, got);
  if (got !== px.length) throw new Error("incomplete PNG");
  // Undo the row filters in place; each row starts with the number of its filter
  for (let y = 0; y < h; y++) {
    const row = y * stride + 1, up = row - stride, filter = px[row - 1];
    if (filter > 4) throw new Error("damaged PNG");
    for (let i = filter ? 0 : size; i < size; i++) {
      const a = i > 3 ? px[row + i - 4] : 0, b = y ? px[up + i] : 0;
      let guess = filter === 1 ? a : filter === 2 ? b : (a + b) >> 1;
      if (filter === 4) {
        const c = i > 3 && y ? px[up + i - 4] : 0, da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c);
        guess = da <= db && da <= dc ? a : db <= dc ? b : c;
      }
      px[row + i] += guess;
    }
  }
  return { px, at: (x, y) => y * stride + 1 + x * 4 };
}

// The digits of the map's title lines: 10 x 16 cells of darkness from 0 to f. They are drawn identically every time.
// 7 and 9 had not appeared there yet when this was written, so these two are enlarged from the numbers beside the colour bar.
const GLYPHS = {
  0: "003c67b20002e3005c0009a0000d600e500008b03f200005f16e000002f37c000001f58c000000f58c000000f57d000002f44f100004f11f400007d00b80000b8004e1002e20007a23c5000003772000",
  1: "00005c20000027bf200000001f200000001f200000001f200000001f200000001f200000001f200000001f200000001f200000001f200000001f200000001f200000002f20000004afa4000014444400",
  2: "001aefd40000a302bf300540001d9008000008c002000006c000000007a00000000b600000003e10000000b600000006a00000003b10000001b20000000b300003009500005606fddddef10344444430",
  3: "002a8be40000a2008e100450000d400200000b300000001c00000000930000003cc300000158ee300000002db000000004e000000001f000000000d000000004800110001a1007e96891000157620000",
  4: "0000003900000000c900000007d90000002b79000000a379000005807900001c107900009500790003a00079000b200079004daaaacda81222228a220000007900000000790000000079000000002200",
  5: "00016666a00006dccc70000c200000003a000000009a30000001effc40000136aff500000002ce100000001d7000000007b000000003c000000003b000000005700000000a10088301840006dfd92000",
  6: "000001796000006d50000009c10000007d10000002f400000009c00200000e99cde7003fb2006f604f100009d05e000004f24e000001f32f100000f30d400001f107a00005b001d6001c20001acaa300",
  7: "01cdccccd405822222c107100004a001000008600000001c200000003b100000008800000000b400000002c100000006a00000000a500000002d200000006b00000000a8000000003100000000000000",
  8: "005978b4000480001d100a20000a500c40000a5009b0001d1003f9009500006fca40000008ff6000004a2bf60003b0008f300a50000b900d200005b00c300003b0089000076000b93268000004773000",
  9: "001854960001a5001b6004b10004c108900001d40a900000c50aa00000b507d20000b502d80002d4004c9676d300013315c10000001c700000008b10000006c20000028b200001684100000000000000",
};
const GLYPH = Object.fromEntries(Object.entries(GLYPHS).map(([d, s]) => [d, [...s.padStart(160, "0")].map((c) => parseInt(c, 16))]));

const ALIKE = 0.75; // least correlation with a digit. The same digit from the colour bar reached 0.85 or more, any other digit 0.65 at most.

/** Correlation of two lists of cells, 1 when they show the same shape; 0 for an even area */
function alike(a, b) {
  const n = a.length, ma = a.reduce((s, v) => s + v, 0) / n, mb = b.reduce((s, v) => s + v, 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < n; i++) { const p = a[i] - ma, q = b[i] - mb; ab += p * q; aa += p * p; bb += q * q; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/** One digit from its cells, taken at one or more slightly different positions; null when no digit fits */
export function readDigit(views) {
  const [d, best] = Object.entries(GLYPH).map(([d, g]) => [d, Math.max(...views.map((v) => alike(v, g)))]).sort((a, b) => b[1] - a[1])[0];
  return best < ALIKE ? null : d;
}

/** Reads "2026/12/24 08:00", once or twice, from the title line between two pixel rows -> [ms, ...] */
function readTimes({ px, at }, top, bottom) {
  const light = (x, y) => { const i = at(x, y); return (px[i] + px[i + 1] + px[i + 2]) / 3; };
  const inked = (x, y) => light(x, y) < 150;
  const marks = [];
  for (let x = 245, from = -1; x < 900; x++) {
    let ink = false;
    for (let y = top; y < bottom && !ink; y++) ink = inked(x, y);
    if (ink && from < 0) from = x;
    if (!ink && from >= 0) { marks.push([from, x]); from = -1; }
  }
  const digit = ([x0, x1]) => {
    let y0 = top;
    for (let found = false; y0 < bottom; y0++) { for (let x = x0; x < x1 && !found; x++) found = inked(x, y0); if (found) break; }
    const left = x0 + ((x1 - x0) >> 1) - 10, views = [];
    const dark = (x, y) => (x < x0 || x >= x1 || y < y0 || y >= bottom ? 0 : 255 - light(x, y));
    for (const dy of [0, -1, 1, 2]) for (const dx of [0, -1, 1, -2, 2]) {
      const cells = [];
      for (let y = y0 + dy; y < y0 + dy + 32; y += 2) for (let x = left + dx; x < left + dx + 20; x += 2) cells.push(dark(x, y) + dark(x + 1, y) + dark(x, y + 1) + dark(x + 1, y + 1));
      views.push(cells);
    }
    return readDigit(views);
  };
  const time = (m) => { // 15 marks: yyyy/mm/dd hh:mm
    const d = [0, 1, 2, 3, 5, 6, 8, 9, 10, 11, 13, 14].map((i) => digit(m[i]));
    if (d.includes(null)) throw new Error("a time on the map is not readable");
    const s = d.join("");
    return Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10)}:00+08:00`);
  };
  if (marks.length === 15) return [time(marks)];
  if (marks.length === 31) return [time(marks.slice(0, 15)), time(marks.slice(16))];
  throw new Error("the times on the map are laid out differently");
}

const iso = (ms) => new Date(ms + 8 * HOUR_MS).toISOString().slice(0, 19) + "+08:00";

/** One 12-hour map -> { issued, s, e, towns }. published: when the file was stored, in ms. Throws when the map is not drawn as expected. */
export async function readMap(bytes, published) {
  let img = await decodePng(bytes);
  await checkBar(img);
  const { issued, s, e, line, classes } = readPixels(img, published);
  img = null; // 7.5 MB that are no longer needed
  const towns = perTown(({ runs }) => {
    const count = new Array(BOUNDS.length).fill(0);
    let blends = 0;
    for (let r = 0; r < runs.length; r += 3) {
      const y = runs[r];
      if (y >= HEIGHT) return null; // not on the map
      for (let x = runs[r + 1], end = x + runs[r + 2]; x < end; x++) {
        const n = y * WIDTH + x, k = classes[n];
        if (k !== NONE) count[k]++;
        else if (!line[n]) blends++;
      }
    }
    return mapAmount(count, blends);
  });
  return { issued: iso(issued), s: iso(s), e: iso(e), towns, field: { classes: await deflated(filled(classes)) } };
}

async function checkBar({ px, at }) {
  const [x0, y0, x1, y1] = BAR.box, bar = new Uint8Array((x1 - x0) * (y1 - y0) * 3);
  for (let y = y0, n = 0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = at(x, y); bar[n++] = px[i]; bar[n++] = px[i + 1]; bar[n++] = px[i + 2]; }
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bar))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!hash.startsWith(BAR.sha256)) throw new Error("the map's colour bar has changed");
}

/** A map's times in ms, and per pixel whether it lies on or next to a line, and its class */
function readPixels(img, published) {
  const { px, at } = img, top = (x, y) => { const i = at(x, y); return Math.max(px[i], px[i + 1], px[i + 2]); };
  if (BORDER.filter(([x, y]) => top(x, y) < DARK).length < BORDER.length * 0.9) throw new Error("the map's borders have moved");

  const [issued] = readTimes(img, 58, 103), [s, e] = readTimes(img, 104, 150);
  // CWA can store a map before the issue time written on it: 44 minutes on 2026-12-25 at 05:30
  const fits = e - s === 12 * HOUR_MS && s % HOUR_MS === 0 && s >= issued - 12 * HOUR_MS && s <= issued + 48 * HOUR_MS
    && published >= issued - 3 * HOUR_MS && published <= issued + 24 * HOUR_MS;
  if (!fits) throw new Error(`the times on the map do not fit together: ${[issued, s, e, published].join(" ")}`);

  // Pixels on or next to a line
  const line = new Uint8Array(WIDTH * HEIGHT);
  for (let y = 1; y < HEIGHT - 1; y++) for (let x = 1; x < WIDTH - 1; x++) {
    if (top(x, y) < DARK) for (let j = -WIDTH; j <= WIDTH; j += WIDTH) { const k = y * WIDTH + x + j; line[k - 1] = line[k] = line[k + 1] = 1; }
  }
  // Class of every pixel; NONE for a blend, a line, and beside a line for the classes that a shaded colour can imitate
  const classes = new Uint8Array(WIDTH * HEIGHT), known = new Map();
  for (let y = 0, n = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++, n++) {
    const i = at(x, y), key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    let k = known.get(key);
    if (k === undefined) known.set(key, k = COLOURS.findIndex((c) => Math.abs(c[0] - px[i]) <= NEAR && Math.abs(c[1] - px[i + 1]) <= NEAR && Math.abs(c[2] - px[i + 2]) <= NEAR));
    classes[n] = k < 0 || (line[n] && SHADES.has(k)) ? NONE : k;
  }
  return { issued, s, e, line, classes };
}

/** Gives the pixels without a class, such as those under the border lines, the commonest class beside them, working inwards from their edges */
function filled(classes) {
  const out = classes.slice(), around = [-WIDTH - 1, -WIDTH, -WIDTH + 1, -1, 1, WIDTH - 1, WIDTH, WIDTH + 1], votes = new Uint8Array(NONE + 1);
  let open = new Int32Array(classes.length), n = 0;
  for (let y = 1; y < HEIGHT - 1; y++) for (let x = 1, p = y * WIDTH + 1; x < WIDTH - 1; x++, p++) if (out[p] === NONE) open[n++] = p;
  open = open.slice(0, n);
  const found = new Uint8Array(n);
  for (let round = 0; n && round < 12; round++) {
    // Look first, then write, so that a round only sees the one before
    for (let i = 0; i < n; i++) {
      let best = NONE;
      for (let j = 0; j < 8; j++) votes[out[open[i] + around[j]]]++;
      votes[NONE] = 0;
      for (let j = 0; j < 8; j++) { const k = out[open[i] + around[j]]; if (votes[k] > votes[best]) best = k; }
      for (let j = 0; j < 8; j++) votes[out[open[i] + around[j]]] = 0;
      found[i] = best;
    }
    let left = 0;
    for (let i = 0; i < n; i++) { if (found[i] === NONE) open[left++] = open[i]; else out[open[i]] = found[i]; }
    n = left;
  }
  for (let p = 0; p < out.length; p++) if (out[p] === NONE) out[p] = 0; // what is left lies inside the title and the lettering
  return out;
}

/** Points per class -> [largest from, to, average from, to]; `to` is null for 300 mm and up. Null when too little of the township is readable. */
export function mapAmount(count, blends = 0) {
  const n = count.reduce((a, b) => a + b, 0);
  if (n < MIN_POINTS || blends > n) return null;
  let k = count.length, above = 0;
  while (above < MIN_POINTS) above += count[--k];
  const upper = (i) => BOUNDS[i + 1] ?? null;
  const lo = count.reduce((s, c, i) => s + c * BOUNDS[i], 0) / n;
  const hi = count.at(-1) ? null : count.reduce((s, c, i) => s + c * (upper(i) ?? 0), 0) / n;
  return [BOUNDS[k], upper(k), tenth(lo), hi == null ? null : tenth(hi)];
}

// ===================== Grids =====================

// The grids use TWD67 coordinates, the township points TWD97. Across Taiwan the difference varies by less than 20 m.
const TWD67 = { lon: -0.0082, lat: 0.0018 };
const COVERED = 0.9; // share of a township that a grid must cover

/**
 * grid: { nx, ny, v } with v from west to east, then south to north, and NaN where there is no data, and its position: either
 * lon, lat, dx, dy (TWD67) or at(lon, lat), which gives the place in grid steps -> { county: { township: [largest, largest, average, average] } }
 */
export const gridTowns = (grid) => gridsTowns(grid, [grid.v])[0];

/** The same for a list of values on one grid, with one answer for each. A point's place is worked out once for all of them, which takes most of the time. */
export function gridsTowns({ lon, lat, dx, dy, nx, ny, at = (x, y) => [(x + TWD67.lon - lon) / dx, (y + TWD67.lat - lat) / dy] }, values) {
  const all = perTown(({ zone, runs }) => {
    const [a, b, c, d] = ZONES[zone], place = (x, y) => at((x - b) / a, (y - d) / c);
    // Half a point's spacing, in grid steps: a point this close to a grid point takes its value unchanged, so a peak is not flattened
    const [here, next] = [place(runs[1], runs[0]), place(runs[1] + 0.5, runs[0] - 0.5)], hx = Math.abs(next[0] - here[0]), hy = Math.abs(next[1] - here[1]);
    const n = new Float64Array(values.length), sum = new Float64Array(values.length), max = new Float64Array(values.length);
    let points = 0;
    for (let r = 0; r < runs.length; r += 3) {
      for (let x = runs[r + 1], end = x + runs[r + 2]; x < end; x++) {
        points++;
        const [fx, fy] = place(x, runs[r]), nearX = Math.round(fx), nearY = Math.round(fy);
        if (nearX < 0 || nearY < 0 || nearX >= nx || nearY >= ny) continue;
        const between = Math.abs(fx - nearX) > hx || Math.abs(fy - nearY) > hy;
        const i = Math.min(Math.max(Math.floor(fx), 0), nx - 2), j = Math.min(Math.max(Math.floor(fy), 0), ny - 2);
        const p = Math.min(Math.max(fx - i, 0), 1), q = Math.min(Math.max(fy - j, 0), 1), k = j * nx + i;
        for (let g = 0; g < values.length; g++) {
          const v = values[g];
          let value = v[nearY * nx + nearX];
          if (Number.isNaN(value)) continue;
          if (between) {
            let w = 0; value = 0;
            const add = (part, u) => { if (!Number.isNaN(u)) { w += part; value += part * u; } };
            add((1 - p) * (1 - q), v[k]); add(p * (1 - q), v[k + 1]); add((1 - p) * q, v[k + nx]); add(p * q, v[k + nx + 1]);
            value /= w;
          }
          n[g]++; sum[g] += value; if (value > max[g]) max[g] = value;
        }
      }
    }
    return values.map((_, g) => (n[g] < points * COVERED ? null : [tenth(max[g]), tenth(max[g]), tenth(sum[g] / n[g]), tenth(sum[g] / n[g])]));
  });
  const each = (o, f) => Object.fromEntries(Object.entries(o).map(([key, x]) => [key, f(x)]));
  return values.map((_, g) => each(all, (towns) => each(towns, (list) => list[g])));
}

/** Amounts as 16-bit numbers in steps of 0.02 mm, with NaN as the highest number */
const packGrid = async ({ lon, lat, dx, dy, nx, ny, v }) => ({ lon, lat, dx, dy, nx, ny, v: await deflated(Uint16Array.from(v, (x) => (Number.isNaN(x) ? 65535 : Math.min(Math.round(x * 50), 65534)))) });
const unpackGrid = async (g) => ({ ...g, v: Float32Array.from(new Uint16Array((await inflated(g.v)).buffer), (x) => (x === 65535 ? NaN : x / 50)) });

/** "1,2,3" -> Float64Array. One number at a time, because split() would make some 250,000 strings at once. */
function numbers(text) {
  let n = 1;
  for (let i = text.indexOf(","); i >= 0; i = text.indexOf(",", i + 1)) n++;
  const out = new Float64Array(n);
  for (let i = 0, from = 0, to; i < n; i++, from = to + 1) { to = text.indexOf(",", from); out[i] = Number(text.slice(from, to < 0 ? text.length : to)); }
  return out;
}

/** F-B0046-001 or O-B0045-001 -> { time, lon, lat, dx, dy, nx, ny, v } with CWA's own codes in v */
function radarGrid(data) {
  const { datasetInfo: { parameterSet: p }, contents } = data.cwaopendata.dataset, step = Number(p.GridResolution);
  const g = { time: Date.parse(p.DateTime), lon: Number(p.StartPointLongitude), lat: Number(p.StartPointLatitude), dx: step, dy: step, nx: Number(p.GridDimensionX), ny: Number(p.GridDimensionY), v: numbers(contents.content) };
  if (!(g.nx > 1 && step > 0 && g.time > 0) || g.v.length !== g.nx * g.ny || p.Precipitation !== "mm") throw new Error("unexpected radar grid");
  return g;
}

/**
 * The next hour. The forecast writes -99 both where no rain is expected and where the radar cannot tell. The estimate for
 * the past hour comes on the same grid and tells them apart: 0 is no rain and -1 is no data.
 */
export async function readRadar(forecast, past) {
  const f = radarGrid(forecast), o = radarGrid(past);
  if (["lon", "lat", "dx", "nx", "ny"].some((k) => f[k] !== o[k]) || Math.abs(f.time - o.time) > HOUR_MS) throw new Error("the radar grids do not match");
  const v = f.v.map((x, i) => (x >= 0 ? x : o.v[i] < 0 ? NaN : x === -99 ? 0 : NaN));
  const grid = { ...f, v };
  return { issued: iso(f.time), s: iso(f.time), e: iso(f.time + HOUR_MS), towns: gridTowns(grid), field: { grid: await packGrid(grid), finer: 2 } };
}

/** One F-C0041 file -> { issued, s, e, towns }, with towns null when the period is over (the files stay up after the typhoon) */
export async function readTyphoon(data, now) {
  const { DatasetInfo: info, Contents } = data.cwaopendata.Dataset, about = String(Contents.ContentDescription);
  const [issued, s, e] = [info.IssueTime, info.StartTime, info.EndTime].map(Date.parse);
  if (!(e > s && issued > 0)) throw new Error("unexpected times in the typhoon grid");
  const out = { issued: iso(issued), s: iso(s), e: iso(e), towns: null };
  if (e <= now) return out;
  // The grid's position is given only in words
  if (!["130行 X 130列", "20.8度", "26.65度", "117.56", "123.91度", "TWD67"].every((t) => about.includes(t))) throw new Error("unexpected typhoon grid");
  const v = numbers(Contents.Content.ContentText.trim().replace(/[,\s]+/g, ",")).map((x) => (x >= 0 ? x : NaN));
  if (v.length !== 130 * 130) throw new Error("incomplete typhoon grid");
  const grid = { lon: 117.56, lat: 20.8, dx: (123.91 - 117.56) / 129, dy: (26.65 - 20.8) / 129, nx: 130, ny: 130, v };
  out.towns = gridTowns(grid);
  out.field = { grid: await packGrid(grid), finer: 6 };
  return out;
}

// ===================== Distribution as outlines =====================

const PER_PIXEL = 10, PER_STEP = 20; // path units per map pixel and per step of a refined grid

/**
 * The distribution over one county: [{ towns, t: [lon0, dlon, lat0, dlat], d: { class: path }, none }].
 * A path covers all places that reach its class, so the classes are drawn on top of each other from the lowest up.
 * A path point (x, y) lies at longitude lon0 + dlon * x and latitude lat0 + dlat * y (TWD97). none: the places without data.
 * There is one entry per zone, because islands drawn apart have a position and a scale of their own.
 */
export async function areas(field, county) {
  return field.classes ? mapAreas(await inflated(field.classes), county) : gridAreas(await unpackGrid(field.grid), field.finer, county);
}

let ground = null; // 1 for the pixels of the main map that lie in a township
/**
 * The land around one county, its neighbours included: { t, d }, a path with points as in areas(). The page shows by it where
 * there is land without rain. Undefined for a county with islands drawn apart, as nothing is drawn around those.
 */
export function land(county) {
  const zones = zonesOf(county);
  if (zones.length !== 1 || zones[0].zone !== 0) return undefined;
  if (!ground) {
    ground = new Uint8Array(WIDTH * HEIGHT);
    for (const towns of Object.values(POINTS)) for (const text of Object.values(towns)) {
      const { zone, runs } = unpack(text);
      if (zone === 0) for (let r = 0; r < runs.length; r += 3) ground.fill(1, runs[r] * WIDTH + runs[r + 1], runs[r] * WIDTH + runs[r + 1] + runs[r + 2]);
    }
  }
  const { t, d } = mapAreas(ground, county)[0];
  return { t: short(t), d: d[1] };
}

const short = (t) => t.map((v) => Number(v.toPrecision(9)));

function mapAreas(classes, county) {
  return zonesOf(county).filter((z) => z.box[1] < HEIGHT).map(({ zone, towns, box: [x0, y0, x1, y1] }) => {
    const [a, b, c, d] = ZONES[zone], nx = x1 - x0 + 3, ny = y1 - y0 + 3, v = new Int16Array(nx * ny).fill(-1); // with an empty rim, so that outlines close
    let top = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const k = x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT ? classes[y * WIDTH + x] : 0;
      v[(y - y0 + 1) * nx + x - x0 + 1] = k; if (k > top) top = k;
    }
    const out = { towns, t: [(x0 - 1 - b) / a, 1 / (PER_PIXEL * a), (y0 - 1 - d) / c, 1 / (PER_PIXEL * c)], d: {} };
    for (let k = 1; k <= top; k++) {
      const path = outline(v, nx, ny, k, { steps: true, smooth: 2, minArea: MIN_POINTS - 0.5, tolerance: 0.2, scale: PER_PIXEL });
      if (path) out.d[k] = path;
    }
    return out;
  });
}

function gridAreas(g, finer, county) {
  return zonesOf(county).map(({ zone, towns, box: [x0, y0, x1, y1] }) => {
    const [a, b, c, d] = ZONES[zone];
    const col = (x) => ((x - b) / a + TWD67.lon - g.lon) / g.dx, row = (y) => ((y - d) / c + TWD67.lat - g.lat) / g.dy; // pixel -> place in the grid
    const i0 = Math.max(Math.floor(col(x0)), 0), i1 = Math.min(Math.ceil(col(x1)), g.nx - 1), j0 = Math.max(Math.floor(row(y1)), 0), j1 = Math.min(Math.ceil(row(y0)), g.ny - 1);
    // The window, refined by the same interpolation that gives the townships' amounts, with an empty rim
    const nx = (i1 - i0) * finer + 3, ny = (j1 - j0) * finer + 3, v = new Float32Array(nx * ny).fill(-1), gone = new Float32Array(nx * ny).fill(-1);
    let top = 0, any = false;
    for (let y = 0; y < ny - 2; y++) for (let x = 0; x < nx - 2; x++) {
      const i = Math.min(i0 + Math.floor(x / finer), g.nx - 2), j = Math.min(j0 + Math.floor(y / finer), g.ny - 2), p = i0 + x / finer - i, q = j0 + y / finer - j, k = j * g.nx + i;
      const nearest = g.v[(q > 0.5 ? k + g.nx : k) + (p > 0.5 ? 1 : 0)], n = (y + 1) * nx + x + 1;
      let w = 0, sum = 0;
      for (const [part, u] of [[(1 - p) * (1 - q), g.v[k]], [p * (1 - q), g.v[k + 1]], [(1 - p) * q, g.v[k + g.nx]], [p * q, g.v[k + g.nx + 1]]]) if (part && !Number.isNaN(u)) { w += part; sum += part * u; }
      gone[n] = Number.isNaN(nearest) ? 1 : 0; any ||= gone[n] === 1;
      v[n] = w ? sum / w : 0; if (v[n] > top) top = v[n];
    }
    const step = 1 / (finer * PER_STEP);
    const out = { towns, t: [g.lon + (i0 - 1 / finer) * g.dx - TWD67.lon, g.dx * step, g.lat + (j0 - 1 / finer) * g.dy - TWD67.lat, g.dy * step], d: {} };
    BOUNDS.forEach((mm, k) => { if (k && top >= mm) out.d[k] = outline(v, nx, ny, mm, { tolerance: 0.05, scale: PER_STEP }); });
    if (any) out.none = outline(gone, nx, ny, 0.5, { steps: true, scale: PER_STEP });
    return out;
  });
}

// ===================== Radar echoes =====================

/** O-A0059-001 -> { time, lon, lat, step, nx, ny, v }, see readEcho(), with the time as text and the position in TWD97 */
function echoFile(data) {
  const { time, lon, lat, ...grid } = readEcho(data);
  return { time: iso(time), lon: lon - TWD67.lon, lat: lat - TWD67.lat, ...grid };
}

/** The time of past echoes or of a past cloud picture as asked for by the page ("2026-12-26T21:50:00+08:00"); null when it is no such time of the last 25 hours */
export function pastTime(text, now = Date.now()) {
  const ms = Date.parse(text);
  return ms % PAST_STEP_MS === 0 && iso(ms) === text && ms <= now && ms >= now - PAST_KEEP_MS ? text : null;
}

// ===================== Durable Object =====================

/** Waits for a job, but no longer than that; the job goes on */
const within = (ms, job) => { let timer; return Promise.race([job, new Promise((done) => { timer = setTimeout(done, ms); })]).finally(() => clearTimeout(timer)); };

const FORMAT = 2; // of the stored results; raise it when they change, so that every file is read again
const CLOUD_FORMAT = 3; // the same for the cloud picture
const TRUE_FORMAT = 1; // the same for the true colour pictures
const MODEL_FORMAT = 1; // the same for the models
const cloudKey = (time, name) => `cloud:${iso(time)}:${name}`; // of a cloud picture's area in the storage; sorts by time

/** Keeps the latest result per file, so a file is worked through only once however many visitors ask */
export class RainForecast {
  constructor(state, env) {
    this.env = env;
    this.storage = state.storage;
    this.files = new Map(); // file -> { format, etag, issued, s, e, towns, field }
    this.nextCheck = 0;
    this.running = null;
    this.models = {}; // name -> { format, run, periods: [{ issued, s, e, towns }] }
    this.nextModels = 0;
    this.readingModels = null;
    this.nextEcho = 0;
    this.readingEcho = null;
    this.nextClouds = 0;
    this.readingClouds = null;
    this.lastPastClouds = Promise.resolve(); // the last look for a past cloud picture
    this.lastTrue = Promise.resolve(); // the last step of a true colour picture
    this.last = Promise.resolve(); // the last turn, see turn()
  }

  /**
   * Runs a job once all those before it are done. An unpacked file takes 10 to 30 MB, and the runtime resets the object, with every request
   * waiting for it, when it goes over 128 MB. So files are read one after the other, whoever asked for them. A turn is one file, so the rain, the
   * echoes, the clouds and the models take turns with each other. A job must not wait for another turn.
   */
  turn(job) {
    const done = this.last.then(job);
    this.last = done.catch(() => {});
    return done;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/model") {
      if (Date.now() >= this.nextModels) this.readingModels ||= this.refreshModels().finally(() => { this.readingModels = null; });
      if (this.readingModels) await this.readingModels;
      return Response.json(this.modelForecast(url.searchParams.get("county") || ""));
    }
    if (url.pathname === "/echo" && url.searchParams.has("time")) {
      try { return Response.json(await this.pastEcho(Date.parse(url.searchParams.get("time")))); } catch (e) {
        console.error({ where: "rain:echo", message: String((e && e.message) || e) });
        return Response.json({});
      }
    }
    if (url.pathname === "/echo") {
      if (Date.now() >= this.nextEcho) this.readingEcho ||= this.refreshEcho().finally(() => { this.readingEcho = null; });
      if (this.readingEcho) await this.readingEcho;
      const { format, etag, ...echo } = this.files.get(ECHO) || {};
      return Response.json(echo);
    }
    if (url.pathname === "/clouds" && url.searchParams.has("look")) {
      try {
        const picture = await this.trueClouds(Date.parse(url.searchParams.get("time")), url.searchParams.get("area"));
        return new Response(picture, { status: picture ? 200 : 202 });
      } catch (e) {
        console.error({ where: "rain:clouds:colour", message: String((e && e.message) || e) });
        return new Response("No picture", { status: 503 });
      }
    }
    if (url.pathname === "/clouds" && url.searchParams.has("time")) {
      try { return new Response(await this.pastClouds(Date.parse(url.searchParams.get("time")), url.searchParams.get("area"))); } catch (e) {
        console.error({ where: "rain:clouds:past", message: String((e && e.message) || e) });
        return new Response("No picture", { status: 503 });
      }
    }
    if (url.pathname === "/clouds") {
      if (!this.files.has(CLOUDS)) { const kept = await this.storage.get(CLOUDS); if (kept && kept.format === CLOUD_FORMAT) this.files.set(CLOUDS, kept); }
      if (Date.now() >= this.nextClouds) this.readingClouds ||= this.refreshClouds().finally(() => { this.readingClouds = null; });
      // A source that hangs does not keep the picture from the visitors
      if (this.readingClouds) await (this.files.has(CLOUDS) ? within(CLOUD_WAIT_MS, this.readingClouds) : this.readingClouds);
      const file = this.files.get(CLOUDS);
      return file ? new Response(file.areas[url.searchParams.get("area")]) : new Response("No picture", { status: 503 });
    }
    if (url.pathname !== "/rain") return new Response("Not found", { status: 404 });
    if (Date.now() >= this.nextCheck) this.running ||= this.refresh().finally(() => { this.running = null; });
    if (this.running) await this.running;
    const county = url.searchParams.get("county") || "", out = this.forecast(county);
    if (url.searchParams.has("map")) {
      out.land = land(county);
      for (const p of out.periods) if (p.field) p.a = (await areas(p.field, county)).map((a) => ({ ...a, t: short(a.t) }));
    }
    for (const p of out.periods) delete p.field;
    return Response.json(out);
  }

  /** Looks at each source; one that fails keeps its last result, which stays right until its period ends */
  async refresh(now = Date.now()) {
    // A failure does not stop the files after it
    const each = async (ids, read) => {
      let error = null;
      for (const id of ids) { try { await read(id); } catch (e) { error ||= e; } }
      if (error) throw error;
    };
    const jobs = {
      map: () => each(MAPS, (id) => this.update(id, `Forecast/${id}.png`, async (res) =>
        readMap(new Uint8Array(await res.arrayBuffer()), Date.parse(res.headers.get("Last-Modified"))))),
      radar: () => this.update("F-B0046-001", "Forecast/F-B0046-001.json", async (res) =>
        readRadar(await res.json(), await (await this.get("Observation/O-B0045-001.json")).json())),
      // The last period ends last, so while it is over the other seven files need no look
      typhoon: async () => {
        const read = (id) => this.update(id, `Forecast/${id}.json`, async (res) => readTyphoon(await res.json(), now));
        const last = await read(TYPHOON.at(-1));
        if (Date.parse(last.e) > now) await each(TYPHOON.slice(0, -1), read);
      },
    };
    let failed = false;
    await Promise.all(Object.entries(jobs).map(async ([name, job]) => {
      try { await job(); } catch (e) {
        failed = true;
        console.error({ where: `rain:${name}`, message: String((e && e.message) || e) });
      }
    }));
    this.failed = failed;
    this.nextCheck = Date.now() + (failed ? RETRY_MS : RECHECK_MS);
  }

  /** Reads the radar echoes when there are new ones; after a failure the last ones stay, with their own time */
  async refreshEcho() {
    let failed = false;
    try {
      await this.update(ECHO, `Observation/${ECHO}.json`, async (res) => {
        const echo = echoFile(await res.json());
        await this.keepEcho(echo);
        return echo;
      });
    } catch (e) {
      failed = true;
      console.error({ where: "rain:echo", message: String((e && e.message) || e) });
    }
    this.nextEcho = Date.now() + (failed ? RETRY_MS : ECHO_MS);
  }

  /**
   * Looks for a newer cloud picture at the first source (CLOUD_FIRST in wrangler.toml), and at the other one too while the first is
   * late. Only a newer one replaces the picture kept, so its time never goes back when the source changes. After a failure it stays,
   * with its own time.
   */
  async refreshClouds() {
    for (const source of this.env.CLOUD_FIRST === "cwa" ? ["cwa", "noaa"] : ["noaa", "cwa"]) {
      try {
        // NOAA's bucket is far away, so its tiles, 5 MB in all, are fetched before the turn that unpacks them
        const old = this.files.get(CLOUDS), read = source === "cwa" ? () => this.cwaClouds(old) : await this.noaaClouds(old);
        if (read) await this.turn(async () => {
          const got = await read();
          if (!got) return;
          // The ETag of CWA's file last read is kept with either picture, so that the file is read only once
          const file = { ...old, format: CLOUD_FORMAT, ...(got.etag && { etag: got.etag }) };
          if (!old || got.time > Date.parse(old.time)) {
            Object.assign(file, { source, time: iso(got.time), areas: await this.keepClouds(got, source) });
          }
          this.files.set(CLOUDS, file);
          await this.storage.put(CLOUDS, file);
        });
      } catch (e) {
        console.error({ where: `rain:clouds:${source}`, message: String((e && e.message) || e) });
      }
      const file = this.files.get(CLOUDS);
      if (file && Date.now() - Date.parse(file.time) <= CLOUD_LATE_MS[source]) break;
    }
    this.nextClouds = Date.now() + CLOUD_MS;
  }

  /** CWA's file, unless it is the one last read: { etag, time, value } */
  async cwaClouds(old) {
    const res = await this.get(`Observation/${CLOUDS}.hdf`, old && old.etag, CLOUD_RANGE);
    return res.status === 304 ? null : { etag: res.headers.get("ETag"), ...readCwa(new Uint8Array(await res.arrayBuffer())) };
  }

  /** NOAA's newest whole scan after the picture kept, as from fetchScan(), or null. A scan that is missing or not whole yet is passed over. */
  async noaaClouds(old, now = Date.now()) {
    const scans = [], from = Math.max(now - SCAN_BACK_MS, old ? Date.parse(old.time) + 1 : 0);
    for (let t = Math.floor((now - SCAN_READY_MS) / PAST_STEP_MS) * PAST_STEP_MS; t >= from; t -= PAST_STEP_MS) scans.push(t);
    const tiles = await Promise.all(scans.map((t) => this.scanTiles(t))), i = tiles.findIndex(Boolean);
    return i < 0 ? null : this.fetchScan(tiles[i], scans[i]);
  }

  /** A file of NOAA's bucket, or a list of some */
  async noaa(what, ms = TIMEOUT_MS) {
    const res = await fetch(NOAA + what, { cache: "no-store", signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`${what}: HTTP ${res.status}`);
    return res;
  }

  /** The names of the tiles of NOAA's scan of a time (ms), or null when it is missing or not whole */
  async scanTiles(time) { return scanFiles(await (await this.noaa(`?list-type=2&prefix=${scanPath(time)}`)).text()); }

  /** Fetches the tiles of a scan -> a function that unpacks them, to be called in a turn: { time, value } */
  async fetchScan(names, time) {
    const files = await Promise.all(names.map(async (name) => new Uint8Array(await (await this.noaa(name)).arrayBuffer())));
    return async () => {
      const scan = await readNoaa(files);
      if (scan.time !== time) throw new Error("the satellite scan is from another time");
      return scan;
    };
  }

  /** Keeps the areas of a picture under its time, and returns them as the page gets them: { name: bytes } */
  async keepClouds({ time, value }, source, now = Date.now()) {
    const out = {};
    for (const [name, area] of Object.entries(cutAreas(value))) {
      out[name] = await packArea(iso(time), source, name, area);
      await this.storage.put(cloudKey(time, name), { format: CLOUD_FORMAT, area: out[name] });
    }
    await this.dropClouds(now);
    return out;
  }

  /** Deletes pictures that can no longer be asked for */
  async dropClouds(now = Date.now()) {
    const old = await this.storage.list({ start: "cloud:", end: cloudKey(now - PAST_KEEP_MS, ""), limit: 20 });
    if (old.size) await this.storage.delete([...old.keys()]);
  }

  async keptCloud(time, name, format) { const file = await this.storage.get(cloudKey(time, name)); return file && file.format === format ? file.area : null; }

  /** One area of the cloud picture of a past time (ms), kept from an earlier look or read from NOAA's bucket. Without a whole scan of that time it has no points, see packArea(). */
  async pastClouds(time, name) {
    const kept = () => this.keptCloud(time, name, CLOUD_FORMAT), area = await kept();
    if (area) return area;
    // One scan after the other, because its tiles take 5 MB before their turn; the one before may have been the same
    const job = this.lastPastClouds.then(async () => {
      const again = await kept(), tiles = again ? null : await this.scanTiles(time);
      if (!tiles) return again || packArea(iso(time), null, name, null);
      const read = await this.fetchScan(tiles, time);
      return this.turn(async () => (await this.keepClouds(await read(), "noaa"))[name]);
    });
    this.lastPastClouds = job.catch(() => {});
    return job;
  }

  /**
   * One area of the true colour picture of a time (ms), kept from an earlier look or read from NOAA's bucket; null when it is not finished, and then the next
   * request goes on with it. Each one reads the lines in one row of tiles, as all of East Asia is 144 MB: so no request takes long, and none has over 50 files,
   * the most that Cloudflare's free plan allows. Without a whole scan of that time, the picture has no points, see packTrue().
   * The files are unpacked while they arrive and take little memory, so they need no turn(); one step after the other, whoever asked.
   */
  async trueClouds(time, name) {
    const whole = `colour-${name}`, kept = (key) => this.keptCloud(time, key, TRUE_FORMAT), picture = await kept(whole);
    if (picture) return picture;
    const keep = (key, area) => this.storage.put(cloudKey(time, key), { format: TRUE_FORMAT, area });
    const step = this.lastTrue.then(async () => {
      const again = await kept(whole); // another visitor may have finished it
      if (again) return again;
      const rows = tileRows(name), part = (i) => `${whole}-${i}`, lines = [];
      while (lines.length < rows.length) { const bytes = await kept(part(lines.length)); if (!bytes) break; lines.push(bytes); }
      const next = rows[lines.length], got = next && await this.trueLines(time, name, next);
      if (next && !got) return packTrue(iso(time), name, null);
      if (lines.length + 1 < rows.length) { await keep(part(lines.length), await keepLines(got)); return null; }
      const all = await Promise.all(lines.map((bytes, i) => keptLines(bytes, name, rows[i]))), out = await packTrue(iso(time), name, next ? [...all, got] : all);
      await keep(whole, out);
      await this.storage.delete(rows.map((_, i) => cloudKey(time, part(i))));
      await this.dropClouds();
      return out;
    });
    this.lastTrue = step.catch(() => {});
    return step;
  }

  /**
   * The lines of a true colour picture that lie in one row of tiles, see tileRows(); null when NOAA has no whole scan of that time. The picture is also made without
   * the 3.9 micrometres, which only mark low cloud: NOAA has them before the others that the night needs, so when they are missing, they do not come later either.
   */
  async trueLines(time, name, row) {
    const all = await Promise.all(bandsFor(name, row, time).map(async (band) => [band, bandFiles(band, await (await this.noaa(`?list-type=2&prefix=${bandPath(band, time)}`)).text(), row.tiles)]));
    const bands = all.filter(([band, names]) => names || band !== "drops");
    if (!bands.every(([, names]) => names)) return null;
    const rooms = Object.fromEntries(bands.map(([band]) => [band, room(band, name, row)]));
    const files = bands.flatMap(([band, names]) => names.map((file, k) => ({ file, tile: row.tiles[k], band }))); // the red ones, which are the largest, first
    await Promise.all(Array.from({ length: TRUE_FILES }, async () => {
      try { for (let f; (f = files.shift());) await readTile((await this.noaa(f.file, TRUE_MS)).body, time, f.tile, rooms[f.band]); } catch (e) { files.length = 0; throw e; }
    }));
    return colours(rooms, name, row, time);
  }

  /** The echoes of a past time (ms), kept from an earlier look or read from CWA's history API; v is null when CWA has no file for that time */
  async pastEcho(time) {
    const kept = async () => { const { format, ...echo } = await this.storage.get(`echo:${iso(time)}`) || {}; return format === FORMAT ? echo : null; };
    return await kept() || this.turn(async () => {
      const again = await kept(); // another request may have read it meanwhile
      if (again) return again;
      const file = await cwaHistoryFile(this.env, ECHO, iso(time).slice(0, 19));
      if (!file) return { time: iso(time), v: null };
      const echo = echoFile(file);
      if (echo.time !== iso(time)) throw new Error("the past radar echoes are from another time");
      await this.keepEcho(echo);
      return echo;
    });
  }

  async keepEcho(echo, now = Date.now()) {
    await this.storage.put(`echo:${echo.time}`, { format: FORMAT, ...echo });
    const old = await this.storage.list({ start: "echo:", end: `echo:${iso(now - PAST_KEEP_MS)}`, limit: 10 });
    if (old.size) await this.storage.delete([...old.keys()]);
  }

  /** Reads each model's files when a new run is out; until all of them can be read, the last run stays */
  async refreshModels(now = Date.now()) {
    let failed = false;
    for (const name of Object.keys(MODELS)) {
      try { await this.readModel(name, now); } catch (e) {
        failed = true;
        console.error({ where: `rain:${name}`, message: String((e && e.message) || e) });
      }
    }
    this.modelsFailed = failed;
    this.nextModels = Date.now() + (failed ? RETRY_MS : RECHECK_MS);
  }

  async readModel(name, now) {
    const model = MODELS[name], path = (hour, type) => `Model/${model.id}-${String(hour).padStart(3, "0")}.${type}`;
    const old = this.models[name] || await this.storage.get(name);
    if (old && old.format === MODEL_FORMAT) this.models[name] = old;
    // The files come out in the order of their hours, so the description of the last one shows whether a run is complete
    const about = await (await this.get(path(model.last, "json"))).json();
    const t = /^(\d{4})(\d\d)(\d\d)(\d\d)00$/.exec(about.cwaopendata.dataset.datasetInfo.InitialTime);
    if (!t) throw new Error("unexpected start of the model run");
    const run = Date.UTC(t[1], t[2] - 1, t[3], t[4]), last = this.models[name];
    if (last && last.run === run) return;

    const hours = modelHours(model, run), totals = [];
    // Nothing has fallen yet when the run starts, so that file is not needed
    if (hours[0] === 0) totals.push({ run, hour: hours.shift(), mm: new Float32Array(model.nx * model.ny) });
    // These files need no turn: two at a time, each 2 MB and little more to read
    for (let i = 0; i < hours.length; i += 2) {
      totals.push(...await Promise.all(hours.slice(i, i + 2).map(async (hour) => {
        const res = await this.get(path(hour, "grb2"), null, model.range);
        const total = model.read(new Uint8Array(await res.arrayBuffer()));
        if (total.run !== run || total.hour !== hour) throw new Error("the model files are being replaced");
        return total;
      })));
    }
    const rain = periodsOf(totals), towns = gridsTowns(model, rain.map((p) => p.mm));
    const periods = rain.map(({ s, e }, i) => ({ issued: iso(run), s: iso(s), e: iso(e), towns: towns[i] }));
    // The new run starts after the current period did, so that one stays from the run before
    const kept = last ? last.periods.filter((p) => Date.parse(p.e) > now && Date.parse(p.s) < Date.parse(periods[0].s)) : [];
    this.models[name] = { format: MODEL_FORMAT, run, periods: [...kept, ...periods] };
    await this.storage.put(name, this.models[name]);
  }

  /** The models' periods of one county that are not over yet: the regional model as far as it reaches, then the global one */
  modelForecast(county, now = Date.now()) {
    const of = (k, from) => (this.models[k] ? this.models[k].periods : []).filter((p) => Date.parse(p.e) > now && Date.parse(p.s) >= from)
      .map((p) => ({ k, issued: p.issued, s: p.s, e: p.e, v: p.towns[county] || {} }));
    const region = of("region", 0);
    return { county, failed: !!this.modelsFailed, periods: [...region, ...of("globe", Math.max(0, ...region.map((p) => Date.parse(p.e))))] };
  }

  /** range: the bytes of the file to ask for, such as "bytes=0-99" */
  async get(path, etag, range) {
    // Without no-store, Cloudflare could hand out a stored copy of a picture for two hours
    const res = await fetch(FILES + path, { headers: { ...(etag && { "If-None-Match": etag }), ...(range && { Range: range }) }, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok && !(etag && res.status === 304)) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  }

  /** Reads a file again only when it has changed */
  update(id, path, read) { return this.turn(() => this.reread(id, path, read)); }

  async reread(id, path, read) {
    const old = this.files.get(id) || await this.storage.get(id);
    if (old) this.files.set(id, old);
    const res = await this.get(path, old && old.format === FORMAT ? old.etag : undefined);
    if (res.status === 304) return old;
    const file = { format: FORMAT, etag: res.headers.get("ETag"), ...await read(res) };
    this.files.set(id, file);
    await this.storage.put(id, file);
    return file;
  }

  /** The periods of one county that are not over yet: { county, periods: [{ k, issued, s, e, v: { township: amounts }, field }] } */
  forecast(county, now = Date.now()) {
    const of = (k, ids) => ids.map((id) => this.files.get(id)).filter((f) => f && f.towns && Date.parse(f.e) > now)
      .map((f) => ({ k, issued: f.issued, s: f.s, e: f.e, v: f.towns[county] || {}, field: f.field }))
      // While CWA replaces the files one by one, periods of two issues can overlap: the newer issue counts
      .sort((a, b) => Date.parse(b.issued) - Date.parse(a.issued))
      .filter((p, i, all) => !all.slice(0, i).some((q) => p.s < q.e && q.s < p.e))
      .sort((a, b) => Date.parse(a.s) - Date.parse(b.s));
    return { county, failed: !!this.failed, periods: [...of("radar", ["F-B0046-001"]), ...of("typhoon", TYPHOON), ...of("map", MAPS)] };
  }
}

// ===================== Access from the Worker =====================

/** map: with the distribution as outlines, see areas(). week: with the periods of the numerical models after those of the maps and grids, also where they overlap. */
export async function rainForecast(env, county, { map = false, week = false } = {}) {
  if (!env.RAIN) throw new UserError("伺服器還沒設定雨量預報。");
  const [{ failed, ...data }, models] = await Promise.all([ask(env, "rain", county, map ? "&map=1" : ""), week && ask(env, "model", county)]);
  if (models) data.periods.push(...models.periods);
  // An empty answer after a failure is not kept, so the next visitor gets a new try
  if ((failed || models.failed) && !data.periods.length) throw new UserError("氣象署的雨量預報暫時讀不到，請稍後再試。");
  return { fetched: new Date().toISOString(), ...data };
}

/**
 * The latest radar echoes, or those of a past time from pastTime(): { fetched, time, lon, lat, step, nx, ny, v }, see readEcho().
 * v is null when CWA has none for that time.
 */
export async function radarEchoes(env, time) {
  if (!env.RAIN) throw new UserError("伺服器還沒設定雷達回波。");
  const echo = await ask(env, "echo", "", time ? `&time=${encodeURIComponent(time)}` : "");
  if (!echo.time) throw new UserError("氣象署的雷達回波暫時讀不到，請稍後再試。");
  return { fetched: new Date().toISOString(), ...echo };
}

/** One area of the latest cloud picture, or of that of a past time from pastTime(), compressed with gzip, see packArea() */
export async function cloudPicture(env, area, time) {
  if (!env.RAIN) throw new UserError("伺服器還沒設定衛星雲圖。");
  const picture = await call(env, `clouds?area=${area}${time ? `&time=${encodeURIComponent(time)}` : ""}`, (res) => (res.ok ? res.arrayBuffer() : null));
  if (!picture) throw new UserError(time ? "NOAA 的衛星雲圖暫時讀不到，請稍後再試。" : "NOAA 和氣象署的資料都讀不到，請稍後再試。");
  return picture;
}

/** One area of the true colour picture of a time from pastTime(), compressed with gzip, see packTrue(). East Asia takes several requests, see trueClouds(). */
export async function trueColour(env, area, time) {
  if (!env.RAIN) throw new UserError("伺服器還沒設定衛星雲圖。");
  for (let i = 0; i < TRUE_STEPS; i++) {
    const got = await call(env, `clouds?look=colour&area=${area}&time=${encodeURIComponent(time)}`, async (res) => ({ status: res.status, picture: await res.arrayBuffer() }));
    if (got.status === 200) return got.picture;
    if (got.status !== 202) break;
  }
  throw new UserError("NOAA 的真實色資料暫時讀不到，請稍後再試。");
}

/** Has the numerical models read ahead of the visitors, as a new run takes some 10 seconds */
export async function readModels(env) {
  if (!env.RAIN) return;
  try { await ask(env, "model", ""); } catch (e) { console.error({ where: "rain:cron", message: String((e && e.message) || e) }); }
}

/**
 * Asks the Durable Object, and once more when it breaks off, which it does for every request at once when the runtime resets it. The files it had
 * read by then are kept, so the second try has less to do. The pause gives it time to start, and its random part spreads the requests. An object
 * that is overloaded is left alone, as asking again would add to that.
 */
async function call(env, what, read) {
  // A new stub each time, because one that failed stays broken
  const attempt = async () => read(await env.RAIN.get(env.RAIN.idFromName("taiwan"), { locationHint: "apac" }).fetch(`https://rain/${what}`));
  try { return await attempt(); } catch (e) {
    if (e && e.overloaded) throw e;
    console.warn({ where: `rain:retry:${what.split("?")[0]}`, message: String((e && e.message) || e) });
    await new Promise((done) => setTimeout(done, AGAIN_MS * (1 + Math.random())));
    return attempt();
  }
}

const ask = (env, what, county, more = "") => call(env, `${what}?county=${encodeURIComponent(county)}${more}`, (res) => {
  if (!res.ok) throw new Error(`rain forecast: HTTP ${res.status}`);
  return res.json();
});
