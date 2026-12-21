/**
 * RT-3 — package isolation grep (ORCH-1138 A3 / I-MOR-0827-PACKAGE-ISOLATION).
 *
 * The new @mingla/offering-rendering package + the extracted
 * packages/offering-rendering/themePalette.ts MUST be pure-presentational: NO
 * imports from any app's src/ or app/. All data flows via props. The shared
 * package-isolation strict-grep gate (meta-orch-0827-package-isolation.mjs)
 * already walks all of packages/; this test pins the offering-rendering files
 * specifically so a stray app import flips it red here too.
 *
 * fails-on-revert: add `import x from "../../mingla-business/src/..."` to any
 * offering-rendering file → this gate fails. Owner: mingla-implementor.
 */

import { readdirSync, readFileSync, statSync } from "fs";
import path from "path";

import { describe, expect, test } from "@jest/globals";

const PKG_ROOT = path.join(process.cwd(), "..", "packages", "offering-rendering");
// ORCH-1169 [one-rendering-package] — @mingla/event-rendering was dissolved INTO
// @mingla/offering-rendering, so themePalette.ts now lives here too.
const THEME_PALETTE = path.join(
  process.cwd(),
  "..",
  "packages",
  "offering-rendering",
  "themePalette.ts",
);

const FORBIDDEN: RegExp[] = [
  /from\s+["'][^"']*app-mobile\/(?:src|app)\//,
  /from\s+["'][^"']*mingla-business\/(?:src|app)\//,
  /from\s+["'][^"']*mingla-admin\/src\//,
  /from\s+["']\.\.\/\.\.\/(?:app-mobile|mingla-business|mingla-admin)\//,
  /require\(\s*["'][^"']*(?:app-mobile|mingla-business|mingla-admin)\/(?:src|app)\//,
];

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    // ORCH-1169 — skip __tests__ (mirrors the canonical strict-grep gate
    // meta-orch-0827-package-isolation.mjs, which excludes __tests__). The package
    // SHIP source is what must stay app-isolated; the package's own jest/Deno tests
    // legitimately use node:fs + reference app source paths via readFileSync, which
    // are NOT runtime imports into the shipped bundle.
    if (entry === "__tests__") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
};

describe("RT-3 ORCH-1138 — offering-rendering package isolation", () => {
  test("no offering-rendering file imports from an app's src/ or app/", () => {
    const files = walk(PKG_ROOT);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const re of FORBIDDEN) {
        expect({ file, matched: re.test(src) }).toEqual({ file, matched: false });
      }
    }
  });

  test("themePalette.ts imports no app source", () => {
    const src = readFileSync(THEME_PALETTE, "utf8");
    for (const re of FORBIDDEN) {
      expect(re.test(src)).toBe(false);
    }
    // it depends ONLY on ./designTokens (the package's own tokens).
    expect(src).toContain('from "./designTokens"');
  });

  test("offering-rendering depends only on its own files + RN/svg + the declared expo peer-deps", () => {
    // ORCH-1169 — the package absorbed @mingla/event-rendering, so it now legitimately
    // pulls the expo peer-deps that the cover/theme/glass primitives use (declared in
    // packages/offering-rendering/package.json peerDependencies). Same I-MOR-0827 spirit:
    // local files + RN + the declared peers; NEVER an app src/ import.
    const ALLOWED_EXTERNAL = new Set([
      // [TEST-MOD-APPROVED #1615] The old allowlist predated the approved
      // shared card identity package. This remains package-to-package and
      // dependency-free; app source imports are still rejected above.
      "@mingla/card-identity/s6",
      "react",
      "react-native",
      "react-native-svg",
      "expo-video",
      "expo-blur",
      "expo-constants",
      "expo-image",
      "expo-linear-gradient",
      // [TEST-MOD-APPROVED #1023] the Google theme-font loader registers faces
      // with expo-font (declared as a peer dependency like the other expo libs).
      "expo-font",
      "expo-haptics",
      "lottie-react-native",
      "@mingla/theme-animations",
    ]);
    // [TEST-MOD-APPROVED #4969] the package gained its first sub-folders
    // (gif/, chatFiles/), whose files import package files one level up
    // ("../offeringRenderingReact"). A relative import is allowed when it
    // RESOLVES INSIDE the package; anything that climbs out (an app's src/)
    // still fails, which is the property this test pins.
    const files = walk(PKG_ROOT);
    for (const file of files) {
      const importLines = readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => /^\s*import\s/.test(l) && /from\s+["']/.test(l));
      for (const line of importLines) {
        const m = /from\s+["']([^"']+)["']/.exec(line);
        if (m === null) continue;
        const spec = m[1];
        const relative = spec.startsWith("./") || spec.startsWith("../");
        const insidePackage =
          relative &&
          !path.relative(PKG_ROOT, path.resolve(path.dirname(file), spec)).startsWith("..");
        const allowed = insidePackage || ALLOWED_EXTERNAL.has(spec);
        expect({ spec, allowed }).toEqual({ spec, allowed: true });
      }
    }
  });
});
