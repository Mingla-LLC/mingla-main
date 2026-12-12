/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 test 6 — the deck admits no input while a native surface covers it
 * (I-4832-ONE-TOUCH-OWNER). Executed: the real useDeckSwipeController runs
 * under react-test-renderer with Reanimated / RNGH stood in, so a covered
 * `onBegin`, requestSwipe, requestTapExpand and requestTapPhoto are REJECTED
 * (onTransitionRejected, the `rejected` counter) and nothing moves.
 * Structural: SwipeableCards passes `isCovered` from the store and switches the
 * deck's pointerEvents from useIsDeckCovered.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: there is no `isCovered` option, so a covered
 * deck admits the gesture.
 */
import React from "react";
import fs from "fs";
import path from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockPan: { callbacks: Record<string, (...args: unknown[]) => void> } = { callbacks: {} };
/** Every shared value the controller makes, in order (positionX, positionY first). */
const mockShared: Array<{ value: unknown }> = [];
jest.mock("react-native-gesture-handler", () => {
  const builder: Record<string, unknown> = {};
  for (const name of ["minDistance", "maxPointers", "onBegin", "onStart", "onUpdate", "onTouchesUp", "onTouchesCancelled", "onFinalize"]) {
    builder[name] = (arg: unknown) => {
      if (typeof arg === "function") mockPan.callbacks[name] = arg as (...args: unknown[]) => void;
      return builder;
    };
  }
  return { Gesture: { Pan: () => builder } };
});
jest.mock("react-native-reanimated", () => ({
  cancelAnimation: () => undefined,
  Easing: { out: (f: unknown) => f, in: (f: unknown) => f, inOut: (f: unknown) => f, cubic: (t: number) => t, quad: (t: number) => t, bezier: () => (t: number) => t },
  Extrapolation: { CLAMP: "clamp" },
  interpolate: () => 0,
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useAnimatedStyle: (fn: () => unknown) => fn,
  useSharedValue: (value: unknown) => {
    const shared = { value };
    mockShared.push(shared);
    return shared;
  },
  withTiming: (value: unknown) => value,
}));

const { useDeckSwipeController } = require("../useDeckSwipeController");

type Controller = ReturnType<typeof useDeckSwipeController>;

function harness(covered: { current: boolean }) {
  const options = {
    activeCardId: "card-a",
    screenWidth: 400,
    reducedMotion: true,
    onSwipeValidated: jest.fn(() => true),
    onSwipeRejectedCentered: jest.fn(),
    onCommitRequested: jest.fn(() => null),
    onCommitSettled: jest.fn(),
    onPhaseChanged: jest.fn(),
    onExpandValidated: jest.fn(() => true),
    onExpandRequested: jest.fn(),
    onTransitionRejected: jest.fn(),
    onAnomaly: jest.fn(),
    onInvalidated: jest.fn(),
    isCovered: () => covered.current,
  };
  const ref: { current: Controller | null } = { current: null };
  function Host(): null {
    ref.current = useDeckSwipeController(options);
    return null;
  }
  TestRenderer.act(() => { TestRenderer.create(React.createElement(Host)); });
  return { options, controller: () => ref.current as Controller };
}

describe("#4832 a covered deck rejects every input", () => {
  beforeEach(() => { mockPan.callbacks = {}; mockShared.length = 0; });

  it("covered: the pan's onBegin, requestSwipe, requestTapExpand and requestTapPhoto are rejected", () => {
    const covered = { current: true };
    const { options, controller } = harness(covered);
    TestRenderer.act(() => { mockPan.callbacks.onBegin?.(); });
    expect(options.onPhaseChanged).not.toHaveBeenCalledWith("DRAGGING");
    let swiped = true;
    let expanded = true;
    let flipped = true;
    const flip = jest.fn();
    TestRenderer.act(() => {
      swiped = controller().requestSwipe("right");
      expanded = controller().requestTapExpand();
      flipped = controller().requestTapPhoto(flip);
    });
    expect([swiped, expanded, flipped]).toEqual([false, false, false]);
    expect(options.onExpandRequested).not.toHaveBeenCalled();
    expect(options.onSwipeValidated).not.toHaveBeenCalled();
    expect(flip).not.toHaveBeenCalled();
    expect(options.onTransitionRejected).toHaveBeenCalledTimes(4);
    expect(controller().getCounters()).toMatchObject({ rejected: 4, admitted: 0 });
  });

  it("uncovered: the same inputs are admitted", () => {
    const covered = { current: false };
    const { options, controller } = harness(covered);
    let expanded = false;
    TestRenderer.act(() => { expanded = controller().requestTapExpand(); });
    expect(expanded).toBe(true);
    expect(options.onExpandRequested).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { mockPan.callbacks.onBegin?.(); });
    expect(options.onPhaseChanged).toHaveBeenCalledWith("DRAGGING");
  });

  // #4832 rework 4 — the Debug "card frozen mid-swipe after tapping Share".
  // A pan the deck rejected (or whose lease was invalidated mid-gesture) still
  // moves the card on the UI thread; it must spring back, never stay stuck.
  it("a pan rejected because the deck is covered springs back instead of freezing mid-swipe", () => {
    const covered = { current: true };
    const { options } = harness(covered);
    const [positionX, positionY] = mockShared;
    TestRenderer.act(() => {
      mockPan.callbacks.onBegin?.();
      mockPan.callbacks.onStart?.();
      mockPan.callbacks.onUpdate?.({ translationX: 140, translationY: 12 });
    });
    expect(positionX.value).toBe(140);
    TestRenderer.act(() => { mockPan.callbacks.onFinalize?.({ translationX: 140, translationY: 12, velocityX: 900 }, true); });
    expect(positionX.value).toBe(0);
    expect(positionY.value).toBe(0);
    expect(options.onSwipeValidated).not.toHaveBeenCalled();
    expect(options.onCommitRequested).not.toHaveBeenCalled();
  });

  it("an admitted pan invalidated mid-gesture (the deck became covered) also springs back, and nothing commits", () => {
    const covered = { current: false };
    const { options, controller } = harness(covered);
    const [positionX] = mockShared;
    TestRenderer.act(() => {
      mockPan.callbacks.onBegin?.();
      mockPan.callbacks.onStart?.();
      mockPan.callbacks.onUpdate?.({ translationX: 60, translationY: 0 });
    });
    covered.current = true;
    TestRenderer.act(() => { controller().invalidate("deck-surface-replacement"); });
    TestRenderer.act(() => { mockPan.callbacks.onUpdate?.({ translationX: 160, translationY: 0 }); });
    expect(positionX.value).toBe(160);
    TestRenderer.act(() => { mockPan.callbacks.onFinalize?.({ translationX: 160, translationY: 0, velocityX: 1200 }, true); });
    expect(positionX.value).toBe(0);
    expect(options.onCommitRequested).not.toHaveBeenCalled();
  });

  it("SwipeableCards wires the gate to the one touch owner", () => {
    const deck = fs.readFileSync(path.join(__dirname, "..", "..", "SwipeableCards.tsx"), "utf8");
    expect(deck).toMatch(/isCovered: \(\) => isDeckCovered\(useNativeSurfaceStore\.getState\(\)\),/);
    // #4832 rework 6: the pointerEvents gate re-renders alone (DeckTouchGate);
    // the deck reads the cover from the store instead of re-rendering on it.
    expect(deck).toMatch(/<DeckTouchGate style=\{styles\.safeArea\}>/);
    const gate = fs.readFileSync(path.join(__dirname, "..", "DeckTouchGate.tsx"), "utf8");
    expect(gate).toMatch(/const covered = useIsDeckCovered\(\);/);
    expect(gate).toMatch(/pointerEvents=\{covered \? 'none' : 'auto'\}/);
    expect(deck).toMatch(/effectiveUIState\.type !== 'LOADED' \|\|\s*isDeckCovered\(useNativeSurfaceStore\.getState\(\)\) \|\|\s*showPaywall/);
    expect(deck).toMatch(/if \(covered && !isDeckCovered\(previous\)\) invalidateDeckSwipe\('deck-surface-replacement'\);/);
    // The rework-2 deck reset is gone (R-5).
    expect(deck).not.toMatch(/subscribeContentShareSheetClosed|share-sheet-closed/);
  });
});
