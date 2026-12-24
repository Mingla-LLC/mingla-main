/**
 * #4931 — the root layout's side of a push tap. Native only: web has no push,
 * so `pushTap.web.ts` keeps all of this out of the web bundle.
 */

import type { BusinessPushData } from "./businessNotificationRouting";
import { holdPushTap, rememberPushUser, takeHeldPushTap } from "./heldPushTap";
import { openPushData } from "./pushOpen";
import { pushOpenDeps, pushRecipient } from "./pushOpenDeps";

export { HELD_PUSH_TTL_MS } from "./heldPushTap";

type Router = Parameters<typeof pushOpenDeps>[0];

export function openHostPush(data: BusinessPushData, router: Router): void {
  void openPushData(data, pushOpenDeps(router)).catch((error: unknown) => {
    console.warn("[pushTap] could not open a push:", error);
  });
}

export function holdHostPush(data: BusinessPushData, userId: string | null): void {
  void holdPushTap(data, userId);
}

/** Once signed in and settled: hand the held tap (if it is yours) to `open`. */
export function replayHeldHostPush(userId: string, open: (data: BusinessPushData) => void): void {
  void rememberPushUser(userId);
  void takeHeldPushTap(userId, pushRecipient).then((data) => {
    if (data !== null) open(data);
  });
}
