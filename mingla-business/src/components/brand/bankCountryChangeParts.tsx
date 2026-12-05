/**
 * #4736 — the bank-country-change pieces for screens (phone build): the
 * confirm sheet, the locked note and the Change button, rendered straight
 * through. The web build (`bankCountryChangeParts.web.tsx`) loads the same
 * pieces on demand. Both builds export the same names (i-1378 parity).
 */
import React from "react";

import type { ChangeBankCountrySheetProps } from "./ChangeBankCountrySheet";
import type { ChangeCountryButtonProps } from "./bankCountryChangeImpl";

export type { ChangeBankCountrySheetProps, ChangeCountryButtonProps };

const impl = (): typeof import("./bankCountryChangeImpl") =>
  // Required on use: the secure-setup copy loads only when a piece renders.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("./bankCountryChangeImpl") as typeof import("./bankCountryChangeImpl");

// The sheet module (and its Sheet primitive) is required only when a change
// is being confirmed.
export const LazyChangeBankCountrySheet: React.FC<ChangeBankCountrySheetProps> = (props) =>
  React.createElement(
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require("./ChangeBankCountrySheet") as typeof import("./ChangeBankCountrySheet")).ChangeBankCountrySheet,
    props,
  );

export const LazyBankCountryLockedNote: React.FC<{ onSupport: () => void }> = (props) =>
  React.createElement(impl().BankCountryLockedNote, props);

export const LazyChangeCountryButton: React.FC<ChangeCountryButtonProps> = (props) =>
  React.createElement(impl().ChangeCountryButton, props);

/** Screen-reader text; "" until the pieces have loaded on web. */
export const countryChangeAnnouncement = (
  key: "done" | "lockedA11y" | "refused",
  vars: Record<string, string>,
): string => impl().countryChangeText(key, vars);
