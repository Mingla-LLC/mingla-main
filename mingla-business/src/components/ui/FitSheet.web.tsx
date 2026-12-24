/**
 * #4764 — web FitSheet: the same sheet, loaded the first time one opens. Almost
 * every user is a Host screen, so its code stays out of the payload that every
 * buyer page downloads. It stays mounted once opened, so closing still animates.
 */
import React, { Suspense, lazy, useRef } from "react";

import type { FitSheetProps } from "./FitSheetBody";

export type { FitSheetProps };

const Body = lazy(() => import("./FitSheetBody").then((m) => ({ default: m.FitSheet })));

export function FitSheet(props: FitSheetProps): React.ReactElement | null {
  const opened = useRef(false);
  if (props.visible) opened.current = true;
  return opened.current ? <Suspense fallback={null}><Body {...props} /></Suspense> : null;
}
