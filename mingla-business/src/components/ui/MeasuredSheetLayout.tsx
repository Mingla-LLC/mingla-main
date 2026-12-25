/**
 * #4764 — SheetScrollLayout that reports the height it would need to show
 * everything with no scrolling (header + content + footer), once every part is
 * measured. The content is measured on a wrapper View, not from the scroll
 * view's content size: on native the keyboard library appends a keyboard-high
 * spacer to that content, which would feed the keyboard into the height.
 *
 * Its own module so the web boot payload carries SheetScrollLayout without it.
 */
import React, { useCallback, useEffect, useRef } from "react";

import { SheetScrollLayout, type SheetPart, type SheetScrollLayoutProps } from "./SheetScrollLayout";

export interface MeasuredSheetLayoutProps extends Omit<SheetScrollLayoutProps, "onPart"> {
  onNaturalHeight: (height: number) => void;
}

export function MeasuredSheetLayout({ onNaturalHeight, ...layout }: MeasuredSheetLayoutProps): React.ReactElement {
  const hasHeader = layout.header !== undefined && layout.header !== null;
  const hasFooter = layout.footer !== undefined && layout.footer !== null;
  const parts = useRef<Record<SheetPart, number | null>>({ header: null, content: null, footer: null });
  const latest = useRef({ hasHeader, hasFooter, onNaturalHeight });
  latest.current = { hasHeader, hasFooter, onNaturalHeight };
  const report = useCallback((): void => {
    const { hasHeader: h, hasFooter: f, onNaturalHeight: tell } = latest.current;
    const { header, content, footer } = parts.current;
    if (content === null || (h && header === null) || (f && footer === null)) return;
    tell((h ? (header as number) : 0) + content + (f ? (footer as number) : 0));
  }, []);
  const onPart = useCallback((part: SheetPart, height: number): void => {
    parts.current[part] = height;
    report();
  }, [report]);
  // A header or footer that goes away changes no other part's size.
  useEffect(() => {
    if (!hasHeader) parts.current.header = null;
    if (!hasFooter) parts.current.footer = null;
    report();
  }, [hasHeader, hasFooter, report]);
  return <SheetScrollLayout {...layout} onPart={onPart} />;
}
