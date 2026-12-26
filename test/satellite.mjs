// Test data: the two satellite sources with what src/clouds.js reads of them. CWA's file (O-A0043-004) from its first value to its end, and NOAA's tiles.
import { deflateSync } from "node:zlib";

const NX = 1928, NY = 1478;

/** An attribute as in the file: the value, 28 bytes about it, then its name */
const attribute = (name, value) => { const b = Buffer.alloc(36); b.writeDoubleBE(value); return Buffer.concat([b, Buffer.from(name + "\0")]); };

/**
 * time: "20261226_1520" (UTC). value(column, line) and set, [[column, line, value]], in °C, null without data.
 * name, scale and offset: of the values; shift: bytes too many before the attributes.
 */
export function satellite({ time, value, set = [], name = "temp_10_4um_nom", scale = 0.0027466658502817154, offset = 250, shift = 0 }) {
  const v = Buffer.alloc(NX * NY * 2), put = (c, r, t) => v.writeInt16BE(t == null ? -32768 : Math.round((t + 273.15 - 250) / 0.0027466658502817154), (r * NX + c) * 2);
  for (let r = 0; r < NY; r++) for (let c = 0; c < NX; c++) put(c, r, value(c, r));
  for (const [c, r, t] of set) put(c, r, t);
  return new Uint8Array(Buffer.concat([v, Buffer.alloc(shift * 100), Buffer.alloc(34), Buffer.from("pixel_elements_along_scan_direction\0"),
    attribute("add_offset", 0), attribute("scale_factor", 1), attribute("add_offset", offset), attribute("scale_factor", scale), Buffer.from(`${name}\0clavrx_H09_${time}_asia.level2.hdf\0`)]));
}

// ===================== NOAA's tiles =====================

const SIDE = 550, TILES = { 7: [1, 1], 8: [2, 1], 9: [3, 1], 10: [4, 1], 16: [1, 2], 17: [2, 2], 18: [3, 2], 19: [4, 2], 26: [1, 3], 27: [2, 3], 28: [3, 3], 29: [4, 3], 36: [1, 4], 37: [2, 4], 38: [3, 4], 39: [4, 4] };
const PRODUCT = "HFD-020-B12-M1C13", NO_DATA = 64460; // as in the points beside the globe

/** An attribute as in the file: the lengths of name, type and shape, then the three and the value, each filled up to 8 bytes; value: a decimal, a BigInt or a text */
function h5(name, value) {
  const full = (b) => Buffer.concat([b, Buffer.alloc(-b.length & 7)]), label = Buffer.from(`${name}\0`), text = typeof value === "string", v = Buffer.alloc(8), head = Buffer.alloc(8), type = Buffer.alloc(text ? 8 : 20);
  if (typeof value === "bigint") v.writeBigInt64LE(value); else if (!text) v.writeDoubleLE(value);
  type[0] = text ? 0x13 : typeof value === "bigint" ? 0x10 : 0x11;
  type.writeUInt32LE(text ? value.length : 8, 4);
  head[0] = 1; [label.length, type.length, 24].forEach((n, i) => head.writeUInt16LE(n, 2 + 2 * i));
  return Buffer.concat([head, full(label), full(type), Buffer.alloc(24), full(text ? Buffer.from(value) : v)]);
}

const pieces = new Map(); // value -> { tile: its packed values }, because packing takes longest
/**
 * A tile of the scan at `time` (ms). value(column, line): °C at a point of the full disk, null without data.
 * The rest differs from a good file: product, start: of the scan, scale, points: how many are packed, entries: of the index.
 */
export function tile(n, { time, value, product = PRODUCT, start, scale = 0.064208984375, points = SIDE * SIDE, entries = 1 }) {
  const [x, y] = TILES[n].map((i) => i * SIDE), kept = pieces.get(value) || {}, d = new Date(time);
  pieces.set(value, kept);
  const piece = kept[`${n} ${points}`] ||= (() => {
    const v = Buffer.alloc(points * 2);
    for (let k = 0; k < points; k++) { const t = value(x + k % SIDE, y + Math.floor(k / SIDE)), q = t == null ? NO_DATA : Math.round((t + 273.15 - 69) / 0.064208984375); v[k] = q & 255; v[points + k] = q >> 8; }
    return deflateSync(v, { level: 1 });
  })();
  const day = Math.floor((time - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5) + 1, scan = start || `${d.getUTCFullYear()}${String(day).padStart(3, "0")}${d.toISOString().slice(11, 19).replaceAll(":", "")}`;
  // The axes have a scale and an offset of their own, before those of the values
  const front = Buffer.concat([h5("add_offset", 153719.9), h5("scale_factor", -55.9)]), index = Buffer.alloc(96), after = Buffer.concat([h5("add_offset", 69), h5("scale_factor", scale)]);
  index.write("TREE"); index[4] = 1; index.writeUInt16LE(entries, 6); index.fill(255, 8, 24);
  index.writeUInt32LE(piece.length, 24); index.writeBigUInt64LE(BigInt(front.length + index.length + after.length), 56);
  return new Uint8Array(Buffer.concat([front, index, after, piece, h5("tile_row_offset", BigInt(y)), h5("tile_column_offset", BigInt(x)), h5("start_date_time", scan), h5("product_name", product)]));
}

/** The names of a scan's tiles in the bucket, those left out by `without` missing, and its answer to a question for them */
export const tileNames = (time, without = []) => Object.keys(TILES).filter((n) => !without.includes(+n)).map((n) => {
  const t = new Date(time).toISOString();
  return `AHI-L2-FLDK-ISatSS/${t.slice(0, 10).replaceAll("-", "/")}/${t.slice(11, 16).replace(":", "")}/OR_${PRODUCT}-T${n.padStart(3, "0")}_GH9_s20263601520000_c2026360153${n.padStart(4, "0")}.nc`;
});
export const tileList = (names) => `<?xml version="1.0"?><ListBucketResult><KeyCount>${names.length}</KeyCount>${names.map((n) => `<Contents><Key>${n}</Key><Size>300000</Size></Contents>`).join("")}</ListBucketResult>`;

/** NOAA's bucket with whole scans at `times` and incomplete ones at `partial` -> its answer (text or bytes) to a request, null for a file it does not have */
export function bucket({ times, partial = [], value }) {
  return (url) => {
    const prefix = url.searchParams.get("prefix"), whole = times.flatMap((t) => tileNames(t)), some = partial.flatMap((t) => tileNames(t, [27]));
    if (prefix) return tileList([...whole, ...some].filter((n) => n.startsWith(prefix)));
    const name = decodeURIComponent(url.pathname.slice(1)), i = whole.indexOf(name);
    return i < 0 ? null : tile(+/-T(\d+)/.exec(name)[1], { time: times[Math.floor(i / 16)], value });
  };
}
