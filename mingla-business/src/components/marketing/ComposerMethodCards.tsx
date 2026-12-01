/**
 * #4273 — where the SMS and push cards sit in the composer.
 *
 * Native: their own keyboard-aware scroll region, which is what keeps the email
 * editor's WebView out of any ScrollView (pell inside one blocks taps on iOS).
 * Web: in flow, because Band B is already the page scroller.
 */
import React, { useEffect, useRef } from "react";
import {
  StyleSheet,
  TextInput,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { ScrollView } from "../../wrappers/SmartScrollView";

/**
 * #4656 design — room kept between the slim method tabs and the top of the
 * card being typed in, so its heading ("TEXT MESSAGE" / "PUSH · FREE") always
 * shows. It used to be headroom above the FIELD (64), which a taller heading on
 * Android (larger default font) did not fit: the heading slid under the tabs.
 */
export const TYPING_REVEAL_HEADROOM = 12;

export interface RevealScroller {
  scrollTo: (options: { y: number; animated: boolean }) => void;
}

/**
 * The scroll offset that puts the top of the card holding `fieldY` just under
 * the tabs: the nearest card top at or above the field. Pure; for tests.
 */
export function revealOffset(cardTops: readonly number[], fieldY: number): number {
  let top = 0;
  for (const cardTop of cardTops) {
    if (cardTop <= fieldY + 1 && cardTop > top) top = cardTop;
  }
  return Math.max(0, top - TYPING_REVEAL_HEADROOM);
}

/**
 * #4656 — typing mode collapses the audience and method rows only AFTER the
 * keyboard has finished opening (the keyboard state flips on keyboardDidShow).
 * By then the keyboard-aware scroller has already scrolled the caret into the
 * small window it had with those rows on screen; when they collapse, the
 * scroller grows upward and that offset leaves the card scrolled out of sight
 * under the method tabs (seen on an iPhone 13 simulator and a Samsung A72).
 * This puts the top of the focused field's CARD back just under the tabs.
 * `content` is this component's own content view, so the measured y does not
 * depend on the current scroll offset. Later caret moves are the library's own
 * job again.
 */
export function revealFocusedField(
  scroller: RevealScroller | null,
  content: HostInstance | null,
  focused: HostInstance | null,
  cardTops: readonly number[] = [],
): void {
  if (scroller === null || content === null || focused === null) return;
  focused.measureLayout(
    content,
    (_x, y) => {
      scroller.scrollTo({ y: revealOffset(cardTops, y), animated: true });
    },
    // A focused field outside this scroller (the email editor's subject) is not
    // inside `content`; leaving the offset alone is the right outcome.
    () => undefined,
  );
}

export interface ComposerMethodCardsProps {
  inFlow: boolean;
  style: StyleProp<ViewStyle>;
  testID: string;
  children: React.ReactNode;
  /** #4656 — true while the composer is in phone typing mode. */
  typingMode?: boolean;
}

export function ComposerMethodCards({
  inFlow,
  style,
  testID,
  children,
  typingMode = false,
}: ComposerMethodCardsProps): React.ReactElement {
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const contentRef = useRef<View | null>(null);
  // Each card's top inside the content view, from its own layout.
  const cardTopsRef = useRef<number[]>([]);

  useEffect(() => {
    if (inFlow || !typingMode) return undefined;
    // Wait one frame so the collapsed layout is committed before measuring.
    const frame = requestAnimationFrame(() => {
      revealFocusedField(
        scrollRef.current,
        contentRef.current,
        TextInput.State.currentlyFocusedInput() ?? null,
        cardTopsRef.current,
      );
    });
    return (): void => cancelAnimationFrame(frame);
  }, [inFlow, typingMode]);

  if (inFlow) {
    return <View style={style} testID={testID}>{children}</View>;
  }
  const cards = React.Children.toArray(children);
  cardTopsRef.current = cardTopsRef.current.slice(0, cards.length);
  return (
    <ScrollView ref={scrollRef} style={style} testID={testID} keyboardShouldPersistTaps="handled">
      <View ref={contentRef} collapsable={false} style={styles.content}>
        {cards.map((card, index) => (
          <View
            key={React.isValidElement(card) && card.key !== null ? card.key : index}
            collapsable={false}
            onLayout={(event) => {
              cardTopsRef.current[index] = event.nativeEvent.layout.y;
            }}
          >
            {card}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Same column the scroller's own content container gives its children.
  content: { flexDirection: "column" },
});
