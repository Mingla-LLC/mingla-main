// #4847 S36 (Q6): one black-and-white look for all of Admin. Every colour lives
// in globals.css as a token; no other Admin file writes a colour.
// MINGLA-INVARIANT: I-ADMIN-PALETTE-TOKENS-ONLY | issue #4847 | no hex, rgb() or hsl() colour in mingla-admin/src outside globals.css and the listed host-facing previews.
//
// Exempt by path (S36.5): host-facing pieces drawn inside Admin follow the
// email and site standards (emails, the website and form previews, the blog
// and ad creative previews). A line marked `palette-data:` holds stored data
// values the server checks (column colours), not page colours.
//
// FAILS-ON-REVERT: putting back any one literal colour (for example
// `#ef4444` in components/ui/Button.jsx) fails the scan; dropping the
// --a-rule/--a-head tokens fails the token test.
//
// Run: node --test src/__tests__/issue4847_palette.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PALETTE_EXEMPT = Object.freeze([
  [/^globals\.css$/, "the token file"],
  [/^components\/email\//, "email previews (email standard)"],
  [/^components\/website\//, "website editor previews (site standard)"],
  [/^components\/blog\//, "blog post previews (site standard)"],
  [/BlogPostSnapshot\.jsx$/, "an email preview"],
  [/DeckCardPreview\.jsx$/, "the Explorer app card preview"],
  [/^components\/forms\/(DesignTab|FormPreviewFrame|VideoHeroPanel|VideoReport|OwnPageTab|PublishTab)\.jsx$/, "the public form preview"],
  [/^lib\/(formsModel|formsPreview|formsTokens|siteEditorModel|siteMediaFiles|siteBlocksRegistry|emailDocument|emailBlogPostBlocks)\.js$/, "host-facing form, site and email documents"],
  [/^lib\/adBuilder\//, "ad creatives (public)"],
  [/^components\/campaign-builder\//, "ad creative previews (public)"],
  [/^components\/ad-engine\//, "ad creative previews (public)"],
  [/^pages\/EmailPage\.jsx$/, "the email preview block"],
]);

export function stripComments(src) {
  let out = "";
  let i = 0;
  let q = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (q) {
      out += c;
      if (c === "\\") { out += n ?? ""; i += 2; continue; }
      if (c === q) q = null;
      i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const e = src.indexOf("*/", i + 2);
      const end = e < 0 ? src.length : e + 2;
      out += src.slice(i, end).replace(/[^\n]/g, " ");
      i = end;
      continue;
    }
    if (c === "/" && n === "/" && !/[:\w]$/.test(src.slice(Math.max(0, i - 1), i))) {
      const e = src.indexOf("\n", i);
      const end = e < 0 ? src.length : e;
      out += " ".repeat(end - i);
      i = end;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") q = c;
    out += c;
    i++;
  }
  return out;
}

const HEX = /(?<![\w&/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FUNC = /\b(?:rgba?|hsla?)\s*\(/g;

function isColourHex(m) {
  const h = m.slice(1);
  if (/^\d{4}$/.test(h)) return false; // an issue number (#4847)
  if (/^\d{3}$/.test(h)) return h[0] === h[1] && h[1] === h[2]; // #333 is a colour, "card #123" is not
  return true;
}

/** Every colour written outside the tokens: [{ file, line, text }]. */
export function paletteHits(root = SRC) {
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "__tests__" || e.name === "node_modules") continue;
        walk(p);
      } else if (/\.(jsx|js|css)$/.test(e.name) && !/\.test\.(js|mjs)$/.test(e.name)) {
        const rel = path.relative(root, p).split(path.sep).join("/");
        if (PALETTE_EXEMPT.some(([re]) => re.test(rel))) continue;
        const raw = fs.readFileSync(p, "utf8");
        const rawLines = raw.split("\n");
        const code = stripComments(raw).split("\n");
        code.forEach((line, i) => {
          if (/palette-data:/.test(rawLines[i - 1] || "") || /palette-data:/.test(rawLines[i])) return;
          const found = [...line.matchAll(HEX)].map((m) => m[0]).filter(isColourHex);
          if (FUNC.test(line)) found.push(line.match(FUNC)[0]);
          FUNC.lastIndex = 0;
          if (found.length) hits.push({ file: rel, line: i + 1, text: found.join(" ") });
        });
      }
    }
  };
  walk(root);
  return hits;
}

function tokenBlock(css, re) {
  const m = css.match(re);
  assert.ok(m, `block ${re}`);
  let depth = 1;
  let i = css.indexOf("{", m.index) + 1;
  const start = i;
  while (depth && i < css.length) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; i++; }
  return css.slice(start, i - 1);
}

describe("#4847 S36 palette: black and white, tokens only", () => {
  it("no Admin file writes a colour outside globals.css (light and dark read the same tokens)", () => {
    const hits = paletteHits();
    assert.deepEqual(hits.map((h) => `${h.file}:${h.line} ${h.text}`), []);
  });

  it("the scan catches a colour, and skips issue numbers and comments", () => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(SRC), "..", ".palette-probe-"));
    try {
      fs.writeFileSync(path.join(dir, "A.jsx"), [
        "// #4847: a comment with #ef4444 is fine",
        "const a = \"card #123\"; /* #fff in a comment */",
        "const b = { color: \"#ef4444\" };",
        "const c = \"rgba(0,0,0,.5)\";",
      ].join("\n"));
      const hits = paletteHits(dir).map((h) => `${h.line} ${h.text}`);
      assert.deepEqual(hits, ["3 #ef4444", "4 rgba("]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("globals.css defines the six v21 tokens in light and dark", () => {
    const css = fs.readFileSync(path.join(SRC, "globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const light = tokenBlock(css, /:root\s*\{[^}]*--a-panel:#ffffff/);
    const dark = tokenBlock(css, /\n\[data-theme="dark"\]\s*\{/);
    const media = tokenBlock(css, /:root:not\(\[data-theme="light"\]\)\s*\{/);
    for (const t of ["--a-ink", "--a-rule", "--a-head", "--a-well", "--a-acc", "--a-due"]) {
      assert.match(light, new RegExp(`${t}:`), `light ${t}`);
    }
    for (const t of ["--a-ink", "--a-rule", "--a-head", "--a-well", "--a-due"]) {
      assert.match(dark, new RegExp(`${t}:`), `dark ${t}`);
      assert.match(media, new RegExp(`${t}:`), `dark (OS) ${t}`);
    }
    assert.match(light, /--a-rule:#141413;/, "ink rule in light");
    assert.match(dark, /--a-rule:#f4f4f2;/, "paper rule in dark");
    assert.match(light, /--a-bg:#ffffff;/, "white page in light");
    assert.match(dark, /--a-bg:#000000;/, "black page in dark");
  });
});
