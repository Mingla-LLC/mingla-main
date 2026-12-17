/**
 * #4928 — what this browser tab remembers about an unfinished checkout, in one tiny module:
 *  - S5: whether the early InitiateCheckout already fired for a cart attempt
 *    (I-4928-ONE-CHECKOUT-START; ticketCheckoutService reads it at the payment step);
 *  - S2: the welcome-back banner after a Finish booking link restored the cart (the cart step
 *    writes it, Your details shows it).
 * Tiny on purpose: every checkout step loads it, so nothing else of the unfinished-checkout code
 * rides into the shared boot chunk with it.
 */
const EARLY_START_PREFIX = "mingla:4928:early-checkout-start:";

const tabStorage = (): Storage | null => {
  try {
    return typeof window !== "undefined" && typeof window.sessionStorage !== "undefined"
      ? window.sessionStorage
      : null;
  } catch {
    return null;
  }
};

/**
 * Whether this tab already fired the early InitiateCheckout for this cart attempt. The payment
 * step reads it so it fires no second browser start (SC-H2-Web, I-4928-ONE-CHECKOUT-START).
 */
export const earlyCheckoutStartFired = (unfinishedKey: string | null | undefined): boolean => {
  if (typeof unfinishedKey !== "string" || unfinishedKey.length === 0) return false;
  try {
    return tabStorage()?.getItem(EARLY_START_PREFIX + unfinishedKey) != null;
  } catch {
    return false;
  }
};

export const markEarlyCheckoutStart = (unfinishedKey: string, recordId: string): void => {
  try {
    tabStorage()?.setItem(EARLY_START_PREFIX + unfinishedKey, recordId);
  } catch {
    // Storage full or blocked: the payment step then fires its own start, as before #4928.
    console.warn("[unfinishedCheckout] early start not remembered (storage unavailable)");
  }
};

// ---- #4928 S2 — the welcome-back banner (UI state for this tab, never persisted) ----------------

export interface ResumeWelcome {
  firstName: string | null;
  /** #4928 S3: fewer seats were left, so only what can still be bought was restored. */
  trimmed?: true;
}
const resumeWelcome = new Map<string, ResumeWelcome>();

export const rememberResumeWelcome = (
  eventId: string,
  firstName: string | null,
  trimmed = false,
): void => {
  resumeWelcome.set(eventId, trimmed ? { firstName, trimmed: true } : { firstName });
};

export const readResumeWelcome = (
  eventId: string | null,
): ResumeWelcome | null =>
  eventId === null ? null : (resumeWelcome.get(eventId) ?? null);

export const forgetResumeWelcome = (eventId: string | null): void => {
  if (eventId !== null) resumeWelcome.delete(eventId);
};

