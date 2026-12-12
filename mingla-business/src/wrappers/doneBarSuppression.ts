/**
 * #4572 item 16 — the Done bar is suppressed while a field that sits without
 * it is focused. Two owners raise it today:
 *   - "ariComposer": Ari's composer sits flush on the keyboard (no bar, no
 *     clearance) (#4572);
 *   - "signIn": the Android sign-in fields, whose keyboards carry their own
 *     done/send key (#4764, welcome/signInDoneBar.native.ts).
 * Every other field in the app keeps the Done bar. Each owner raises its own
 * claim on focus and lowers it on blur or unmount; the bar hides while ANY
 * owner holds a claim, so one owner can never lower another's (#4764 review).
 * `KeyboardToolbarRoot.native` reads it and renders nothing while it is set.
 *
 * Only focus and blur move a claim. The keyboard hiding does NOT clear it:
 * Android's back button hides the keyboard but leaves the composer focused, and
 * the next tap reopens the keyboard with no new focus event. Clearing on hide
 * made the Done bar come back over the flush composer (#4572 P2-2). While the
 * keyboard is hidden the bar is not drawn anyway, so a raised claim is harmless
 * until its field blurs (focusing any other field blurs it first).
 *
 * Platform-agnostic and library-free: web has no Done bar, so it is inert
 * there and costs the eager bundle a few bytes.
 */

export type DoneBarOwner = "ariComposer" | "signIn";

const claims = new Set<DoneBarOwner>();
const listeners = new Set<() => void>();

/** Raise (true) or lower (false) one owner's claim. Ari's calls pass no owner. */
export function setDoneBarSuppressed(next: boolean, owner: DoneBarOwner = "ariComposer"): void {
  const before = claims.size > 0;
  if (next) claims.add(owner);
  else claims.delete(owner);
  if (claims.size > 0 === before) return;
  listeners.forEach((listener) => listener());
}

export function subscribeDoneBarSuppressed(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function getDoneBarSuppressed(): boolean {
  return claims.size > 0;
}

/** Whether the Done bar draws: the keyboard is up and no owner holds a claim. */
export function doneBarShown(keyboardVisible: boolean, suppressedNow: boolean): boolean {
  return keyboardVisible && !suppressedNow;
}
