/**
 * Issue #4830 — words for the Host's "Buy X, get Y free" editor.
 *
 * `offerExampleCopy` restates the host's own rule twice ("Buy 2, get 1 free.
 * Buy 4, get 2 free.") from the two numbers the host is typing. It never
 * decides how many free tickets a buyer gets; that is issue_4830_free_units
 * alone (I-FREE-UNITS-SERVER-OWNED). It is the one file the client
 * no-arithmetic gate exempts, by name.
 */

export const OFFER_COPY = {
  title: "Buy X, get Y free",
  help: "Give free tickets with paid ones. Buyers pay fees on paid tickets only.",
  buy: "Buy",
  get: "Get free",
  limitSwitch: "Limit free tickets per buyer",
  limitField: "Most free tickets per buyer",
  starts: "Starts",
  startsNow: "Now",
  ends: "Ends (optional)",
  noEnd: "No end date",
  save: "Save offer",
  saved: "Offer saved.",
  rangeError: "Buy and get must each be between 1 and 50.",
  limitError: "Most free tickets per buyer must be 1 or more.",
  totalCapError: "Total free tickets must be 1 or more.",
  endBeforeStart: "The end must be after the start.",
  confirmTitle: "End this offer now?",
  confirmBody: "Buyers who already got free tickets keep them.",
  endOffer: "End offer",
  keepOffer: "Keep offer",
  endedBody: "Past orders keep their free tickets.",
  runAgain: "Run it again",
  unsaved: "Save this ticket to add an offer.",
  combineTitle: "Combine with",
  combineSale: "This ticket’s sale price",
  combineCodes: "Discount codes",
  combineAutomatic: "Automatic discounts",
  capacityTitle: "Capacity",
  countSwitch: "Free tickets use up capacity",
  outsideHelp:
    "Free tickets never take a paid place. Guests and the door still count everyone.",
  totalCapSwitch: "Limit total free tickets",
  totalCapField: "Most free tickets in total",
  nearFullTitle: "When there’s no room for free tickets",
  allowPaid: "Let them buy the paid tickets",
  block: "Stop the purchase",
  allowPaidHelp: "Buyers are told before paying.",
  blockHelp: "Buyers change the number of tickets to continue.",
  fallback: "Couldn’t save this offer. Try again.",
} as const;

/** "Buy 2, get 1 free. Buy 4, get 2 free." — the host's own rule, restated. */
export const offerExampleCopy = (buy: number, get: number): string =>
  `Buy ${buy}, get ${get} free. Buy ${buy * 2}, get ${get * 2} free.`;

/** "Discounts apply in a fixed order. A ticket never goes below £0.00." */
export const combineHelpCopy = (zeroMoney: string): string =>
  `Discounts apply in a fixed order. A ticket never goes below ${zeroMoney}.`;

/** The closed "Combine with" row's value line. */
export const combineSummary = (sale: boolean, codes: boolean, automatic: boolean): string => {
  const parts = [sale && "Sale price", codes && "codes", automatic && "automatic"].filter(
    (part): part is string => typeof part === "string",
  );
  if (parts.length === 0) return "Nothing else";
  const joined = parts.join(", ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
};

/** The closed "Capacity" row's value line. */
export const capacitySummary = (counts: boolean, totalCap: number | null): string =>
  `${counts ? "Uses capacity" : "Outside capacity"}${
    totalCap !== null ? ` · ${totalCap} free max` : ""
  }`;
