// Small GRIB2 files like those of CWA's models, built from the format's description rather than from the code that reads them.
const REGION = { nx: 1158, ny: 673 }, GLOBE = { nx: 1440, ny: 721 };

/** One section: its length and number, then { offset: [bytes, value] } counted from its start */
function section(n, size, fields) {
  const out = new Uint8Array(size), view = new DataView(out.buffer);
  view.setUint32(0, size); view.setUint8(4, n);
  for (const [at, [bytes, v]] of Object.entries(fields)) ({ 1: () => view.setUint8(+at, v), 2: () => view.setUint16(+at, v), 4: () => view.setUint32(+at, v), f: () => view.setFloat32(+at, v) })[bytes]();
  return out;
}

/** The rain from hour `from` to hour `to` after the run started, or what `product` (section 4) says; the values are packed as sections 5 and 7 */
function message({ run, from = 0, to, grid, packing, values, product = section(4, 58, { 7: [2, 8], 9: [1, 1], 10: [1, 8], 18: [4, from], 41: [1, 1], 46: [1, 1], 48: [1, 1], 49: [4, to - from] }) }) {
  const d = new Date(run), parts = [
    section(1, 21, { 12: [2, d.getUTCFullYear()], 14: [1, d.getUTCMonth() + 1], 15: [1, d.getUTCDate()], 16: [1, d.getUTCHours()] }),
    grid,
    product,
    packing,
    section(6, 6, { 5: [1, 255] }),
    section(7, 5 + values.length, {}),
  ];
  parts.at(-1).set(values, 5);
  const size = 16 + parts.reduce((n, p) => n + p.length, 0) + 4, out = new Uint8Array(size);
  out.set(new TextEncoder().encode("GRIB")); out[7] = 2; new DataView(out.buffer).setUint32(12, size);
  let at = 16; for (const p of parts) { out.set(p, at); at += p.length; }
  out.set(new TextEncoder().encode("7777"), at);
  return out;
}

/** Regional model: value(x, y) in mm, y from the south. grid and packing: fields to change. least: packed as 0, so that lower values cannot be told */
export function region({ run, hour, value, grid = {}, packing = {}, from = 0, least = 0, product }) {
  const { nx, ny } = REGION, values = new Uint8Array(nx * ny * 3);
  for (let y = 0, i = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const v = Math.round((value(x, y) - least) * 1000); values[i++] = v >> 16; values[i++] = v >> 8; values[i++] = v; }
  return message({ run, from, to: hour, values, product,
    grid: section(3, 81, { 12: [2, 30], 30: [4, nx], 34: [4, ny], 38: [4, 14022240], 42: [4, 105250000], 47: [4, 10e6], 51: [4, 120e6], 55: [4, 3e6], 59: [4, 3e6], 64: [1, 64], 65: [4, 10e6], 69: [4, 40e6], ...grid }),
    packing: section(5, 21, { 5: [4, nx * ny], 11: ["f", least * 1000], 17: [2, 3], 19: [1, 24], ...packing }) });
}

/** Regional model: a part of the wind 10 m above the ground in m/s, 0: towards the east, 1: towards the north. field: fields of its description to change. */
export const wind = ({ hour, part, field = {}, ...more }) => region({ ...more, hour, least: -60, product: section(4, 34, { 9: [1, 2], 10: [1, 2 + part], 17: [1, 1], 18: [4, hour], 22: [1, 103], 24: [4, 10], 28: [1, 255], ...field }) });

/** Global model: value(x, y) in mm, y from the north, packed in groups of one row as differences of the first or second order */
export function globe({ run, hour, value, order = 2, packing = {}, from = 0 }) {
  const { nx, ny } = GLOBE, all = nx * ny, v = new Int32Array(all), diff = new Int32Array(all);
  for (let i = 0; i < all; i++) v[i] = Math.round(value(i % nx, Math.floor(i / nx)) * 16);
  let least = Infinity;
  for (let i = order; i < all; i++) { diff[i] = order === 2 ? v[i] - 2 * v[i - 1] + v[i - 2] : v[i] - v[i - 1]; least = Math.min(least, diff[i]); }
  for (let i = 0; i < all; i++) diff[i] = i < order ? 0 : diff[i] - least;
  const refs = [], widths = [];
  for (let y = 0; y < ny; y++) {
    const row = diff.subarray(y * nx, (y + 1) * nx), low = row.reduce((a, b) => Math.min(a, b)), high = row.reduce((a, b) => Math.max(a, b));
    refs.push(low); widths.push(high === low ? 0 : 32 - Math.clz32(high - low));
  }
  const bytes = []; let held = 0, used = 0;
  const put = (x, bits) => { for (let b = bits - 1; b >= 0; b--) { held = held * 2 + (Math.floor(x / 2 ** b) % 2); if (++used === 8) { bytes.push(held); held = used = 0; } } };
  const align = () => { while (used) put(0, 1); };
  for (let i = 0; i < order; i++) put(v[i], 16);
  put(least < 0 ? 1 : 0, 1); put(Math.abs(least), 15);
  for (const x of refs) put(x, 16); align();
  for (const x of widths) put(x, 5); align();
  for (let y = 0; y < ny; y++) put(0, 1); align(); // every group has the reference length
  for (let i = 0; i < all; i++) { const y = Math.floor(i / nx); if (widths[y]) put(diff[i] - refs[y], widths[y]); }
  align();
  return message({ run, from, to: hour, values: Uint8Array.from(bytes),
    grid: section(3, 72, { 12: [2, 0], 30: [4, nx], 34: [4, ny], 46: [4, 90e6], 50: [4, 0], 63: [4, 250000], 67: [4, 250000] }),
    // 0x8004: times 2 to the power of -4
    packing: section(5, 49, { 5: [4, all], 9: [2, 3], 15: [2, 0x8004], 19: [1, 16], 21: [1, 1], 31: [4, ny], 36: [1, 5], 37: [4, nx], 41: [1, 1], 42: [4, nx], 46: [1, 1], 47: [1, order], 48: [1, 2], ...packing }) });
}

/** The description that comes with a file */
export const about = (run) => ({ cwaopendata: { dataset: { datasetInfo: { InitialTime: new Date(run).toISOString().replace(/\D/g, "").slice(0, 12) } } } });
