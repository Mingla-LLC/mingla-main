/**
 * #4736 — web build of `bankCountryChangeParts`: Host web now has the same
 * bank country change as phones (Change button, confirm sheet as the centred
 * card, locked note). Each piece loads on demand in its own chunk
 * (React.lazy, null fallback), so the web boot chunk only carries these small
 * wrappers.
 */
import React from "react";

import type { ChangeBankCountrySheetProps } from "./ChangeBankCountrySheet";
import type { ChangeCountryButtonProps } from "./bankCountryChangeImpl";

export type { ChangeBankCountrySheetProps, ChangeCountryButtonProps };

let loaded: typeof import("./bankCountryChangeImpl") | null = null;
const load = async (): Promise<typeof import("./bankCountryChangeImpl")> => {
  const mod = await import("./bankCountryChangeImpl");
  loaded = mod;
  return mod;
};

const SheetImpl = React.lazy(async () => ({
  default: (await import("./ChangeBankCountrySheet")).ChangeBankCountrySheet,
}));
const NoteImpl = React.lazy(async () => ({ default: (await load()).BankCountryLockedNote }));
const ButtonImpl = React.lazy(async () => ({ default: (await load()).ChangeCountryButton }));

export const LazyChangeBankCountrySheet: React.FC<ChangeBankCountrySheetProps> = (props) => (
  <React.Suspense fallback={null}>
    <SheetImpl {...props} />
  </React.Suspense>
);

export const LazyBankCountryLockedNote: React.FC<{ onSupport: () => void }> = (props) => (
  <React.Suspense fallback={null}>
    <NoteImpl {...props} />
  </React.Suspense>
);

export const LazyChangeCountryButton: React.FC<ChangeCountryButtonProps> = (props) => (
  <React.Suspense fallback={null}>
    <ButtonImpl {...props} />
  </React.Suspense>
);

/** Screen-reader text; "" until the pieces have loaded. */
export const countryChangeAnnouncement = (
  key: "done" | "lockedA11y",
  vars: Record<string, string>,
): string => (loaded === null ? "" : loaded.countryChangeText(key, vars));
