// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 (addendum) — the sheet's sound circle shows only while the cover
// video is really playing. It is never shown over a still picture or stripes
// (a dead tap). It holds its last value 300 ms before hiding so a loop restart
// does not flicker.
//
// FAILS-ON-REVERT: bring back `showMute = coverMediaType === "video"` on its own
// -> the gate fails; drop onPlayingChange -> the pass-through gate fails; drop the
// hold -> the hook gate fails.
//
// Run: deno test --allow-read --no-check app-mobile/src/screens/__tests__/issue_4921_sound_circle_only_while_playing.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const SHEETS: [string, RegExp][] = [
  ["../Experience/ConsumerExperienceDetailScreen.tsx", /const showMute = coverMediaType === "video" && coverPlaying;/],
  ["../Event/ConsumerEventDetailScreen.tsx", /const showMute = fnd\.coverMediaType === "video" && coverPlaying;/],
  ["../Trip/ConsumerTripDetailScreen.tsx", /const showMute = detail\.coverMediaType === "video" && coverPlaying;/],
];

Deno.test("source gate: each sheet computes showMute with coverPlaying and passes onPlayingChange to its cover", () => {
  for (const [rel, re] of SHEETS) {
    const src = strip(read(rel));
    assert(re.test(src), `${rel}: showMute needs coverPlaying`);
    assert(/const \[coverPlaying, handleCoverPlayingChange\] = useCoverPlaying\(\);/.test(src), `${rel}: state from the hook`);
    assert(/onPlayingChange=\{handleCoverPlayingChange\}/.test(src), `${rel}: passed to the cover`);
    // raw source: an import line is never inside a comment, and a `/*` inside a
    // line comment above it would make the comment stripper swallow it
    assert(/import \{ useCoverPlaying \} from "\.\.\/\.\.\/hooks\/useCoverPlaying";/.test(read(rel)), rel);
  }
});

Deno.test("adversarial: showMute is never `coverMediaType === \"video\"` on its own", () => {
  for (const [rel] of SHEETS) {
    const src = strip(read(rel));
    const lines = src.split("\n").filter((l) => /const showMute\s*=/.test(l));
    assertEquals(lines.length, 1, rel);
    assert(/&& coverPlaying;/.test(lines[0]), `${rel}: ${lines[0].trim()}`);
  }
});

Deno.test("the hook holds 300 ms before hiding and shows at once", () => {
  const src = strip(read("../../hooks/useCoverPlaying.ts"));
  assert(/COVER_PLAYING_HIDE_HOLD_MS = 300/.test(src));
  assert(/if \(playing\) \{\s*\n\s*setCoverPlaying\(true\);\s*\n\s*return;/.test(src));
  assert(/setTimeout\(\(\) => \{[\s\S]*?setCoverPlaying\(false\)[\s\S]*?\}, COVER_PLAYING_HIDE_HOLD_MS\)/.test(src));
  assert(/useEffect\(\(\) => clear, \[clear\]\)/.test(src), "timer cleared on unmount");
});
