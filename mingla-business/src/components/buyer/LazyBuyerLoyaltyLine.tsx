/**
 * #5022 — the one way a buyer page shows the loyalty line. The line's code is
 * fetched late: once the browser is idle or, where a browser can't say so, once
 * the page has finished loading. There is no timer, so a page that is dropped
 * without unmounting leaves nothing waiting. After unmounting it fetches nothing
 * and sets nothing. The page is whole while the line is absent.
 */
import React, { useEffect, useState } from "react";
import type { BuyerLoyaltyLineProps } from "./BuyerLoyaltyLine";

/** Not every browser, and no phone app, has these. */
type BrowserPage = Partial<
  Pick<
    typeof globalThis,
    "addEventListener" | "cancelIdleCallback" | "document" | "removeEventListener" | "requestIdleCallback"
  >
>;

export function LazyBuyerLoyaltyLine(props: BuyerLoyaltyLineProps): React.ReactElement | null {
  const [Line, setLine] = useState<React.ComponentType<BuyerLoyaltyLineProps> | null>(null);
  useEffect(() => {
    const page: BrowserPage = globalThis;
    let live = true;
    const load = (): void => {
      if (live) {
        import("./BuyerLoyaltyLine").then(
          (found) => live && setLine(() => found.default),
          () => undefined, // It can't load: the page goes without it.
        );
      }
    };
    const idle = page.requestIdleCallback?.(load);
    if (idle === undefined) {
      if (page.document?.readyState === "interactive") page.addEventListener?.("load", load);
      else load();
    }
    return () => {
      live = false;
      if (idle !== undefined) page.cancelIdleCallback?.(idle);
      page.removeEventListener?.("load", load);
    };
  }, []);
  return Line && <Line {...props} />;
}
