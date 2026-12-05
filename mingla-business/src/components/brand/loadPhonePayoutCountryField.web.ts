/**
 * #4736 — web build: Payments on web opens the same payout country field as a
 * phone (leaving Nigeria goes through the confirm sheet and change_country).
 * The field loads on demand in its own chunk, so it stays out of the Payments
 * web chunk and the shared boot chunk.
 */
import React from "react";

import type { BrandPayoutCountryFieldProps } from "./BrandPayoutCountryField";

const Field = React.lazy(async () => ({
  default: (await import("./BrandPayoutCountryField")).BrandPayoutCountryField,
}));

const LazyField = (props: BrandPayoutCountryFieldProps): React.ReactElement =>
  React.createElement(React.Suspense, { fallback: null }, React.createElement(Field, props));

export const loadBrandPayoutCountryField = (): ((props: BrandPayoutCountryFieldProps) => React.ReactElement) =>
  LazyField;
