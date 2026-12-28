/**
 * Infrared cloud picture: brightness temperatures of Himawari-9's channel 13 (10.4 micrometres), on the satellite's own grid of about
 * 2 km, every 10 minutes. A brightness temperature is worked out from the infrared light that reaches the satellite. It is that of the
 * cloud tops, or of the ground or sea where there is no cloud, and not the air temperature.
 *
 * The same scan comes from two sources, and both give the same values (compared on 2026-12-27, see README.md):
 *  - noaa: NOAA's public copy of the data of JMA, the satellite's owner (AHI-L2-FLDK-ISatSS), some 15 minutes after the scan. The full
 *          disk is cut into 88 tiles of about 300 KB, HDF5 files with the values as one compressed piece. 16 of them hold both areas.
 *  - cwa:  CWA's O-A0043-004, some 50 minutes after the scan. One HDF4 file of 28.5 MB, uncompressed: latitudes, longitudes, the values,
 *          then the attributes. Reading from the first value on is enough, because the places follow from the satellite's projection.
 *
 * Columns and lines are counted in the full disk, 5500 x 5500 points, whichever the source.
 */

export const RAD = Math.PI / 180;
// JMA's projection for 2 km data: the longitude below the satellite, points per radian, and the point where it looks straight down
export const SUB = 140.7, PER_RAD = 20466275 / 65536 / RAD, MID = 2749.5;
const ZERO = 110; // of the packed values: 1 is -109 °C, 110 is 0 °C
const KELVIN = 273.15;

/** What the page gets: the square of 2r km around `at`, [lat, lon], with every point or every second one in both directions. All its views but East Asia are cut out of taiwan. */
export const AREAS = { asia: { at: [25, 123], r: 1640, every: 2 }, taiwan: { at: [23.7, 120.9], r: 450, every: 1 } };
/** Half the sides of an area in degrees: [lat, lon] */
export const halfSides = ({ at: [lat], r }) => [r / 110.6, r / (111.3 * Math.cos(lat * RAD))];

/** A place -> [column, line] of the full disk, as fractions */
export function gridPoint(lat, lon) {
  const c = Math.atan(0.993305616 * Math.tan(lat * RAD)), r = 6356.7523 / Math.sqrt(1 - 0.00669438444 * Math.cos(c) ** 2), l = (lon - SUB) * RAD;
  const x = 42164 - r * Math.cos(c) * Math.cos(l), y = r * Math.cos(c) * Math.sin(l), z = r * Math.sin(c);
  return [MID + PER_RAD * Math.atan2(y, x), MID - PER_RAD * Math.asin(z / Math.hypot(x, y, z))];
}

/** The part of the disk that holds an area: its first column and line, and how many points it gives in each direction */
export function cut(area) {
  const { at: [lat, lon], every } = area, [h, w] = halfSides(area), edge = [];
  for (let i = -20, k = -1; i <= 20; k = ++i / 20) edge.push(gridPoint(lat + h, lon + k * w), gridPoint(lat - h, lon + k * w), gridPoint(lat + k * h, lon - w), gridPoint(lat + k * h, lon + w));
  const [c0, c1, r0, r1] = [0, 1].flatMap((i) => { const v = edge.map((p) => p[i]); return [Math.floor(Math.min(...v)) - every, Math.ceil(Math.max(...v)) + every]; });
  return { c0, r0, nx: Math.floor((c1 - c0) / every) + 1, ny: Math.floor((r1 - r0) / every) + 1 };
}

// ===================== CWA's file =====================

export const CLOUDS = "O-A0043-004";
const NX = 1928, NY = 1478, LEFT = 792, TOP = 800; // its points and lines, and the first of each in the full disk
const FROM = 22799174; // the byte where the values start
export const CLOUD_RANGE = `bytes=${FROM}-`;

/** The file from its first value on -> { time (ms), value(column, line) in °C, NaN without data } */
export function readCwa(part) {
  const size = NX * NY * 2, tail = new TextDecoder("latin1").decode(part.subarray(size)), view = new DataView(part.buffer, part.byteOffset, part.byteLength);
  // An attribute's value stands in the 8 bytes that end 28 bytes before its name; the last such name belongs to the values
  const number = (name) => { const at = tail.lastIndexOf(name); return at < 36 ? NaN : view.getFloat64(size + at - 36); };
  const scale = number("scale_factor"), offset = number("add_offset"), t = /clavrx_H\d\d_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)_/.exec(tail);
  // The first attribute stands right behind the last value, so with it there the values start where they should
  if (tail.slice(0, 100).indexOf("pixel_elements_along_scan_direction") < 0 || !tail.includes("temp_10_4um_nom") || !t || !(scale > 0 && scale < 0.1 && offset > 100 && offset < 400)) throw new Error("unexpected satellite file");
  return {
    time: Date.UTC(t[1], t[2] - 1, t[3], t[4], t[5]),
    value(c, r) {
      const x = c - LEFT, y = r - TOP, n = x < 0 || x >= NX || y < 0 || y >= NY ? -32768 : view.getInt16((y * NX + x) * 2);
      return n === -32768 ? NaN : n * scale + offset - KELVIN;
    },
  };
}

// ===================== NOAA's tiles =====================

export const SIDE = 550; // points and lines of a tile, 2 km each
const START = 550, WIDE = 2200; // the first column and line, and the width and height, of the 16 tiles together
const TILES = [7, 8, 9, 10, 16, 17, 18, 19, 26, 27, 28, 29, 36, 37, 38, 39];
const PRODUCT = "HFD-020-B12-M1C13"; // full disk, 2 km, channel 13

/** The start of the names of a scan's files; time: ms, on the 10 minutes */
export const scanPath = (time, product = PRODUCT) => `AHI-L2-FLDK-ISatSS/${new Date(time).toISOString().replace(/^(\d+)-(\d+)-(\d+)T(\d+):(\d+).*/, "$1/$2/$3/$4$5")}/OR_${product}-T`;

/** The bucket's list of the files whose names start like that -> the names of the tiles asked for, or null while one is missing. The names also hold when each tile was made, so they cannot be told in advance. */
export function scanFiles(xml, product = PRODUCT, tiles = TILES) {
  const names = {};
  for (const [, name, tile] of xml.matchAll(new RegExp(`<Key>(AHI-L2-FLDK-ISatSS/[\\d/]+/OR_${product}-T(\\d{3})_GH\\d_s\\d+_c\\d+\\.nc)</Key>`, "g"))) names[+tile] = name;
  return tiles.every((n) => names[n]) ? tiles.map((n) => names[n]) : null;
}

/** An attribute of an HDF5 file, whose content also comes as text. The lengths of its name, type and shape stand before the name, each filled up to 8 bytes; then comes the value. The last one of that name counts. */
export function attribute(view, text, name) {
  const at = text.lastIndexOf(`${name}\0`), u16 = (i) => view.getUint16(i, true), full = (n) => (n + 7) & -8;
  if (at < 8 || view.getUint8(at - 8) !== 1 || u16(at - 6) !== name.length + 1) return undefined;
  const type = at + full(name.length + 1), from = type + full(u16(at - 4)) + full(u16(at - 2)), kind = view.getUint8(type) & 15, size = view.getUint32(type + 4, true);
  if (kind === 3) return text.slice(from, from + size).replace(/\0.*/s, "");
  return size !== 8 ? undefined : kind === 1 ? view.getFloat64(from, true) : Number(view.getBigInt64(from, true));
}

/** "2026361040000", the year, day of the year, hours, minutes and seconds in UTC -> ms; NaN for anything else */
export function scanTime(text) {
  const [, year, day, h, m, s] = /^(\d{4})(\d{3})(\d\d)(\d\d)(\d\d)$/.exec(text) || [];
  return Date.UTC(year, 0, day, h, m, s);
}

/** The 16 tiles of one scan, or an async iterator of them, which need not hold those already read -> the same as readCwa(), but only for the points of the areas */
export async function readNoaa(files) {
  // The packed numbers, 0 without data, as temperatures would take twice the memory, for the part of the disk that holds the areas; and the scale and offset of each tile
  const { c0, r0, nx, ny } = cut(AREAS.asia), { every } = AREAS.asia, wide = nx * every, high = ny * every, all = new Uint16Array(wide * high), scales = [], offsets = [], tileAt = (x, y) => Math.floor(y / SIDE) * (WIDE / SIDE) + Math.floor(x / SIDE);
  let scan;
  for await (const b of files) {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength), text = new TextDecoder("latin1").decode(b), is = (name) => attribute(view, text, name);
    const x = is("tile_column_offset") - START, y = is("tile_row_offset") - START, scale = is("scale_factor"), offset = is("add_offset"), start = is("start_date_time");
    // The index of the values, which stands before them: a tree with a single entry, so they are one piece. Its size, then the filters left out (none), where the piece belongs (the first point) and where it stands.
    const at = text.indexOf("TREE"), u32 = (i) => view.getUint32(at + i, true);
    const good = is("product_name") === PRODUCT && scanTime(start) > 0 && (scan ||= start) === start && scale > 0 && scale < 0.1 && offset > 0 && offset < 200
      && [x, y].every((p) => p >= 0 && p < WIDE && p % SIDE === 0) && at > 0 && at + 64 < b.length && u32(4) === 0x10001 && [28, 32, 36, 40, 44, 60].every((i) => !u32(i));
    if (!good) throw new Error("unexpected satellite tile");
    const from = u32(56), piece = new Blob([b.subarray(from, from + u32(24))]).stream().pipeThrough(new DecompressionStream("deflate"));
    // Two bytes per point, all the low ones before all the high ones
    const v = new Uint8Array(await new Response(piece).arrayBuffer()), n = SIDE * SIDE;
    if (v.length !== n * 2) throw new Error("unexpected satellite tile");
    for (let j = 0, k = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++, k++) {
      const packed = v[k] | v[n + k] << 8, t = packed * scale + offset;
      // Points without data have a value far above any temperature
      const c = START + x + i - c0, r = START + y + j - r0;
      if (t > 150 && t < 350 && c >= 0 && c < wide && r >= 0 && r < high) all[r * wide + c] = packed;
    }
    scales[tileAt(x, y)] = scale; offsets[tileAt(x, y)] = offset - KELVIN;
  }
  if (Object.keys(scales).length !== TILES.length) throw new Error("incomplete satellite scan");
  return {
    time: scanTime(scan),
    value(c, r) {
      const x = c - c0, y = r - r0, packed = x < 0 || x >= wide || y < 0 || y >= high ? 0 : all[y * wide + x], n = tileAt(c - START, r - START);
      return packed ? packed * scales[n] + offsets[n] : NaN;
    },
  };
}

// ===================== What the page gets =====================

/**
 * The areas of a picture from readCwa() or readNoaa() -> { name: { min, v } }.
 * v: a byte per point of cut(), line by line from the north-west: the whole degrees Celsius + 110, or 0 without data. The points stay
 * where the satellite has them, so the page can draw them in their own shape. min: the lowest of all values in the area, also those
 * between its points, in °C.
 */
export function cutAreas(value, areas = AREAS) {
  const out = {};
  for (const [name, area] of Object.entries(areas)) {
    const { at: [lat, lon], every } = area, { c0, r0, nx, ny } = cut(area), v = new Uint8Array(nx * ny);
    for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
      const t = value(c0 + i * every, r0 + j * every);
      if (!Number.isNaN(t)) v[k] = Math.max(1, Math.min(255, Math.round(t) + ZERO));
    }
    // The part of the disk is larger than the area, so the lowest value is looked for from place to place. Places are at most 2 points apart, so with its neighbours every value is seen.
    const [h, w] = halfSides(area), step = 0.02 * every;
    let min = Infinity;
    for (let y = lat + h; y >= lat - h; y -= step) for (let x = lon - w; x <= lon + w; x += step) {
      const [c, r] = gridPoint(y, x).map(Math.round);
      for (let b = r - 1; b <= r + 1; b++) for (let a = c - 1; a <= c + 1; a++) { const t = value(a, b); if (t < min) min = t; }
    }
    out[name] = { min: min === Infinity ? null : Math.round(min * 10) / 10, v };
  }
  return out;
}

/**
 * One area as the page gets it, compressed: a line of JSON, { time, source, min, at, r, every, down, nx, ny }, then the bytes of v.
 * down: the point where the satellite looks straight down, counted from the first one given: [column, line].
 * Without a picture of that time, picked is null and the line holds only { time, at, r, every }.
 */
export async function packArea(time, source, name, picked) {
  const { c0, r0, nx, ny } = cut(AREAS[name]), more = picked && { source, min: picked.min, down: [MID - c0, MID - r0], nx, ny };
  const head = new TextEncoder().encode(JSON.stringify({ time, ...AREAS[name], ...more }) + "\n");
  return new Uint8Array(await new Response(new Blob([head, ...(picked ? [picked.v] : [])]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
