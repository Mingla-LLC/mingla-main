// issue #4921 (delta B) — when the deck's top card may play its cover video.
//
// One owner for the rule. SwipeableCards computes it once and passes the result
// as `isTopCard` at its three video sites; that prop already feeds both
// `autoplay` and `playbackActive`, so the deck card plays only when it is the top
// card AND the deck screen has focus AND the venue expanded modal is closed.
// While Details (or a venue's expanded card) is open the deck card pauses on its
// current frame and carries on from it on return — no restart, no still flash.
//
// Import-free so it is unit-testable (I-4921-DECK-COVER-PAUSES-UNDER-SHEET).

export function deckCoverMayPlay({
  screenFocused,
  expandedSheetVisible,
}: {
  screenFocused: boolean;
  expandedSheetVisible: boolean;
}): boolean {
  return screenFocused === true && expandedSheetVisible !== true;
}
