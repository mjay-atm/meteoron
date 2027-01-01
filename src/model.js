/**
 * Rain amounts of CWA's numerical models, as 12-hour totals from 08 to 20 and from 20 to 08 o'clock:
 *
 *  - region: the 3 km regional model (M-A0064), to 84 hours after the start of the run.
 *  - globe:  the global model (M-A0060), a 0.25 degree grid of about 25 km, for the days after that.
 *
 * Each file holds one forecast hour as GRIB2 messages, 180 or 60 MB in all, so only the bytes around the total rain since
 * the start of the run are asked for. The rain of a period is the difference between the totals at its two ends.
 *
 * The regional model's wind is read for src/winds.js in the same way.
 *
 * Only what these files use of GRIB2 is read. Anything else is an error, never a guess.
 */
const HOUR_MS = 3600000;
export const STEP_HOURS = 12;

/**
 * Per model: id of its files, the last forecast hour to read, range: the bytes to ask for, read: those bytes -> { run, hour, mm },
 * and the part of its grid that mm covers (Taiwan with all its islands, from west to east, then south to north):
 * nx, ny and at(lon, lat), the place in it in grid steps.
 */
export const MODELS = {
  region: { id: "M-A0064", first: 0, last: 84, ...lambert(450, 240, 155, 188), read: readRegion },
  globe: { id: "M-A0060", first: 24, last: 192, nx: 23, ny: 25, at: (lon, lat) => [(lon - 117.5) / 0.25, (lat - 21) / 0.25], read: readGlobe },
};
// The total rain is the 62nd message; the 61 before it have the same size in every file
const REGION_START = 142629590, REGION_NX = 1158, REGION_NY = 673, REGION_HEAD = 300; // HEAD: more than the bytes before the values
const regionRange = (start) => `bytes=${start}-${start + REGION_HEAD + (240 + 188) * REGION_NX * 3}`;
MODELS.region.range = regionRange(REGION_START);
/** The bytes around the wind 10 m above the ground in every file after hour 0: its part towards the east (67th message), then towards the north (68th) */
export const WIND_RANGES = [154320564, 156658754].map(regionRange);
// The total rain started 0.8 to 1.4 MB before the end of the file on 2026-12-26
MODELS.globe.range = "bytes=-2000000";

/** The forecast hours to read of a run that starts at `run` (ms): every 00 and 12 UTC, which is 08:00 and 20:00 in Taiwan */
export function modelHours({ first, last }, run) {
  const out = [], shift = (STEP_HOURS - (new Date(run).getUTCHours() % STEP_HOURS)) % STEP_HOURS;
  for (let h = shift; h <= last; h += STEP_HOURS) if (h >= first) out.push(h);
  return out;
}

/** Totals of one run, { run, hour, mm } by hour -> the rain between each two of them: [{ s, e, mm }] with s and e in ms */
export function periodsOf(totals) {
  return totals.slice(1).map((t, i) => {
    const from = totals[i];
    if (t.run !== from.run || t.hour - from.hour !== STEP_HOURS) throw new Error("the model files are not from one run");
    // The totals are rounded, so a dry period can come out just below 0
    return { s: t.run + from.hour * HOUR_MS, e: t.run + t.hour * HOUR_MS, mm: t.mm.map((x, n) => Math.max(x - from.mm[n], 0)) };
  });
}

/** When a run started (ms), from the description that comes with each of its files */
export function startOf(about) {
  const t = /^(\d{4})(\d\d)(\d\d)(\d\d)00$/.exec(about.cwaopendata.dataset.datasetInfo.InitialTime);
  if (!t) throw new Error("unexpected start of the model run");
  return Date.UTC(t[1], t[2] - 1, t[3], t[4]);
}

/** Place on the regional model's grid: Lambert conformal, true at 10 and 40 N, upright at 120 E, 3 km steps from its corner at 14.02224 N 105.25 E */
function lambert(x0, y0, nx, ny) {
  const rad = Math.PI / 180, R = 6371229 / 3000, tan = (lat) => Math.tan(Math.PI / 4 + (lat * rad) / 2);
  const n = Math.log(Math.cos(10 * rad) / Math.cos(40 * rad)) / Math.log(tan(40) / tan(10)), f = (R * Math.cos(10 * rad) * tan(10) ** n) / n;
  const flat = (lon, lat) => { const r = f / tan(lat) ** n, a = n * (lon - 120) * rad; return [r * Math.sin(a), -r * Math.cos(a)]; };
  const [cx, cy] = flat(105.25, 14.02224);
  return { nx, ny, x0, y0, at: (lon, lat) => { const [x, y] = flat(lon, lat); return [x - cx - x0, y - cy - y0]; } };
}

// ===================== GRIB2 =====================

const word = (view, p, text) => [...text].every((c, i) => view.getUint8(p + i) === c.charCodeAt(0));
const signed = (v) => (v & 0x8000 ? -(v & 0x7fff) : v); // GRIB2 keeps the sign in the first bit

/** Position of every section of the message at p, up to the values (section 7) */
function sections(view, p) {
  const out = {};
  for (let q = p + 16; !out[7];) {
    const size = view.getUint32(q), n = view.getUint8(q + 4);
    if (size < 5 || n < 1 || n > 7 || out[n]) throw new Error("unexpected GRIB2 sections");
    out[n] = q; q += size;
  }
  if (![1, 3, 4, 5, 6].every((n) => out[n])) throw new Error("incomplete GRIB2 message");
  if (view.getUint8(out[6] + 5) !== 255) throw new Error("unexpected gaps in the model file");
  return out;
}

/** Total precipitation (0-1-8) at the surface over a time range that starts with the run */
const isTotal = (view, p) => view.getUint16(p + 7) === 8 && view.getUint8(p + 9) === 1 && view.getUint8(p + 10) === 8 && view.getUint32(p + 18) === 0;

/** A part of the wind (0-2-2 towards the east, 0-2-3 towards the north) at a time in hours, 10 m above the ground */
const isWind = (view, p, part) => view.getUint16(p + 7) === 0 && view.getUint8(p + 9) === 2 && view.getUint8(p + 10) === 2 + part && view.getUint8(p + 17) === 1
  && view.getUint8(p + 22) === 103 && view.getUint8(p + 23) === 0 && view.getUint32(p + 24) === 10;

const runOf = (view, s) => { const p = s[1] + 12; return Date.UTC(view.getUint16(p), view.getUint8(p + 2) - 1, view.getUint8(p + 3), view.getUint8(p + 4), view.getUint8(p + 5)); };

function times(view, s) {
  const q = s[4], run = runOf(view, s);
  // One range, accumulated, in hours
  if (view.getUint8(q + 41) !== 1 || view.getUint8(q + 46) !== 1 || view.getUint8(q + 48) !== 1) throw new Error("unexpected time range in the model file");
  return { run, hour: view.getUint32(q + 49) };
}

/** What turns a packed number into a value */
function scaling(view, d) {
  const base = view.getFloat32(d + 11), two = 2 ** signed(view.getUint16(d + 15)), ten = 10 ** signed(view.getUint16(d + 17));
  return (v) => (base + v * two) / ten;
}

/** Regional model: the total rain */
export function readRegion(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), s = regionSections(bytes, view);
  if (!s || !isTotal(view, s[4])) throw new Error("the total rain has moved within the regional model's file");
  const mm = regionField(bytes, view, s);
  return { ...times(view, s), mm };
}

/** Regional model: one part of the wind in m/s, 0: towards the east, 1: towards the north -> { run, hour, v }, on the same part of the grid as the rain */
export function readRegionWind(bytes, part) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), s = regionSections(bytes, view);
  if (!s || !isWind(view, s[4], part)) throw new Error("the wind has moved within the regional model's file");
  if (view.getUint8(s[3] + 46) & 8) throw new Error("the regional model's wind follows its grid instead of east and north");
  const v = regionField(bytes, view, s);
  return { run: runOf(view, s), hour: view.getUint32(s[4] + 18), v };
}

const regionSections = (bytes, view) => (word(view, 0, "GRIB") && bytes[6] === 0 && bytes[7] === 2 ? sections(view, 0) : null);

/** The values of a message of the regional model where MODELS.region covers it: 3-byte numbers from south to north */
function regionField(bytes, view, s) {
  const g = s[3], d = s[5], u32 = (p) => view.getUint32(p);
  // Section 3 template 30, with the numbers that lambert() is written for, and rows from south to north
  const grid = view.getUint16(g + 12) === 30 && u32(g + 30) === REGION_NX && u32(g + 34) === REGION_NY && u32(g + 38) === 14022240 && u32(g + 42) === 105250000
    && u32(g + 51) === 120e6 && u32(g + 55) === 3e6 && u32(g + 59) === 3e6 && view.getUint8(g + 64) === 64 && u32(g + 65) === 10e6 && u32(g + 69) === 40e6;
  if (!grid || view.getUint16(d + 9) !== 0 || view.getUint8(d + 19) !== 24) throw new Error("unexpected grid or packing in the regional model's file");
  const { x0, y0, nx, ny } = MODELS.region, out = new Float32Array(nx * ny), value = scaling(view, d), at = s[7] + 5;
  if (at + ((y0 + ny - 1) * REGION_NX + x0 + nx) * 3 > bytes.length) throw new Error("incomplete regional model file");
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const p = at + ((y0 + y) * REGION_NX + x0 + x) * 3;
    out[y * nx + x] = value((bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2]);
  }
  return out;
}

/** Global model: the end of a file, where the total rain is one of the last messages; the one before it is the rain of the last 6 hours alone */
export function readGlobe(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let p = 0; p + 16 <= bytes.length;) {
    // A message starts with GRIB and its length, and ends with 7777. The same letters inside packed numbers do not have both.
    const size = bytes[p] === 0x47 && word(view, p, "GRIB") && bytes[p + 7] === 2 && view.getUint32(p + 8) === 0 ? view.getUint32(p + 12) : 0;
    if (size < 20 || p + size > bytes.length || !word(view, p + size - 4, "7777")) { p++; continue; }
    const s = sections(view, p);
    if (bytes[p + 6] === 0 && isTotal(view, s[4])) return { ...times(view, s), mm: unpackGlobe(bytes, view, s) };
    p += size;
  }
  throw new Error("no total rain at the end of the global model's file");
}

/** Numbers of `bits` bits each, one after the other, from byte `at` on */
function reader(bytes, at) {
  let bit = at * 8; // the next one, counted from the start of bytes
  const read = (bits) => {
    if (!bits) return 0;
    if (bits > 24) { const high = read(bits - 24); return high * 2 ** 24 + read(24); }
    const p = bit >> 3, four = (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3], v = (four << (bit & 7)) >>> (32 - bits);
    bit += bits;
    return v;
  };
  return { read, align() { bit = (bit + 7) & -8; } }; // align: the rest of a started byte is unused
}

/** Section 5 template 3: groups of packed numbers, which are differences between neighbours. The grid runs from 90 N southwards and from 0 E eastwards. */
function unpackGlobe(bytes, view, s) {
  const NX = 1440, NY = 721, g = s[3], d = s[5], u8 = (p) => view.getUint8(p), u32 = (p) => view.getUint32(p);
  const grid = view.getUint16(g + 12) === 0 && u32(g + 30) === NX && u32(g + 34) === NY && u32(g + 46) === 90e6 && u32(g + 50) === 0
    && u32(g + 63) === 250000 && u32(g + 67) === 250000 && u8(g + 71) === 0;
  const packing = u32(d + 5) === NX * NY && view.getUint16(d + 9) === 3 && u8(d + 22) === 0 && [1, 2].includes(u8(d + 47)); // 22: no missing values
  if (!grid || !packing) throw new Error("unexpected grid or packing in the global model's file");
  const order = u8(d + 47), extra = u8(d + 48) * 8, groups = u32(d + 31), toMm = scaling(view, d);

  const r = reader(bytes, s[7] + 5), first = [];
  for (let i = 0; i < order; i++) first.push(r.read(extra));
  const least = (r.read(1) ? -1 : 1) * r.read(extra - 1);
  const list = (bits) => { const out = new Float64Array(groups); for (let i = 0; i < groups; i++) out[i] = r.read(bits); r.align(); return out; };
  const refs = list(u8(d + 19)), widths = list(u8(d + 36)), lengths = list(u8(d + 46));

  const { nx, ny } = MODELS.globe, x0 = 117.5 / 0.25, y1 = (90 - 21) / 0.25, last = y1 * NX + x0 + nx - 1; // rows count from the north
  const mm = new Float32Array(nx * ny);
  let n = 0, a = 0, b = 0; // a, b: the last two numbers
  for (let i = 0; i < groups && n <= last; i++) {
    const width = widths[i] + u8(d + 35), length = i === groups - 1 ? u32(d + 42) : lengths[i] * u8(d + 41) + u32(d + 37);
    for (let k = 0; k < length && n <= last; k++, n++) {
      const diff = refs[i] + (width ? r.read(width) : 0) + least;
      const v = n < order ? first[n] : order === 2 ? diff + 2 * a - b : diff + a;
      b = a; a = v;
      const x = n % NX - x0, y = y1 - Math.floor(n / NX);
      if (x >= 0 && x < nx && y >= 0 && y < ny) mm[y * nx + x] = toMm(v);
    }
  }
  if (n <= last) throw new Error("incomplete global model file");
  return mm;
}
