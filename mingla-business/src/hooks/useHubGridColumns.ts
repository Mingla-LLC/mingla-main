/**
 * #4928 — measures a Hub desktop grid and returns how many columns fit
 * without squeezing a card below DESKTOP_HUB_CARD_MIN_WIDTH.
 */
import { useCallback, useState } from "react";
import type { LayoutChangeEvent } from "react-native";

import { hubGridColumns } from "../constants/desktopLayout";
import { useResponsiveLayout } from "./useResponsiveLayout";

/** Sidebar + page padding, used only for the first paint before measuring. */
const FIRST_PAINT_CHROME_ALLOWANCE = 300;

export interface HubGridColumns {
  onLayout: (event: LayoutChangeEvent) => void;
  columns: number;
  cellWidth: `${number}%`;
}

export function useHubGridColumns(): HubGridColumns {
  const { width } = useResponsiveLayout();
  const [measured, setMeasured] = useState<number | null>(null);

  const onLayout = useCallback((event: LayoutChangeEvent): void => {
    const next = hubGridColumns(event.nativeEvent.layout.width);
    setMeasured((prev) => (prev === next ? prev : next));
  }, []);

  const columns =
    measured ?? hubGridColumns(width - FIRST_PAINT_CHROME_ALLOWANCE);
  return { onLayout, columns, cellWidth: `${100 / columns}%` };
}
