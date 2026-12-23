// Build a small map file per county from the MOI township boundaries (TopoJSON via taiwan-atlas).
// Usage: node scripts/build-geo.mjs <path to towns-10t.json> [out-dir, default public/geo]
// Needs topojson-client, topojson-simplify and polylabel@1 (only for this script; not the page or Worker).
// The output is committed, so rerun only when the boundary data changes.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const modDir = process.env.GEO_TOOLS ? join(process.env.GEO_TOOLS, "node_modules") : undefined;
const req = (m) => require(modDir ? require.resolve(m, { paths: [modDir] }) : m);
const topojson = req("topojson-client");
const simplify = req("topojson-simplify");
const polylabel = req("polylabel");

const [src, outDir = "public/geo"] = process.argv.slice(2);
if (!src) { console.error("用法：node scripts/build-geo.mjs <towns-10t.json> [輸出資料夾]"); process.exit(1); }
const topo = JSON.parse(readFileSync(src, "utf8"));
const fix = (s) => String(s).replace(/台/g, "臺");

const W = 1000;            // map width (coordinate units)
const MAX_H = 1300;        // max map height
const NEAR_KM = 150;       // drop islands farther than this from the county mainland (e.g. Dongsha, Nansha, Diaoyutai)
const ISLAND_KM = 15;      // drop a township's outlying islets farther than this from its main part
const INSET_KM = 40;       // a township farther than this from all others goes in a corner inset
const IN_PLACE = new Set(["蘭嶼鄉"]); // islands kept in place (an inset would cover the Taitung coast)

const geoms = topo.objects.towns.geometries;
const byCounty = new Map();
for (const g of geoms) {
  const c = fix(g.properties.COUNTYNAME);
  if (!byCounty.has(c)) byCounty.set(c, { id: g.properties.COUNTYID, list: [] });
  byCounty.get(c).list.push(g);
}

const km = (a, b) => {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const ringArea = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s / 2); };
const bbox = (pts) => { let a = [Infinity, Infinity, -Infinity, -Infinity]; for (const [x, y] of pts) { a[0] = Math.min(a[0], x); a[1] = Math.min(a[1], y); a[2] = Math.max(a[2], x); a[3] = Math.max(a[3], y); } return a; };
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
// Shortest distance between two outlines (km, approximate)
const boxKm = (a, b) => {
  const lon = Math.max(0, a[0] - b[2], b[0] - a[2]), lat = Math.max(0, a[1] - b[3], b[1] - a[3]);
  const mid = (a[1] + a[3] + b[1] + b[3]) / 4;
  return Math.hypot(lon * 111.32 * Math.cos(mid * Math.PI / 180), lat * 110.57);
};

mkdirSync(outDir, { recursive: true });
const index = {};
for (const [county, { id, list }] of byCounty) {
  // Keep this county's townships, then simplify by county size (shared borders simplify together, so no gaps)
  const sub = { ...topo, objects: { towns: { type: "GeometryCollection", geometries: list } } };
  const pre = simplify.presimplify(sub);
  const fc0 = topojson.feature(pre, pre.objects.towns);
  const all = fc0.features.flatMap((f) => (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates));
  const biggest = all.reduce((a, p) => (ringArea(p[0]) > ringArea(a[0]) ? p : a));
  const ref = center(bbox(biggest[0]));
  const near = all.filter((p) => km(center(bbox(p[0])), ref) < NEAR_KM);
  const nb = bbox(near.flatMap((p) => p[0]));
  const span = Math.max(nb[2] - nb[0], nb[3] - nb[1]);
  const simp = simplify.simplify(pre, (span * 0.0025) ** 2);
  const fc = topojson.feature(simp, simp.objects.towns);

  const towns = fc.features.map((f) => {
    const polys = (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates)
      .filter((p) => km(center(bbox(p[0])), ref) < NEAR_KM && p[0].length >= 4);
    const main = polys.reduce((a, p) => (!a || ringArea(p[0]) > ringArea(a[0]) ? p : a), null);
    const mb = bbox(main[0]);
    const keep = polys.filter((p) => p === main || boxKm(bbox(p[0]), mb) < ISLAND_KM);
    return { f, main, mb, keep };
  });
  // Townships far from the rest (e.g. Wuqiu in Kinmen) go in a corner inset
  for (const t of towns) {
    const others = towns.filter((o) => o !== t);
    t.inset = !IN_PLACE.has(fix(t.f.properties.TOWNNAME)) && others.length > 0 && Math.min(...others.map((o) => boxKm(o.mb, t.mb))) > INSET_KM;
  }
  const core = towns.filter((t) => !t.inset);
  const cb = bbox(core.flatMap((t) => t.keep.flatMap((p) => p[0])));
  const lat0 = (cb[1] + cb[3]) / 2, kx = Math.cos(lat0 * Math.PI / 180);
  let scale = W / ((cb[2] - cb[0]) * kx);
  if ((cb[3] - cb[1]) * scale > MAX_H) scale = MAX_H / (cb[3] - cb[1]);
  const width = Math.round((cb[2] - cb[0]) * kx * scale), height = Math.round((cb[3] - cb[1]) * scale);
  const PAD = 24;
  // [a, b, c, d]: x = a * lon + b, y = c * lat + d. Saved in the file so the page can place weather stations.
  const linear = (ox, oy, dx = 0, dy = 0) => [kx * scale, PAD + dx - ox * kx * scale, -scale, PAD + dy + oy * scale].map((v) => Math.round(v * 100) / 100);
  const proj = (ox, oy) => ([lon, lat]) => [Math.round((lon - ox) * kx * scale) + PAD, Math.round((oy - lat) * scale) + PAD];

  const out = [];
  let insetY = PAD;
  for (const t of towns) {
    let P, frame = null, own = null;
    if (!t.inset) P = proj(cb[0], cb[3]);
    else {
      const ib = bbox(t.keep.flatMap((p) => p[0]));
      const iw = (ib[2] - ib[0]) * kx * scale, ih = (ib[3] - ib[1]) * scale;
      const ox = width + PAD - iw - 16, oy = insetY + 16;
      const base = proj(ib[0], ib[3]);
      P = (pt) => { const [x, y] = base(pt); return [x - PAD + Math.round(ox), y - PAD + Math.round(oy)]; };
      own = linear(ib[0], ib[3], Math.round(ox) - PAD, Math.round(oy) - PAD);
      frame = [Math.round(ox - 12), Math.round(oy - 12), Math.round(iw + 24), Math.round(ih + 24)];
      insetY += ih + 40;
    }
    let d = "";
    for (const poly of t.keep) {
      for (const ring of poly) {
        const pts = ring.map(P);
        let [px, py] = pts[0];
        d += `M${px} ${py}`;
        let seg = "";
        for (let i = 1; i < pts.length - 1; i++) {
          const dx = pts[i][0] - px, dy = pts[i][1] - py;
          if (!dx && !dy) continue;
          seg += (seg ? " " : "l") + `${dx} ${dy}`;
          px = pts[i][0]; py = pts[i][1];
        }
        d += seg + "z";
      }
    }
    const lab = polylabel(t.main.map((r) => r.map(P)), 1);
    const p = t.f.properties;
    const town = { n: fix(p.TOWNNAME), c: p.TOWNCODE, d, x: Math.round(lab[0]), y: Math.round(lab[1]), r: Math.round(lab.distance) };
    if (frame) { town.f = frame; town.p = own; }
    out.push(town);
  }
  const doc = { county, w: width + PAD * 2, h: height + PAD * 2, p: linear(cb[0], cb[3]), towns: out };
  writeFileSync(join(outDir, `${id}.json`), JSON.stringify(doc));
  index[county] = id;
}
writeFileSync(join(outDir, "index.json"), JSON.stringify(index));
console.log(`寫出 ${byCounty.size} 個縣市到 ${outDir}`);
