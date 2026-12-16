// HeroSwipeSurface — issue #4921 (delta 2).
//
// The cover of an Explorer sheet (event, experience, trip) never responded to a
// swipe: the pinned cover sits BEHIND the full-screen gorhom scroll, so a gesture
// on it is swallowed. This surface lives on the cover SPACER inside the sheet's
// scroll content (the layer on top, where row taps already work), so it does
// receive the touch. A sideways drag turns a page; a vertical drag still moves the
// sheet (the pan fails after 10 pt up or down, and starts only past 16 pt sideways).
//
// The cover FOLLOWS THE FINGER live (React Native core Animated, no new dependency):
// the touch is claimed only when clearly sideways (16 pt across with under 10 pt
// up or down, heroSwipeIntent), and a vertical drag stays with the sheet. At the
// first and last page the finger moves the cover 0.3x (edge resistance).
// On release, a drag of more than 0.2 x the width, or faster than 500 pt/s, moves
// the index by one, clamped at both ends (no wrap). One tap reports `onTap` (the
// screen opens the photo full screen on a photo page, and ignores it on the video).
//
// Accessibility: role "adjustable" with increment and decrement actions and the
// value "<n> of <total>". Reduce motion is the pager's concern (its page change is
// instant); nothing here animates.

import React from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import {
  heroDragOffset,
  heroSwipeDirection,
  heroSwipeIntent,
  nextHeroIndex,
} from '@mingla/offering-rendering/offeringHeroSequence';
import { useReduceMotionPreference } from '@mingla/offering-rendering/useReduceMotionPreference';

// The page change settles in 320 ms, ease-out, from where the finger let go.
const SETTLE_MS = 320;
const SETTLE_EASING = Easing.bezier(0.33, 1, 0.68, 1);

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

  const step = (direction: 1 | -1): void => {
    const next = nextHeroIndex(index, count, direction);
    if (next !== index) onIndexChange(next);
  };

  // Latest values for the responder, which is created once per mount.
  const live = React.useRef({ index, count, width, reduceMotion, onIndexChange });
  live.current = { index, count, width, reduceMotion, onIndexChange };
  // 'claimed' once the cover owns the drag; 'declined' once it went vertical (the
  // sheet keeps it for the rest of the touch).
  const phase = React.useRef<'wait' | 'claimed' | 'declined'>('wait');

  const settleTo = (value: number, then?: () => void): void => {
    if (live.current.reduceMotion) {
      dragX.setValue(value);
      then?.();
      return;
    }
    Animated.timing(dragX, {
      toValue: value,
      duration: SETTLE_MS,
      easing: SETTLE_EASING,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) then?.();
    });
  };

  const responder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, g) => {
          if (phase.current === 'declined') return false;
          const intent = heroSwipeIntent({ dx: g.dx, dy: g.dy });
          if (intent === 'decline') {
            phase.current = 'declined';
            return false;
          }
          return intent === 'claim';
        },
        onPanResponderGrant: () => {
          phase.current = 'claimed';
          dragX.stopAnimation();
        },
        onPanResponderMove: (_event, g) => {
          const { index: i, count: n } = live.current;
          dragX.setValue(heroDragOffset({ dx: g.dx, index: i, count: n }));
        },
        // Once the cover has the drag, the sheet may not take it back.
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: (_event, g) => {
          const { index: i, count: n, width: w, onIndexChange: change } = live.current;
          phase.current = 'wait';
          const direction = heroSwipeDirection({
            translationX: g.dx,
            velocityX: g.vx * 1000,
            width: w,
          });
          const next = direction === 0 ? i : nextHeroIndex(i, n, direction);
          if (direction === 0 || next === i) {
            settleTo(0); // under the threshold, or at an end: snap back
            return;
          }
          settleTo(direction === 1 ? -w : w, () => change(next));
        },
        onPanResponderTerminate: () => {
          phase.current = 'wait';
          settleTo(0);
        },
      }),
    // the responder reads everything live; only the animated value is a dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dragX],
  );

  // A tap stays on gesture-handler (it fails once the finger travels past 10 pt).
  const tap = Gesture.Tap()
    .maxDistance(10)
    .onEnd((_event, success) => {
      if (success && onTap !== undefined) runOnJS(onTap)();
    });

  return (
    <GestureDetector gesture={tap}>
      <View
        {...responder.panHandlers}
        style={[styles.surface, style]}
        onLayout={onLayout}
        testID={testID}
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
