// MINGLA-INVARIANT: I-4931-NO-PRIVATE-LINK-SAVED | issue #4931 | No saved notification holds a payment, receipt or sign-in link: whoever reads the row must not be able to pay, claim or sign in with it.
const PRIVATE_FIELDS = [
  "email_cta", "till_receipt_url", "venue_sms_pay_url", "attention_url", "pay_url", "payUrl",
  "reservation_manage_url", "venue_visit_url", "venue_app_url",
];
/** A pay page, or an address that carries a token. */
const PRIVATE_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*(?:\/pay\/|[#?&](?:t|token|token_hash|access_token|refresh_token)=)[^\s"'<>]*/gi;

export function holdsPrivateLink(value: unknown): boolean {
  if (typeof value === "string") return value.search(PRIVATE_ADDRESS) >= 0;
  if (Array.isArray(value)) return value.some(holdsPrivateLink);
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([name, inside]) =>
    (PRIVATE_FIELDS.includes(name) && inside !== null && inside !== undefined && inside !== "") || holdsPrivateLink(inside)
  );
}
/** Words a person typed can hold such a link. The words are kept, the link is not. */
export const withoutPrivateLinks = (text: string) => text.replace(PRIVATE_ADDRESS, "…").trim();

/** The same message with every such link and field taken out, however deep it sits. */
export function scrubbed(value: unknown): unknown {
  if (typeof value === "string") return value.search(PRIVATE_ADDRESS) >= 0 ? withoutPrivateLinks(value) : value;
  if (Array.isArray(value)) return value.map(scrubbed);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).filter(([name]) => !PRIVATE_FIELDS.includes(name)).map(([name, inside]) => [name, scrubbed(inside)]),
  );
}
