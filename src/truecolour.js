/**
 * True colour cloud picture: the earth much as an eye would see it, from the sunlight that Himawari-9 measures in four bands. Blue (0.47 micrometres),
 * green (0.51) and red (0.64) are seen as such; near infrared (0.86) goes into the green, which would be too weak over plants without it.
 * It exists only where the sun shines. NOAA's public copy of the data (AHI-L2-FLDK-ISatSS, see src/clouds.js) has all four bands, CWA's only the red one.
 *
 * The tiles of one time are large: 18 MB for Taiwan, 144 MB for East Asia. So a file is unpacked while it arrives, and only the light of each cell of
 * the picture is kept. The colours are worked out from that (see colours()) and handed out as brightness and two colour differences.
 *
 * Columns and lines are those of the 2 km full disk, as in src/clouds.js, and can be fractions: a point there holds 2 x 2 points of 1 km and 4 x 4 of the red band.
 */
import { AREAS, MID, PER_RAD, RAD, SIDE, SUB, attribute, cut, scanFiles, scanPath, scanTime } from "./clouds.js";

/**
 * every: how far apart the cells of brightness are; fine: how many of them, in both directions, share a colour. For Taiwan 0.5 and 1 km, for East Asia 4 km.
 * taiwan is smaller than the infrared one, but holds 全臺 on the page's maps and every township with its surroundings.
 */
export const TRUE_AREAS = { asia: { ...AREAS.asia, every: 2, fine: 1 }, taiwan: { at: [24.1, 120.35], r: 290, every: 0.25, fine: 2 } };
/** id: the product. per: its points in one of the 2 km disk. air: how much light the air scatters (optical depth). ozone: how much ozone takes away. */
const BANDS = {
  red: { id: "HFD-005-B11-M1C03", per: 4, air: 0.0529, ozone: 0.0232 },
  green: { id: "HFD-010-B11-M1C02", per: 2, air: 0.1324, ozone: 0.012 },
  blue: { id: "HFD-010-B11-M1C01", per: 2, air: 0.1846, ozone: 0.0035 },
  near: { id: "HFD-010-B11-M1C04", per: 2, air: 0.0161, ozone: 0 },
};
export const BAND_NAMES = Object.keys(BANDS);
const HEAD = 24576; // the index of a tile lies within that many bytes
const PIECE = 1100; // points in a line, and lines, of a compressed piece of a tile
const SCALE = 1 / 2048; // of the packed numbers: the light sent back, where 1 is all of the light of a sun straight above
const SCAN_MS = 180000; // the satellite looks from north to south for 10 minutes, and sees these areas about 3 minutes after the start

// ===================== Where =====================

/** The cells of an area: the first column and line, and how many cells of brightness there are in each direction. No cell lies in two tiles. */
export function cells(name) {
  const area = TRUE_AREAS[name], { c0, r0, nx, ny } = cut({ ...area, every: Math.ceil(area.every) }), step = Math.max(1, area.every), size = Math.ceil(area.every);
  const c = Math.floor(c0 / step) * step, r = Math.floor(r0 / step) * step, many = (from, first, n) => Math.ceil((first + n * size - from) / area.every / area.fine) * area.fine;
  return { c0: c, r0: r, nx: many(c, c0, nx), ny: many(r, r0, ny), every: area.every, fine: area.fine };
}

/** The tiles that an area needs, in rows: [{ tiles: [number, ...], from, to }], with the lines of cells that lie in each row of tiles */
export function tileRows(name) {
  const { c0, r0, nx, ny, every } = cells(name), rows = [];
  for (let y = Math.floor(r0 / SIDE); y * SIDE < r0 + ny * every; y++) {
    const tiles = [];
    for (let x = Math.floor(c0 / SIDE); x * SIDE < c0 + nx * every; x++) tiles.push(NUMBERS[y][x]);
    rows.push({ tiles, from: Math.max(0, (y * SIDE - r0) / every), to: Math.min(ny, ((y + 1) * SIDE - r0) / every) });
  }
  return rows;
}
const NUMBERS = [[], [0, 7, 8, 9, 10], [0, 16, 17, 18, 19], [0, 26, 27, 28, 29], [0, 36, 37, 38, 39]]; // of the tiles around East Asia, by row and column

/** The place that the satellite sees at a column and a line -> [lat, lon] in degrees. The reverse of gridPoint() in src/clouds.js. */
export function placeAt(column, line) {
  const x = (column - MID) / PER_RAD, y = (MID - line) / PER_RAD, q = 1.006739501, a = Math.cos(y) ** 2 + q * Math.sin(y) ** 2, b = 42164 * Math.cos(x) * Math.cos(y);
  const far = (b - Math.sqrt(b * b - a * 1737122264)) / a, s1 = 42164 - far * Math.cos(x) * Math.cos(y), s2 = far * Math.sin(x) * Math.cos(y), s3 = far * Math.sin(y);
  return [Math.atan(q * s3 / Math.hypot(s1, s2)) / RAD, Math.atan(s2 / s1) / RAD + SUB];
}

// ===================== Sun, satellite and air =====================

/** The direction of the sun at a time (ms) from a place: [east, north, up], of length 1. Right to about 0.02 degrees. */
export function sunAt(ms, lat, lon) {
  const d = ms / 864e5 - 10957.5, g = (357.529 + 0.98560028 * d) * RAD, l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = 23.439 * RAD;
  const right = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)), up = Math.asin(Math.sin(e) * Math.sin(l)), h = (18.697374558 + 24.06570982441908 * d) * 15 * RAD + lon * RAD - right, a = lat * RAD;
  return [-Math.cos(up) * Math.sin(h), Math.cos(a) * Math.sin(up) - Math.sin(a) * Math.cos(up) * Math.cos(h), Math.sin(a) * Math.sin(up) + Math.cos(a) * Math.cos(up) * Math.cos(h)];
}

/** The direction of the satellite from a place, likewise */
function satelliteFrom(lat, lon) {
  const a = lat * RAD, c = Math.atan(0.993305616 * Math.tan(a)), r = 6356.7523 / Math.sqrt(1 - 0.00669438444 * Math.cos(c) ** 2), l = (lon - SUB) * RAD;
  const x = 42164 * Math.cos(l) - r * Math.cos(c), y = -42164 * Math.sin(l), z = -r * Math.sin(c), n = Math.hypot(x, y, z);
  return [y / n, (Math.cos(a) * z - Math.sin(a) * x) / n, (Math.cos(a) * x + Math.sin(a) * z) / n];
}

/** Whether the sun is up anywhere in an area when the satellite looks at it. time: ms, the start of the scan */
export function sunUp(name, time) {
  const { c0, r0, nx, ny, every } = cells(name);
  for (let j = 0; j <= 8; j++) for (let i = 0; i <= 8; i++) if (sunAt(time + SCAN_MS, ...placeAt(c0 + nx * every * i / 8, r0 + ny * every * j / 8))[2] > 0) return true;
  return false;
}

/**
 * The air between the satellite and the ground: [the light it sends back itself, the share of the ground's light that gets through].
 * After Vermote and Tanre, "Analytical expressions for radiative properties of planar Rayleigh scattering media" (1992), as in NASA's corrected reflectance.
 * m, v: cosines of the angles of the sun and the satellite from the vertical; side: that of the angle between their compass directions; t: the optical depth.
 */
export function air(m, v, side, t) {
  const l = Math.log(t), d = 0.958725775, down = Math.exp(-t / m), up = Math.exp(-t / v), once = (1 - down * up) / 4 / (m + v), more = (1 - down) * (1 - up), s = m * v, q = (1 - m * m) * (1 - v * v);
  const f = 0.33243832 - 0.06777104 * l + (0.1628537 + 0.001577425 * l) * (m + v) - (0.30924818 + 0.01240906 * l) * s - (0.10324388 - 0.03241678 * l) * (m * m + v * v) + (0.11493334 - 0.03503695 * l) * s * s;
  const back = (1 + (3 * m * m - 1) * (3 * v * v - 1) * d / 8) * (once + more * f) + 1.5 * d * s * Math.sqrt(q) * side * (once + more * (0.19666292 - 0.05439061 * l))
    + 0.375 * d * q * (2 * side * side - 1) * (once + more * (0.14545937 - 0.02910845 * l));
  return [back, (2 / 3 + m + (2 / 3 - m) * down) * (2 / 3 + v + (2 / 3 - v) * up) / (4 / 3 + t) ** 2];
}

/** The share of light from the ground that the air sends down again, for the optical depths used here */
export function backDown(t) {
  const e1 = -0.57721566 + t * (0.99999193 + t * (-0.24991055 + t * (0.05519968 + t * (-0.00976004 + t * 0.00107857)))) - Math.log(t), e3 = (Math.exp(-t) * (1 - t) + t * t * e1) / 2;
  return (3 * t - e3 * (4 + 2 * t) + 2 * Math.exp(-t)) / (4 + 3 * t);
}

// ===================== Files =====================

export const bandPath = (band, time) => scanPath(time, BANDS[band].id);
/** The bucket's list -> the names of the files of these tiles, or null while one is missing */
export const bandFiles = (band, xml, tiles) => scanFiles(xml, BANDS[band].id, tiles);

/** Goes through a stream from its start */
function walk(stream) {
  const from = stream.getReader();
  let at = 0, rest = new Uint8Array(0), done = false;
  const more = async () => { const r = await from.read(); if (r.done) done = true; return r.value; };
  return {
    /** The bytes up to a place, piece by piece; Infinity is the end */
    async *until(end) {
      while (at < end) {
        if (!rest.length) { rest = await more() || rest; if (done) { if (end === Infinity) return; throw new Error("incomplete satellite tile"); } continue; }
        const piece = rest.subarray(0, Math.min(rest.length, end - at));
        rest = rest.subarray(piece.length); at += piece.length;
        yield piece;
      }
    },
    /** The next n bytes, or fewer at the end, without going on */
    async look(n) {
      while (rest.length < n && !done) { const b = await more(); if (b) { const both = new Uint8Array(rest.length + b.length); both.set(rest); both.set(b, rest.length); rest = both; } }
      return rest;
    },
    stop: () => from.cancel().catch(() => {}),
  };
}

async function* inflate(pieces) {
  const z = new DecompressionStream("deflate"), to = z.writable.getWriter(), from = z.readable.getReader();
  (async () => { for await (const p of pieces) await to.write(p); await to.close(); })().catch((e) => to.abort(e)).catch(() => {});
  for (let r; !(r = await from.read()).done;) yield r.value;
}

/** Room for the light of one band in every cell of the lines from..to of an area. The red band has a sum per cell of brightness, the others one per colour. */
export function room(band, name, { from, to }) {
  const { c0, r0, nx, every, fine } = cells(name), size = band === "red" ? every : every * fine, wide = nx * every / size, high = (to - from) * every / size;
  return { band, c0, r0: r0 + from * every, wide, high, points: size * BANDS[band].per, sum: new Float32Array(wide * high) };
}

/**
 * Unpacks a tile while it arrives, and adds the light of each point to its cell of room(). time: ms, that of the scan.
 * A tile is an HDF5 file with 1 or 4 pieces of 1100 x 1100 points. Each is compressed on its own and has two bytes per point: all the low ones, then all the high ones.
 */
export async function readTile(stream, time, tile, to) {
  const file = walk(stream);
  try { await addTile(file, time, tile, to); } catch (e) { file.stop(); throw e; }
}

async function addTile(file, time, tile, { band, c0, r0, wide, high, points, sum }) {
  const { id, per } = BANDS[band], head = (await file.look(HEAD)).subarray(0, HEAD), latin = new TextDecoder("latin1"), view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  // The index of the pieces stands before them: how many there are, then for each its size, the filters left out (none), its first line and column, and where it stands
  const at = latin.decode(head).indexOf("TREE"), u32 = (i) => view.getUint32(at + i, true), pieces = [], bad = () => new Error("unexpected satellite tile");
  if (at < 0 || at + 200 > head.length || u32(4) !== 1 + 0x10000 * (per / 2) ** 2) throw bad();
  for (let o = 24; pieces.length < (per / 2) ** 2; o += 40) {
    const p = { size: u32(o), y: u32(o + 8), x: u32(o + 16), from: u32(o + 32) }, last = pieces.at(-1);
    if ([4, 12, 20, 24, 28, 36].some((i) => u32(o + i)) || p.x % PIECE || p.y % PIECE || p.from < (last ? last.from + last.size : at)) throw bad();
    pieces.push(p);
  }
  const row = NUMBERS.findIndex((r) => r.includes(tile)), left = NUMBERS[row].indexOf(tile) * SIDE * per, top = row * SIDE * per, shift = Math.log2(points), half = PIECE * PIECE;
  const other = []; // what stands between and after the pieces, which tells what they are
  for (const p of pieces) {
    for await (const b of file.until(p.from)) other.push(b.slice());
    // Where the piece starts, in points from the first cell, and the columns and lines of it that lie in a cell
    const x = left + p.x - c0 * per, y = top + p.y - r0 * per, i0 = Math.max(0, -x), i1 = Math.min(PIECE, wide * points - x), j0 = Math.max(0, -y), j1 = Math.min(PIECE, high * points - y);
    if (i0 >= i1 || j0 >= j1) { for await (const b of file.until(p.from + p.size)); continue; }
    let k = 0;
    for await (const b of inflate(file.until(p.from + p.size))) {
      for (let n = 0; n < b.length;) {
        const u = (k + n) % half, i = u % PIECE, j = (u - i) / PIECE, end = Math.min(b.length - n, PIECE - i), first = Math.max(i, i0), stop = Math.min(i + end, i1);
        if (j >= j0 && j < j1 && first < stop) {
          const line = ((y + j) >> shift) * wide, o = n - i;
          if (k + n < half) for (let q = first; q < stop; q++) sum[line + ((x + q) >> shift)] += b[o + q];
          // A little below 0 is darkness; far below, there is no data
          else for (let q = first; q < stop; q++) { const v = b[o + q]; sum[line + ((x + q) >> shift)] += v < 128 ? v * 256 : v === 255 ? -256 : NaN; }
        }
        n += end;
      }
      k += b.length;
    }
    if (k !== half * 2) throw bad();
  }
  for await (const b of file.until(Infinity)) other.push(b.slice());
  const about = new Uint8Array(await new Blob(other).arrayBuffer()), words = latin.decode(about), is = (name) => attribute(new DataView(about.buffer), words, name);
  if (is("product_name") !== id || is("tile_column_offset") !== left || is("tile_row_offset") !== top || is("scale_factor") !== SCALE || is("add_offset") !== 0 || scanTime(is("start_date_time")) !== time) throw bad();
}

// ===================== Colours =====================

const NONE = 0, DARK = 1; // cells without data and without sun; from 2 on, the brightness
const LEVELS = 125, SHADES = 63, SHADE = 110; // steps of the brightness; a colour difference has steps of 1/110, at most 63 to either side of 64
const LOW = [0.07, 0.208]; // cosines of 86 and 78 degrees: between them the correction for the air fades out, as it holds only for a sun that is not too low
const LEAST = 0.1; // with the sun lower than 5.7 degrees, the picture gets darker towards the night
const BRIGHT = [0.2, 1]; // likewise from dark ground to bright clouds, which have less air above them
const EVERY = 16; // cells of colour between two places where sun, satellite and air are worked out; in between, they change evenly
// The green that an eye sees lies between the satellite's green and red, and plants show it as near infrared; the shares are those of Murata and others (2018, doi:10.2151/jmsj.2018-049)
const GREEN = { green: 0.6321, red: 0.2928, near: 0.0751 };
// Thick clouds are white, but come out with 4 % more green and 12 % more blue than red, alike on 7 scans of December 2026
const WHITE = { green: 1 / 1.037, blue: 1 / 1.125 };
// How bright a share of light is shown: dark ground much brighter, clouds little; the curve of NASA's true colour pictures
const TONES = [[0, 0], [25, 90], [55, 140], [100, 175], [255, 255]], STEPS = 4096;
const TONE = Float32Array.from({ length: STEPS + 1 }, (_, i) => { const x = i / STEPS * 255, k = Math.max(1, TONES.findIndex((p) => p[0] >= x)), [a, b] = [TONES[k - 1], TONES[k]]; return (a[1] + (x - a[0]) / (b[0] - a[0]) * (b[1] - a[1])) / 255; });
const tone = (x) => TONE[x <= 0 ? 0 : x >= 1 ? STEPS : Math.round(x * STEPS)];

/**
 * The light of the four bands in the lines from..to of an area, { red, green, blue, near } from readTile() -> { light, blue, red }, a byte per cell each:
 * the brightness of each cell and the colour of `fine` x `fine` of them, as the differences of blue and red from the brightness (YCbCr).
 * time: ms, the start of the scan. The light is divided by the height of the sun, and what the air adds and takes away is worked out for each place.
 * The red band is the only one of 0.5 km, so for Taiwan it gives the brightness within a cell of colour.
 */
export function colours(rooms, name, { from, to }, time) {
  const { c0, r0, nx, every, fine } = cells(name), w = nx / fine, h = (to - from) / fine, step = every * fine;
  const out = { light: new Uint8Array(nx * (to - from)), blue: new Uint8Array(w * h).fill(SHADES + 1), red: new Uint8Array(w * h).fill(SHADES + 1) };
  // At the corners of blocks of EVERY cells: the height of the sun, then for each band what to multiply the light with and what to take off
  const across = Math.ceil(w / EVERY) + 1, many = 1 + 2 * BAND_NAMES.length, down = BAND_NAMES.map((b) => backDown(BANDS[b].air));
  const corners = (j) => {
    const v = new Float64Array(across * many);
    for (let i = 0; i < across; i++) {
      const at = placeAt(c0 - 0.5 + i * EVERY * step, r0 - 0.5 + from * every + j * EVERY * step), sun = sunAt(time + SCAN_MS, ...at), sat = satelliteFrom(...at), m = Math.max(sun[2], 0.03);
      const side = Math.max(-1, Math.min(1, (sun[0] * sat[0] + sun[1] * sat[1]) / Math.sqrt((1 - sun[2] ** 2) * (1 - sat[2] ** 2) || 1)));
      v[i * many] = sun[2];
      BAND_NAMES.forEach((b, k) => {
        const [back, through] = air(m, sat[2], side, BANDS[b].air), clear = Math.exp(-BANDS[b].ozone * (1 / m + 1 / sat[2]));
        v[i * many + 1 + 2 * k] = 1 / (m * clear * through); v[i * many + 2 + 2 * k] = back / through;
      });
    }
    return v;
  };
  const now = new Float64Array(many), unit = BAND_NAMES.map((b) => SCALE / rooms[b].points ** 2), light = BAND_NAMES.map((b) => rooms[b].sum), seen = new Float64Array(4), [R, G, B, N] = BAND_NAMES.map((_, k) => k);
  let above, below = corners(0);
  for (let j = 0; j < h; j++) {
    const t = (j % EVERY + 0.5) / EVERY;
    if (j % EVERY === 0) { above = below; below = corners(j / EVERY + 1); }
    for (let i = 0; i < w; i++) {
      const p = Math.floor(i / EVERY) * many, s = (i % EVERY + 0.5) / EVERY, k = j * w + i, first = j * fine * nx + i * fine;
      for (let f = 0; f < many; f++) now[f] = (above[p + f] * (1 - s) + above[p + many + f] * s) * (1 - t) + (below[p + f] * (1 - s) + below[p + many + f] * s) * t;
      const m = now[0], sunny = m > 0;
      // The red light of the cells within this one, and their mean
      let red = 0;
      for (let y = 0; y < fine; y++) for (let x = 0; x < fine; x++) red += light[R][first + y * nx + x];
      red /= fine * fine;
      const known = red + light[G][k] + light[B][k] + light[N][k];
      if (!sunny || Number.isNaN(known)) { for (let y = 0; y < fine; y++) for (let x = 0; x < fine; x++) out.light[first + y * nx + x] = Number.isNaN(known) ? NONE : DARK; continue; }

      const high = Math.max(m, LEAST), dim = Math.min(1, m / 0.05), low = Math.min(1, Math.max(0, (m - LOW[0]) / (LOW[1] - LOW[0])));
      const share = low * Math.min(1, Math.max(0, 1 - (red * unit[R] / high - BRIGHT[0]) / (BRIGHT[1] - BRIGHT[0])));      // of the correction
      const ground = (b, sum) => { const v = sum * unit[b], x = v * now[1 + 2 * b] - now[2 + 2 * b]; return Math.max(0, (share * x / (1 + x * down[b]) * m / high + (1 - share) * v / high) * dim); };
      for (const b of [G, B, N]) seen[b] = ground(b, light[b][k]);
      const r = seen[R] = ground(R, red), g = (GREEN.green * seen[G] + GREEN.red * r + GREEN.near * seen[N]) * WHITE.green, b = seen[B] * WHITE.blue;
      const [tr, tg, tb] = [tone(r), tone(g), tone(b)], y0 = 0.299 * tr + 0.587 * tg + 0.114 * tb, shade = (d) => SHADES + 1 + Math.max(-SHADES, Math.min(SHADES, Math.round(d * SHADE)));
      out.blue[k] = shade((tb - y0) / 1.772); out.red[k] = shade((tr - y0) / 1.402);
      for (let y = 0; y < fine; y++) for (let x = 0; x < fine; x++) {
        const q = first + y * nx + x, f = fine === 1 ? 1 : Math.max(0.4, Math.min(2.5, (ground(R, light[R][q]) + 0.01) / (r + 0.01)));      // brighter or darker than the mean
        out.light[q] = 2 + Math.round((0.299 * tone(r * f) + 0.587 * tone(g * f) + 0.114 * tone(b * f)) * LEVELS);
      }
    }
  }
  // The bands do not meet to the point: beside small clouds, single cells of 1 km would be purple or green
  if (fine > 1) { out.blue = softened(out.blue, w); out.red = softened(out.red, w); }
  return out;
}

/** Each cell with its eight neighbours, those beside it counting half and those at its corners a quarter; at the edge the cell itself stands for the missing ones */
function softened(v, w) {
  const out = new Uint8Array(v.length), h = v.length / w;
  for (let j = 0, k = 0; j < h; j++) for (let i = 0; i < w; i++, k++) {
    const l = i ? 1 : 0, r = i < w - 1 ? 1 : 0, u = j ? w : 0, d = j < h - 1 ? w : 0;
    out[k] = (4 * v[k] + 2 * (v[k - l] + v[k + r] + v[k - u] + v[k + d]) + v[k - u - l] + v[k - u + r] + v[k + d - l] + v[k + d + r] + 8) >> 4;
  }
  return out;
}

// ===================== What the page gets =====================

const packed = async (parts, how) => new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new CompressionStream(how))).arrayBuffer());

/** Some lines of a picture, compressed for the storage, and back */
export const keepLines = ({ light, blue, red }) => packed([light, blue, red], "deflate");
export async function keptLines(bytes, name, { from, to }) {
  const { nx, fine } = cells(name), b = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer()), n = nx * (to - from), m = n / fine ** 2;
  return { light: b.subarray(0, n), blue: b.subarray(n, n + m), red: b.subarray(n + m) };
}

/** Each byte as its difference from the mean of those to the left and above, which takes less room */
function differences(v, wide) {
  const out = new Uint8Array(v.length);
  for (let k = v.length - 1; k >= 0; k--) { const left = k % wide ? v[k - 1] : 0, up = k >= wide ? v[k - wide] : left; out[k] = v[k] - ((k % wide ? left : up) + up >> 1); }
  return out;
}

/**
 * A picture as the page gets it, compressed: a line of JSON, { time, source, at, r, every, fine, down, nx, ny }, then a byte per cell for the brightness, and one per cell
 * of colour for the difference of blue, then the same for red, each as differences(). rows: all its lines from colours(), in the order of tileRows().
 * down: as in packArea(), counted in points of 2 km from the middle of the first cell. Without rows, the line has no nx, and dark tells whether the sun is down.
 */
export async function packTrue(time, name, rows, dark = false) {
  const { c0, r0, nx, ny, every, fine } = cells(name), { at, r } = TRUE_AREAS[name], half = (1 - every) / 2;
  if (!rows) return packed([JSON.stringify({ time, at, r, every, dark }) + "\n"], "gzip");
  const whole = (part) => { if (rows.length === 1) return rows[0][part]; const v = new Uint8Array(rows.reduce((n, x) => n + x[part].length, 0)); let n = 0; for (const x of rows) { v.set(x[part], n); n += x[part].length; } return v; };
  return packed([JSON.stringify({ time, source: "noaa", at, r, every, fine, down: [MID - c0 + half, MID - r0 + half], nx, ny }) + "\n",
    differences(whole("light"), nx), differences(whole("blue"), nx / fine), differences(whole("red"), nx / fine)], "gzip");
}
