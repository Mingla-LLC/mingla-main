// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// #4656 Explorer F-1 — Hermes has no Intl.Segmenter, so the shared note
// normalizer (packages/sharing, which refuses to approximate grapheme clusters
// because the server stores the client's count, CHECK 0..120) threw on every
// keystroke and the share sheet swallowed it: the note box silently rejected
// all typing. The fix (decision D2) loads @formatjs/intl-segmenter at app entry
// on native, and the sheet never silently drops a keystroke again.
//
// SC-6 (logic half): with Intl.Segmenter removed and the polyfill loaded,
//   "Hi 👋🏽 team" normalizes and counts 9 graphemes.
// SC-7: with no segmenter at all, the sheet keeps the typed text, shows the
//   inline line, logs once, and keeps Send off while a note is present.
//
// FAILS-ON-REVERT: restore either silent `catch {}` in UnifiedShareProvider,
// drop the inline line or the Send guard, or drop the polyfill from the native
// install, and the matching case fails.

const ROOT = new URL("../../../../", import.meta.url);
const POLYFILL_VERSION = "12.3.2";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function loadSharing(): Promise<{ normalizeContentShareNote: (note: string) => { note: string | null; graphemeCount: number } }> {
  const src = await Deno.readTextFile(new URL("../packages/sharing/index.js", ROOT));
  const module = { exports: {} };
  new Function("module", "exports", src)(module, module.exports);
  return module.exports;
}

Deno.test("#4656 SC-6 with Intl.Segmenter removed, the polyfill counts the note exactly as the server expects", async () => {
  const lock = JSON.parse(await Deno.readTextFile(new URL("package-lock.json", ROOT)));
  assert(lock.packages["node_modules/@formatjs/intl-segmenter"]?.version === POLYFILL_VERSION,
    "this test exercises the same @formatjs/intl-segmenter version the app locks");
  const { normalizeContentShareNote } = await loadSharing();
  const native = Intl.Segmenter;
  delete Intl.Segmenter;
  try {
    let threw = "";
    try {
      normalizeContentShareNote("Hi");
    } catch (error) {
      threw = String(error);
    }
    assert(threw.includes("grapheme_segmenter_unavailable"), "Hermes profile: the normalizer refuses without a segmenter");
    await import(`npm:@formatjs/intl-segmenter@${POLYFILL_VERSION}/polyfill-force.js`);
    assert(typeof Intl.Segmenter === "function", "polyfill installed Intl.Segmenter");
    const normalized = normalizeContentShareNote("Hi 👋🏽 team");
    assert(normalized.note === "Hi 👋🏽 team", `note kept: ${normalized.note}`);
    assert(normalized.graphemeCount === 9, `grapheme count ${normalized.graphemeCount}, expected 9`);
  } finally {
    Intl.Segmenter = native;
  }
});

Deno.test("#4656 SC-7 the share sheet never silently drops a keystroke", async () => {
  const src = await Deno.readTextFile(new URL("src/components/share/UnifiedShareProvider.tsx", ROOT));
  assert(!/catch\s*\{\s*\/\*[^*]*\*\/\s*\}/.test(src), "no catch block that only holds a comment");
  assert(!src.includes("unsupported engine: preserve prior note"), "the old silent keystroke catch is gone");
  const onChange = src.match(/onChangeText=\{\(value\) => \{([^\n]*?)\}\}/);
  assert(onChange, "note onChangeText found");
  assert(/catch\s*\{\s*warnShareNoteSegmenterUnavailable\(\);\s*setNote\(value\);\s*\}/.test(onChange[1]),
    "a segmenter failure keeps the typed text and logs");
  assert(src.includes(`"Notes can't be added on this device yet. You can still send without one."`), "inline copy (spec 4.5)");
  assert(/noteState\.unavailable \? <Text accessibilityLiveRegion="polite" style=\{styles\.noteUnavailable\}>\{SHARE_NOTE_UNAVAILABLE_COPY\}/.test(src),
    "the inline line shows when the note cannot be counted");
  // #4832: the Send rule is one named value in the compact footer.
  assert(/const sendDisabled = !prepared \|\| selected\.size === 0 \|\| sending \|\| isOffline \|\| noteState\.unavailable;/.test(src)
    && /disabled=\{sendDisabled\}/.test(src),
    "Send stays off while an uncountable note is present");
  assert(/if \(shareNoteSegmenterWarned\) return;[\s\S]{0,80}console\.warn\('\[share-note\] grapheme_segmenter_unavailable'\)/.test(src),
    "logs once per session");
});

Deno.test("#4656 SC-7 the native entry loads the segmenter polyfill only when the engine lacks it", async () => {
  const native = await Deno.readTextFile(new URL("src/lib/installRuntimePolyfills.native.ts", ROOT));
  assert(/if \(typeof \(Intl as \{ Segmenter\?: unknown \}\)\.Segmenter !== "function"\)/.test(native), "guarded by a typeof check");
  assert(native.includes('require("@formatjs/intl-segmenter/polyfill-force.js")'), "loads polyfill-force");
  assert(native.includes("console.warn"), "a failed load is logged, not swallowed");
});
