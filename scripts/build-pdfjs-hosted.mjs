#!/usr/bin/env node
// #4969 (D10) — the pinned pdf.js that Host web serves for PDF previews.
//
// The legacy build (main + worker) lives as versioned static files in
// mingla-business/public/static/pdfjs/<version>/ and ships with the normal
// [deploy] of Host web (host.usemingla.com/static/pdfjs/<version>/...). No app
// bundles it: phones fetch it on first use and check it against the SHA-256 in
// packages/offering-rendering/chatFiles/pdfjsAsset.ts.
//
//   node scripts/build-pdfjs-hosted.mjs --check
//       fails unless the hosted files exist and match the pinned version,
//       size and hash (run in CI-able form; needs nothing installed).
//   node scripts/build-pdfjs-hosted.mjs --from <unpacked pdfjs-dist folder>
//       bumps the pin: copies legacy/build/pdf.min.mjs + pdf.worker.min.mjs
//       and LICENSE into a new version folder and rewrites pdfjsAsset.ts.
//       (e.g. `npm pack pdfjs-dist@X` in a scratch folder, then untar.)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ASSET = path.join(ROOT, "packages/offering-rendering/chatFiles/pdfjsAsset.ts");
const PUBLIC = path.join(ROOT, "mingla-business/public/static/pdfjs");
const FILES = ["pdf.min.mjs", "pdf.worker.min.mjs"];
const sha = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

function pinned() {
  const text = fs.readFileSync(ASSET, "utf8");
  const version = /PDFJS_VERSION = "([^"]+)"/.exec(text)?.[1];
  const entries = [...text.matchAll(/name: "([^"]+)",\s*sha256: "([0-9a-f]{64})",\s*bytes: (\d+),/g)]
    .map((m) => ({ name: m[1], sha256: m[2], bytes: Number(m[3]) }));
  return { text, version, entries };
}

const args = process.argv.slice(2);
if (args[0] === "--from") {
  const from = path.resolve(args[1] ?? "");
  const version = JSON.parse(fs.readFileSync(path.join(from, "package.json"), "utf8")).version;
  const out = path.join(PUBLIC, version);
  fs.mkdirSync(out, { recursive: true });
  let { text } = pinned();
  for (const name of FILES) {
    const buffer = fs.readFileSync(path.join(from, "legacy/build", name));
    fs.writeFileSync(path.join(out, name), buffer);
    text = text.replace(new RegExp(`(name: "${name.replace(/\./g, "\\.")}",\\s*sha256: ")[0-9a-f]{64}(",\\s*bytes: )\\d+`), `$1${sha(buffer)}$2${buffer.length}`);
  }
  fs.copyFileSync(path.join(from, "LICENSE"), path.join(out, "LICENSE"));
  text = text.replace(/PDFJS_VERSION = "[^"]+"/, `PDFJS_VERSION = "${version}"`);
  fs.writeFileSync(ASSET, text);
  console.log(`pinned pdf.js ${version} in ${path.relative(ROOT, out)}`);
} else if (args[0] === "--check") {
  const { version, entries } = pinned();
  const failures = [];
  if (!version || entries.length !== FILES.length) failures.push("pdfjsAsset.ts: pin not readable");
  for (const entry of entries) {
    const file = path.join(PUBLIC, version, entry.name);
    if (!fs.existsSync(file)) {
      failures.push(`${path.relative(ROOT, file)} is missing`);
      continue;
    }
    const buffer = fs.readFileSync(file);
    if (buffer.length !== entry.bytes || sha(buffer) !== entry.sha256) failures.push(`${path.relative(ROOT, file)} does not match its pinned hash`);
  }
  if (failures.length) {
    for (const f of failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
  console.log(`PASS pdf.js ${version}: hosted files match the pinned hashes`);
} else {
  console.error("usage: build-pdfjs-hosted.mjs --check | --from <pdfjs-dist folder>");
  process.exit(2);
}
