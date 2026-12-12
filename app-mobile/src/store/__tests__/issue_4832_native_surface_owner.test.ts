// MINGLA-INVARIANT: I-4832-ONE-TOUCH-OWNER | issue #4832 | Every native modal window is registered in nativeSurfaceStore through NativeModalLifecycleAdapter (or openContentShare's synchronous request); the deck admits a gesture only when isDeckCovered is false; a presenter that must wait (the shared-card arrival, the review prompt) presents only when no other surface holds the slot.
// MINGLA-INVARIANT: I-4832-CLOSE-RELEASES-DECK-AT-START | issue #4832 | A close request commits visible=false in the turn it is requested (wrapInRNModal pan/backdrop close at onAnimate toIndex -1); the deck is uncovered from that commit, not from the native dismiss.
/**
 * #4832 test 1 — the one touch owner (nativeSurfaceStore), as pure transitions.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: the store does not exist, and
 * `isPromptPresentable` read a slot counter instead of the store.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
import {
  NATIVE_SURFACE_TIMEOUT_MS, isDeckCovered, isRequestPendingForOther, isSlotHeldByOther, resetNativeSurfaceStoreForTests,
  surfacePhaseOf, topSurface, useNativeSurfaceStore,
} from '../nativeSurfaceStore';

const { isPromptPresentable, PLACE_REVIEW_SURFACE_ID } = require('../placeReviewRequestStore');

const store = () => useNativeSurfaceStore.getState();
const phase = (id: string) => surfacePhaseOf(store(), id);

describe('#4832 nativeSurfaceStore — one touch owner', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetNativeSurfaceStoreForTests();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('walks requested → shown → closing → removed; covering stops at the committed close', () => {
    expect(isDeckCovered(store())).toBe(false);
    expect(topSurface(store())).toBe('deck');
    store().request('share-sheet');
    expect(phase('share-sheet')).toBe('requested');
    expect(isDeckCovered(store())).toBe(true);
    store().request('share-sheet');
    expect(store().entries).toHaveLength(1);
    store().markShown('share-sheet');
    expect(phase('share-sheet')).toBe('shown');
    expect(topSurface(store())).toBe('share-sheet');
    store().markHidden('share-sheet', false);
    expect(phase('share-sheet')).toBe('closing');
    // The deck owns touch from the committed close; the window still holds the slot.
    expect(isDeckCovered(store())).toBe(false);
    expect(isSlotHeldByOther(store(), 'place-review-prompt')).toBe(true);
    store().markDismissed('share-sheet', false);
    expect(store().entries).toHaveLength(0);
  });

  it('a surface that steps aside is suspended: it covers the deck, and holds the slot only until its window dismisses', () => {
    store().request('expanded:deck');
    store().markShown('expanded:deck');
    store().markHidden('expanded:deck', true);
    expect(phase('expanded:deck')).toBe('suspended');
    expect(isDeckCovered(store())).toBe(true);
    expect(isSlotHeldByOther(store(), 'share-sheet')).toBe(true);
    store().markDismissed('expanded:deck', true);
    expect(phase('expanded:deck')).toBe('suspended');
    expect(isDeckCovered(store())).toBe(true);
    expect(isSlotHeldByOther(store(), 'share-sheet')).toBe(false);
    // It comes back: requested again (adopts the entry).
    store().request('expanded:deck');
    expect(phase('expanded:deck')).toBe('requested');
    store().markShown('expanded:deck');
    store().markHidden('expanded:deck', true);
    store().markDismissed('expanded:deck', true);
    // Its owner closes it for good: it leaves.
    store().releaseSuspended('expanded:deck');
    expect(store().entries).toHaveLength(0);
    expect(isDeckCovered(store())).toBe(false);
  });

  it('a dismiss that arrives after coverWhileHidden went false removes the entry', () => {
    store().request('sheet:a');
    store().markShown('sheet:a');
    store().markHidden('sheet:a', false);
    store().markDismissed('sheet:a', false);
    expect(phase('sheet:a')).toBeNull();
  });

  it('watchdog: a request never shown stops covering after the timeout; a late show revives it', () => {
    store().request('expanded:arrival');
    jest.advanceTimersByTime(NATIVE_SURFACE_TIMEOUT_MS + 1);
    expect(phase('expanded:arrival')).toBe('requested');
    expect(isDeckCovered(store())).toBe(false);
    expect(isRequestPendingForOther(store(), 'other')).toBe(false);
    expect(console.warn).toHaveBeenCalledWith('[native-surface] show timeout', 'expanded:arrival');
    store().markShown('expanded:arrival');
    expect(isDeckCovered(store())).toBe(true);
  });

  it('watchdog: a closing window whose dismiss never arrives is removed after the timeout', () => {
    store().request('sheet:b');
    store().markShown('sheet:b');
    store().markHidden('sheet:b', false);
    jest.advanceTimersByTime(NATIVE_SURFACE_TIMEOUT_MS + 1);
    expect(phase('sheet:b')).toBeNull();
    expect(console.warn).toHaveBeenCalledWith('[native-surface] dismiss timeout', 'sheet:b');
  });

  it('isPromptPresentable is false while another window is shown or closing, true once it has gone', () => {
    const open = { request: { cardId: 'c1' }, promptOnScreen: false };
    expect(isPromptPresentable(open, store())).toBe(true);
    store().request('expanded:deck');
    store().markShown('expanded:deck');
    expect(isPromptPresentable(open, store())).toBe(false);
    store().markHidden('expanded:deck', false);
    expect(isPromptPresentable(open, store())).toBe(false);
    store().markDismissed('expanded:deck', false);
    expect(isPromptPresentable(open, store())).toBe(true);
    // The prompt's own entry never blocks itself.
    store().request(PLACE_REVIEW_SURFACE_ID);
    store().markShown(PLACE_REVIEW_SURFACE_ID);
    expect(isPromptPresentable(open, store())).toBe(true);
    expect(isPromptPresentable({ request: null, promptOnScreen: false }, store())).toBe(false);
  });
});
