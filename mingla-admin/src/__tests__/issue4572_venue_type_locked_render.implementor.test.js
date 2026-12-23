// MINGLA-INVARIANT: I-4572-ADMIN-TYPE-LOCKED | issue #4572 | When the pending-venue preview says category_locked, Admin's Correct venue identity panel shows the venue type read-only at its current value with a plain reason and offers no type picker; CATEGORY_LOCKED has its own plain message.
// Issue #4572 (T7). The panel's category field is BUILT with esbuild and
// RENDERED with react-dom/server, never read as text.
//
//   L-1  category_locked: the current type is shown read-only with the line
//        "Venue type can't change here once features are set", and there is
//        no <select> to pick another type
//   L-2  not locked: the type picker is still offered
//   L-3  CATEGORY_LOCKED maps to its own plain message (not the generic one)
//        that reads correctly for a forward correction and a rollback
//   L-4  the panel's intro says the category is locked once features exist
//
// FAILS-ON-REVERT: removing the category_locked branch of CategoryField fails
// L-1; removing CATEGORY_LOCKED from CODE_COPY fails L-3.
//
// Run: node --test src/__tests__/issue4572_venue_type_locked_render.implementor.test.js
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { supabaseStubPlugin } from "./_supabaseStubPlugin.mjs";
import { workspacePackagesPlugin } from "./_workspacePackagesPlugin.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

let h;
before(async () => {
  let esbuild;
  try { esbuild = await import("esbuild"); } catch { assert.fail("esbuild is not installed: run `npm ci` in mingla-admin"); }
  const out = await esbuild.build({
    stdin: {
      contents: `import { renderToStaticMarkup } from "react-dom/server";
import { CategoryField, safeCodeCopy } from "../components/claims/PendingVenueIdentityCorrectionPanel.jsx";
export const field = (preview, value) => renderToStaticMarkup(<CategoryField preview={preview} value={value} onChange={() => {}} />);
export { safeCodeCopy };`,
      resolveDir: HERE, sourcefile: "issue4572.category.harness.jsx", loader: "jsx",
    },
    bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic", logLevel: "silent",
    loader: { ".js": "jsx" },
    banner: { js: 'import { createRequire as __r } from "node:module"; const require = __r(import.meta.url);' },
    plugins: [supabaseStubPlugin, workspacePackagesPlugin],
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{"VITE_SUPABASE_URL":"https://x.supabase.test","VITE_SUPABASE_ANON_KEY":"test"}' },
  });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "issue4572-category-")), "harness.mjs");
  fs.writeFileSync(file, out.outputFiles[0].text);
  h = await import(pathToFileURL(file).href);
});

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const preview = (locked) => ({
  ok: true, eligible: true, category_locked: locked,
  current: { name: "Harmattan Club", slug: "harmattanclub", category: "play", updated_at: "2026-12-22T00:00:00Z" },
});

describe("#4572 Admin venue type lock", () => {
  it("L-1 a type-locked venue shows its current type read-only with the reason, and no picker", () => {
    const html = h.field(preview(true), "play");
    const t = text(html);
    assert.ok(!html.includes("<select"), "a locked venue must not offer a type picker");
    assert.ok(html.includes('aria-readonly="true"'), "the current type is shown read-only");
    assert.match(t, /Play/, "the current type is shown");
    assert.ok(t.includes("Venue type can't change here once features are set."), `reason missing: ${t}`);
  });

  it("L-2 a venue with no features still offers the type picker", () => {
    const html = h.field(preview(false), "play");
    assert.ok(html.includes("<select"), "an unlocked venue keeps the type picker");
    assert.ok(!text(html).includes("Venue type can't change here"), "no lock line when not locked");
  });

  it("L-3 CATEGORY_LOCKED has its own plain message", () => {
    const message = h.safeCodeCopy("CATEGORY_LOCKED");
    assert.notEqual(message, h.safeCodeCopy("SOMETHING_UNKNOWN"));
    assert.match(message, /Venue type can't change here once features are set/);
    assert.match(message, /nothing was changed/);
    // It also answers a rollback, so it must not promise a name or web address change.
    assert.doesNotMatch(message, /name and web address/);
  });

  it("L-4 the intro says the category is locked once the venue has features", () => {
    const source = fs.readFileSync(path.join(HERE, "../components/claims/PendingVenueIdentityCorrectionPanel.jsx"), "utf8");
    assert.match(source, /the category is locked once the venue has features/);
  });
});
