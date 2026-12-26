/** Radar echoes over Taiwan and the sea around it (O-A0059-001): strength in dBZ on a grid of about 1.3 km, every 10 minutes. */

const TOP = 66; // CWA's colour scale ends here
const FIRST = 60; // character of 0 dBZ in the packed text

/**
 * The file's data -> { time, lon, lat, step, nx, ny, v }: time in ms, the position of the first point (TWD67) and the step in degrees.
 * v: the values from west to east, then south to north, as text. Each run of equal values is one character, followed by its length when
 * that is over 1. "<" to "~" are 0 to 66 dBZ, rounded down as on CWA's map, with 66 for everything above; ";" is no echo and ":" no data.
 */
export function readEcho(data) {
  const { datasetInfo: { parameterSet: p }, contents: { content } } = data.cwaopendata.dataset;
  const grid = { time: Date.parse(p.DateTime), lon: Number(p.StartPointLongitude), lat: Number(p.StartPointLatitude), step: Number(p.GridResolution), nx: Number(p.GridDimensionX), ny: Number(p.GridDimensionY) };
  if (Object.values(grid).some((x) => !(x > 0)) || p.Reflectivity !== "dBZ") throw new Error("unexpected radar echo grid");
  let v = "", n = 0, last = -1, run = 0;
  const close = () => { if (run) v += String.fromCharCode(last) + (run > 1 ? run : ""); };
  // One number at a time: split() would make 800,000 strings at once
  for (let from = 0, to; from <= content.length; from = to + 1, n++) {
    to = content.indexOf(",", from);
    if (to < 0) to = content.length;
    const x = Number(content.slice(from, to));
    if (to === from || Number.isNaN(x)) throw new Error("unreadable radar echo");
    // -999: outside the radars' range or removed by CWA's checks. -99: within their range, but no echo. CWA's map leaves values below 0 blank too.
    const code = x <= -999 ? FIRST - 2 : x < 0 ? FIRST - 1 : FIRST + Math.min(Math.floor(x), TOP);
    if (code === last) run++;
    else { close(); last = code; run = 1; }
  }
  close();
  if (n !== grid.nx * grid.ny) throw new Error("incomplete radar echo grid");
  return { ...grid, v };
}
