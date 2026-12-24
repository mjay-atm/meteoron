// Shortening CWA's advisory texts to one county, with real texts (test/warning-samples.mjs)
import assert from "node:assert/strict";
import { test } from "node:test";
import { countyWarning } from "../src/warning-text.js";
import { COUNTIES } from "../src/cwa.js";
import { texts } from "./warning-samples.mjs";

const short = (key, county) => { const { text, areas } = texts[key]; return countyWarning(text, county, areas); };
const isPartOf = (part, whole) => { const rest = whole[Symbol.iterator](); return [...part].every((c) => rest.some((x) => x === c)); };
/** Counties whose name or part CWA's area list holds */
const affected = ({ areas }) => COUNTIES.filter((c) => areas.some(({ name }) => name.startsWith(c)
  || { 基隆北海岸: ["基隆市", "新北市"], 北海岸: ["新北市"], 恆春半島: ["屏東縣"], 蘭嶼綠島: ["臺東縣"] }[name]?.includes(c)));

test("one level: only the chosen county is left, with its time, level and lamp colour", () => {
  assert.deepEqual(short("wind", "桃園市"), { text: "東北風增強，25日上午起桃園市局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請注意。", lamp: "黃色" });
  assert.equal(short("wind", "臺東縣").text, "東北風增強，25日上午起臺東縣(含蘭嶼、綠島)局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請注意。");
});

test("a county that the area list has but the text does not name gets the whole text", () => {
  assert.deepEqual(short("wind", "基隆市"), { text: texts.wind.text, lamp: "黃色" });
});

test("two levels: each county keeps its own level, and the time written before the first one", () => {
  assert.deepEqual(short("windTwoLevels", "桃園市"), { text: "東北風明顯偏強，6日上午至7日晚上桃園市局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請注意防範。", lamp: "黃色" });
  assert.deepEqual(short("windTwoLevels", "屏東縣"), { text: "東北風明顯偏強，6日上午至7日晚上屏東縣局部地區有平均風9級以上或陣風11級以上發生的機率(橙色燈號)，請注意防範。", lamp: "橙色" });
  assert.deepEqual(short("windIslands", "臺東縣"), {
    text: "颱風外圍環流影響及東北風明顯偏強，21日上午至22日晚上蘭嶼、綠島局部地區有平均風9級以上或陣風11級以上發生的機率(橙色燈號)，臺東縣局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請注意防範。",
    lamp: "橙色",
  });
});

test("two days: a county at the end of a text of over 300 characters keeps both", () => {
  assert.ok(texts.windTwoDays.text.length > 300);
  assert.equal(short("windTwoDays", "桃園市").text, "颱風及其外圍環流影響，23日晚上至24日清晨桃園市局部地區有平均風9級以上或陣風11級以上發生的機率(橙色燈號)；24日白天起風力稍減，桃園市局部地區有平均風6級以上或陣風8級以上發生的機率(黃色燈號)，請嚴加防範。");
  // Nothing for the second day: the change in wind stays, as it concerns everyone
  assert.equal(short("windTwoDays", "臺北市").text, "颱風及其外圍環流影響，23日晚上至24日清晨臺北市局部地區有平均風9級以上或陣風11級以上發生的機率(橙色燈號)；24日白天起風力稍減，請嚴加防範。");
});

test("a later sentence about other areas goes, and stays for its own", () => {
  assert.ok(short("windLater", "桃園市").text.endsWith("(黃色燈號)，請注意防範。"));
  assert.ok(short("windLater", "臺東縣").text.endsWith("，請注意防範。下午起蘭嶼、綠島風力稍減弱。"));
});

test("rain: regions stay in CWA's words, and mountains are told from the whole county", () => {
  const cause = "東北季風影響及對流雲系發展旺盛，易有短延時強降雨，今(2)日", rest = "有局部大雨發生的機率，請注意雷擊及強陣風，山區請慎防坍方及落石。";
  assert.equal(short("rain", "桃園市").text, `${cause}中部以北山區${rest}`);
  assert.equal(short("rain", "花蓮縣").text, `${cause}花蓮山區${rest}`);
  assert.equal(short("rain", "臺東縣").text, `${cause}臺東地區${rest}`);
  assert.equal(short("rain", "臺南市").text, `${cause}南部地區${rest}`);
  assert.equal(short("rain", "嘉義縣").text, texts.rain.text, "listed for its mountains, which the text does not name clearly");
});

test("rain with two causes: each county keeps its own cause", () => {
  const rest = "有局部大雨發生的機率，請注意雷擊及強陣風，山區請慎防坍方、落石及溪水暴漲，低窪地區請慎防積水。";
  assert.equal(short("rainTwoCauses", "臺北市").text, `東北季風影響，易有短延時強降雨，今(5)日大臺北地區${rest}`);
  assert.equal(short("rainTwoCauses", "高雄市").text, `今(5)日午後對流發展旺盛，易有短延時強降雨，嘉義以南地區${rest}`);
  assert.equal(short("rainTwoCauses", "南投縣").text, `今(5)日午後對流發展旺盛，易有短延時強降雨，南投山區${rest}`);
});

test("rain with four levels: the levels of each county's mountains and lowland", () => {
  const cause = "第29號颱風及其外圍環流影響，今(23)晚至明(24)日", rest = "發生的機率，請注意瞬間大雨，山區請慎防坍方、落石、土石流，低窪地區請慎防積淹水，應避免前往山區及溪流活動。";
  assert.equal(short("rainFourLevels", "桃園市").text, `${cause}桃園市山區有局部豪雨或大豪雨，桃園市地區有局部大雨或豪雨${rest}`);
  assert.equal(short("rainFourLevels", "宜蘭縣").text, `${cause}宜蘭縣山區有局部大豪雨或超大豪雨，宜蘭縣地區有局部大雨或豪雨${rest}`);
  assert.equal(short("rainFourLevels", "花蓮縣").text, `${cause}花蓮縣山區有局部大雨或豪雨，花蓮地區有局部大雨${rest}`);
  assert.equal(short("rainFourLevels", "嘉義縣").text, `${cause}嘉義山區有局部大雨${rest}`);
  assert.equal(short("rainFourLevels", "新竹市").text, `${cause}新竹地區有局部大雨${rest}`);
});

test("the whole text when it disagrees with CWA's own area list", () => {
  // CWA corrected this list 15 minutes later: the text says mountains, the list the whole city
  assert.equal(short("rainListDiffers", "桃園市").text, texts.rainListDiffers.text);
  assert.match(short("rainListDiffers", "臺中市").text, /今\(24\)日臺中以北地區有局部大雨發生的機率/);
});

test("fog and typhoon: the seas and every statement about the county stay", () => {
  assert.equal(short("fog", "彰化縣").text, "今(20日)清晨彰化至臺南地區易有局部霧或低雲影響能見度，彰化已或將出現能見度不足200公尺的現象，請注意。");
  const seas = "[警戒區域及事項] 海上：巴士海峽、臺灣東半部海面、臺灣北部海面及臺灣海峽南部航行及作業船隻應嚴加戒備。";
  assert.equal(short("typhoon", "花蓮縣").text, `${seas}陸上：花蓮應嚴加戒備。`);
  assert.equal(short("typhoon", "屏東縣").text, `${seas}陸上：恆春半島應嚴加戒備。`);
});

test("cold: ranges, and two temperatures under one lamp colour", () => {
  const cold = "26日、27日寒流影響，各地天氣非常寒冷；25日晚起至26日";
  assert.deepEqual(short("cold", "桃園市"), { text: `25日寒流南下，中部以北天氣明顯轉冷，${cold}臺中以北局部地區有持續10度左右或以下氣溫(橙色燈號)發生的機率。`, lamp: "橙色" });
  assert.deepEqual(short("cold", "臺南市"), { text: `25日寒流南下，${cold}彰化至臺南局部地區有10度左右或以下氣溫(黃色燈號)發生的機率。`, lamp: "黃色" });
  assert.equal(short("cold", "連江縣").text, `25日寒流南下，${cold}連江有6度左右氣溫(黃色燈號)發生的機率。`);
});

test("heat: what is said of another county's lamp colour goes with it", () => {
  assert.deepEqual(short("heat", "臺東縣"), { text: "颱風外圍環流沉降影響，臺東縣已有焚風發生，今(24)日臺東縣為橙色燈號，有38度極端高溫出現的機率，請注意。", lamp: "橙色" });
  assert.deepEqual(short("heat", "花蓮縣"), { text: "颱風外圍環流沉降影響，花蓮縣已有焚風發生，今(24)日花蓮縣為黃色燈號，請注意。", lamp: "黃色" });
  assert.equal(short("heatTwoSentences", "臺南市").text, "天氣晴朗炎熱，今(26)日中午前後臺南市為橙色燈號，有連續出現36度高溫的機率，請加強注意。");
  assert.equal(short("heatTwoSentences", "屏東縣").text, "天氣晴朗炎熱，今(26)日中午前後屏東縣為黃色燈號，請注意。");
});

test("wording that is not known leaves the whole text", () => {
  const { text, areas } = texts.wind;
  for (const changed of [
    text.replace("局部地區有", "沿海空曠地區有"),
    text.replace("(黃色燈號)", "(黃色燈號)，其中恆春半島風力較強"),
    text.replace("請注意。", "請注意。北部沿海請特別注意。"),
    text.replace("25日上午起", "25日上午起除高雄市外"),
    text.replace("、新竹市", "、台北市"),
    text.replace("東北風增強", "阿里山已有強風"),
    text.replace("，請注意", "，並可能持續增強，請注意"),
    text.replace("請注意。", "請注意。26日將再增強。"),
    text.replace("黃色燈號", "紫色燈號"),
  ]) {
    assert.notEqual(changed, text);
    assert.equal(countyWarning(changed, "桃園市", areas).text, changed);
  }
  assert.equal(countyWarning(text, "桃園市", []).text, text, "no area list to compare with");
  assert.equal(countyWarning(text, "高雄市", areas).text, text, "not in the area list");
});

test("every county of every text: words are only removed, and no other county is named", () => {
  let shortened = 0;
  for (const [key, sample] of Object.entries(texts)) {
    for (const county of affected(sample)) {
      const { text } = short(key, county);
      if (text === sample.text) continue;
      shortened++;
      assert.ok(isPartOf(text, sample.text), `${key} ${county}`);
      for (const other of COUNTIES) if (other !== county) assert.ok(!text.includes(other), `${key} ${county}: ${other}`);
      if (sample.text.includes(county)) assert.equal(text.split(county).length, sample.text.split(county).length, `${key}: every mention of ${county} stays`);
    }
  }
  assert.ok(shortened > 100, `${shortened} texts`);
});
