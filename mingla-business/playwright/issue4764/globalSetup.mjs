// #4764 — fail closed when the export under test is missing or is not the
// redesigned sign-in. Web Build Check builds `dist` in its "Build web bundle"
// step before this lane; locally, point DIST_4764 at your own export.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MARKERS = ["welcome-choice-email", "welcome-send-code", "welcome-code-field", "mingla.biz.auth.return"];

export default function globalSetup() {
  const root = path.resolve(process.env.DIST_4764 || "dist");
  if (!existsSync(path.join(root, "index.html"))) {
    throw new Error(`issue #4764: no web export at ${root} (run \`npx expo export -p web --output-dir dist\` first)`);
  }
  const chunks = path.join(root, "_expo/static/js/web");
  const files = existsSync(chunks) ? readdirSync(chunks).filter((name) => name.endsWith(".js")) : [];
  if (files.length === 0) throw new Error(`issue #4764: no JS chunks under ${chunks}`);
  const missing = new Set(MARKERS);
  for (const name of files) {
    const source = readFileSync(path.join(chunks, name), "utf8");
    for (const marker of [...missing]) if (source.includes(marker)) missing.delete(marker);
    if (missing.size === 0) break;
  }
  if (missing.size > 0) {
    throw new Error(`issue #4764: the export at ${root} is missing the sign-in markers: ${[...missing].join(", ")}`);
  }
}
