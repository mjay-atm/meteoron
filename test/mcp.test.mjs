import assert from "node:assert/strict";
// MCP connector tests (ported from the single-file version to confirm behaviour is unchanged after the split)
const mod = await import("../src/index.js");
const worker = mod.default;
const SECRET = "test-secret-abcdefghijklmnopqrstuvwxyz";
const env = { MCP_SECRET: SECRET, CWA_API_KEY: "FAKE-KEY-FOR-TEST" };
const ctx = { waitUntil() {} };

const now = new Date();
const iso = (h) => { const d = new Date(now.getTime() + h * 3600e3); d.setMinutes(0,0,0); return d.toISOString().replace(/\.\d+Z$/, "+00:00"); };

const samples = {
  "F-D0047-005": { success: "true", records: { Locations: [{ DatasetDescription: "臺灣各鄉鎮市區預報資料", LocationsName: "桃園市", Dataid: "D0047-005",
    Location: [{ LocationName: "桃園區", Geocode: "6800100", Latitude: "24.99", Longitude: "121.30", WeatherElement: [
      { ElementName: "溫度", Time: [-2, 1, 2, 30].map((h) => ({ DataTime: iso(h), ElementValue: [{ Temperature: String(18 + h % 5) }] })) },
      { ElementName: "3小時降雨機率", Time: [[-6,-3],[0,3],[3,6]].map(([a,b]) => ({ StartTime: iso(a), EndTime: iso(b), ElementValue: [{ ProbabilityOfPrecipitation: "20" }] })) },
      { ElementName: "天氣現象", Time: [[0,3]].map(([a,b]) => ({ StartTime: iso(a), EndTime: iso(b), ElementValue: [{ Weather: "多雲", WeatherCode: "04" }] })) },
    ] }, { LocationName: "中壢區", Geocode: "6800200", Latitude: "24.96", Longitude: "121.22", WeatherElement: [] }] }] } },
  "F-C0032-001": { success: "true", records: { datasetDescription: "三十六小時天氣預報", location: [{ locationName: "桃園市", weatherElement: [
    { elementName: "Wx", time: [{ startTime: "2026-12-22 06:00:00", endTime: "2026-12-22 18:00:00", parameter: { parameterName: "多雲", parameterValue: "4" } }] },
    { elementName: "MinT", time: [{ startTime: "2026-12-22 06:00:00", endTime: "2026-12-22 18:00:00", parameter: { parameterName: "15", parameterUnit: "C" } }] } ] }] } },
  "O-A0001-001": { success: "true", records: { Station: [
    { StationName: "桃園", StationId: "C0C480", ObsTime: { DateTime: "2026-12-22T07:00:00+08:00" },
      GeoInfo: { Coordinates: [{ CoordinateName: "TWD67", StationLatitude: 24.99, StationLongitude: 121.31 }, { CoordinateName: "WGS84", StationLatitude: 24.9925, StationLongitude: 121.3036 }], StationAltitude: "105", CountyName: "桃園市", TownName: "桃園區" },
      WeatherElement: { Weather: "-99", Now: { Precipitation: 0.0 }, WindDirection: 40, WindSpeed: 2.1, AirTemperature: 16.4, RelativeHumidity: 85, AirPressure: -99, GustInfo: { PeakGustSpeed: 5.3 },
        DailyExtreme: { DailyHigh: { TemperatureInfo: { AirTemperature: 17.0 } }, DailyLow: { TemperatureInfo: { AirTemperature: 14.2 } } } } },
    { StationName: "臺北", StationId: "466920", ObsTime: { DateTime: "2026-12-22T07:00:00+08:00" },
      GeoInfo: { Coordinates: [{ CoordinateName: "WGS84", StationLatitude: 25.0377, StationLongitude: 121.5149 }], CountyName: "臺北市", TownName: "中正區" },
      WeatherElement: { Weather: "陰", AirTemperature: 15.0 } } ] } },
  "W-C0033-001": { success: "true", records: { location: [
    { locationName: "新竹縣", geocode: "10004", hazardConditions: { hazards: [{ info: { language: "zh-TW", phenomena: "低溫", significance: "特報" }, validTime: { startTime: "2026-12-22 06:00:00", endTime: "2026-12-23 10:00:00" } }] } },
    { locationName: "桃園市", geocode: "68", hazardConditions: { hazards: [] } } ] } },
  "W-C0033-002": { success: "true", records: { record: [{ datasetInfo: { datasetDescription: "低溫特報", issueTime: "2026-12-22 06:33:00", validTime: { startTime: "2026-12-22 06:00:00", endTime: "2026-12-23 10:00:00" } },
    contents: { content: { contentLanguage: "zh-TW", contentText: "\n受大陸冷氣團影響…\n" } },
    hazardConditions: { hazards: { hazard: [{ info: { language: "zh-TW", phenomena: "低溫", significance: "特報", affectedAreas: { location: [{ locationName: "新竹縣" }, { locationName: "苗栗縣" }] } } }] } } }] } },
};

const calls = [];
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), auth: init?.headers?.Authorization });
  const id = new URL(url).pathname.split("/").pop();
  if (id === "O-A0003-001") return new Response("unauthorized", { status: 401 });
  return new Response(JSON.stringify(samples[id] ?? { success: "false" }), { status: 200 });
};

const base = "https://cwa.example.workers.dev";
async function rpc(method, params, id = 1, path = `/mcp/${SECRET}`) {
  const res = await worker.fetch(new Request(base + path, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }), env, ctx);
  return { status: res.status, body: res.status === 200 ? await res.json() : await res.text() };
}
async function call(name, args) {
  const r = await rpc("tools/call", { name, arguments: args });
  const c = r.body.result;
  return { isError: !!c.isError, data: c.isError ? c.content[0].text : JSON.parse(c.content[0].text) };
}

// 1. URL protection
assert.equal((await rpc("ping", {}, 1, "/mcp/wrong-secret-xxxxxxxxxxxxxxxxxxxx")).status, 404);
assert.equal((await rpc("ping", {}, 1, "/mcp")).status, 404);
// The root is now the weather page, served by static assets (ASSETS)
const assetsEnv = { ...env, ASSETS: { fetch: async () => new Response("<!doctype html>page", { headers: { "content-type": "text/html" } }) } };
assert.match(await (await worker.fetch(new Request(base + "/"), assetsEnv, ctx)).text(), /page/);
assert.equal((await worker.fetch(new Request(base + "/"), env, ctx)).status, 404);
const noSecret = await worker.fetch(new Request(base + "/mcp/anything", { method: "POST", body: "{}" }), { CWA_API_KEY: "x" }, ctx);
assert.equal(noSecret.status, 503);

// 2. MCP protocol
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
assert.equal(init.body.result.protocolVersion, "2025-06-18");
assert.ok(init.body.result.capabilities.tools);
const notif = await worker.fetch(new Request(base + `/mcp/${SECRET}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), env, ctx);
assert.equal(notif.status, 202);
const get405 = await worker.fetch(new Request(base + `/mcp/${SECRET}`), env, ctx);
assert.equal(get405.status, 405);
const batch = (n) => worker.fetch(new Request(base + `/mcp/${SECRET}`, { method: "POST", body: JSON.stringify(Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: "cwa_raw_query", arguments: { dataset_id: "F-C0032-001" } } }))) }), env, ctx);
assert.equal((await (await batch(2)).json()).length, 2);
const before = calls.length, big = await batch(11);
assert.equal(big.status, 400, "一次最多 10 則訊息");
assert.equal(calls.length, before, "超過上限時不打氣象署");
const list = await rpc("tools/list", {});
assert.deepEqual(list.body.result.tools.map((t) => t.name), ["township_forecast", "county_forecast_36h", "current_observation", "weather_warnings", "cwa_raw_query"]);
assert.ok(list.body.result.tools.every((t) => t.inputSchema && !t.handler));
assert.equal((await rpc("nope", {})).body.error.code, -32601);

// 3. Township forecast
let r = await call("township_forecast", { county: "台北市".replace("台北", "桃園"), township: "桃園區" });
assert.equal(r.isError, false);
assert.equal(r.data.county, "桃園市");
assert.equal(r.data.locations.length, 1);
const temps = r.data.locations[0].elements["溫度"];
assert.equal(temps.length, 2, "過去時段與超過24小時的時段應被濾掉");
assert.equal(r.data.locations[0].elements["3小時降雨機率"].length, 2);
assert.equal(r.data.locations[0].elements["天氣現象"][0].values.Weather, "多雲");
let last = new URL(calls.at(-1).url);
assert.equal(last.pathname, "/api/v1/rest/datastore/F-D0047-005");
assert.equal(last.searchParams.get("LocationName"), "桃園區");
assert.equal(last.searchParams.get("Authorization"), null, "授權碼不可出現在網址");
assert.equal(calls.at(-1).auth, "FAKE-KEY-FOR-TEST");
r = await call("township_forecast", { county: "桃園" });
assert.equal(r.data.locations.length, 2);
assert.equal(new URL(calls.at(-1).url).searchParams.get("ElementName"), "溫度,3小時降雨機率,天氣現象");
r = await call("township_forecast", { county: "桃園市", range: "week" });
assert.equal(new URL(calls.at(-1).url).pathname.endsWith("F-D0047-007"), true);
r = await call("township_forecast", { county: "桃園市", township: "不存在區" });
assert.equal(r.isError, true);
r = await call("township_forecast", { county: "火星市" });
assert.equal(r.isError, true);

// 4. County 36-hour forecast
r = await call("county_forecast_36h", { county: "桃園市" });
assert.equal(r.data.counties[0].elements.Wx[0].name, "多雲");
assert.equal(new URL(calls.at(-1).url).searchParams.get("locationName"), "桃園市");

// 5. Observations
r = await call("current_observation", { lat: 24.99, lon: 121.3, limit: 2 });
assert.equal(r.data.stations[0].station_name, "桃園");
assert.ok(r.data.stations[0].distance_km < 1);
assert.equal(r.data.stations[0].weather, null, "-99 應轉成 null");
assert.equal(r.data.stations[0].air_pressure_hpa, null);
assert.equal(r.data.stations[0].daily_low_c, 14.2);
assert.equal(r.data.stations[0].lat, 24.9925, "應使用 WGS84 座標");
r = await call("current_observation", { county: "台北市" });
assert.equal(r.data.stations.length, 1);
assert.equal(r.data.stations[0].station_id, "466920");

// 6. Warnings and advisories
r = await call("weather_warnings", { details: true });
assert.equal(r.data.active.length, 1);
assert.equal(r.data.active[0].hazards[0].phenomena, "低溫");
assert.deepEqual(r.data.counties_without_warnings, ["桃園市"]);
assert.deepEqual(r.data.details[0].hazards[0].areas, ["新竹縣", "苗栗縣"]);
assert.match(r.data.details[0].text, /冷氣團/);
r = await call("weather_warnings", { county: "苗栗縣", details: true });
assert.equal(r.data.details.length, 1);

// 7. Raw query and errors
r = await call("cwa_raw_query", { dataset_id: "F-C0032-001", params: { locationName: ["桃園市", "臺北市"], Authorization: "evil" } });
last = new URL(calls.at(-1).url);
assert.equal(last.searchParams.get("locationName"), "桃園市,臺北市");
assert.equal(last.searchParams.get("Authorization"), null);
r = await call("cwa_raw_query", { dataset_id: "O-A0003-001" });
assert.equal(r.isError, true);
assert.match(r.data, /拒絕/);
assert.ok(!r.data.includes("FAKE-KEY"), "錯誤訊息不可含授權碼");
r = await call("cwa_raw_query", { dataset_id: "../../etc" });
assert.equal(r.isError, true);
const nokey = await worker.fetch(new Request(base + `/mcp/${SECRET}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "county_forecast_36h", arguments: {} } }) }), { MCP_SECRET: SECRET }, ctx);
assert.match((await nokey.json()).result.content[0].text, /CWA_API_KEY/);

console.log("全部測試通過，共呼叫氣象署（模擬）", calls.length, "次");
