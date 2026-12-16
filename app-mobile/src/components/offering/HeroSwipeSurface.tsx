// HeroSwipeSurface — issue #4921 (delta 2).
//
// The cover of an Explorer sheet (event, experience, trip) never responded to a
// swipe: the pinned cover sits BEHIND the full-screen gorhom scroll, so a gesture
// on it is swallowed. This surface lives on the cover SPACER inside the sheet's
// scroll content (the layer on top, where row taps already work), so it does
// receive the touch. A sideways drag turns a page; a vertical drag still moves the
// sheet (the pan fails after 10 pt up or down, and starts only past 16 pt sideways).
//
// On release, a drag of more than 0.2 x the width, or faster than 500 pt/s, moves
// the index by one, clamped at both ends (no wrap). One tap reports `onTap` (the
// screen opens the photo full screen on a photo page, and ignores it on the video).
//
// Accessibility: role "adjustable" with increment and decrement actions and the
// value "<n> of <total>". Reduce motion is the pager's concern (its page change is
// instant); nothing here animates.

import React from 'react';
import { StyleSheet, View, useWindowDimensions, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { heroSwipeDirection, nextHeroIndex } from '@mingla/offering-rendering/offeringHeroSequence';

export interface HeroSwipeSurfaceProps {
  /** How many items the hero sequence holds. */
  count: number;
  /** The shown item. Owned by the screen. */
  index: number;
  onIndexChange: (index: number) => void;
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
  onTap,
  accessibilityLabel,
  style,
  onLayout,
  testID,
}: HeroSwipeSurfaceProps): React.ReactElement {
  const { width } = useWindowDimensions();

  const step = (direction: 1 | -1): void => {
    const next = nextHeroIndex(index, count, direction);
    if (next !== index) onIndexChange(next);
  };

  const pan = Gesture.Pan()
    .activeOffsetX([-16, 16])
    .failOffsetY([-10, 10])
    .onEnd((event) => {
      const direction = heroSwipeDirection({
        translationX: event.translationX,
        velocityX: event.velocityX,
        width,
      });
      if (direction !== 0) runOnJS(step)(direction);
    });

  const tap = Gesture.Tap()
    .maxDistance(10)
    .onEnd((_event, success) => {
      if (success && onTap !== undefined) runOnJS(onTap)();
    });

  const gesture = Gesture.Race(pan, tap);

  return (
    <GestureDetector gesture={gesture}>
      <View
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
