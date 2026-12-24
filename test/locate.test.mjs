// Finding the township for a position: the page's own code run against the real boundary files
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const html = readFileSync("public/index.html", "utf8");
const ids = JSON.parse(readFileSync("public/geo/index.json", "utf8"));
const GEO_BOX = JSON.parse(html.match(/const GEO_BOX = (\{.*?\});/)[1]);
const loaded = [];
const loadGeo = async (c) => { loaded.push(c); return JSON.parse(readFileSync(`public/geo/${ids[c]}.json`, "utf8")); };
const code = html.slice(html.indexOf("function outlineKm("), html.indexOf("/* The entry of [name, lat, lon]"));
const townAt = new Function("GEO_BOX", "loadGeo", `${code}; return townAt;`)(GEO_BOX, loadGeo);

test("GEO_BOX in the page matches the boundary files", async () => {
  const boxes = {};
  for (const c of Object.keys(GEO_BOX)) {
    const g = await loadGeo(c), lon = [], lat = [];
    for (const t of g.towns) {
      const p = t.p || g.p;
      for (const ring of t.d.split("M").slice(1)) {
        let x = 0, y = 0;
        ring.match(/-?\d+/g).map(Number).forEach((v, i) => { if (i % 2) { y += v; lon.push((x - p[1]) / p[0]); lat.push((y - p[3]) / p[2]); } else x += v; });
      }
    }
    const down = (v) => Math.floor(Math.min(...v) * 100) / 100, up = (v) => Math.ceil(Math.max(...v) * 100) / 100;
    boxes[c] = [down(lon), down(lat), up(lon), up(lat)];
  }
  assert.deepEqual(Object.keys(GEO_BOX).sort(), Object.keys(ids).sort());
  assert.deepEqual(GEO_BOX, boxes, `const GEO_BOX = ${JSON.stringify(boxes)};`);
});

test("a position inside Taiwan gets the township it lies in, also near county borders", async () => {
  for (const [name, lat, lon, want] of [
    ["鶯歌 station", 24.9545, 121.3555, "新北市鶯歌區"],
    ["鶯歌, by the 八德 border", 24.96, 121.33, "新北市鶯歌區"],
    ["八德, by the 鶯歌 border", 24.965, 121.32, "桃園市八德區"],
    ["林口 Chang Gung hospital", 25.0614, 121.3686, "桃園市龜山區"],
    ["林口 outlet", 25.0708, 121.365, "新北市林口區"],
    ["南港 exhibition centre", 25.0553, 121.617, "臺北市南港區"],
    ["汐止 station", 25.0686, 121.6613, "新北市汐止區"],
    ["嘉義 high-speed rail station", 23.4596, 120.3233, "嘉義縣太保市"],
    ["嘉義 station", 23.4791, 120.441, "嘉義市西區"],
    ["梨山, nearer to 花蓮 city", 24.256, 121.249, "臺中市和平區"],
    ["野柳, nearer to 基隆", 25.206, 121.69, "新北市萬里區"],
    ["小琉球", 22.34, 120.37, "屏東縣琉球鄉"],
    ["東引, drawn in the map's inset", 26.368, 120.49, "連江縣東引鄉"],
    ["烏坵, drawn in the map's inset", 24.9928, 119.446, "金門縣烏坵鄉"],
  ]) {
    const t = await townAt([lat, lon]);
    assert.equal(t && t.c + t.n, want, name);
    assert.equal(t.km, 0, name);
  }
});

test("only the outlines of counties around the position are loaded", async () => {
  loaded.length = 0;
  await townAt([24.96, 121.22]);
  assert.deepEqual(loaded, ["桃園市"]);
});

test("off the coast the nearest township within 5 km counts, farther away none", async () => {
  const t = await townAt([22.82, 120.17]);
  assert.equal(t.c + t.n, "高雄市永安區");
  assert.ok(t.km > 1.5 && t.km < 2.5, `${t.km}`);
  assert.equal(await townAt([22.8, 119.9]), null, "Taiwan Strait");
  assert.equal(await townAt([24.48, 118.09]), null, "廈門");
  assert.equal(await townAt([35.68, 139.76]), null, "Tokyo");
});
