// Content-Security-Policy hash of the page's inline script, so only that exact script may run.
// build-pages.mjs adds it to the GitHub Pages build; for the Worker-served page it is stored in public/_headers.
// After changing the script in public/index.html, run: npm run csp
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** CSP source for the page's only inline script, e.g. 'sha256-...' (with quotes) */
export function scriptHash(html) {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
  if (scripts.length !== 1) throw new Error(`expected exactly one <script> in the page, found ${scripts.length}`);
  return `'sha256-${createHash("sha256").update(scripts[0][1], "utf8").digest("base64")}'`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = "public/_headers";
  const hash = scriptHash(readFileSync("public/index.html", "utf8"));
  const before = readFileSync(file, "utf8");
  const after = before.replace(/script-src 'self' '[^']+'/, `script-src 'self' ${hash}`);
  if (!after.includes(hash)) throw new Error(`no script-src to update in ${file}`);
  writeFileSync(file, after);
  console.log(before === after ? `${file} is up to date` : `${file} updated: ${hash}`);
}
