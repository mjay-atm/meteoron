/**
 * Shortens CWA's advisory text to one county, for the page.
 * It is a safety text, so words are only removed, never written, and every part of the text has to be recognised.
 * If a part is unknown, or the result disagrees with the list of affected areas that CWA sends along, there is
 * no short text and the caller shows CWA's own.
 */

// Main island from north to south, for ranges such as 嘉義以南 and 彰化至臺南; 南投縣 lies beside 彰化縣 (row 6)
const WEST = [["基隆市"], ["臺北市", "新北市"], ["桃園市"], ["新竹市", "新竹縣"], ["苗栗縣"], ["臺中市"], ["彰化縣"], ["雲林縣"], ["嘉義市", "嘉義縣"], ["臺南市"], ["高雄市"], ["屏東縣"]];
const NANTOU_ROW = 6;
const EAST = ["宜蘭縣", "花蓮縣", "臺東縣"];
const MAIN_ISLAND = [...WEST.flat(), "南投縣", ...EAST];
const ALL = [...MAIN_ISLAND, "澎湖縣", "金門縣", "連江縣"];
const shortName = (county) => county.slice(0, 2);
const SHORT = [...new Set(ALL.map(shortName))];

/** Regions: `yes` counties are always in them, `maybe` only at times. `local`: a part of a county, not all of it */
const PLACES = {
  基隆北海岸: { yes: ["基隆市", "新北市"], local: true }, 北海岸: { yes: ["新北市"], local: true },
  恆春半島: { yes: ["屏東縣"], local: true }, 馬祖: { yes: ["連江縣"], local: true },
  蘭嶼綠島: { yes: ["臺東縣"], local: true }, 蘭嶼: { yes: ["臺東縣"], local: true }, 綠島: { yes: ["臺東縣"], local: true },
  大臺北: { yes: ["臺北市", "新北市"], maybe: ["基隆市"] },
  桃竹苗: { yes: ["桃園市", "新竹市", "新竹縣", "苗栗縣"] }, 竹苗: { yes: ["新竹市", "新竹縣", "苗栗縣"] },
  高屏: { yes: ["高雄市", "屏東縣"] },
  北部: { yes: ["臺北市", "新北市", "桃園市"], maybe: ["基隆市", "新竹市", "新竹縣", "宜蘭縣"] },
  中部: { yes: ["臺中市", "彰化縣"], maybe: ["苗栗縣", "南投縣", "雲林縣"] },
  南部: { yes: ["臺南市", "高雄市", "屏東縣"], maybe: ["嘉義市", "嘉義縣"] },
  東北部: { yes: ["宜蘭縣"], maybe: ["基隆市", "新北市"] },
  東南部: { yes: ["臺東縣"], maybe: ["花蓮縣"] },
  東部: { yes: ["花蓮縣", "臺東縣"], maybe: ["宜蘭縣"] },
  東半部: { yes: EAST },
  臺灣各: { yes: MAIN_ISLAND }, // 臺灣各地區
};

const oneOf = (list) => [...list].sort((a, b) => b.length - a.length).join("|");
const PLACE = new RegExp(
  `(?:(?<from>${oneOf(SHORT)})至(?<to>${oneOf(SHORT)})(?![縣市])` +
  `|(?<edge>${oneOf(SHORT)}|中部)以(?<side>北|南)` +
  `|(?<county>${oneOf(ALL)})(?:\\(含[^()]*\\))?` +
  `|(?<region>${oneOf(Object.keys(PLACES))})` +
  `|(?<short>${oneOf(SHORT)}))(?<suffix>局部地區(?:\\([^()]*\\))?|地區|山區)?`, "y");

const rowOf = (short) => WEST.findIndex((row) => row.some((c) => shortName(c) === short));

/** The counties that a matched place covers; null when a range makes no sense */
function coverage({ from, to, edge, side, county, region, short }) {
  if (county) return { yes: [county] };
  if (region) return PLACES[region];
  if (short) {
    const both = ALL.filter((c) => shortName(c) === short);
    return both.length === 1 ? { yes: both } : { yes: [], maybe: both }; // 新竹, 嘉義: the city, the county or both
  }
  if (edge === "中部") {
    return side === "北"
      ? { yes: WEST.slice(0, NANTOU_ROW + 1).flat(), maybe: ["南投縣", "雲林縣"] }
      : { yes: [...WEST.slice(rowOf("臺中")).flat(), "南投縣"], maybe: ["苗栗縣"] };
  }
  const first = side === "北" ? 0 : rowOf(from || edge);
  const last = side === "南" ? WEST.length - 1 : rowOf(to || edge);
  if (first < 0 || last < first) return null;
  const yes = WEST.slice(first, last + 1).flat();
  if (first < NANTOU_ROW && last > NANTOU_ROW) yes.push("南投縣");
  return { yes, maybe: first === NANTOU_ROW || last === NANTOU_ROW ? ["南投縣"] : [] };
}

// Levels, lowest first
const RAIN = ["大雨", "豪雨", "大豪雨", "超大豪雨"], LAMPS = ["黃色", "橙色", "紅色"];
const RAINS = oneOf(RAIN), LAMP = `(?<lamp>${LAMPS.join("|")})燈號`;
const CHANCE = `(?:\\(${LAMP}\\))?發生的機率`;

/** What CWA says about a list of places. A wording that is not here is not touched. */
const PREDICATES = [
  `[仍將亦]?有平均風\\d+級以上或陣風\\d+級以上發生的機率\\(${LAMP}\\)`,
  `風力稍減弱?`,
  `[仍亦]?有局部(?:(?:${RAINS})或)?(?<rain>${RAINS})(?<ending>發生的機率)?`,
  `已有(?:局部)?(?:${RAINS})(?:發生)?`,
  `亦有局部較大雨勢發生`,
  `易有(?:局部霧或低雲|低雲或局部霧|局部霧|局部濃霧|低雲)影響能見度`,
  `(?:已|將|已或將)出現能見度不足\\d+公尺的現象`,
  `能見度亦?較低`,
  `應嚴加戒備`,
  `有(?:局部|持續)?\\d+度(?:左右)?(?:或?以下)?(?:氣溫|低溫)(?<ending>${CHANCE})?`,
  `為${LAMP}`,
  `(?:已|亦)?有焚風發生(?:的機率)?`,
  `天氣(?<weather>[^，；。、及]{0,4}(?:冷|涼|熱))`, // background, not a warning
].map((p) => new RegExp(`^${p}$`));
const TWO_VALUES = /^有[^、]*(?:氣溫|低溫)(?=、)/; // 甲有10度以下氣溫、乙有6度以下氣溫(黃色燈號)發生的機率

// A time before the places, such as 今(24日)晚至明(25)日 or 25日上午起
const TIME = /^(?:陸上：)?[今明後()\d日至起凌清晨上中下午傍晚前白兩天、]*$/;
const DATED = /\d日|\d\)|今|明(?!顯)/;
// Said of the areas just before it (heat information)
const DETAIL = /^有(?:連續)?(?:出現)?\d+度(?:以上)?(?:極端)?高溫(?:出現)?的機率$/;
// Reasons belong to the areas after them; how the wind changes concerns everyone
const REASON = /(?:影響|旺盛|通過|強降雨)$/;
const TREND = /^\d+日(?:白天|上午|下午|晚上)?起?風力稍?(?:減|減弱|增強)$/;
const ATTENTION = /^請(?:加強注意|注意|注意防範|嚴加防範)$/;
// What may follow the areas: advice to everyone. Anything else could be about areas that were removed.
const CLOSING = /^\s*(?:$|請|並請|山區請|低[窪漥]地區請|應避免|連日降雨|並防強風豪雨|\(更正\)$)/;
// Advice to everyone may name terrain. Any other sign of a place means that a part is about certain areas.
const ADVICE = /山區請|低[窪漥]地區請|前往山區及溪流活動/g;
const PLACE_SIGN = new RegExp(`[台縣市鄉鎮區島嶼山海岸]|以北|以南|[東西南北中]部|東半部|馬祖|${oneOf(SHORT)}`);

/** Splits at the given marks but not inside brackets; each piece keeps the mark before it */
function split(text, marks) {
  const out = [];
  let depth = 0, from = 0, before = "";
  for (let i = 0; i <= text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] === ")") depth--;
    if (i < text.length && (depth > 0 || !marks.includes(text[i]))) continue;
    out.push({ before, text: text.slice(from, i) });
    before = text[i];
    from = i + 1;
  }
  return out;
}

/** Reads one comma-separated part: [{ text }] for words to everyone, or statements about areas; null when unknown */
function readPart(before, text) {
  if (!PLACE_SIGN.test(text.replace(ADVICE, ""))) return [{ before, text }];
  let at = 0;
  const placeAt = (i) => { PLACE.lastIndex = i; return PLACE.exec(text); };
  while (at < text.length && !placeAt(at)) at++;
  const lead = text.slice(0, at), items = [];
  if (!TIME.test(lead)) return null;
  for (let join = ""; ;) {
    const m = placeAt(at), cover = m && coverage(m.groups);
    if (!cover) return null;
    const suffix = m.groups.suffix || "";
    items.push({ join, name: m[0].slice(0, m[0].length - suffix.length), suffix, cover });
    at += m[0].length;
    if (!"、及和與".includes(text[at] || " ")) break;
    join = text[at++];
  }
  // 宜蘭及花蓮山區: a name takes the next 山區 or 地區. Local names such as 北海岸 stand alone, except for 局部地區.
  items.reduceRight((next, item) => {
    if (item.suffix) next = item;
    item.holder = item === next || !item.cover.local || next?.suffix.startsWith("局部") ? next : null;
    return next;
  }, null);
  // 澎湖縣局部地區(西嶼): the bracket is about one county only
  if (items.some((item) => item.suffix.endsWith(")") && items.filter((o) => o.holder === item).length > 1)) return null;

  let said = text.slice(at), more = [];
  const two = TWO_VALUES.exec(said);
  if (two) {
    more = readPart("、", said.slice(two[0].length + 1));
    if (!more?.[0].items) return null;
    said = two[0];
  }
  const m = PREDICATES.map((p) => p.exec(said)).find(Boolean);
  if (!m) return null;
  const { rain, lamp, ending, weather } = m.groups || {};
  return [{ before, lead, items, said, level: rain || lamp || null, weather: !!weather, open: !!m.groups && "ending" in m.groups && !ending, ending }, ...more];
}

/** Reads the whole text into units, the pieces between 。 and ；; null when any part is unknown */
function readUnits(summary) {
  const units = [];
  const sentences = split(summary, "。");
  for (const [n, sentence] of sentences.entries()) {
    // Typhoon warnings start with the seas, which concern no county
    const sea = /^(?:\[[^\]]*\]\s*)?海上：/.test(sentence.text);
    const clauses = sea ? [{ before: "", text: sentence.text }] : split(sentence.text, "；");
    for (const [c, clause] of clauses.entries()) {
      const parts = [];
      for (const [i, p] of (sea ? [clause] : split(clause.text, "，")).entries()) {
        const before = i ? p.before : c ? clause.before : sentence.before;
        const last = parts.at(-1);
        if (DETAIL.test(p.text)) {
          if (!last?.items) return null;
          last.said += before + p.text;
          continue;
        }
        const read = sea ? [{ before, text: p.text }] : readPart(before, p.text);
        if (!read) return null;
        parts.push(...read);
      }
      // 甲有局部大雨或豪雨，乙有局部大雨發生的機率: the ending belongs to both
      parts.reduceRight((ending, p) => {
        if (p.ending) return p.ending;
        if (p.open && ending) { p.borrowed = ending; p.level ||= LAMPS.find((l) => ending.includes(l)) || null; }
        return ending;
      }, null);
      units.push({ parts, sentence: n, ends: c === clauses.length - 1 });
    }
  }
  return units;
}

const scopeOf = (cover, suffix, county) => (cover.local && county !== "基隆市" ? "local" : suffix === "山區" ? "mountain" : "whole");

/** The part's places cut down to the county's: { list, levels }, or null when there are none */
function keepPlaces({ items, level }, county, loose) {
  // Without a level the area list cannot settle an unclear name, so it stays
  const kept = items.filter(({ cover }) => cover.yes.includes(county) || ((loose || !level) && cover.maybe?.includes(county)));
  if (!kept.length) return null;
  return {
    list: kept.map((item, i) => (i ? item.join : "") + item.name + (item.holder && kept[i + 1]?.holder !== item.holder ? item.holder.suffix : "")).join(""),
    levels: level ? kept.map((item) => ({ level, scope: LAMPS.includes(level) ? "whole" : scopeOf(item.cover, item.holder?.suffix, county) })) : [],
  };
}

/** Puts the text together again without the other counties; null when the county is not in it or something is unclear */
function shorten(units, county, loose) {
  const out = [], levels = [];
  let seen = false, any = false, inSentence = -1; // whether areas came by, whether the county's were among them, and in which sentence last
  let time = null, join = null; // the time of areas that were removed, and the mark before them, for what follows
  const push = (before, text) => { out.push([join ?? before, text]); join = null; };
  const pushTimed = (before, text) => { push(time ? time.before : before, (time ? time.lead : "") + text); time = null; };

  for (const [n, unit] of units.entries()) {
    // Background about the weather of a region goes by itself
    const parts = [];
    for (const p of unit.parts) {
      if (!p.weather) { parts.push(p); continue; }
      const mine = keepPlaces(p, county, true);
      if (mine) parts.push({ before: p.before, text: p.lead + mine.list + p.said });
      else if (p.lead) return null;
    }
    const isArea = (p) => !!p.items;
    const first = parts.findIndex(isArea), last = parts.findLastIndex(isArea);
    if (first < 0) {
      if (seen && !parts.every((p) => CLOSING.test(p.text) || TREND.test(p.text))) return null;
      for (const p of parts) push(p.before, p.text);
      continue;
    }
    seen = true;
    const intro = parts.slice(0, first), areas = parts.slice(first, last + 1), rest = parts.slice(last + 1);
    if (!areas.every(isArea) || !rest.every((p) => CLOSING.test(p.text))) return null;
    const mine = areas.map((p) => keepPlaces(p, county, loose));

    if (!mine.some(Boolean)) {
      const reasonsOnly = intro.every((p) => TREND.test(p.text) || (REASON.test(p.text) && !DATED.test(p.text)));
      if (any) {
        if (!reasonsOnly) return null;
        for (const p of intro) if (TREND.test(p.text)) push(p.before, p.text);
      } else {
        const next = units[n + 1]?.parts;
        if (!next?.some(isArea)) return null;
        if (!isArea(next[0])) { if (!reasonsOnly) return null; } // the next areas have reasons of their own
        else if (intro.length) { for (const p of intro) push(p.before, p.text); join = areas[0].before; }
      }
      for (const p of areas) if (p.lead) time = p;
      if (inSentence === unit.sentence && unit.ends) for (const p of rest) push(p.before, p.text);
      else if (!rest.every((p) => ATTENTION.test(p.text))) return null;
      continue;
    }

    if (areas[0].lead || intro.some((p) => DATED.test(p.text))) time = null;
    for (const p of intro) pushTimed(p.before, p.text);
    areas.forEach((p, i) => {
      if (!mine[i]) { if (p.lead) time = p; return; }
      let said = p.said;
      if (!any && said.startsWith("亦")) said = said.slice(1); // "also" would point at an area that was removed
      if (p.borrowed && !areas.some((q, k) => k > i && mine[k] && (q.ending || q.borrowed))) said += p.borrowed;
      if (p.lead) time = null;
      pushTimed(p.before, p.lead + mine[i].list + said);
      any = true;
      inSentence = unit.sentence;
      levels.push(...mine[i].levels);
    });
    for (const p of rest) push(p.before, p.text);
  }
  return any ? { text: out.map(([before, text], i) => (i ? before : "") + text).join(""), levels } : null;
}

/** Position of a rain level or lamp colour, lowest first; -1 when unknown */
export const levelRank = (level) => Math.max(RAIN.indexOf(level), LAMPS.indexOf(level));
/** The levels without those already covered: a higher level for the same place, or for the whole county */
function essence(levels) {
  const covers = (a, b) => (a.scope === "whole" || a.scope === b.scope) && (levelRank(a.level) > levelRank(b.level) || (a.level === b.level && a.scope !== b.scope));
  return [...new Set(levels.filter((b) => !levels.some((a) => covers(a, b))).map((x) => `${x.level} ${x.scope}`))].sort().join();
}

/** The county's entries in CWA's list of affected areas; null when it holds an unknown name */
function listedLevels(areas, county) {
  const out = [];
  for (const { level, name } of areas) {
    if (/海面|海峽/.test(name)) continue;
    PLACE.lastIndex = 0;
    const m = PLACE.exec(name), cover = m?.[0].length === name.length ? coverage(m.groups) : null;
    if (!cover) return null;
    if (cover.yes.includes(county)) out.push({ level, scope: scopeOf(cover, m.groups.suffix, county) });
  }
  return out;
}

/** The highest lamp colour (黃色, 橙色 or 紅色) of a list, or null */
const highestLamp = (levels) => LAMPS.findLast((l) => levels.includes(l)) ?? null;

/**
 * { text, lamp }: the advisory for one county, with CWA's own words about other areas left out, and its lamp colour
 * if CWA gives one. When the text cannot be shortened with certainty it is CWA's whole text.
 * summary: CWA's text. areas: CWA's list of affected areas, [{ name, level }], where level is a rain level
 * (大雨, 豪雨...), a lamp colour, or null if the list does not say.
 */
export function countyWarning(summary, county, areas) {
  const whole = { text: summary, lamp: null };
  const lamps = LAMPS.filter((l) => summary.includes(`${l}燈號`));
  if (lamps.length === 1) whole.lamp = lamps[0];
  const listed = listedLevels(areas, county);
  if (!listed?.length) return whole;
  const known = listed.filter((x) => x.level);
  if (known.length) whole.lamp = highestLamp(known.map((x) => x.level));
  const units = readUnits(summary);
  if (!units) return whole;
  // Names such as 南部 include some counties only at times; they count when the area list needs them
  for (const loose of [false, true]) {
    const short = shorten(units, county, loose);
    if (!short || (known.length && essence(short.levels) !== essence(known))) continue;
    return { text: short.text, lamp: highestLamp(short.levels.map((x) => x.level)) };
  }
  return whole;
}
