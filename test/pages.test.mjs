// Tests for the GitHub Pages build script
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scriptHash } from "../scripts/csp.mjs";

test("加上 Worker 網址和安全設定", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev/", out]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  assert.match(html, /<meta name="api-base" content="https:\/\/cwa-mcp\.example\.workers\.dev">/);
  assert.match(html, /connect-src 'self' https:\/\/cwa-mcp\.example\.workers\.dev;/);
  const v = html.match(/<meta name="app-version" content="([\w.-]+)">/)[1];
  assert.deepEqual(JSON.parse(readFileSync(join(out, "version.json"), "utf8")), { v }, "頁面和 version.json 的版本號一致");
  const geo = JSON.parse(readFileSync(join(out, "geo", "index.json"), "utf8"));
  assert.equal(geo["桃園市"], "H", "地圖界線檔要一起複製");
  assert.ok(readFileSync(join(out, "geo", "H.json"), "utf8").includes("中壢區"));
});

test("the research page, the data sources and the privacy policy have addresses of their own, with and without a closing slash", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev", out]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  for (const file of ["lab", "sources", "privacy"].flatMap((page) => [`${page}.html`, `${page}/index.html`])) assert.equal(readFileSync(join(out, file), "utf8"), html, file);
});

test("the page can be installed: the manifest, its icons and the service worker are published beside it", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev", out]);
  const html = readFileSync(join(out, "index.html"), "utf8"), side = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)].join("x");      // width and height in the header of a PNG
  const { name, short_name, display, start_url, scope, icons } = JSON.parse(readFileSync(join(out, "manifest.webmanifest"), "utf8"));
  assert.deepEqual({ name, short_name, display, start_url, scope }, { name: "metéōron", short_name: "metéōron", display: "standalone", start_url: "./", scope: "./" });
  for (const { src, sizes } of icons) assert.equal(side(readFileSync(join(out, src))), sizes, src);
  assert.deepEqual([icons.filter((x) => !x.purpose).map((x) => x.sizes), icons.some((x) => x.purpose === "maskable")], [["192x192", "512x512"], true]);
  for (const [, href] of html.matchAll(/<link rel="(?:manifest|icon|apple-touch-icon)" href="([^"]+)"/g)) assert.ok(readFileSync(join(out, href)).length, href);
  assert.equal(side(readFileSync(join(out, "icons/apple-touch-icon.png"))), "180x180");
  assert.equal(readFileSync(join(out, "sw.js"), "utf8"), readFileSync("public/sw.js", "utf8"));
});

test("the log of the requests for gusts is published with its script, for the same data address and under the same kind of policy", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev", out]);
  const html = readFileSync(join(out, "gust-log.html"), "utf8");
  assert.match(html, /<meta name="api-base" content="https:\/\/cwa-mcp\.example\.workers\.dev">/);
  assert.match(html, /script-src 'self'; .*connect-src 'self' https:\/\/cwa-mcp\.example\.workers\.dev;/);
  assert.deepEqual(html.match(/<script.*/g), ['<script type="module" src="gust-log.js"></script>'], "no script in the page itself: the policy does not allow one");
  assert.equal(readFileSync(join(out, "gust-log.js"), "utf8"), readFileSync("public/gust-log.js", "utf8"));
  assert.doesNotMatch(readFileSync(join(out, "index.html"), "utf8"), /gust-log/, "the weather page does not link to it");
});

test("安全政策只允許頁面自己的程式", () => {
  const hash = scriptHash(readFileSync("public/index.html", "utf8"));
  const headers = readFileSync("public/_headers", "utf8");
  assert.ok(headers.includes(`script-src 'self' ${hash};`), "改過頁面程式後要執行 npm run csp，更新 public/_headers");
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev", out]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  assert.equal(scriptHash(html), hash);
  assert.ok(html.includes(`script-src 'self' ${hash};`));
  for (const policy of [headers, html]) assert.doesNotMatch(policy, /script-src[^;]*unsafe-inline/);
  assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i, "行內事件會被擋下，改用 addEventListener");
});

test("每個縣市都有界線檔，網頁裡的對照表和檔案一致", () => {
  const idx = JSON.parse(readFileSync("public/geo/index.json", "utf8"));
  assert.equal(Object.keys(idx).length, 22);
  const html = readFileSync("public/index.html", "utf8");
  const inPage = JSON.parse(html.match(/const GEO_ID = (\{.*?\});/)[1]);
  assert.deepEqual(inPage, idx);
  for (const [county, id] of Object.entries(idx)) {
    const g = JSON.parse(readFileSync(`public/geo/${id}.json`, "utf8"));
    assert.equal(g.county, county);
    assert.ok(g.towns.length > 0 && g.towns.every((t) => /^M/.test(t.d) && t.n && t.x > 0 && t.y > 0), county);
  }
});

test("版本號用 commit 和發佈時間自動產生", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev", out], { env: { ...process.env, GITHUB_SHA: "abcdef1234567890" } });
  assert.match(JSON.parse(readFileSync(join(out, "version.json"), "utf8")).v, /^abcdef12-\d{12}$/);
});

test("拒絕含路徑（例如連接器密碼）或非 https 的網址", () => {
  for (const bad of ["https://x.workers.dev/mcp/secret", "http://x.workers.dev", "", "__WORKER_URL__"]) {
    const env = { ...process.env }; delete env.WORKER_URL;
    const r = spawnSync("node", ["scripts/build-pages.mjs", bad, mkdtempSync(join(tmpdir(), "pages-"))], { env });
    assert.notEqual(r.status, 0, bad);
  }
});
