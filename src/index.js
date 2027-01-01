/**
 * metéōron: CWA open-data weather page + MCP connector (Cloudflare Worker).
 *
 *   /                 Weather page (public/index.html, served by Workers Static Assets)
 *   /lab, /sources, /privacy  The same file, which opens on its research page, the data sources or the privacy policy
 *   /gust-log         Log of the requests for 10-minute gusts (public/gust-log.html), linked from nowhere
 *   /api/overview     Nationwide county forecasts, observations and warnings (for the page)
 *   /api/town         3-hourly forecast and nearby stations for one township (for the page)
 *   /api/towns        Week forecast for every township in a county (for the page's map)
 *   /api/rain         Forecast rain amounts of every township in a county (for the page)
 *   /api/radar        Radar echoes over Taiwan, the latest or of a time in the last day (for the research page)
 *   /api/clouds       Cloud pictures of East Asia or Taiwan, infrared or true colour (for the research page)
 *   /api/stations     Current observations of every station in a county (for the page's map)
 *   /api/history      Saved hourly observations of one station (for the page)
 *   /api/pressure     Saved pressure of the last 24 hours at every station in a county (for the entry page)
 *   /api/gust-log     What became of each request for 10-minute gusts (for /gust-log)
 *   /api/winds        Winds that CWA forecast in the last weeks, to compare with the observations (for no page)
 *   /mcp/<MCP_SECRET> Claude's CWA-MCP connector (behaviour unchanged)
 *
 * A cron trigger saves every station's hourly observations in a Durable Object (src/archive.js).
 * A second Durable Object reads CWA's rain maps, grids, models and radar echoes (src/rain.js): that takes more CPU time than a Worker request may use.
 * The same trigger has it look for a new run of the models.
 * Others of its class read and keep the satellite's cloud pictures (src/pictures.js). A second cron trigger, every minute, has them read before anyone asks.
 * It also has the archive look whether the next file of 10-minute gusts is due (src/gusts.js).
 * A third Durable Object keeps the winds that CWA forecasts (src/winds.js); the first trigger has it look for new ones after everything else.
 *
 * Secrets (set in Cloudflare, never in the repo):
 *   CWA_API_KEY  CWA authorization key
 *   MCP_SECRET   Secret path segment of the connector URL (at least 24 chars)
 */
import { handleMcp } from "./mcp.js";
import { handleApi } from "./api.js";
import { collectGusts, collectObservations } from "./archive.js";
import { readAhead } from "./pictures.js";
import { readModels } from "./rain.js";
import { keepWinds } from "./winds.js";

export { ObservationArchive } from "./archive.js";
export { RainForecast } from "./rain.js";
export { WindForecasts } from "./winds.js";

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

    if (["lab", "sources", "privacy"].includes(parts[0]) && parts.length === 1 && env.ASSETS) return env.ASSETS.fetch(new Request(new URL("/", url), request));

    // Anything else goes to static assets (the page); 404 when no file matches.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return text("Not found", 404);
  },

  async scheduled(event, env) {
    if (event.cron === "* * * * *") {
      await Promise.all([readAhead(env), collectGusts(env)]);
      return;
    }
    await Promise.all([collectObservations(env), readModels(env)]).finally(() => keepWinds(env));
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
