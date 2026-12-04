/**
 * #4736 — web build: Payments on web never opens the phone's change field.
 */
import type React from "react";

import type { BrandPayoutCountryFieldProps } from "./BrandPayoutCountryField";

const NoField = (): React.ReactElement | null => null;

export const loadBrandPayoutCountryField = (): ((props: BrandPayoutCountryFieldProps) => React.ReactElement) =>
  NoField as unknown as (props: BrandPayoutCountryFieldProps) => React.ReactElement;
