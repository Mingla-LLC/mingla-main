/**
 * #4736 — how screens open GetPaidSheet: the sheet (and the bank form and
 * country list behind it) loads on intent in its own chunk, and only once it
 * is first opened. Props are GetPaidSheet's own. #4764's "Set up payouts"
 * card opens it the same way: `<LazyGetPaidSheet visible brandId=… />`.
 */
import React from "react";

import type { GetPaidSheetProps } from "./GetPaidSheet";

export type { GetPaidSheetProps } from "./GetPaidSheet";

const Impl = React.lazy(async () => ({ default: (await import("./GetPaidSheet")).GetPaidSheet }));

export const LazyGetPaidSheet: React.FC<GetPaidSheetProps> = (props) => {
  const [opened, setOpened] = React.useState(props.visible);
  React.useEffect(() => {
    if (props.visible) setOpened(true);
  }, [props.visible]);
  if (!opened) return null;
  return (
    <React.Suspense fallback={null}>
      <Impl {...props} />
    </React.Suspense>
  );
};

export default LazyGetPaidSheet;
