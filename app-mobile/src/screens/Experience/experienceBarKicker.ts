// #4347 / #3281 — the line over the experience page's Reserve bar.
//
// The bar's price stays the host's own money (what checkout charges). When
// the viewer's currency differs, the line says what that SAME price is in
// theirs: "≈ $74 · charged in naira at checkout". #3281 — it converts the
// amount the bar priced (`priceBasis`, the lowest paid option), never the
// first option on the page. Pure: the caller supplies the converter and the
// translator, so the rule is testable without the app's rate table.

import type { CtaState } from "@mingla/offering-rendering";

import type { DisplayPrice, DisplayPriceInput } from "../../utils/displayPrice";

type Translate = (key: string, options?: Record<string, unknown>) => string;

export const ALL_IN_KICKER = "All-in, taxes included";

export function experienceBarKicker(args: {
  cta: CtaState;
  /** The experience's own currency, for a priced ticket that names none. */
  eventCurrency: string | null | undefined;
  viewerCurrency: string | null | undefined;
  formatPrice: (input: DisplayPriceInput) => DisplayPrice | null;
  currencyName: (code: string, t: Translate) => string;
  t: Translate;
}): string | null {
  const { cta } = args;
  if (cta.kind !== "buy") return null;
  const basis = cta.priceBasis;
  const sourceCurrency = basis?.currency ?? args.eventCurrency ?? null;
  const converted =
    basis !== undefined && sourceCurrency !== null && sourceCurrency.length > 0
      ? args.formatPrice({
          min: basis.allInMajor,
          sourceCurrency,
          viewerCurrency: args.viewerCurrency ?? null,
        })
      : null;
  if (converted === null || !converted.isApprox) return ALL_IN_KICKER;
  return args.t("cards:price.charged_in_at_checkout", {
    defaultValue: "≈ {{amount}} · charged in {{currency}} at checkout",
    amount: converted.text.replace(/^≈\s*/, ""),
    currency: args.currencyName(converted.sourceCurrency, args.t),
  });
}
