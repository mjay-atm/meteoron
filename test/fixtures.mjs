// Mocked CWA responses (field layout matches real CWA data fetched 2026-12-22)
// Times are generated on 3-hour boundaries in Taiwan time
export const H = 3600e3;
export const start3h = (() => { const tw = Date.now() + 8 * H; return tw - (tw % (3 * H)) - 8 * H; })();
export const tIso = (ms) => new Date(ms + 8 * H).toISOString().replace(/\.\d+Z$/, "+08:00");
export const start12h = (() => { const tw = Date.now() + 8 * H; const d = tw - (tw % (24 * H)); const six = d + 6 * H, eighteen = d + 18 * H; const s = tw >= eighteen ? eighteen : tw >= six ? six : d - 6 * H; return s - 8 * H; })();
const space = (ms) => tIso(ms).replace("T", " ").replace("+08:00", "");

export const WIND = [["4", "3", "東北風"], [">= 11", ">= 6", "偏北風"], ["1", "<= 1", "西南風"], ["6", "4", "偏東風"], ["-", "-", "-"], ["2", "2", "-99"]];
export function week(locations) {
  return { success: "true", records: { Locations: [{ DatasetDescription: "臺灣各縣市鄉鎮未來1週逐12小時天氣預報", LocationsName: "台灣", Location: locations.map(([name, lat, lon]) => ({
    LocationName: name, Geocode: "1", Latitude: String(lat), Longitude: String(lon),
    WeatherElement: [
      { ElementName: "最高溫度", Time: [0, 1, 2, 3, 4, 5].map((i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ MaxTemperature: String(20 + i) }] })) },
      { ElementName: "最低溫度", Time: [0, 1, 2, 3, 4, 5].map((i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ MinTemperature: String(14 + i) }] })) },
      { ElementName: "12小時降雨機率", Time: [0, 1, 2, 3, 4, 5].map((i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ ProbabilityOfPrecipitation: i < 3 ? "10" : "-" }] })) },
      { ElementName: "天氣現象", Time: [0, 1, 2, 3, 4, 5].map((i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ Weather: i === 3 ? "多雲短暫雨" : "晴時多雲", WeatherCode: "02" }] })) },
      // As CWA writes them: light, moderate, capped at both ends, and missing
      { ElementName: "風速", Time: WIND.map(([ws, bf], i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ WindSpeed: ws, BeaufortScale: bf }] })) },
      { ElementName: "風向", Time: WIND.map(([, , wd], i) => ({ StartTime: tIso(start12h + i * 12 * H), EndTime: tIso(start12h + (i + 1) * 12 * H), ElementValue: [{ WindDirection: wd }] })) },
    ],
  })) }] } };
}

export function town3day(towns, withElements) {
  return { success: "true", records: { Locations: [{ DatasetDescription: "臺灣各縣市鄉鎮未來3天天氣預報", LocationsName: "桃園市", Location: towns.map(([name, lat, lon]) => ({
    LocationName: name, Geocode: "6800", Latitude: String(lat), Longitude: String(lon),
    WeatherElement: withElements ? [
      { ElementName: "溫度", Time: Array.from({ length: 30 }, (_, i) => ({ DataTime: tIso(start3h + i * H), ElementValue: [{ Temperature: String(15 + (i % 8)) }] })) },
      { ElementName: "相對濕度", Time: Array.from({ length: 30 }, (_, i) => ({ DataTime: tIso(start3h + i * H), ElementValue: [{ RelativeHumidity: String(70 + (i % 5)) }] })) },
      { ElementName: "風速", Time: Array.from({ length: 10 }, (_, i) => ({ DataTime: tIso(start3h + i * 3 * H), ElementValue: [{ WindSpeed: "2", BeaufortScale: i === 1 ? "<= 1" : "2" }] })) },
      { ElementName: "風向", Time: Array.from({ length: 10 }, (_, i) => ({ DataTime: tIso(start3h + i * 3 * H), ElementValue: [{ WindDirection: "偏東風" }] })) },
      { ElementName: "3小時降雨機率", Time: Array.from({ length: 10 }, (_, i) => ({ StartTime: tIso(start3h + i * 3 * H), EndTime: tIso(start3h + (i + 1) * 3 * H), ElementValue: [{ ProbabilityOfPrecipitation: i === 6 ? "80" : "10" }] })) },
      { ElementName: "天氣現象", Time: Array.from({ length: 10 }, (_, i) => ({ StartTime: tIso(start3h + i * 3 * H), EndTime: tIso(start3h + (i + 1) * 3 * H), ElementValue: [{ Weather: i === 6 ? "短暫雨" : "晴", WeatherCode: "01" }] })) },
    ] : [
      { ElementName: "天氣現象", Time: [{ StartTime: tIso(start3h), EndTime: tIso(start3h + 3 * H), ElementValue: [{ Weather: "晴", WeatherCode: "01" }] }] },
    ],
  })) }] } };
}

const station = (name, county, town, lat, lon, t) => ({
  StationName: name, StationId: "C-" + name, ObsTime: { DateTime: tIso(start3h) },
  GeoInfo: { Coordinates: [{ CoordinateName: "TWD67", StationLatitude: "0", StationLongitude: "0" }, { CoordinateName: "WGS84", StationLatitude: String(lat), StationLongitude: String(lon) }], CountyName: county, TownName: town },
  WeatherElement: { Weather: "晴", Now: { Precipitation: "0.0" }, WindDirection: "120.0", WindSpeed: "1.5", AirTemperature: String(t), RelativeHumidity: "66", AirPressure: "1011.9",
    GustInfo: { PeakGustSpeed: "-99", Occurred_at: { WindDirection: "-99", DateTime: "-99" } },
    DailyExtreme: { DailyHigh: { TemperatureInfo: { AirTemperature: "20.5", Occurred_at: { DateTime: tIso(start3h - 2 * H) } } }, DailyLow: { TemperatureInfo: { AirTemperature: "15.2", Occurred_at: { DateTime: tIso(start3h - 10 * H) } } } } },
});

/** Texts issued by CWA: strong wind on 2026-10-23 (373 characters), low temperature on 2026-12-24, high temperature on 2026-10-24 */
export const texts = {
  wind: "颱風及其外圍環流影響，23日晚上至24日清晨基隆市、新北市、宜蘭縣局部地區有平均風12級以上或陣風14級以上發生的機率(紅色燈號)，臺北市、桃園市、新竹市、新竹縣、苗栗縣、臺中市、南投縣、彰化縣、雲林縣、嘉義縣、臺南市、屏東縣、花蓮縣、臺東縣(含蘭嶼、綠島)、澎湖縣、連江縣局部地區有平均風9級以上或陣風11級以上發生的機率(橙色燈號)，嘉義市、高雄市、金門縣局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)；24日白天起風力稍減，屏東縣、蘭嶼、綠島、連江縣局部地區仍有平均風9級以上或陣風11級以上發生的機率(橙色燈號)，基隆市、新北市、桃園市、新竹市、新竹縣、苗栗縣、臺中市、南投縣、彰化縣、雲林縣、嘉義縣、臺南市、高雄市、宜蘭縣、花蓮縣、臺東縣局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請嚴加防範。",
  cold: "25日寒流南下，中部以北及東北部天氣明顯轉冷，26日、27日寒流影響，各地天氣非常寒冷；25日晚起至26日臺中以北、宜蘭局部地區有持續10度左右或以下氣溫(橙色燈號)發生的機率，彰化至臺南、南投及花蓮局部地區及金門有10度左右或以下氣溫、連江有6度左右氣溫(黃色燈號)發生的機率。",
  heat: "颱風外圍環流沉降影響，花蓮縣及臺東縣已有焚風發生，今(24)日臺東縣為橙色燈號，有38度極端高溫出現的機率；花蓮縣為黃色燈號，請注意。",
};

/** A CAP file with one entry per level: [lamp colour, ...township names]; `more` replaces fields of every entry */
export const townAlert = (headline, description, start, end, levels, more = {}) => ({ success: "true", records: { info: levels.map(([lamp, ...towns]) => ({
  language: "zh-TW", urgency: "Future", effective: tIso(start), onset: tIso(start), expires: tIso(end), headline, description,
  parameter: [{ valueName: "alert_title", value: headline }, { valueName: "alert_color", value: lamp }],
  area: towns.map((areaDesc) => ({ areaDesc, geocode: { valueName: "Taiwan_Geocode_103", value: "0" } })), ...more,
})) } });

export const TOWNS = [["桃園區", 24.99572, 121.293452], ["中壢區", 24.965, 121.225], ["大溪區", 24.88, 121.29]];
export const samples = {
  "F-D0047-091": week([["桃園市", 24.99572, 121.293452], ["臺北市", 25.038, 121.564], ["屏東縣", 22.669, 120.488]]),
  "F-D0047-007": week(TOWNS),
  "F-C0032-001": { success: "true", records: { location: [{ locationName: "桃園市", weatherElement: [
    { elementName: "Wx", time: [0, 1, 2].map((i) => ({ startTime: space(start12h + i * 12 * H), endTime: space(start12h + (i + 1) * 12 * H), parameter: { parameterName: "晴時多雲", parameterValue: "2" } })) },
    { elementName: "PoP", time: [0, 1, 2].map((i) => ({ startTime: space(start12h + i * 12 * H), endTime: space(start12h + (i + 1) * 12 * H), parameter: { parameterName: "20", parameterUnit: "百分比" } })) },
    { elementName: "CI", time: [0, 1, 2].map((i) => ({ startTime: space(start12h + i * 12 * H), endTime: space(start12h + (i + 1) * 12 * H), parameter: { parameterName: "稍有寒意" } })) },
  ] }] } },
  "W-C0033-001": { success: "true", records: { location: [
    { locationName: "屏東縣", geocode: 10013, hazardConditions: { hazards: [{ info: { language: "zh-TW", phenomena: "陸上強風", significance: "特報" }, validTime: { startTime: "2026-12-22 04:18:00", endTime: "2026-12-22 23:00:00" } }] } },
    { locationName: "桃園市", geocode: 68000, hazardConditions: { hazards: [] } },
  ] } },
  "W-C0033-002": { success: "true", records: { record: [{ datasetInfo: { datasetDescription: "陸上強風特報", validTime: { startTime: "2026-12-22 04:18:00", endTime: "2026-12-22 23:00:00" }, issueTime: "2026-12-22 04:18:00" },
    contents: { content: { contentLanguage: "zh-TW", contentText: "\n   一、概述：東北風偏強，屏東縣局部地區有平均風6級以上的機率(黃色燈號)，請注意。\n\n二、注意(警戒)事項\n黃色燈號：注意！\n  " } },
    hazardConditions: { hazards: { hazard: [{ info: { language: "zh-TW", phenomena: "陸上強風", significance: "特報", affectedAreas: { location: [{ locationName: "恆春半島" }] } } }] } } }] } },
  // Heavy rain: lifted. Low temperature: in force until tomorrow. High temperature: over since October, still online. Strong wind: none.
  "W-C0033-003": townAlert("解除大雨特報", "由於降雨趨於緩和，發生大雨的機率降低，故解除大雨特報。", start3h, start3h + 24 * H, [["黃色", "桃園市"]], { urgency: "Past" }),
  "W-C0033-004": townAlert("低溫特報", texts.cold, start3h, start3h + 24 * H, [["橙色", "桃園市桃園區"], ["橙色", "桃園市中壢區"], ["黃色", "桃園市大溪區", "臺北市信義區"]]),
  "W-C0033-005": townAlert("高溫資訊", texts.heat, Date.parse("2026-10-24T14:22:00+08:00"), Date.parse("2026-10-24T17:00:00+08:00"), [["橙色", "臺東縣關山鎮"], ["黃色", "桃園市桃園區"]]),
  "W-C0033-006": { success: "true", records: { info: [] } },
  "O-A0001-001": { success: "true", records: { Station: [
    station("桃園", "桃園市", "桃園區", 24.992425, 121.323172, 20.3),
    station("中德", "桃園市", "桃園區", 24.98, 121.30, 19.1),
    station("中壢", "桃園市", "中壢區", 24.96, 121.22, 18.0),
    station("信義", "臺北市", "信義區", 25.037, 121.565, 19.2),
    station("壞站", "臺北市", "信義區", 25.038, 121.564, -99),
  ] } },
  "O-A0003-001": { success: "true", records: { Station: [(() => {
    const s = station("新屋", "桃園市", "新屋區", 24.98, 121.12, 18.5);
    s.StationId = "467050";
    s.WeatherElement.GustInfo = { PeakGustSpeed: "9.1", Occurred_at: { WindDirection: "30.0", DateTime: tIso(start3h - H) } };
    s.WeatherElement.Max10MinAverage = { WindSpeed: "5.2", Occurred_at: { WindDirection: "20.0", DateTime: tIso(start3h - 2 * H) } };
    return s;
  })()] } },
  "O-A0002-001": { success: "true", records: { Station: [] } },
  "A-B0062-001": { success: "true", records: { locations: { location: [{ CountyName: "桃園市", time: [{ Date: "2026-12-22", SunRiseTime: "06:37", SunSetTime: "17:12" }] }] } } },
};

/** A station that reports every 10 minutes, with CWA's word of one time (ms), and gauges: [station ID, ms, rain of the last 10 minutes as CWA writes it] */
export const liveStation = (word, at) => { const s = station("屏東", "屏東縣", "屏東市", 22.660269, 120.494027, 20.5); s.StationId = "C2R170"; s.ObsTime.DateTime = tIso(at); s.WeatherElement.Weather = word; return s; };
export const gauges = (...list) => ({ success: "true", records: { Station: list.map(([id, at, mm]) => ({ StationName: "x", StationId: id, ObsTime: { DateTime: tIso(at) }, GeoInfo: { CountyName: "屏東縣" }, RainfallElement: { Past10Min: { Precipitation: mm } } })) } });

export const calls = [];
export function installMockCwa() {
globalThis.fetch = async (url, init) => {
  const u = new URL(url);
  calls.push({ url: String(url), auth: init?.headers?.Authorization });
  const id = u.pathname.split("/").pop();
  if (id === "F-D0047-005") {
    const loc = u.searchParams.get("LocationName");
    const one = loc ? TOWNS.filter((t) => t[0] === loc) : TOWNS;
    return new Response(JSON.stringify(town3day(one, !!loc)));
  }
  if (id === "F-D0047-091" && u.searchParams.get("LocationName")) {
    return new Response(JSON.stringify(week([["桃園市", 24.99572, 121.293452]])));
  }
  return new Response(JSON.stringify(samples[id] ?? { success: "false", message: "no sample" }));
};
}

