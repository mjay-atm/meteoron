// GitHub Pages 頁面產生器的測試
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("加上 Worker 網址和安全設定", () => {
  const out = mkdtempSync(join(tmpdir(), "pages-"));
  execFileSync("node", ["scripts/build-pages.mjs", "https://cwa-mcp.example.workers.dev/", out]);
  const html = readFileSync(join(out, "index.html"), "utf8");
  assert.match(html, /<meta name="api-base" content="https:\/\/cwa-mcp\.example\.workers\.dev">/);
  assert.match(html, /connect-src https:\/\/cwa-mcp\.example\.workers\.dev/);
});

test("拒絕含路徑（例如連接器密碼）或非 https 的網址", () => {
  for (const bad of ["https://x.workers.dev/mcp/secret", "http://x.workers.dev", "", "__WORKER_URL__"]) {
    const env = { ...process.env }; delete env.WORKER_URL;
    const r = spawnSync("node", ["scripts/build-pages.mjs", bad, mkdtempSync(join(tmpdir(), "pages-"))], { env });
    assert.notEqual(r.status, 0, bad);
  }
});
