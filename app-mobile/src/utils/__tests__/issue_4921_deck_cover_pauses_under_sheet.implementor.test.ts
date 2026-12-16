// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 (delta B) — the deck card's cover video pauses on its current frame
// while Details (or a venue's expanded card) is open, and carries on from the same
// spot on return. The deck card plays only when it is the top card AND the deck
// screen has focus AND the venue expanded modal is closed.
//
// FAILS-ON-REVERT: ignore focus or the modal in the helper -> the cases fail; put
// back a literal `isTopCard={true}` at a deck video site -> the source gate fails;
// import useIsFocused from anywhere but @react-navigation/native (two copies
// would disagree) -> the import gate fails.
//
// MINGLA-INVARIANT: I-4921-DECK-COVER-PAUSES-UNDER-SHEET | issue #4921 | the deck card cover video plays only when it is the top card, the deck has focus and no expanded sheet covers it
//
// Run: deno test --allow-read --no-check app-mobile/src/utils/__tests__/issue_4921_deck_cover_pauses_under_sheet.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { deckCoverMayPlay } from "../deckCoverPlayback.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
// Line-based on purpose: a `/*` inside a line comment would make a block-comment
// regex swallow real code between it and the next `*/`.
const strip = (src: string): string =>
  src
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(line))
    .join("\n");

Deno.test("happy: focused with no sheet plays", () => {
  assertEquals(deckCoverMayPlay({ screenFocused: true, expandedSheetVisible: false }), true);
});

Deno.test("adversarial: unfocused (Details open) pauses", () => {
  assertEquals(deckCoverMayPlay({ screenFocused: false, expandedSheetVisible: false }), false);
});

Deno.test("adversarial: a sheet over a focused screen (the venue expanded modal) pauses", () => {
  assertEquals(deckCoverMayPlay({ screenFocused: true, expandedSheetVisible: true }), false);
  assertEquals(deckCoverMayPlay({ screenFocused: false, expandedSheetVisible: true }), false);
});

Deno.test("source gate: no literal isTopCard={true} at the deck video sites; the gate is computed once", () => {
  const src = strip(read("../../components/SwipeableCards.tsx"));
  assert(!/isTopCard=\{true\}/.test(src), "a literal isTopCard={true} is back");
  assertEquals((src.match(/isTopCard=\{deckCoverMayPlayNow\}/g) ?? []).length, 3, "the three deck video sites");
  assertEquals((src.match(/deckCoverMayPlay\(\{/g) ?? []).length, 1, "computed once");
  assert(/screenFocused: deckScreenFocused,\s*\n\s*expandedSheetVisible: isExpandedModalVisible,/.test(src));
  assert(/\[deck-cover\] mayPlay=\$\{deckCoverMayPlayNow\}/.test(src), "DEV log for the tester");
  assert(/import \{ useIsFocused \} from "@react-navigation\/native";/.test(src), "single focus source");
  // the behind-card / bandwidth contract is untouched: the card still gets autoplay and playbackActive from isTopCard
  assert(/autoplay=\{isTopCard\}\s*\n\s*playbackActive=\{isTopCard\}/.test(src));
});
