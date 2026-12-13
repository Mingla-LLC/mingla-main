/**
 * #4764 (Seth, 7653917460 item 5) — no orange Done bar over the Android
 * keyboard on sign-in. Android keyboards carry their own done/send key, so the
 * bar only covered the form. iOS keeps it: the code step's number pad has no
 * key that closes it.
 *
 * Uses the app's one suppression flag (wrappers/doneBarSuppression.ts) as
 * its own owner, "signIn", so it can never lower Ari's: raised on focus,
 * lowered on blur and on unmount. Web has no Done bar: signInDoneBar.ts is the
 * no-op twin, so the flag module stays out of the web sign-in chunk.
 */
import { setDoneBarSuppressed } from "../../../wrappers/doneBarSuppression";

/** Whether the Done bar draws over a sign-in field on this platform. */
export function signInDoneBarDraws(os: string): boolean {
  return os !== "android";
}

/** A sign-in field gained (true) or lost (false) focus. */
export function signInFieldFocusChanged(os: string, focused: boolean): void {
  if (!signInDoneBarDraws(os)) setDoneBarSuppressed(focused, "signIn");
}
