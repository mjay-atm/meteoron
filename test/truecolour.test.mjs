// True colour cloud picture: the places and the sun, unpacking NOAA's tiles while they arrive, the colours of day and night, and handing the picture out through /api/clouds?look=colour
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { gunzipSync } from "node:zlib";
import worker from "../src/index.js";
import { _resetForTests } from "../src/api.js";
import { gridPoint, halfSides } from "../src/clouds.js";
import { RainForecast } from "../src/rain.js";
import { BAND_NAMES, TRUE_AREAS, air, backDown, bandFiles, bandPath, bandsFor, cells, colours, keepLines, keptLines, nightColour, packTrue, placeAt, readTile, room, sunAt, tileRows } from "../src/truecolour.js";
import { DROPS, bucket, lightTile, tile, tileList, tileNames } from "./satellite.mjs";

const DEG = Math.PI / 180, NOON = Date.UTC(2026, 11, 18, 5, 10), PRODUCT = { red: "HFD-005-B11-M1C03", green: "HFD-010-B11-M1C02", blue: "HFD-010-B11-M1C01", near: "HFD-010-B11-M1C04", heat: "HFD-020-B12-M1C13", drops: DROPS };
/** Bytes in small parts, as they arrive over a network */
const stream = (bytes, size = 50001) => { let at = 0; return new ReadableStream({ pull(c) { if (at >= bytes.length) return c.close(); c.enqueue(bytes.subarray(at, at += size)); } }); };
/** The picture as the page undoes it: { ...head, light, blue, red } */
function unpack(bytes) {
  const b = gunzipSync(Buffer.from(bytes)), i = b.indexOf(10), d = JSON.parse(b.subarray(0, i)), v = b.subarray(i + 1), { nx, ny, fine } = d;
  if (!nx) return { ...d, size: v.length };
  const undo = (v, w) => { const o = new Uint8Array(v.length); for (let k = 0; k < v.length; k++) { const left = k % w ? o[k - 1] : k >= w ? o[k - w] : 0, up = k >= w ? o[k - w] : left; o[k] = v[k] + (left + up >> 1); } return o; };
  const n = nx * ny, m = n / fine ** 2;
  assert.equal(v.length, n + 2 * m);
  return { ...d, light: undo(v.subarray(0, n), nx), blue: undo(v.subarray(n, n + m), nx / fine), red: undo(v.subarray(n + m), nx / fine) };
}
/** The colour of a cell, [r, g, b] from 0 to 255; the highest bit of its two colour bytes tells something else, see FLAG */
const rgb = ({ light, blue, red }, nx, fine, i, j) => { const y = (light[j * nx + i] - 1) / 125, k = Math.floor(j / fine) * nx / fine + Math.floor(i / fine), b = ((blue[k] & 127) - 64) / 110, r = ((red[k] & 127) - 64) / 110; return [y + 1.402 * r, y - 0.344 * b - 0.714 * r, y + 1.772 * b].map((v) => Math.round(v * 255)); };

test("true colour: a point of the disk and its place on the earth lead to each other", () => {
  for (const [lat, lon] of [[24.1, 120.35], [10.2, 107], [39.8, 139], [0, 140.7], [-20, 160]]) {
    const [a, b] = placeAt(...gridPoint(lat, lon));
    assert.ok(Math.hypot(a - lat, b - lon) < 1e-4, `${lat}, ${lon}: ${a}, ${b}`);
  }
});

test("true colour: the sun stands where an astronomy library has it, and the hours with light follow from that", () => {
  // Height and compass direction in degrees, from pyorbital
  for (const [time, lat, lon, height, way] of [["2026-12-18T05:13Z", 24.1, 120.35, 38.89, 203.16], ["2026-06-21T04:00Z", 23.5, 121, 89.49, 262.92], ["2026-03-20T22:30Z", 10, 140, 25.27, 94.63], ["2026-12-27T22:40Z", 25.04, 121.56, -0.3, 115.72]]) {
    const [east, north, up] = sunAt(Date.parse(time), lat, lon);
    assert.ok(Math.abs(Math.asin(up) / DEG - height) < 0.03 && Math.abs(((Math.atan2(east, north) / DEG + 360) % 360) - way) < 0.5, time);
  }
  // Which bands are read: the sunlight while the sun is up anywhere in the area, the infrared while it is down or low
  const hours = (name, band) => { const day = Array.from({ length: 144 }, (_, i) => Date.parse("2026-12-27T00:00+08:00") + i * 600e3), at = day.map((t) => tileRows(name).some((row) => bandsFor(name, row, t).includes(band))), clock = (i) => new Date(day[i] + 8 * 3600e3).toISOString().slice(11, 16); return at.flatMap((x, i) => (i && x !== at[i - 1] ? [clock(i)] : [])); };
  assert.deepEqual([hours("taiwan", "red"), hours("asia", "red")], [["06:20", "17:30"], ["05:00", "18:40"]]);
  assert.deepEqual(["heat", "drops"].map((b) => [hours("taiwan", b), hours("asia", b)]), [0, 1].map(() => [["07:50", "16:20"], ["10:50", "14:30"]]));
});

test("true colour: the air's own light and what it lets through are those of the published formulas", () => {
  // The light the air sends back, from satpy's version of NASA's corrected reflectance: sun, satellite, their directions apart, optical depth
  for (const [m, v, apart, t, back] of [[0.3, 0.75, 20, 0.1846, 0.22133312], [0.5, 0.8, 100, 0.1324, 0.06982512], [0.8, 0.85, 170, 0.0529, 0.01717933], [0.3, 0.75, 20, 0.0161, 0.02211632]]) {
    const [got, through] = air(m, v, Math.cos(apart * DEG), t);
    assert.ok(Math.abs(got - back) < 1e-7, `${got} for ${back}`);
    assert.ok(through > Math.exp(-t * (1 / m + 1 / v)) && through < 1, "more than without the light scattered downwards");
  }
  assert.ok(Math.abs(backDown(0.1846) - 0.14047039) < 1e-7 && Math.abs(backDown(0.0529) - 0.04752891) < 1e-7);
});

test("true colour: the area for Taiwan holds 全臺 and every township with what the page shows around it, and no cell lies in two tiles", () => {
  const { at: [lat, lon] } = TRUE_AREAS.taiwan, [h, w] = halfSides(TRUE_AREAS.taiwan), index = JSON.parse(readFileSync(new URL("../public/geo/index.json", import.meta.url), "utf8"));
  assert.ok(TRUE_AREAS.taiwan.r >= 270 && lat === 24.1 && lon === 120.35, "全臺 on the page: 540 km around the same place");
  for (const [county, id] of Object.entries(index)) {
    const g = JSON.parse(readFileSync(new URL(`../public/geo/${id}.json`, import.meta.url), "utf8"));
    for (const t of g.towns) {
      const [px, x0, py, y0] = t.p || g.p, pts = t.d.split("M").slice(1).flatMap((l) => { let x = 0, y = 0; return [...l.matchAll(/(-?\d+) (-?\d+)/g)].map((m) => [((x += +m[1]) - x0) / px, ((y += +m[2]) - y0) / py]); });
      const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]), [a, b, c, d] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
      const r = Math.max(10, (b - a) * 111.3 * Math.cos((c + d) / 2 * DEG) * .57, (d - c) * 110.6 * .57), y = (c + d) / 2, x = (a + b) / 2;
      assert.ok(y + r / 110.6 < lat + h && y - r / 110.6 > lat - h && x + r / 99 < lon + w && x - r / 99 > lon - w, county + t.n);
    }
  }
  for (const name of Object.keys(TRUE_AREAS)) {
    const { c0, r0, nx, ny, every, fine } = cells(name), { at: [lat, lon] } = TRUE_AREAS[name], [h, w] = halfSides(TRUE_AREAS[name]), rows = tileRows(name);
    for (const [y, x] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]]) { const [c, r] = gridPoint(lat + y * h, lon + x * w); assert.ok(c > c0 - .5 && c < c0 - .5 + nx * every && r > r0 - .5 && r < r0 - .5 + ny * every, `${name} ${y} ${x}`); }
    assert.ok([c0, r0].every((v) => (550 * 2 - v) % (every * fine) === 0) && nx % fine === 0 && ny % fine === 0, name);
    assert.deepEqual([rows[0].from, rows.at(-1).to, rows.every((r, i) => !i || r.from === rows[i - 1].to)], [0, ny, true]);
  }
  assert.deepEqual([tileRows("taiwan").map((r) => r.tiles), tileRows("asia").map((r) => r.tiles)], [[[17, 18]], [[7, 8, 9, 10], [16, 17, 18, 19], [26, 27, 28, 29], [36, 37, 38, 39]]]);
});

test("NOAA's visible light: each point is added to its cell while the file arrives, in both sizes of tile and across tiles", async () => {
  // A pattern that no shift leaves as it is; no data in one place, and darkness a little below 0
  const light = Object.assign((band, c, r) => (Math.hypot(c - 1700, r - 1500) < 3 ? null : r > 1600 ? -3 / 2048 : ((Math.floor((c + .5) * 4) * 7 + Math.floor((r + .5) * 4) * 13) % 97) / 256), { each: true });
  const [row] = tileRows("taiwan"), { c0, r0, every } = cells("taiwan");
  for (const band of ["red", "blue"]) {
    const to = room(band, "taiwan", row), per = band === "red" ? 4 : 2, size = band === "red" ? every : 2 * every;
    for (const n of row.tiles) await readTile(stream(lightTile(PRODUCT[band], n, { time: NOON, light })), NOON, n, to);
    assert.deepEqual([to.wide, to.high, to.points], [per * 309, per * 262, 1], band);
    let wrong = 0, none = 0;
    for (let j = 0; j < to.high; j++) for (let i = 0; i < to.wide; i++) {
      const want = light(band, c0 - .5 + (i + .5) * size, r0 - .5 + (j + .5) * size), got = to.sum[j * to.wide + i];
      if (want === null) { none++; if (!Number.isNaN(got)) wrong++; } else if (got !== Math.round(want * 2048)) wrong++;
    }
    assert.deepEqual([wrong, none > 50], [0, true], band);
  }
  // East Asia: the sum of all points in a cell
  const plain = (band, c, r) => ((c * 3 + r * 5) % 50) / 100, lines = tileRows("asia")[1], area = cells("asia"), to = room("red", "asia", lines);
  await readTile(stream(lightTile(PRODUCT.red, 17, { time: NOON, light: plain }), 9e5), NOON, 17, to);
  const k = (c, r) => (Math.floor((r - area.r0) / 2) - lines.from) * to.wide + Math.floor((c - area.c0) / 2);
  assert.equal(to.points, 8);
  for (const [c, r] of [[1100, 1100], [1400, 1300], [1648, 1648]]) assert.equal(to.sum[k(c, r)], [[0, 0], [1, 0], [0, 1], [1, 1]].reduce((s, [x, y]) => s + 16 * Math.round(plain("red", c + x, r + y) * 2048), 0), `${c}, ${r}`);
  assert.deepEqual([to.sum[k(1098, 1300)], to.sum[k(1650, 1300)]], [0, 0], "nothing outside the tile");
});

test("NOAA's infrared: the temperatures at 10.4 and 3.9 micrometres come out of their own scales, also for cells of several points", async () => {
  const warmth = (c, r) => (Math.hypot(c - 1700, r - 1500) < 3 ? null : ((c * 7 + r * 13) % 90) - 70), scales = { heat: [0.064208984375, 69], drops: [0.0184326171875, 99] };
  for (const band of ["heat", "drops"]) for (const [name, line] of [["taiwan", 0], ["asia", 1]]) {
    const row = tileRows(name)[line], { c0, r0 } = cells(name), to = room(band, name, row), n = to.points, [unit, offset] = scales[band];
    assert.equal(n, name === "asia" ? 2 : 1);
    for (const k of row.tiles) await readTile(stream(tile(k, { time: NOON, value: warmth, product: PRODUCT[band] })), NOON, k, to);
    let wrong = 0, none = 0;
    for (let j = 0; j < to.high; j++) for (let i = 0; i < to.wide; i++) {
      const all = Array.from({ length: n * n }, (_, k) => warmth(c0 + i * n + k % n, r0 + (row.from + j) * n + Math.floor(k / n))), got = to.sum[j * to.wide + i] / n ** 2 * unit + offset - 273.15;
      if (all.includes(null)) { none++; if (!Number.isNaN(got)) wrong++; } else if (!(Math.abs(got - all.reduce((a, b) => a + b) / n ** 2) < 0.04)) wrong++;
    }
    assert.deepEqual([wrong, none > 5], [0, true], `${band} ${name}`);
  }
});

test("NOAA's visible light: a tile that is not as expected is refused, also one that breaks off", async () => {
  const light = () => 0.3, good = { time: NOON, light }, read = (product, bytes) => readTile(stream(bytes), NOON, 17, room(product === PRODUCT.red ? "red" : "blue", "taiwan", tileRows("taiwan")[0]));
  for (const product of [PRODUCT.red, PRODUCT.blue]) {
    await read(product, lightTile(product, 17, good));
    for (const more of [{ name: PRODUCT.green }, { start: "2026352052000" }, { left: 0 }, { scale: 0.001 }, { points: 1000 }, { entries: 3 }]) await assert.rejects(read(product, lightTile(product, 17, { ...good, ...more })), /unexpected satellite tile/, JSON.stringify(more));
    const whole = lightTile(product, 17, good);
    for (const part of [0.0001, 0.3, 0.9]) await assert.rejects(read(product, whole.subarray(0, Math.floor(whole.length * part))), /satellite tile|terminated|unexpected end|incomplete/i, `${part}`);
  }
  for (const [band, other] of [["heat", "drops"], ["drops", "heat"]]) {
    const right = { time: NOON, value: () => 5, product: PRODUCT[band] }, into = (more, n = 17) => readTile(stream(tile(n, { ...right, ...more })), NOON, 17, room(band, "taiwan", tileRows("taiwan")[0]));
    await into({});
    for (const more of [{ product: PRODUCT[other] }, { start: "2026352052000" }, { scale: 0.05 }, { points: 1000 }, { entries: 4 }]) await assert.rejects(into(more), /unexpected satellite tile/, `${band} ${JSON.stringify(more)}`);
    await assert.rejects(into({}, 18), /unexpected satellite tile/, "another tile");
  }
});

test("NOAA's list: the tiles of a band that some lines need, and nothing while one is missing", () => {
  assert.equal(bandPath("red", NOON), "AHI-L2-FLDK-ISatSS/2026/12/18/0510/OR_HFD-005-B11-M1C03-T");
  const names = tileNames(NOON, [], PRODUCT.red);
  assert.deepEqual(bandFiles("red", tileList(names), [17, 18]), [names[5], names[6]]);
  assert.equal(bandFiles("red", tileList(tileNames(NOON, [18], PRODUCT.red)), [17, 18]), null);
  assert.equal(bandFiles("blue", tileList(names), [17, 18]), null, "another band");
});

const DAY = BAND_NAMES.slice(0, 4);
/** The colours of Taiwan at a time with light(band, i, j) in the cell of colour i, j (1 km); warmth: the same in °C for the two infrared bands in the points of 2 km, or none of them */
function paint(time, light, warmth = {}) {
  const [row] = tileRows("taiwan"), rooms = Object.fromEntries((light ? DAY : []).map((b) => { const to = room(b, "taiwan", row), f = b === "red" ? 2 : 1; for (let k = 0; k < to.sum.length; k++) to.sum[k] = light(b, Math.floor(k % to.wide / f), Math.floor(k / to.wide / f), k % to.wide, Math.floor(k / to.wide)) * 2048; return [b, to]; }));
  for (const [b, t] of Object.entries(warmth)) { rooms[b] = room(b, "taiwan", row); rooms[b].sum.forEach((_, k, v) => { v[k] = (t(k % rooms[b].wide, Math.floor(k / rooms[b].wide)) + 273.15 - { heat: 69, drops: 99 }[b]) / { heat: 0.064208984375, drops: 0.0184326171875 }[b]; }); }
  return colours(rooms, "taiwan", row, time);
}

test("true colour: sea, forest, plain and cloud look as another satellite with a camera of its own saw them in the same minutes", () => {
  // Light from NOAA's files of 2026-12-18 13:10 (red, green, blue, near infrared), and the colour from VIIRS on NOAA-21 at 13:10, corrected and drawn as NASA does
  const { nx, c0, r0 } = cells("taiwan"), places = [
    ["sea", 21.66, 120.49, [0.0232, 0.0588, 0.0858, 0.0102], [13, 17, 27], 13], ["forest", 22.12, 120.84, [0.042, 0.0691, 0.091, 0.2305], [31, 44, 28], 22],
    ["plain", 25.07, 121.23, [0.0764, 0.0947, 0.1131, 0.1576], [86, 88, 65], 22], ["cloud", 23.38, 118.91, [0.4111, 0.433, 0.4703, 0.4567], [208, 207, 206], 5]];
  for (const [what, lat, lon, light, seen, near] of places) {
    const out = paint(NOON, (b) => light[BAND_NAMES.indexOf(b)]), [c, r] = gridPoint(lat, lon), got = rgb(out, nx, 2, Math.round((c - c0) * 4), Math.round((r - r0) * 4));
    assert.ok(got.every((v, i) => Math.abs(v - seen[i]) <= near), `${what}: ${got} for ${seen}`);
    if (what === "forest") assert.ok(got[1] > got[0] && got[1] > got[2], "green");
  }
});

test("true colour: the red band gives the detail within a cell of colour, and cells without data are 0", () => {
  const { nx, ny } = cells("taiwan"), day = paint(NOON, (b, i, j, x, y) => (i === 5 && b === "blue" ? NaN : b === "red" && i === 300 && j === 300 ? (x % 2 ? 0.3 : 0.1) : 0.2));
  assert.deepEqual([[...day.light.subarray(8, 14)].map((v) => v > 0), [0, 1].map((x) => day.light[600 * nx + 600 + x] - day.light[600 * nx + 604] > 0)], [[true, true, false, false, true, true], [false, true]]);
  assert.equal(day.light.filter((v) => v === 0).length, 2 * ny, "only the cells without data");
  assert.ok(new Set(day.light.subarray(nx * 700 + 800, nx * 700 + 816)).size <= 2, "an even area stays even");
  assert.ok(day.marks && [day.blue, day.red].every((v) => v.every((x) => x < 128)), "nothing of the night");
});

test("true colour: at night, grey and red are as in CWA's true colour picture", () => {
  // Medians read off CWA's picture of East Asia of 2026-12-27 20:00, beside the temperatures of the same scan: 10.4 micrometres, how much colder 3.9 is, colour
  for (const [heat, colder, seen] of [[8, .1, [19, 19, 19]], [0, -.1, [38, 38, 38]], [-9.9, -.1, [61, 61, 61]], [-19.9, -.1, [84, 84, 84]], [-27.9, -.4, [102, 102, 102]],
    [8.1, 2.6, [71, 41, 41]], [2, 2, [59, 43, 42]], [2.1, 3.2, [114, 62, 62]], [.2, 4.5, [176, 85, 85]], [-2.3, 5.6, [213, 99, 98]], [-17.7, 5, [201, 98, 96]], [-27.4, 2.9, [104, 104, 104]]]) {
    const [r, g, b, share] = nightColour(heat, heat - colder);
    assert.ok([r, g, b].every((v, i) => Math.abs(v * 255 - seen[i]) <= 6), `${heat} °C, ${colder} colder: ${[r, g, b].map((v) => Math.round(v * 255))} for ${seen}`);
    assert.equal(share > 0, seen[0] > seen[1] + 5);
  }
  assert.deepEqual([nightColour(30, 30), nightColour(-110, -100), nightColour(0, NaN).map((v) => +v.toFixed(3))], [[0, 0, 0, 0], [1, 1, 1, 0], [0.151, 0.151, 0.151, 0]], "black, white, and grey alone without the 3.9 micrometres");
  assert.ok(nightColour(NaN, 5).slice(0, 3).every(Number.isNaN));
});

test("true colour: the night picture is made without sunlight, its marked cells are told, and it turns into that of the day by and by", () => {
  const { nx } = cells("taiwan"), wide = nx / 2, NIGHT = Date.UTC(2026, 11, 18, 12, 0), fog = (i) => (i >= 100 && i < 200 ? 4 : 0);
  // Cloud at 2 °C, in a part of it 4 degrees colder at 3.9 micrometres
  const night = paint(NIGHT, null, { heat: (i, j) => (i === 5 ? NaN : 2), drops: (i, j) => 2 - fog(i) });
  const at = (out, x, y = 300) => [rgb(out, nx, 2, x * 4 + 1, y), out.blue[y / 2 * wide + x * 2] > 127, out.red[y / 2 * wide + x * 2] > 127];
  assert.deepEqual([at(night, 50), at(night, 250), night.marks], [[[35, 35, 35], true, false], [[35, 35, 35], true, false], true]);
  const [[r, g, b], ...flags] = at(night, 150);
  assert.ok(Math.abs(r - 147) < 4 && Math.abs(g - 75) < 4 && Math.abs(b - 75) < 4 && flags.every(Boolean), `${r} ${g} ${b}`);
  assert.equal(night.light.filter((v) => !v).length / (night.light.length / nx), 4, "without a temperature there is no picture");
  const grey = paint(NIGHT, null, { heat: () => 2 });
  assert.deepEqual([at(grey, 150), grey.marks, grey.red.some((v) => v > 127)], [[[35, 35, 35], true, false], false, false], "without the 3.9 micrometres nothing is marked, and that is told");
  // Sunset from the east at 16:50 on 2026-12-18: a white cloud by day, red at night
  const dusk = paint(Date.UTC(2026, 11, 18, 8, 50), () => 0.06, { heat: () => 2, drops: () => -3 }), line = Array.from({ length: 300 }, (_, i) => at(dusk, i + 5)), red = line.map(([[r, g]]) => r - g);
  assert.ok(line[0][0][1] > line.at(-1)[0][1] + 20 && red.at(-1) > 80 && red[0] < red.at(-1) - 50, `${line[0]} to ${line.at(-1)}`);
  assert.ok(line.every((c, i) => !i || c[0].every((v, k) => Math.abs(v - line[i - 1][0][k]) <= 4)), "without an edge");
  const first = line.findIndex((c) => c[1]);
  assert.ok(first > 0 && line.slice(first).every((c) => c[1]), "the night begins at one place");
  // The day does not change with the infrared
  assert.deepEqual(paint(NOON, () => 0.2, { heat: () => 2, drops: () => -3 }), paint(NOON, () => 0.2));
});

test("true colour: lines kept in the storage come back as they were, and the picture is put together in their order", async () => {
  const rows = tileRows("asia"), { nx, ny, fine } = cells("asia"), made = rows.map(({ from, to }, k) => { const n = nx * (to - from), fill = (add) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + k * 31 + add) % 120); return { light: fill(0), blue: fill(1), red: fill(2), marks: true }; });
  const back = await Promise.all(made.map(async (m, i) => keptLines(await keepLines(m), "asia", rows[i]))), d = unpack(await packTrue("2026-12-18T13:10:00+08:00", "asia", back));
  assert.deepEqual([d.time, d.source, d.nx, d.ny, d.fine], ["2026-12-18T13:10:00+08:00", "noaa", nx, ny, fine]);
  assert.deepEqual([back.map((x) => x.marks), (await keptLines(await keepLines({ ...made[0], marks: false }), "asia", rows[0])).marks], [[true, true, true, true], false]);
  for (const part of ["light", "blue", "red"]) assert.equal(Buffer.compare(Buffer.from(d[part]), Buffer.concat(made.map((m) => m[part]))), 0, part);
  // The point straight below the satellite, counted from the middle of the first cell
  for (const name of ["asia", "taiwan"]) {
    const { c0, r0, every } = cells(name), whole = tileRows(name).map(({ from, to }) => { const n = cells(name).nx * (to - from), m = n / cells(name).fine ** 2; return { light: new Uint8Array(n), blue: new Uint8Array(m), red: new Uint8Array(m), marks: name === "asia" }; });
    const { down, marks } = unpack(await packTrue("x", name, whole)), [x, y] = gridPoint(0, 140.7);
    assert.deepEqual(down, [x - (c0 - 0.5 + every / 2), y - (r0 - 0.5 + every / 2)], name);
    assert.equal(marks, name === "asia" ? undefined : false);
  }
});

/** The Durable Objects behind /api/clouds with NOAA's bucket, at a Taiwan time of 2026-12-26. asked: "list" and the numbers of the tiles; most: files open at a time in one object; objects(): those asked since the last time, with their regions */
function setup(t, now, noaa) {
  const at = (clock) => Date.parse(`2026-12-26T${clock}:00+08:00`), asked = [], saved = new Map(), self = { noaa };
  mock.timers.enable({ apis: ["Date"], now: at(now) });
  t.after(() => mock.timers.reset());
  const open = {}, where = new AsyncLocalStorage(); // the object that a request comes from
  globalThis.fetch = async (u) => {
    const url = new URL(u), list = url.searchParams.has("prefix");
    assert.equal(url.host, "noaa-himawari9.s3.amazonaws.com", "CWA has no such picture");
    asked.push(list ? "list" : +/-T(\d+)_/.exec(url.pathname)[1]);
    const me = where.getStore();
    self.most = Math.max(self.most || 0, open[me] = (open[me] || 0) + 1);
    await new Promise((r) => setImmediate(r));
    const body = await self.noaa(url); open[me]--;
    return new Response(body, { status: body == null ? 404 : 200 });
  };
  const storage = {
    get: async (k) => saved.get(k), put: async (k, v) => { saved.set(k, structuredClone(v)); }, delete: async (keys) => { for (const k of keys) saved.delete(k); },
    list: async ({ start, end, limit }) => new Map([...saved].filter(([k]) => k >= start && k < end).sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, limit)),
  };
  let used = [];
  const make = () => new RainForecast({ storage }, env), env = { RAIN: { idFromName: (n) => n, get: (n, { locationHint }) => ({ fetch: (u) => { used.push(`${n} ${locationHint}`); return where.run(n, () => rain.fetch(new Request(u))); } }) } };
  let rain = make();
  const ask = (query) => { _resetForTests(); return worker.fetch(new Request(`https://w.example/api/clouds?${query}`, { headers: { "Sec-Fetch-Site": "same-origin", "CF-Connecting-IP": "8.8.4.4" } }), env, { waitUntil() {} }); };
  const get = (area, clock) => ask(`area=${area}&look=colour&time=${encodeURIComponent(`2026-12-26T${clock}:00+08:00`)}`);
  return Object.assign(self, { at, asked, saved, ask, get, see: async (area, clock) => { const res = await get(area, clock); assert.equal(res.status, 200); return unpack(await res.arrayBuffer()); }, restart: () => { rain = make(); }, objects: () => { const list = used; used = []; return list; } });
}
const GREY = Object.assign(() => 0.2, { same: true });
const quiet = async (run) => { const real = console.error, log = []; console.error = (x) => log.push(JSON.stringify(x)); try { return { value: await run(), log: log.join("\n") }; } finally { console.error = real; } };

test("/api/clouds?look=colour: read by objects near NOAA's bucket, two rows of tiles at a time; each picture is read once and kept near the visitors", async (t) => {
  const S = setup(t, "12:35", null);
  S.noaa = bucket({ times: [S.at("12:20")], light: GREY });
  const res = await S.get("taiwan", "12:20");
  assert.deepEqual([res.status, res.headers.get("Content-Encoding")], [200, "gzip"]);
  const d = unpack(await res.arrayBuffer());
  assert.deepEqual([d.time, d.source, d.at, d.r, d.every, d.fine], ["2026-12-26T12:20:00+08:00", "noaa", [24.1, 120.35], 290, 0.25, 2]);
  assert.ok(d.light.every((v) => v > 0));
  assert.deepEqual([S.objects(), S.asked.filter((a) => a === "list").length, S.asked.filter((a) => a !== "list").sort()], [["clouds apac", "noaa-0 enam"], 4, [17, 17, 17, 17, 18, 18, 18, 18]]);
  S.asked.length = 0; S.restart();
  assert.deepEqual([(await S.see("taiwan", "12:20")).time, S.asked], [d.time, []], "kept in the storage");
  S.objects();
  // Two visitors at once: each tile is read once
  const [a, b] = await Promise.all([S.see("asia", "12:20"), S.see("asia", "12:20")]);
  assert.ok(a.light.every((v) => v > 0) && a.light.length === b.light.length);
  assert.deepEqual([S.asked.filter((x) => x === "list").length, S.asked.filter((x) => x !== "list").length], [16, 64]);
  assert.deepEqual(S.objects().sort(), ["clouds apac", "noaa-0 enam", "noaa-0 enam", "noaa-1 enam", "noaa-1 enam"]);
  assert.ok(S.most <= 6, "as many as Cloudflare lets one request have open");
  assert.deepEqual([...S.saved.keys()].map((k) => k.slice(32)).sort(), ["colour-asia", "colour-taiwan"], "the finished pictures alone");
  assert.ok([...S.saved.values()].every((f) => f.area.length < 2e6), "each fits the storage's 2 MB per entry");
  // Older than 25 hours: deleted when the next one is kept
  mock.timers.setTime(S.at("12:35") + 25 * 3600e3);
  S.noaa = bucket({ times: [S.at("12:20") + 24 * 3600e3], light: GREY });
  assert.equal((await S.ask(`area=taiwan&look=colour&time=${encodeURIComponent("2026-12-27T12:20:00+08:00")}`)).status, 200);
  assert.deepEqual([...S.saved.keys()], ["cloud:2026-12-27T12:20:00+08:00:colour-taiwan"]);
});

test("/api/clouds?look=colour: two pictures asked for at once are read one after the other, so that the memory in use stays small", async (t) => {
  const S = setup(t, "12:35", null);
  S.noaa = bucket({ times: [S.at("12:20")], light: GREY });
  const both = await Promise.all([S.see("taiwan", "12:20"), S.see("asia", "12:20")]);
  assert.ok(both.every((d) => d.nx) && S.most <= 6, `${S.most} files at a time`);
});

test("/api/clouds?look=colour: at night it is made of the infrared alone, and also without the 3.9 micrometres; a missing scan is told and asked for again", async (t) => {
  const S = setup(t, "23:35", null), warm = { value: () => 2, drops: () => -2 };
  S.noaa = bucket({ times: [S.at("22:20"), S.at("16:50")], partial: [S.at("22:30")], light: GREY, ...warm });
  const night = await S.see("asia", "22:20");
  assert.deepEqual([S.asked.filter((x) => x === "list").length, S.asked.filter((x) => x !== "list").length, S.objects().length, night.marks], [8, 32, 5, undefined]);
  assert.ok(night.light.every(Boolean) && night.blue.every((v) => v > 127) && night.red.every((v) => v > 127), "all of it night, and marked");
  // At dusk all six bands are read
  S.asked.length = 0;
  const dusk = await S.see("taiwan", "16:50");
  assert.deepEqual([S.asked.filter((x) => x === "list").length, S.asked.filter((x) => x !== "list").length], [6, 12]);
  assert.ok(dusk.light.every(Boolean) && dusk.blue.some((v) => v > 127) && dusk.blue.some((v) => v < 128));
  for (const again of [1, 2]) { S.asked.length = 0; assert.deepEqual([await S.see("asia", "22:40"), S.asked], [{ time: "2026-12-26T22:40:00+08:00", ...pick(TRUE_AREAS.asia), size: 0 }, Array(4).fill("list")], `${again}`); }
  assert.equal((await S.see("asia", "22:30")).nx, undefined, "not whole: the third row lacks a tile");
  assert.ok((await S.see("taiwan", "22:30")).nx, "which Taiwan does not need");
  S.noaa = bucket({ times: [S.at("22:10")], light: GREY, value: warm.value });
  const plain = await S.see("asia", "22:10");
  assert.deepEqual([plain.marks, plain.light.every(Boolean), plain.red.some((v) => v > 127)], [false, true, false]);
  S.noaa = bucket({ times: [S.at("22:00")], light: GREY, drops: warm.drops });
  assert.equal((await S.see("asia", "22:00")).nx, undefined, "but not without the 10.4 micrometres");
});
const pick = ({ at, r, every }) => ({ at, r, every });

test("/api/clouds?look=colour: a failure in one row is told and nothing of that picture is kept, so the next try reads all of it", async (t) => {
  const S = setup(t, "12:35", null), good = bucket({ times: [S.at("12:20")], light: GREY });
  S.noaa = (url) => (/T027/.test(url.pathname) ? null : good(url));
  const { value: res, log } = await quiet(() => S.get("asia", "12:20"));
  assert.deepEqual([res.status, (await res.json()).error], [502, "NOAA 的真實色資料暫時讀不到，請稍後再試。"]);
  assert.match(log, /rain:clouds:colour.*HTTP 404/);
  S.noaa = good; S.asked.length = 0;
  assert.ok((await S.see("asia", "12:20")).nx);
  assert.deepEqual([...new Set(S.asked.filter((a) => a !== "list"))].sort((a, b) => a - b), [7, 8, 9, 10, 16, 17, 18, 19, 26, 27, 28, 29, 36, 37, 38, 39]);
});

test("/api/clouds?look=colour: only with a time of the last day; other looks are refused", async (t) => {
  const S = setup(t, "12:35", () => null), time = encodeURIComponent("2026-12-26T12:20:00+08:00");
  for (const [query, error] of [["area=asia&look=colour", "雲圖的種類不正確"], [`area=asia&look=x&time=${time}`, "雲圖的種類不正確"], [`area=x&look=colour&time=${time}`, "雲圖的範圍不正確"], ["area=asia&look=colour&time=2026-12-26T12:25:00%2B08:00", "時間不正確：只有最近一天、每 10 分鐘一次的衛星雲圖。"]]) {
    const res = await S.ask(query);
    assert.deepEqual([res.status, (await res.json()).error], [400, error], query);
  }
  assert.deepEqual(S.asked, []);
});
