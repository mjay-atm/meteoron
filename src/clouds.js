/**
 * Infrared cloud picture: brightness temperatures of Himawari-9's channel 13 (10.4 micrometres, O-A0043-004), on the satellite's own
 * grid of about 2 km, every 10 minutes. A brightness temperature is worked out from the infrared light that reaches the satellite. It
 * is that of the cloud tops, or of the ground or sea where there is no cloud, and not the air temperature.
 *
 * CWA's file is HDF4, 28.5 MB and uncompressed: latitudes, longitudes, the values, then the attributes. Reading from the first value
 * to the end of the file is enough, because the places follow from the satellite's projection.
 */

const NX = 1928, NY = 1478, FROM = 22799174; // points, lines, and the file's byte where the values start
const RAD = Math.PI / 180;
// JMA's projection for 2 km data (sub-satellite longitude; points per radian) and where the satellite looks straight down in this file.
// Checked on 2026-12-26: the file's own coordinates are within 0.3 points of it.
const SUB = 140.7, PER_RAD = 20466275 / 65536 / RAD, COL = 1957.5, ROW = 1949.5;
const ZERO = 110; // of the packed values: 1 is -109 °C, 110 is 0 °C

export const CLOUDS = "O-A0043-004";
export const CLOUD_RANGE = `bytes=${FROM}-`;

/** What the page gets: the square of 2r km around `at`, [lat, lon], with every point or every second one in both directions. All its views but East Asia are cut out of taiwan. */
export const AREAS = { asia: { at: [25, 123], r: 1640, every: 2 }, taiwan: { at: [23.7, 120.9], r: 450, every: 1 } };
/** Half the sides of an area in degrees: [lat, lon] */
export const halfSides = ({ at: [lat], r }) => [r / 110.6, r / (111.3 * Math.cos(lat * RAD))];

/** A place -> [column, line] in the file, as fractions */
export function gridPoint(lat, lon) {
  const c = Math.atan(0.993305616 * Math.tan(lat * RAD)), r = 6356.7523 / Math.sqrt(1 - 0.00669438444 * Math.cos(c) ** 2), l = (lon - SUB) * RAD;
  const x = 42164 - r * Math.cos(c) * Math.cos(l), y = r * Math.cos(c) * Math.sin(l), z = r * Math.sin(c);
  return [COL + PER_RAD * Math.atan2(y, x), ROW - PER_RAD * Math.asin(z / Math.hypot(x, y, z))];
}

/** The part of the file that holds an area: its first column and line, and how many points it gives in each direction */
export function cut(area) {
  const { at: [lat, lon], every } = area, [h, w] = halfSides(area), edge = [];
  for (let i = -20, k = -1; i <= 20; k = ++i / 20) edge.push(gridPoint(lat + h, lon + k * w), gridPoint(lat - h, lon + k * w), gridPoint(lat + k * h, lon - w), gridPoint(lat + k * h, lon + w));
  const [c0, c1, r0, r1] = [0, 1].flatMap((i) => { const v = edge.map((p) => p[i]); return [Math.max(0, Math.floor(Math.min(...v)) - every), Math.min((i ? NY : NX) - 1, Math.ceil(Math.max(...v)) + every)]; });
  return { c0, r0, nx: Math.floor((c1 - c0) / every) + 1, ny: Math.floor((r1 - r0) / every) + 1 };
}

/**
 * The file from its first value on -> { time (ms), areas: { name: { min, v } } }.
 * v: a byte per point of cut(), line by line from the north-west: the whole degrees Celsius + 110, or 0 without data. The points stay
 * where the satellite has them, so the page can draw them in their own shape. min: the lowest of all values in the area, also those
 * between its points, in °C.
 */
export function readClouds(part, areas = AREAS) {
  const size = NX * NY * 2, tail = new TextDecoder("latin1").decode(part.subarray(size)), view = new DataView(part.buffer, part.byteOffset, part.byteLength);
  // An attribute's value stands in the 8 bytes that end 28 bytes before its name; the last such name belongs to the values
  const number = (name) => { const at = tail.lastIndexOf(name); return at < 36 ? NaN : view.getFloat64(size + at - 36); };
  const scale = number("scale_factor"), offset = number("add_offset"), t = /clavrx_H\d\d_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)_/.exec(tail);
  // The first attribute stands right behind the last value, so with it there the values start where they should
  if (tail.slice(0, 100).indexOf("pixel_elements_along_scan_direction") < 0 || !tail.includes("temp_10_4um_nom") || !t || !(scale > 0 && scale < 0.1 && offset > 100 && offset < 400)) throw new Error("unexpected satellite file");
  const time = Date.UTC(t[1], t[2] - 1, t[3], t[4], t[5]), value = (c, r) => view.getInt16((r * NX + c) * 2), out = {};
  for (const [name, area] of Object.entries(areas)) {
    const { at: [lat, lon], every } = area, { c0, r0, nx, ny } = cut(area), v = new Uint8Array(nx * ny);
    for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) {
      const n = value(c0 + i * every, r0 + j * every);
      if (n !== -32768) v[k] = Math.max(1, Math.min(255, Math.round(n * scale + offset - 273.15) + ZERO));
    }
    // The part of the file is larger than the area, so the lowest value is looked for from place to place. Places are at most 2 points apart, so with its neighbours every value is seen.
    const [h, w] = halfSides(area), step = 0.02 * every;
    let min = Infinity;
    for (let y = lat + h; y >= lat - h; y -= step) for (let x = lon - w; x <= lon + w; x += step) {
      const [c, r] = gridPoint(y, x).map(Math.round);
      for (let b = Math.max(0, r - 1); b <= Math.min(NY - 1, r + 1); b++) for (let a = Math.max(0, c - 1); a <= Math.min(NX - 1, c + 1); a++) { const n = value(a, b); if (n !== -32768 && n < min) min = n; }
    }
    out[name] = { min: min === Infinity ? null : Math.round((min * scale + offset - 273.15) * 10) / 10, v };
  }
  return { time, areas: out };
}

/**
 * One area as the page gets it, compressed: a line of JSON, { time, min, at, r, every, down, nx, ny }, then the bytes of v.
 * down: the point of the file, counted from the first one given, where the satellite looks straight down: [column, line].
 */
export async function packArea(time, name, { min, v }) {
  const { c0, r0, nx, ny } = cut(AREAS[name]);
  const head = new TextEncoder().encode(JSON.stringify({ time, min, ...AREAS[name], down: [COL - c0, ROW - r0], nx, ny }) + "\n");
  return new Uint8Array(await new Response(new Blob([head, v]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}
