/**
 * #4736 — Payments loads the payout country field only when a phone host
 * leaves Nigeria (web never does). Required on use, so it does not load with
 * the Payments screen. Web has its own file (`.web.ts`), which keeps the field
 * out of the Payments web chunk and so out of the shared boot chunk (the
 * creators' prompt loads it on its own, on intent).
 */
import type React from "react";

import type { BrandPayoutCountryFieldProps } from "./BrandPayoutCountryField";

export const loadBrandPayoutCountryField = (): ((props: BrandPayoutCountryFieldProps) => React.ReactElement) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require("./BrandPayoutCountryField") as typeof import("./BrandPayoutCountryField")).BrandPayoutCountryField;
