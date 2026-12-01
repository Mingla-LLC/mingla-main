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
 * #4656 — room kept above the focused field when typing mode brings it back
 * into view, so the card's "SMS MESSAGE" / push heading stays readable.
 */
export const TYPING_REVEAL_HEADROOM = 64;

export interface RevealScroller {
  scrollTo: (options: { y: number; animated: boolean }) => void;
}

/**
 * #4656 — typing mode collapses the audience and Send by rows only AFTER the
 * keyboard has finished opening (the keyboard state flips on keyboardDidShow).
 * By then the keyboard-aware scroller has already scrolled the caret into the
 * small window it had with those rows on screen; when they collapse, the
 * scroller grows upward and that offset leaves the message scrolled out of
 * sight under the method tabs (seen on an iPhone 13 simulator). This puts the
 * focused field back near the top of the scroller. `content` is this
 * component's own content view, so the measured y does not depend on the
 * current scroll offset. Later caret moves are the library's own job again.
 */
export function revealFocusedField(
  scroller: RevealScroller | null,
  content: HostInstance | null,
  focused: HostInstance | null,
): void {
  if (scroller === null || content === null || focused === null) return;
  focused.measureLayout(
    content,
    (_x, y) => {
      scroller.scrollTo({ y: Math.max(0, y - TYPING_REVEAL_HEADROOM), animated: true });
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

  useEffect(() => {
    if (inFlow || !typingMode) return undefined;
    // Wait one frame so the collapsed layout is committed before measuring.
    const frame = requestAnimationFrame(() => {
      revealFocusedField(
        scrollRef.current,
        contentRef.current,
        TextInput.State.currentlyFocusedInput() ?? null,
      );
    });
    return (): void => cancelAnimationFrame(frame);
  }, [inFlow, typingMode]);

  if (inFlow) {
    return <View style={style} testID={testID}>{children}</View>;
  }
  return (
    <ScrollView ref={scrollRef} style={style} testID={testID} keyboardShouldPersistTaps="handled">
      <View ref={contentRef} collapsable={false} style={styles.content}>
        {children}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Same column the scroller's own content container gives its children.
  content: { flexDirection: "column" },
});
