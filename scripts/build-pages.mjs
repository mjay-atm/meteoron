// 產生 GitHub Pages 用的頁面：把 public/index.html 複製到 _site/，
// 加上資料 API 的網址（Worker）和對應的安全設定。
// 用法：node scripts/build-pages.mjs https://cwa-mcp.你的名稱.workers.dev [輸出資料夾]
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";

const raw = process.argv.length > 2 ? process.argv[2] : (process.env.WORKER_URL || "");
const out = process.argv[3] || "_site";
let api;
try {
  const u = new URL(raw);
  if (u.protocol !== "https:" || u.pathname.replace(/\/+$/, "") !== "" || u.search || u.hash || u.username) throw new Error();
  api = u.origin;
} catch {
  console.error(`WORKER_URL 必須是 https 開頭、只到網域的網址，例如 https://cwa-mcp.example.workers.dev（收到：${raw || "空白"}）`);
  process.exit(1);
}

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  `connect-src 'self' ${api}`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// 版本號：每次發佈自動產生（commit 前 8 碼＋發佈時間），寫進頁面和 version.json。
// 頁面打開或切回時會讀 version.json，發現有新版就帶新的 ?v= 重新載入，不用手動清快取。
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const sha = (process.env.GITHUB_SHA || "").slice(0, 8);
const version = process.env.APP_VERSION || (sha ? `${sha}-${stamp}` : `dev-${stamp}`);
if (!/^[\w.-]{1,40}$/.test(version)) { console.error(`版本號格式不對：${version}`); process.exit(1); }

let html = readFileSync("public/index.html", "utf8");
const anchor = '<meta name="theme-color"';
if (!html.includes(anchor)) { console.error("找不到插入位置（theme-color）"); process.exit(1); }
html = html.replace(anchor,
  `<meta name="api-base" content="${api}">\n<meta name="app-version" content="${version}">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="referrer" content="strict-origin-when-cross-origin">\n${anchor}`);
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/index.html`, html);
writeFileSync(`${out}/.nojekyll`, "");
cpSync("public/geo", `${out}/geo`, { recursive: true });   // 各縣市鄉鎮界線（地圖用）
writeFileSync(`${out}/version.json`, JSON.stringify({ v: version }));
console.log(`已產生 ${out}/index.html，資料來源：${api}，版本：${version}`);
