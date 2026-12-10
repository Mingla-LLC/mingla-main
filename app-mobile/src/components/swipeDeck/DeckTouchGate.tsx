import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useIsDeckCovered } from '../../store/nativeSurfaceStore';

/**
 * #4832 rework 6 (I-4832-ONE-TOUCH-OWNER): the deck's touch gate. It is the
 * only part of the deck that re-renders when a native surface covers or
 * uncovers it. Its children are the deck's own elements, so React bails out of
 * them: closing a window costs one tiny commit before the deck takes touch,
 * not a second render of the whole SwipeableCards tree.
 */
export function DeckTouchGate({ style, children }: { style: StyleProp<ViewStyle>; children: React.ReactNode }): React.ReactElement {
  const covered = useIsDeckCovered();
  return (
    <View style={style} pointerEvents={covered ? 'none' : 'auto'}>
      {children}
    </View>
  );
}
