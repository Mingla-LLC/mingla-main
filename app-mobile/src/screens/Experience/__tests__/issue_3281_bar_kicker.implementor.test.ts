/**
 * issue #3281 — the experience Reserve bar's converted note quotes the ticket
 * the bar priced. With a free first option ("Kids 0") beside a paid one, the
 * bar read "From ₦20,000" while the note fell back to "All-in, taxes
 * included", because the note converted the FIRST option (free → no note).
 *
 * The real #4347 price rule (buildDisplayPrice) runs with a fixed rate table,
 * and the real bar resolver (resolveOfferingCta) builds the CTA, so the note
 * is checked end to end without the app's live rates.
 *
 * FAILS-ON-REVERT: convert the first option instead of `priceBasis` → K-1 and
 * K-2 fail; drop the event-currency fallback → K-4 fails; print a bare amount
 * when there is no currency → K-5 fails.
 */
import { readFileSync } from "fs";
import { join } from "path";

import type { CtaState } from "@mingla/offering-rendering";
import { resolveOfferingCta } from "@mingla/offering-rendering/offeringCta";
import type { PublicTicketProps } from "@mingla/offering-rendering/types";

import {
  buildDisplayPrice,
  type DisplayPriceInput,
} from "../../../utils/displayPrice";
import { ALL_IN_KICKER, experienceBarKicker } from "../experienceBarKicker";

// 1 USD = N units.
const RATES: Record<string, number> = { USD: 1, NGN: 1500, GBP: 0.8 };
const SYMBOLS: Record<string, string> = { USD: "$", NGN: "₦", GBP: "£" };
const formatPrice = (input: DisplayPriceInput) =>
  buildDisplayPrice(input, {
    symbolFor: (code) => SYMBOLS[code] ?? null,
    rateFor: (code) => RATES[code] ?? null,
    locale: "en-US",
  });
const NAMES: Record<string, string> = { NGN: "naira", GBP: "pounds", USD: "dollars" };
const t = (key: string, options?: Record<string, unknown>): string => {
  const template = String(options?.defaultValue ?? key);
  return template.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(options?.[name] ?? ""));
};
const currencyName = (code: string): string => NAMES[code] ?? code;

const tier = (over: Partial<PublicTicketProps> = {}): PublicTicketProps =>
  ({
    id: "adult",
    name: "Adult",
    description: null,
    priceGbp: 20000,
    priceAllInGbp: 21000,
    currency: "NGN",
    isFree: false,
    isUnlimited: true,
    capacity: null,
    visibility: "visible",
    passwordProtected: false,
    password: null,
    saleStartAt: null,
    saleEndAt: null,
    approvalRequired: false,
    waitlistEnabled: false,
    availableAt: "online",
    displayOrder: 0,
    ...over,
  }) as PublicTicketProps;
const kids = tier({ id: "kids", name: "Kids", isFree: true, priceGbp: 0, priceAllInGbp: null });

const barCta = (tickets: PublicTicketProps[], currency: string | null = "NGN"): CtaState =>
  resolveOfferingCta({
    variant: "published",
    bookable: true,
    tickets,
    currency,
    buyVerb: "Reserve",
    freeVerb: "Reserve",
    paidFloor: true,
  });

const kicker = (
  cta: CtaState,
  viewerCurrency: string | null | undefined,
  eventCurrency: string | null = "NGN",
): string | null =>
  experienceBarKicker({ cta, eventCurrency, viewerCurrency, formatPrice, currencyName, t });

describe("#3281 experience bar note converts the price the bar shows", () => {
  test("K-1 free first + paid later, dollar viewer: the note converts the paid option", () => {
    const cta = barCta([kids, tier()]);
    expect(cta).toEqual(expect.objectContaining({ kind: "buy", price: "From ₦21,000" }));
    // 21,000 NGN at 1,500 per USD = $14.
    expect(kicker(cta, "USD")).toBe("≈ $14 · charged in naira at checkout");
  });

  test("K-2 the cheaper later option and a sale price are what the note converts", () => {
    const cheaperLater = barCta([tier({ id: "a", priceAllInGbp: 45000 }), tier({ id: "b", priceAllInGbp: 30000 })]);
    expect(kicker(cheaperLater, "USD")).toBe("≈ $20 · charged in naira at checkout");
    const sale = barCta([tier({ saleAllInGbp: 15000 })]);
    expect(kicker(sale, "USD")).toBe("≈ $10 · charged in naira at checkout");
  });

  test("K-3 same currency, no viewer currency, or no rate → All-in", () => {
    const cta = barCta([kids, tier()]);
    expect(kicker(cta, "NGN")).toBe(ALL_IN_KICKER);
    expect(kicker(cta, null)).toBe(ALL_IN_KICKER);
    expect(kicker(cta, undefined)).toBe(ALL_IN_KICKER);
    expect(kicker(cta, "JPY")).toBe(ALL_IN_KICKER);
    expect(ALL_IN_KICKER).toBe("All-in, taxes included");
  });

  test("K-4 a ticket with no currency is converted from the experience's", () => {
    const cta = barCta([tier({ currency: null })], "NGN");
    expect(kicker(cta, "USD")).toBe("≈ $14 · charged in naira at checkout");
    // A basis whose currency is unknown falls back to the event currency.
    const bare: CtaState = {
      kind: "buy",
      label: "Reserve",
      price: "21000.00",
      tappable: true,
      priceBasis: { allInMajor: 21000, currency: null },
    };
    expect(kicker(bare, "USD", "NGN")).toBe("≈ $14 · charged in naira at checkout");
  });

  test("K-4b the priced ticket's own currency wins over the experience's", () => {
    // A naira ticket on an experience whose own currency reads USD: the bar
    // charges naira, so a dollar viewer is told the naira price converts.
    const cta = barCta([tier({ currency: "NGN" })], "USD");
    expect(cta).toEqual(expect.objectContaining({ priceBasis: { allInMajor: 21000, currency: "NGN" } }));
    expect(kicker(cta, "USD", "USD")).toBe("≈ $14 · charged in naira at checkout");
  });

  test("K-5 no currency anywhere → All-in, never a bare amount", () => {
    const cta = barCta([tier({ currency: null })], null);
    expect(kicker(cta, "USD", null)).toBe(ALL_IN_KICKER);
  });

  test("K-6 not a buy state → no note; a buy state without a basis → All-in", () => {
    expect(kicker(barCta([kids]), "USD")).toBeNull();
    expect(
      kicker({ kind: "unavailable", title: "Sold out", subline: null, tappable: false }, "USD"),
    ).toBeNull();
    expect(kicker({ kind: "buy", label: "Reserve", price: "", tappable: true }, "USD")).toBe(ALL_IN_KICKER);
  });

  test("K-7 the screen reads the note from the helper, not from the first option", () => {
    const screen = readFileSync(join(__dirname, "..", "ConsumerExperienceDetailScreen.tsx"), "utf8");
    expect(screen).toContain("const barKicker = experienceBarKicker({");
    expect(screen).toContain("cta: offeringCta,");
    expect(screen).not.toContain("const convertedPrice");
  });
});
