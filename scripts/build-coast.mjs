// Build the coastlines for the cloud image from Natural Earth's land polygons (public domain, 1:10m, TopoJSON via world-atlas).
// Usage: node scripts/build-coast.mjs <path to land-10m.json> [out-file, default public/geo/coast.json]
// The output is committed, so rerun only when the areas in src/clouds.js change.
import { readFileSync, writeFileSync } from "node:fs";
import { AREAS, halfSides } from "../src/clouds.js";

const [src, out = "public/geo/coast.json"] = process.argv.slice(2);
if (!src) { console.error("Usage: node scripts/build-coast.mjs <land-10m.json> [out-file]"); process.exit(1); }

const UNITS = 200;         // coordinate units per degree of latitude; fewer per degree of longitude, so both have the same length in km
const MARGIN = .3;         // degrees drawn beyond the edges of an area
// How far (km) a line may be off, and the smallest island kept
const DETAIL = { asia: { off: 2.5, least: 12 }, taiwan: { off: .7, least: 4 } };
// Taiwan and its islands: [west, south, east, north]. The closer map draws them from the county files instead.
const OWN = [[120, 21.9, 122.1, 25.4], [119.3, 23.1, 119.75, 23.8], [118.2, 24.35, 118.5, 24.55]];

const { arcs, objects: { land }, transform: { scale, translate } } = JSON.parse(readFileSync(src, "utf8"));
const lines = arcs.map((arc) => { let x = 0, y = 0; return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]); });
const rings = (land.geometries || [land]).flatMap((g) => g.arcs.flat()).map((ring) => ring.flatMap((i, k) => (i < 0 ? lines[~i].toReversed() : lines[i]).slice(k ? 1 : 0)));
const box = (pts) => pts.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);

/** Douglas-Peucker: leaves out points that are less than `off` from the line without them */
function simplify(pts, off) {
  if (pts.length < 3) return pts;
  const [ax, ay] = pts[0], [bx, by] = pts.at(-1), dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  let far = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i], k = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0, d = Math.hypot(ax + k * dx - x, ay + k * dy - y);
    if (d > far) [far, at] = [d, i];
  }
  return far <= off ? [pts[0], pts.at(-1)] : [...simplify(pts.slice(0, at + 1), off).slice(0, -1), ...simplify(pts.slice(at), off)];
}

const mid = AREAS.asia.at, p = [UNITS * Math.cos(mid[0] * Math.PI / 180), 0, -UNITS, 0], perKm = UNITS / 110.6;
p[1] = -mid[1] * p[0]; p[3] = mid[0] * UNITS;
const result = { p: p.map((v) => Math.round(v * 100) / 100) };
for (const [name, area] of Object.entries(AREAS)) {
  const { off, least } = DETAIL[name], [lat, lon] = area.at, [y, x] = halfSides(area).map((v) => v + MARGIN), [w, s, e, n] = [lon - x, lat - y, lon + x, lat + y];
  let d = "";
  for (const ring of rings) {
    const [x0, y0, x1, y1] = box(ring);
    if (x1 < w || x0 > e || y1 < s || y0 > n || Math.max((x1 - x0) * p[0], (y1 - y0) * UNITS) < least * perKm) continue;
    if (name === "taiwan" && OWN.some(([a, b, c, f]) => (x0 + x1) / 2 > a && (x0 + x1) / 2 < c && (y0 + y1) / 2 > b && (y0 + y1) / 2 < f)) continue;
    // The parts inside the box, each as a line of its own
    const parts = [[]];
    for (const [x, y] of ring) { if (x >= w && x <= e && y >= s && y <= n) parts.at(-1).push([x * p[0] + p[1], y * p[2] + p[3]]); else if (parts.at(-1).length) parts.push([]); }
    for (const part of parts) {
      if (part.length < 2) continue;
      const pts = simplify(part, off * perKm).map((q) => q.map(Math.round));
      d += `M${pts[0].join(" ")}l` + pts.slice(1).map(([x, y], i) => `${x - pts[i][0]} ${y - pts[i][1]}`).join(" ").replace(/ -/g, "-");
    }
  }
  result[name] = d;
}
writeFileSync(out, JSON.stringify(result));
console.log(`${out}: ${Object.entries(result).map(([k, v]) => `${k} ${v.length}`).join(", ")}`);
