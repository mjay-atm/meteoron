// An archive like CWA's township forecast for all of Taiwan (F-D0047-093.zip, layout seen on 2027-01-01), built from the ZIP format's description.
import { crc32, deflateRawSync } from "node:zlib";
import { COUNTIES } from "../src/cwa.js";

const HOUR = 3600e3, tw = (ms) => new Date(ms + 8 * HOUR).toISOString().replace(/\.\d+Z$/, "+08:00");
const tag = (name, text) => `<${name}>${text}</${name}>`;

/** files: name -> text */
export function zip(files) {
  const parts = [], list = [];
  let at = 0;
  const add = (to, sig, fields, ...rest) => { // fields: [bytes, value]
    const head = Buffer.alloc(4 + fields.reduce((n, [size]) => n + size, 0));
    head.writeUInt32LE(sig);
    fields.reduce((p, [size, v]) => (head.writeUIntLE(v, p, size), p + size), 4);
    to.push(head, ...rest);
    return head.length + rest.reduce((n, b) => n + b.length, 0);
  };
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), packed = deflateRawSync(raw), title = Buffer.from(name), extra = Buffer.from([0x55, 0x54, 1, 0, 0]);
    const both = [[2, 20], [2, 0], [2, 8], [2, 0], [2, 0], [4, crc32(raw)], [4, packed.length], [4, raw.length], [2, title.length]];
    add(list, 0x02014b50, [[2, 20], ...both, [2, 0], [2, 0], [2, 0], [2, 0], [4, 0], [4, at]], title);
    at += add(parts, 0x04034b50, [...both, [2, extra.length]], title, extra); // the extra bytes stand here only, so the two places differ in length
    parts.push(packed); at += packed.length;
  }
  const n = Object.keys(files).length, size = list.reduce((sum, b) => sum + b.length, 0);
  add(list, 0x06054b50, [[2, 0], [2, 0], [2, n], [2, n], [4, size], [4, at], [2, 0]]);
  return new Uint8Array(Buffer.concat([...parts, ...list]));
}

/** One county's file. times: in ms, each `hours` long when they are periods; speed(town, k): text in m/s */
export function countyXml({ county, towns, issued, times, hours = 0, speed, filler = 1 }) {
  const element = (name, values) => tag("WeatherElement", `\n${tag("ElementName", name)}\n${times.map((t, k) => tag("Time", `\n${hours ? tag("StartTime", tw(t)) + tag("EndTime", tw(t + hours * HOUR)) : tag("DataTime", tw(t))}\n${tag("ElementValue", values(k))}\n`)).join("\n")}\n`);
  const level = (v) => (v.startsWith("&gt;") ? "&gt;= 6" : String([0.3, 1.6, 3.4, 5.5, 8, 10.8].filter((x) => +v >= x).length));
  const location = (code, i) => tag("Location", `\n${tag("LocationName", `區${i}`)}\n${tag("Geocode", code)}\n${element("溫度", () => tag("Temperature", "18"))}
${element("風速", (k) => tag("WindSpeed", speed(i, k)) + tag("BeaufortScale", level(speed(i, k))))}\n${element("風向", (k) => tag("WindDirection", k % 2 ? "偏北風" : "東北風"))}
${element("天氣預報綜合描述", () => tag("WeatherDescription", "多雲。降雨機率20%。溫度攝氏18度。稍有寒意。偏北風 平均風速3-4級(每秒7公尺)。相對濕度85%。".repeat(filler)))}\n`);
  return `<?xml version="1.0" encoding="utf-8"?>\n<cwaopendata xmlns="urn:cwa:gov:tw:cwacommon:0.1">${tag("Dataset", `\n${tag("DatasetInfo", `<WindSpeed description="風速" unit="公尺/秒"/>${tag("IssueTime", tw(issued))}`)}
${tag("Locations", `\n${tag("LocationsName", county)}\n${towns.map(location).join("\n")}\n`)}\n`)}\n</cwaopendata>\n`;
}

/** The whole archive: two townships per county unless `towns` says otherwise, the files in English and those for whole counties. change(files): may alter the texts */
export function townshipZip({ issued, speed = (i, k) => String(1 + ((i + k) % 9)), towns = 2, filler = 1, change = () => {} }) {
  const files = {}, first = Math.floor(issued / (3 * HOUR)) * 3 * HOUR + 3 * HOUR, steps = (n, hours) => Array.from({ length: n }, (_, k) => first + k * hours * HOUR);
  COUNTIES.forEach((county, c) => {
    const common = { county, towns: Array.from({ length: towns }, (_, i) => String(10000000 + c * 1000 + i)), issued, speed, filler };
    files[`${10000 + c}_72hr_CH.xml`] = countyXml({ ...common, times: steps(32, 3) });
    files[`${10000 + c}_72hr_EN.xml`] = "<not read/>";
    files[`${10000 + c}_Weekday_CH.xml`] = countyXml({ ...common, times: steps(14, 12), hours: 12 });
  });
  files["TAIWAN_72hr_CH.xml"] = files["TAIWAN_Weekday_CH.xml"] = "<not read/>";
  change(files);
  return zip(files);
}
