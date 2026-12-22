/**
 * metéōron：氣象署開放資料天氣頁面 + MCP 連接器（Cloudflare Worker）
 *
 *   /                 天氣頁面（public/index.html，由 Workers 靜態資源提供）
 *   /api/overview     全台各縣市預報、觀測、警特報（頁面用）
 *   /api/town         某個鄉鎮市區的逐三小時預報與附近測站（頁面用）
 *   /mcp/<MCP_SECRET> Claude 的 CWA-MCP 連接器（行為和原本相同）
 *
 * Secrets（在 Cloudflare 設定，不放在 repo 裡）：
 *   CWA_API_KEY  氣象署授權碼
 *   MCP_SECRET   連接器網址裡的密碼字串（至少 24 字）
 */
import { handleMcp } from "./mcp.js";
import { handleApi } from "./api.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);

    if (parts[0] === "mcp") {
      const secret = env.MCP_SECRET || "";
      if (secret.length < 24) return text("尚未設定 MCP_SECRET（至少 24 個字元）。", 503);
      if (parts.length !== 2 || !(await safeEqual(parts[1], secret))) return text("Not found", 404);
      return handleMcp(request, env, ctx);
    }

    if (parts[0] === "api") return handleApi(request, env, ctx, url);

    // 其他路徑：交給靜態資源（頁面）。沒有對應檔案時回 404。
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return text("Not found", 404);
  },
};

export function text(body, status = 200) {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
