/**
 * #4764 — a bottom sheet exactly as tall as its content, which scrolls once the
 * content passes the tallest a sheet may be.
 *
 * Why: a sheet given a fixed share of the screen ("half", 0.85) cuts off
 * whatever does not fit, and a plain View body cannot be scrolled to reach it.
 * Here the body is measured (SheetScrollLayout) and turned into the sheet's
 * height (sheetFitHeight); the Sheet caps it, and the body scrolls under its
 * pinned footer. The measured parts are the content's own sizes, never the
 * panel's, so the height cannot feed back into itself. On wide desktop web the
 * centred card sizes itself and ignores the height.
 *
 * Invariant I-4764-SHEETS-FIT-OR-SCROLL | issue #4764 | A bottom sheet whose content can grow is sized to that content and scrolls past the maximum height; its content is never cut off at a fixed share of the screen.
 */
import React, { useCallback, useRef, useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MIN_VISIBLE_CLEARANCE } from "../../wrappers/keyboardClearance";
import { Sheet, type SheetProps } from "./Sheet";
import { SHEET_FIT_CHROME_TOP, sheetFitHeight } from "./sheetFitHeight";
import { SheetScrollLayout } from "./SheetScrollLayout";

export interface FitSheetProps extends Omit<SheetProps, "snapPoint" | "keyboardMinVisible" | "children"> {
  children: React.ReactNode;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  /** The sheet holds an input. */
  keyboardAware?: boolean;
  /** Added to the content's style; FitSheet itself adds no spacing. */
  contentStyle?: StyleProp<ViewStyle>;
  /** While open, grow with the content but never shrink (a searched list). */
  holdTallest?: boolean;
}

export function FitSheet({
  children,
  header,
  footer,
  keyboardAware,
  contentStyle,
  holdTallest = false,
  ...sheet
}: FitSheetProps): React.ReactElement {
  const insets = useSafeAreaInsets();
  const [natural, setNatural] = useState<number | null>(null);
  // Content often empties as a sheet closes: keep the height it closes from.
  const visible = useRef(sheet.visible);
  visible.current = sheet.visible;
  const tallest = useRef(0);
  if (!sheet.visible) tallest.current = 0;

  const onNaturalHeight = useCallback((measured: number): void => {
    if (!visible.current) return;
    tallest.current = holdTallest ? Math.max(tallest.current, measured) : measured;
    const next = tallest.current;
    // Sub-point jitter from layout rounding is not a new height.
    setNatural((previous) => (previous !== null && Math.abs(previous - next) < 1 ? previous : next));
  }, [holdTallest]);

  return (
    <Sheet
      {...sheet}
      snapPoint={sheetFitHeight(natural, insets.bottom)}
      keyboardMinVisible={
        keyboardAware === true && natural !== null
          ? SHEET_FIT_CHROME_TOP + natural + MIN_VISIBLE_CLEARANCE
          : undefined
      }
    >
      <SheetScrollLayout
        header={header}
        footer={footer}
        keyboardAware={keyboardAware}
        contentStyle={[NO_OWN_SPACING, contentStyle]}
        onNaturalHeight={onNaturalHeight}
        testID={sheet.testID !== undefined ? `${sheet.testID}-fit` : undefined}
      >
        {children}
      </SheetScrollLayout>
    </Sheet>
  );
}

/** Each sheet keeps its own spacing; the layout's default would double it. */
const NO_OWN_SPACING: ViewStyle = { paddingTop: 0, paddingBottom: 0, gap: 0 };

export default FitSheet;
