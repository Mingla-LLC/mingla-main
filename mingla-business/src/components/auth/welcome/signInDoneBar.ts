/**
 * #4764 — web twin of signInDoneBar.native.ts. Web has no Done bar over its
 * keyboard, so there is nothing to hide: this file imports no flag module and
 * keeps the welcome chunk free of native-only code. Same signatures.
 */

/** Whether the Done bar draws over a sign-in field on this platform. */
export function signInDoneBarDraws(os: string): boolean {
  return os !== "android";
}

/** A sign-in field gained or lost focus: nothing to do on web. */
export function signInFieldFocusChanged(_os: string, _focused: boolean): void {}
