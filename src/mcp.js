/**
 * CWA open-data MCP connector (Streamable HTTP, stateless, JSON responses).
 * URL: /mcp/<MCP_SECRET>; src/index.js checks the secret before routing here.
 * Behaves the same as the original single-file worker.js, so the CWA-MCP connector needs no changes.
 */
import {
  SERVER_INFO, PROTOCOL_VERSIONS, MAX_TEXT, TOWNSHIP_DATASETS, COUNTIES, UserError,
  cwaFetch, normalizeCounty, normalizeName, parseTownshipForecast, parseCounty36h,
  parseStations, distanceKm, round, parseCountyHazards, parseHazardDetails,
} from "./cwa.js";

// ===================== MCP (Streamable HTTP, stateless, JSON responses) =====================

const MAX_BATCH = 10; // messages per request; each may call CWA

export async function handleMcp(request, env, ctx) {
  if (request.method === "GET" || request.method === "DELETE") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  }
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });

  let body;
  try {
    body = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  const messages = Array.isArray(body) ? body : [body];
  if (messages.length > MAX_BATCH) return json(rpcError(null, -32600, `Batch too large (max ${MAX_BATCH})`), 400);
  const responses = [];
  for (const msg of messages) {
    const res = await handleRpc(msg, env, ctx);
    if (res) responses.push(res);
  }
  if (responses.length === 0) return new Response(null, { status: 202 });
  return json(Array.isArray(body) ? responses : responses[0]);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleRpc(msg, env, ctx) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return rpcError(msg?.id ?? null, -32600, "Invalid Request");
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  if (isNotification) return null; // Notifications such as notifications/initialized get no response

  switch (method) {
    case "initialize": {
      const requested = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0", id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions:
            "查詢中央氣象署開放資料：township_forecast（鄉鎮預報，3天逐3小時或1週）、county_forecast_36h（縣市今明36小時）、" +
            "current_observation（即時觀測，可依經緯度找最近測站）、weather_warnings（天氣警特報）、cwa_raw_query（任意資料代碼）。" +
            "縣市名稱用「臺」字，例如臺北市、臺中市。",
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: TOOLS.map(({ handler, ...t }) => t) } };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.handler(params.arguments || {}, env, ctx);
        let out = JSON.stringify(result);
        if (out.length > MAX_TEXT) {
          out = out.slice(0, MAX_TEXT) + `…（內容過長已截斷，共 ${out.length} 字元；請縮小鄉鎮、時間或因子範圍）`;
        }
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: out }] } };
      } catch (e) {
        const message = e instanceof UserError ? e.message : "伺服器內部錯誤";
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: message }], isError: true } };
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}


// ===================== Tool definitions =====================

const TOOLS = [
  {
    name: "township_forecast",
    title: "鄉鎮天氣預報",
    description:
      "取得某縣市各鄉鎮市區的天氣預報（資料集 F-D0047）。range=3day 為未來3天逐3小時（溫度逐小時），range=week 為未來1週。" +
      "不指定 township 時回傳該縣市所有鄉鎮（預設只含溫度、3小時降雨機率、天氣現象）。",
    inputSchema: {
      type: "object",
      properties: {
        county: { type: "string", description: "縣市，例如：桃園市、臺北市", enum: COUNTIES },
        township: { type: "string", description: "鄉鎮市區，例如：桃園區、中壢區。可省略。" },
        range: { type: "string", enum: ["3day", "week"], default: "3day" },
        elements: {
          type: "array", items: { type: "string" },
          description: "只取這些預報因子。3天預報可用：溫度、體感溫度、露點溫度、相對濕度、舒適度指數、風向、風速、3小時降雨機率、天氣現象、天氣預報綜合描述。",
        },
        hours: { type: "number", description: "只回傳從現在起幾小時內的時段，3天預報預設 24，1週預報預設 168" },
      },
      required: ["county"],
      additionalProperties: false,
    },
    handler: async (args, env, ctx) => {
      const county = normalizeCounty(args.county);
      if (!county) throw new UserError(`找不到縣市「${args.county}」。可用：${COUNTIES.join("、")}`);
      const week = args.range === "week";
      const datasetId = TOWNSHIP_DATASETS[county][week ? 1 : 0];
      const township = args.township ? normalizeName(args.township) : undefined;
      let elements = Array.isArray(args.elements) && args.elements.length ? args.elements : undefined;
      if (!elements && !township && !week) elements = ["溫度", "3小時降雨機率", "天氣現象"];
      const params = {};
      if (township) params.LocationName = township;
      if (elements && !week) params.ElementName = elements;
      const data = await cwaFetch(env, ctx, datasetId, params, 600);
      const parsed = parseTownshipForecast(data, {
        townships: township ? [township] : undefined,
        elements: week ? elements : undefined,
        hours: Number(args.hours) > 0 ? Number(args.hours) : week ? 168 : 24,
      });
      if (township && parsed.locations.length === 0) {
        throw new UserError(`在${county}找不到「${township}」。請用完整名稱，例如「桃園區」。`);
      }
      return { dataset: datasetId, source: "中央氣象署開放資料平臺", ...parsed };
    },
  },
  {
    name: "county_forecast_36h",
    title: "縣市今明36小時預報",
    description: "各縣市今明36小時天氣預報（資料集 F-C0032-001）：天氣現象、降雨機率、最高/最低溫、舒適度。",
    inputSchema: {
      type: "object",
      properties: { county: { type: "string", description: "縣市，可省略（省略則回傳全部縣市）", enum: COUNTIES } },
      additionalProperties: false,
    },
    handler: async (args, env, ctx) => {
      const county = args.county ? normalizeCounty(args.county) : undefined;
      if (args.county && !county) throw new UserError(`找不到縣市「${args.county}」。`);
      const data = await cwaFetch(env, ctx, "F-C0032-001", county ? { locationName: county } : {}, 600);
      return { dataset: "F-C0032-001", source: "中央氣象署開放資料平臺", counties: parseCounty36h(data) };
    },
  },
  {
    name: "current_observation",
    title: "即時氣象觀測",
    description:
      "氣象觀測站最新觀測（資料集 O-A0001-001，全測站逐時資料）：溫度、濕度、風、氣壓、今日累積雨量、今日最高/最低溫。" +
      "給 lat/lon 會依距離排序找最近的測站；也可用縣市、鄉鎮或測站名稱篩選。",
    inputSchema: {
      type: "object",
      properties: {
        lat: { type: "number", description: "緯度（WGS84），例如 24.99" },
        lon: { type: "number", description: "經度（WGS84），例如 121.31" },
        county: { type: "string", description: "縣市，例如桃園市" },
        township: { type: "string", description: "鄉鎮市區，例如桃園區" },
        station_name: { type: "string", description: "測站名稱，例如：新屋、桃園" },
        limit: { type: "number", description: "最多回傳幾個測站，預設 5", default: 5 },
      },
      additionalProperties: false,
    },
    handler: async (args, env, ctx) => {
      const params = {};
      if (args.station_name) params.StationName = normalizeName(args.station_name);
      const data = await cwaFetch(env, ctx, "O-A0001-001", params, 300);
      let stations = parseStations(data);
      if (args.county) {
        const c = normalizeCounty(args.county) || normalizeName(args.county);
        stations = stations.filter((s) => normalizeName(s.county || "") === c);
      }
      if (args.township) {
        const t = normalizeName(args.township);
        stations = stations.filter((s) => normalizeName(s.township || "").startsWith(t));
      }
      const hasPoint = typeof args.lat === "number" && typeof args.lon === "number";
      if (hasPoint) {
        stations = stations
          .filter((s) => s.lat != null && s.lon != null)
          .map((s) => ({ distance_km: round(distanceKm(args.lat, args.lon, s.lat, s.lon), 2), ...s }))
          .sort((a, b) => a.distance_km - b.distance_km);
      }
      const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 50);
      return {
        dataset: "O-A0001-001", source: "中央氣象署開放資料平臺",
        note: "數值為 null 代表該測站沒有這項觀測或資料缺漏。",
        total_matched: stations.length,
        stations: stations.slice(0, limit),
      };
    },
  },
  {
    name: "weather_warnings",
    title: "天氣警特報",
    description:
      "目前生效的天氣警特報（資料集 W-C0033-001：各縣市目前的警特報；details=true 時加上 W-C0033-002 的特報全文與影響區域）。",
    inputSchema: {
      type: "object",
      properties: {
        county: { type: "string", description: "縣市，可省略", enum: COUNTIES },
        details: { type: "boolean", description: "是否附上特報全文", default: false },
      },
      additionalProperties: false,
    },
    handler: async (args, env, ctx) => {
      const county = args.county ? normalizeCounty(args.county) : undefined;
      if (args.county && !county) throw new UserError(`找不到縣市「${args.county}」。`);
      const data = await cwaFetch(env, ctx, "W-C0033-001", county ? { locationName: county } : {}, 120);
      const byCounty = parseCountyHazards(data);
      const result = {
        dataset: "W-C0033-001", source: "中央氣象署開放資料平臺",
        active: byCounty.filter((c) => c.hazards.length > 0),
        counties_without_warnings: byCounty.filter((c) => c.hazards.length === 0).map((c) => c.county),
      };
      if (args.details) {
        let details = parseHazardDetails(await cwaFetch(env, ctx, "W-C0033-002", {}, 120));
        if (county) details = details.filter((d) => d.hazards.some((h) => h.areas.some((a) => normalizeName(a).includes(county))));
        result.details = details;
      }
      return result;
    },
  },
  {
    name: "cwa_raw_query",
    title: "任意資料代碼查詢",
    description:
      "直接查詢氣象署資料擷取 API 的任一資料代碼（例如 O-A0003-001、F-A0021-001），回傳原始 JSON（過長會截斷）。" +
      "參數名稱依氣象署 API 線上說明文件，例如 {\"locationName\":\"桃園市\"}、{\"StationId\":\"C0C480\"}。",
    inputSchema: {
      type: "object",
      properties: {
        dataset_id: { type: "string", pattern: "^[A-Z]-[A-Z][0-9]{4}-[0-9]{3}$", description: "資料代碼，例如 O-A0003-001" },
        params: {
          type: "object", description: "查詢參數；陣列會以逗號連接",
          additionalProperties: { anyOf: [{ type: "string" }, { type: "number" }, { type: "array", items: { type: "string" } }] },
        },
      },
      required: ["dataset_id"],
      additionalProperties: false,
    },
    handler: async (args, env, ctx) => {
      const data = await cwaFetch(env, ctx, String(args.dataset_id || ""), args.params || {}, 300);
      return data;
    },
  },
];

