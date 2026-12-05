/**
 * #4736 — the light bank-country-change pieces every surface shows (phone
 * AND web): the locked note and the "Change" button (the confirm sheet loads
 * on its own, only when a change is confirmed). One rule
 * everywhere: the server's `country_change_status` answer
 * (`bankCountryChangeView`), enforced by `issue_4736_payout_country_refusal`.
 *
 * Screens never import this file: they import `bankCountryChangeParts`, whose
 * web build loads this module on demand (its own chunk), so the sheet and the
 * secure-setup copy stay out of the web boot chunk.
 */
import React from "react";

import { Button } from "../ui/Button";
import { secureSetupT } from "../stripe/secureSetupCopy";
import { BankCountryLockedNote } from "./BankCountryLockedNote";

export { BankCountryLockedNote };

export interface ChangeCountryButtonProps {
  /** The country now saved, for the screen reader label. */
  countryName: string;
  onPress: () => void;
  testID?: string;
}

export const ChangeCountryButton: React.FC<ChangeCountryButtonProps> = ({ countryName, onPress, testID }) => (
  <Button
    label={secureSetupT("countryChange.change")}
    onPress={onPress}
    variant="ghost"
    size="sm"
    accessibilityLabel={secureSetupT("countryChange.changeA11y", { country: countryName })}
    testID={testID}
  />
);

/** Announce text after a change (screen readers), or the locked label. */
export const countryChangeText = (
  key: "done" | "lockedA11y" | "refused",
  vars: Record<string, string>,
): string => secureSetupT(`countryChange.${key}`, vars);
