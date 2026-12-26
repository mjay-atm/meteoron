// Test data: CWA's satellite file (O-A0043-004) from its first value to its end, with the attributes that src/clouds.js reads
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
