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
  useSharedValue: (value: unknown) => ({ value }),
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
  beforeEach(() => { mockPan.callbacks = {}; });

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

  it("SwipeableCards wires the gate to the one touch owner", () => {
    const deck = fs.readFileSync(path.join(__dirname, "..", "..", "SwipeableCards.tsx"), "utf8");
    expect(deck).toMatch(/isCovered: \(\) => isDeckCovered\(useNativeSurfaceStore\.getState\(\)\),/);
    expect(deck).toMatch(/const deckCovered = useIsDeckCovered\(\);/);
    expect(deck).toMatch(/<View style=\{styles\.safeArea\} pointerEvents=\{deckCovered \? 'none' : 'auto'\}>/);
    expect(deck).toMatch(/effectiveUIState\.type !== 'LOADED' \|\|\s*deckCovered \|\|\s*showPaywall/);
    // The rework-2 deck reset is gone (R-5).
    expect(deck).not.toMatch(/subscribeContentShareSheetClosed|share-sheet-closed/);
  });
});
