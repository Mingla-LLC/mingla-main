/**
 * #4931 — open a tapped push (or inbox row): right person, right brand,
 * nothing left on top, then the exact item. Every outside thing arrives as a
 * dependency, so each rule is testable on its own.
 */

import type { BusinessPushData } from "./businessNotificationRouting";
import { pushRecipientId, resolvePushOpen, type PushItemCheck } from "./pushTargets";

export type PushRecipient = "mine" | "other" | "unknown";

export interface PushOpenDeps {
  /** Resolves once the stored current brand has loaded. */
  brandStoreReady: () => Promise<void>;
  currentBrandId: () => string | null;
  currentUserId: () => Promise<string | null>;
  /** Is the inbox row behind this push this person's own? */
  recipient: (notificationId: string) => Promise<PushRecipient>;
  /** null: could not tell. `found: false`: deleted, or not yours to see. */
  readItem: (check: PushItemCheck) => Promise<{ found: boolean; brandId: string | null } | null>;
  /** null: the brand list could not be read. */
  isOnBrand: (brandId: string) => Promise<boolean | null>;
  switchBrand: (brandId: string) => void;
  closeOnTop: () => void;
  push: (target: string) => void;
  notice: (title: string, message: string) => void;
  /** #4931 — opened from the notifications list: an item that is gone is said there, without leaving. */
  stay?: boolean;
}

export const PUSH_NOTICES = {
  otherPerson: ["For another account", "That alert was sent to a different Mingla account."],
  missing: ["We can't open that", "It may have been removed, or you no longer have access."],
  notOnTeam: ["You're not on that brand", "That alert is for a brand whose team you're not on."],
} as const;

export type PushOpenOutcome = "opened" | "other_person" | "missing" | "not_on_team";

const HOME = "/(tabs)/home";
/** Floor and door staff can work a venue or an event without being on the brand's team. */
const FLOOR_SCREEN = /^\/(venue\/[^/?]+(\/till|\?module=orders)|(event|rsvp)\/[^/?]+\/scanner$)/;

export async function openPushData(data: BusinessPushData, deps: PushOpenDeps): Promise<PushOpenOutcome> {
  await deps.brandStoreReady();
  // The push names its person (#4931); an older one is checked by its inbox row.
  const addressee = pushRecipientId(data);
  let forSomeoneElse = false;
  if (addressee !== null) {
    const me = await deps.currentUserId();
    forSomeoneElse = me !== null && me !== addressee;
  } else if (typeof data.notificationId === "string" && data.notificationId.length > 0) {
    forSomeoneElse = (await deps.recipient(data.notificationId)) === "other";
  }
  if (forSomeoneElse) {
    deps.notice(...PUSH_NOTICES.otherPerson);
    return "other_person";
  }
  const plan = resolvePushOpen(data);
  const go = (target: string): void => {
    deps.closeOnTop();
    deps.push(target);
  };
  let brandId = plan.brandId;
  if (plan.check !== null) {
    const item = await deps.readItem(plan.check);
    if (item !== null && !item.found) {
      if (!deps.stay) go(HOME);
      deps.notice(...PUSH_NOTICES.missing);
      return "missing";
    }
    brandId = brandId ?? item?.brandId ?? null;
  }
  if (plan.needsBrand && brandId !== null && brandId !== deps.currentBrandId()) {
    const member = await deps.isOnBrand(brandId);
    if (member === true) {
      deps.switchBrand(brandId);
    } else if (member === false && !FLOOR_SCREEN.test(plan.target)) {
      if (!deps.stay) go(HOME);
      deps.notice(...PUSH_NOTICES.notOnTeam);
      return "not_on_team";
    }
  }
  go(plan.target);
  return "opened";
}
