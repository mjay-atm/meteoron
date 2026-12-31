// Build the GitHub Pages site: copy public/index.html to _site/ (also as /lab, /sources and /privacy) and add
// the data API (Worker) URL plus a matching security policy. The files beside it are copied: the county outlines, the icons, manifest and service worker.
// Usage: node scripts/build-pages.mjs https://cwa-mcp.<your-subdomain>.workers.dev [out-dir]
import { readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { scriptHash } from "./csp.mjs";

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

let html = readFileSync("public/index.html", "utf8");
const csp = [
  "default-src 'self'",
  `script-src 'self' ${scriptHash(html)}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data:",
  `connect-src 'self' ${api}`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// Version: generated on each publish (first 8 chars of the commit + publish time), written to the page and version.json.
// The page reads version.json on open or when shown again, and reloads with the new ?v= if it differs, so no manual cache clearing.
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const sha = (process.env.GITHUB_SHA || "").slice(0, 8);
const version = process.env.APP_VERSION || (sha ? `${sha}-${stamp}` : `dev-${stamp}`);
if (!/^[\w.-]{1,40}$/.test(version)) { console.error(`版本號格式不對：${version}`); process.exit(1); }

const anchor = '<meta name="theme-color"';
if (!html.includes(anchor)) { console.error("找不到插入位置（theme-color）"); process.exit(1); }
html = html.replace(anchor,
  `<meta name="api-base" content="${api}">\n<meta name="app-version" content="${version}">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="referrer" content="strict-origin-when-cross-origin">\n${anchor}`);
mkdirSync(out, { recursive: true });
writeFileSync(`${out}/index.html`, html);
// The pages with an address of their own: /lab is served from lab.html, and /lab/ from the folder
for (const page of ["lab", "sources", "privacy"]) {
  mkdirSync(`${out}/${page}`, { recursive: true });
  for (const file of [`${page}.html`, `${page}/index.html`]) writeFileSync(`${out}/${file}`, html);
}
writeFileSync(`${out}/.nojekyll`, "");
for (const name of ["geo", "icons", "manifest.webmanifest", "sw.js"]) cpSync(`public/${name}`, `${out}/${name}`, { recursive: true });
writeFileSync(`${out}/version.json`, JSON.stringify({ v: version }));
console.log(`已產生 ${out}/index.html，資料來源：${api}，版本：${version}`);
