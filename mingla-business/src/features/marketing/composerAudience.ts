/**
 * #4720 — Blast composer audience figures and preview greeting.
 *
 * Kept OUT of blastSendModel.ts on purpose: that model is shared by lazy
 * screens and Metro hoists it into the boot `__common` chunk. Only the
 * composer imports these, so they ride in its own lazy chunk.
 */

import type { ParsedAudienceParam } from "../../hooks/marketing/parseAudienceParam";

/**
 * The neutral {first_name} stand-in. Same text as PREVIEW_FIRST_NAME_LABEL in
 * sentPreviewModel.ts (pinned by issue_4720_preview_greeting.implementor.test),
 * copied rather than imported: importing it made Metro share that 11 KB model
 * between two lazy screens and hoist it into the boot chunk (+4.8 KB).
 */
export const PREVIEW_FIRST_NAME_LABEL = "[first name]";

/**
 * #4720 — the buyer lane whose rows and reach the composer reads, taken from
 * the PICKED group, never the `?audience=` link it opened on. Only one buyer
 * group has its own rows; the Book, saved groups, followers and any mix have
 * none here (their figures come from the server's quote).
 */
export function resolveParamForPickedKeys(
  pickedKeys: readonly string[],
  brandId: string | null,
): ParsedAudienceParam | null {
  if (pickedKeys.length !== 1) return null;
  const key = pickedKeys[0];
  if (key === "brand_buyers") return brandId === null ? null : { kind: "brand", id: brandId };
  if (key.startsWith("event:") && key.length > "event:".length) {
    return { kind: "event", id: key.slice("event:".length) };
  }
  return null;
}

/**
 * #4720 — the one place the Who row and the review sheet read "how many people"
 * and "how many reachable", so both show the same owner's numbers.
 */
export function composerAudienceFigures(input: {
  sealedAudienceKind: string | null;
  isBookAudience: boolean;
  combinedPeople: number | null;
  circleTotal: number | null;
  bookQuote: { selectedCount: number; reachableCount: number } | null;
  groupReachable: number | null;
  laneTotal: number | null;
  laneReachable: number | null;
}): { total: number | null; reachable: number | null } {
  const kind = input.sealedAudienceKind;
  const total = kind === "combined_sources"
    ? input.combinedPeople
    : kind === "brand_followers" || kind === "brand_circle_extended"
      ? input.circleTotal
      : input.isBookAudience
        ? (input.bookQuote?.selectedCount ?? null)
        : input.laneTotal;
  const reachable = input.groupReachable !== null
    ? input.groupReachable
    : input.isBookAudience
      ? (input.bookQuote?.reachableCount ?? null)
      : input.laneReachable;
  return { total, reachable };
}

/**
 * #4720 — the email preview's {first_name}: the first person of the PICKED
 * audience. The Book's first person counts only when the Book is picked
 * (#3682); anyone else would be a stranger, so the neutral label stands in.
 */
export function previewGreetingFirstName(input: {
  pickedKeys: readonly string[];
  firstAudienceName: string | null;
  firstBookName: string | null;
}): string {
  const bookName = input.pickedKeys.includes("book") ? input.firstBookName : null;
  const first = (input.firstAudienceName ?? bookName ?? "").trim().split(/\s+/)[0] ?? "";
  return first.length > 0 ? first : PREVIEW_FIRST_NAME_LABEL;
}

/**
 * #4972 (A) — the email people a send reaches, for the gradual-send estimate. The sealed quote (or
 * the lead method's reach) wins once there is one; before it, the server's email reach for the
 * pick, so a Followers, Friends of followers or Book Blast gets its "Big send" caption up front.
 * Null when email is not ticked or nothing is known yet (then nothing is estimated).
 */
export function composerEmailRecipients(input: {
  emailTicked: boolean;
  leadIsEmail: boolean;
  displayedReachable: number | null;
  laneReachableEmail: number | null;
  pickedEmailReachable: number | null;
}): number | null {
  if (!input.emailTicked) return null;
  const known = input.leadIsEmail ? input.displayedReachable : input.laneReachableEmail;
  return known ?? input.pickedEmailReachable;
}

/**
 * #4972 (A) — the email estimate for a circle pick, from the fast counts the screen already shows:
 * Followers → People's "get your Blasts" (biz_brand_followers_reach_v1); Friends of followers →
 * the picker's ring count. Never the per-person combined reach. Null for any other pick.
 */
export function circleEmailEstimate(input: {
  sealedAudienceKind: string | null;
  followersReachable: number | null;
  extendedCount: number | null;
}): number | null {
  if (input.sealedAudienceKind === "brand_followers") return input.followersReachable;
  if (input.sealedAudienceKind === "brand_circle_extended") return input.extendedCount;
  return null;
}

