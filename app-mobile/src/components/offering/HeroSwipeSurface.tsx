// HeroSwipeSurface — issue #4921 (delta 2; rebuilt for the SC-22 gate).
//
// The cover of an Explorer sheet (event, experience, trip) never responded to a
// swipe: the pinned cover sits BEHIND the full-screen gorhom scroll, so a gesture
// on it is swallowed. This surface lives on the cover SPACER inside the sheet's
// scroll content (the layer on top, where row taps already work), so it does
// receive the touch.
//
// WHY gesture-handler, not PanResponder (SC-22 root cause). The gorhom sheet moves
// through a react-native-gesture-handler Pan on its content (no activation
// offsets, so it activates after a few points of ANY movement) and an RNGH Native
// gesture on its scroll view. A PanResponder is a JS responder: it only sees the
// move after the native recognizers, it wanted 16 pt sideways, and by then the
// sheet's native Pan had activated and gesture-handler's root recognizer cancelled
// the JS touch. `onPanResponderTerminationRequest: () => false` cannot refuse a
// native cancel, so the cover never paged on iOS (8+ idb and Maestro swipes),
// while the photo viewer's native paging ScrollView did.
//
// THE FIX: the swipe is an RNGH Pan in the same gesture system as the sheet, and it
// is COORDINATED with the sheet: it `blocksExternalGesture` the sheet's content
// Pan, so for a touch that starts on the cover the sheet waits until this swipe
// fails. The swipe activates after 16 pt sideways and fails after 10 pt up or down
// (HERO_CLAIM_DX / HERO_DECLINE_DY, the same rule as heroSwipeIntent), so a
// vertical drag fails it at once and the sheet moves as before (SC-23).
//
// The cover FOLLOWS THE FINGER live: the pager (shared package, React Native core
// Animated; I-MOR-0827 keeps reanimated out of the package) draws `dragX`. The
// callbacks run on the JS thread (`.runOnJS(true)`), so nothing here is a worklet
// and no JS call can throw on the UI thread (the P0-2 crash class). At the first
// and last page the finger moves the cover 0.3x (edge resistance,
// heroDragOffset). On release, a drag of more than 0.2 x the width, or faster than
// 500 pt/s, moves the index by one, clamped at both ends (no wrap), with a 320 ms
// ease-out settle; under that it snaps back the same way. Reduce motion settles
// instantly. One tap reports `onTap` (the screen opens the photo full screen on a
// photo page, and ignores it on the video). Page 0 (the video) stays mounted under
// the other pages: that is the pager's contract, unchanged here.
//
// Accessibility: role "adjustable" with increment and decrement actions and the
// value "<n> of <total>".

import React from 'react';
import {
  Animated,
  Easing,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';
import {
  HERO_CLAIM_DX,
  HERO_DECLINE_DY,
  heroDragOffset,
  heroSwipeDirection,
  nextHeroIndex,
} from '@mingla/offering-rendering/offeringHeroSequence';
import { useReduceMotionPreference } from '@mingla/offering-rendering/useReduceMotionPreference';

// The gorhom sheet's content Pan, read exactly as gorhom's own scrollables read it
// (BottomSheetScrollView makes its Native gesture simultaneous with it through
// this context). gorhom does not export the context from its index, so it is read
// from the source module that index already loads: Metro resolves gorhom through
// its "react-native" field (src/index.ts), so this is the same module and the same
// context. If a gorhom upgrade moves the file, the bundle fails loudly instead of
// silently losing the coordination. Outside a sheet the context is null and the
// swipe simply has nothing to coordinate with.
// [TRANSITIONAL] #4921 — deep import of a gorhom INTERNAL module, verified against
// @gorhom/bottom-sheet 5.2.8. Risk: a gorhom upgrade can move or rename
// src/contexts/gesture.ts or BottomSheetDraggableContext (the bundle then fails to
// resolve) or change the content gesture it holds. Exit condition: replace it with
// a public hook (or a `waitFor` / `simultaneousHandlers` prop forwarded through
// BaseBottomSheet) once gorhom exports the draggable gesture. Until then
// issue_4921_gorhom_draggable_context.implementor.test.mjs fails if this module or
// its BottomSheetDraggableContext moves or stops being a React context.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const gorhomGestureContexts: { BottomSheetDraggableContext?: React.Context<unknown> } = require('@gorhom/bottom-sheet/src/contexts/gesture');
const NO_SHEET_CONTEXT = React.createContext<unknown>(null);
const SheetDraggableContext: React.Context<unknown> =
  gorhomGestureContexts.BottomSheetDraggableContext ?? NO_SHEET_CONTEXT;

const isGesture = (value: unknown): value is GestureType =>
  typeof value === 'object' && value !== null && 'handlerTag' in value && 'config' in value;

// The page change settles in 320 ms, ease-out, from where the finger let go.
const SETTLE_MS = 320;
const SETTLE_EASING = Easing.bezier(0.33, 1, 0.68, 1);
// A tap fails once the finger travels past this (points).
const TAP_MAX_DISTANCE = 10;

export interface HeroSwipeSurfaceProps {
  /** How many items the hero sequence holds. */
  count: number;
  /** The shown item. Owned by the screen. */
  index: number;
  onIndexChange: (index: number) => void;
  /**
   * The live drag the pager draws (React Native core Animated). The surface writes
   * the finger's travel into it, animates the settle, and the pager resets it to 0
   * when the new page is committed.
   */
  dragX: Animated.Value;
  /** One tap on the cover. */
  onTap?: () => void;
  accessibilityLabel: string;
  style?: StyleProp<ViewStyle>;
  onLayout?: (event: LayoutChangeEvent) => void;
  testID?: string;
}

export function HeroSwipeSurface({
  count,
  index,
  onIndexChange,
  dragX,
  onTap,
  accessibilityLabel,
  style,
  onLayout,
  testID,
}: HeroSwipeSurfaceProps): React.ReactElement {
  const { width } = useWindowDimensions();
  const reduceMotion = useReduceMotionPreference();
  const sheetDraggable = React.useContext(SheetDraggableContext);

  const step = (direction: 1 | -1): void => {
    const next = nextHeroIndex(index, count, direction);
    if (next !== index) onIndexChange(next);
  };

  const settleTo = (value: number, then?: () => void): void => {
    if (reduceMotion) {
      dragX.setValue(value);
      then?.();
      return;
    }
    // #4921 P1-1: JS driver, on purpose. The pager resets this value from JS when
    // the page is committed; a value that had just settled on the native driver
    // left iOS drawing the cover at a stale off-screen translate (black cover on
    // the swipe back to the video). The finger-follow already runs from JS, and
    // this keeps the JS value the one truth every commit draws.
    Animated.timing(dragX, {
      toValue: value,
      duration: SETTLE_MS,
      easing: SETTLE_EASING,
      useNativeDriver: false,
      // A 320 ms settle must not hold InteractionManager work back (ORCH-1303).
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished) then?.();
    });
  };

  // Rebuilt each render so the callbacks read the current index and count;
  // gesture-handler updates the attached handler in place.
  let pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-HERO_CLAIM_DX, HERO_CLAIM_DX])
    .failOffsetY([-HERO_DECLINE_DY, HERO_DECLINE_DY])
    .onStart(() => {
      dragX.stopAnimation();
    })
    .onUpdate((event) => {
      dragX.setValue(heroDragOffset({ dx: event.translationX, index, count }));
    })
    .onEnd((event, success) => {
      if (!success) {
        settleTo(0); // cancelled: snap back
        return;
      }
      const direction = heroSwipeDirection({
        translationX: event.translationX,
        velocityX: event.velocityX,
        width,
      });
      const next = direction === 0 ? index : nextHeroIndex(index, count, direction);
      if (direction === 0 || next === index) {
        settleTo(0); // under the threshold, or at an end: snap back
        return;
      }
      settleTo(direction === 1 ? -width : width, () => onIndexChange(next));
    });
  // The sheet's content Pan waits for this swipe to fail before it may move the
  // sheet (the swipe fails after 10 pt up or down, so a vertical drag still moves it).
  if (isGesture(sheetDraggable)) pan = pan.blocksExternalGesture(sheetDraggable);

  const tap = Gesture.Tap()
    .runOnJS(true)
    .maxDistance(TAP_MAX_DISTANCE)
    .onEnd((_event, success) => {
      if (success) onTap?.();
    });

  const gesture = Gesture.Race(pan, tap);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={[styles.surface, style]}
        onLayout={onLayout}
        testID={testID}
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityValue={{ text: `${index + 1} of ${count}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === 'increment') step(1);
          if (event.nativeEvent.actionName === 'decrement') step(-1);
        }}
      />
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  surface: {
    width: '100%',
  },
});
