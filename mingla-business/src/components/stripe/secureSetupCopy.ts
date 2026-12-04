/**
 * #4736 — the words of the in-app secure setup failure states and of the bank
 * country change (phones only). English: brandSetup.secureSetup.json; other
 * languages: hostSetup.json. Never names the payment partner.
 */
import english from "../../i18n/locales/en/brandSetup.secureSetup.json";
import { businessT, registerBusinessEnglish } from "../../i18n";

registerBusinessEnglish(english);

export const secureSetupT = (key: string, variables?: Record<string, string | number>): string =>
  businessT(`brandSetup.${key}`, variables);

export type ComputerStopGapKind = "bank" | "manage" | "tax" | "partner";

/** The only web address the stop-gap names (design §5). */
export const HOST_WEB_ADDRESS = "host.usemingla.com" as const;
