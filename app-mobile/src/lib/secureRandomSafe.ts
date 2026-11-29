/**
 * #4656 [secure-random-owner] — the SOLE owner of the
 * `react-native-get-random-values` require in app-mobile (mirrors
 * mingla-business/src/lib/secureRandomSafe.ts, #2306).
 *
 * WHY: Hermes on Expo 54 has no `crypto` global. Until #4656 the Explorer app
 * only had `crypto.getRandomValues` because mixpanel-react-native loads this
 * polyfill as a side effect; nothing of ours installed it. The package installs
 * `crypto.getRandomValues` as a top-level side effect and touches its native
 * module while doing it, so the require sits inside a try: a binary without
 * the native module degrades here instead of throwing at module eval.
 *
 * CONTRACT:
 * - Native module PRESENT: the polyfill installs and `crypto.getRandomValues`
 *   is available.
 * - Native module ABSENT (or no `require`, as under Deno tests): returns false
 *   and warns once; callers see whatever `globalThis.crypto` already offers.
 *   There is deliberately NO Math.random fallback (#4656 D1, fail closed).
 * - No other app-mobile file may import or require this package — enforced by
 *   .github/scripts/strict-grep/issue-2306-lazy-native-imports.mjs.
 */

let installed = false;
let warned = false;

export function ensureSecureRandom(): boolean {
  if (installed) return true;
  try {
    // Dynamic require so a missing RNGetRandomValues native module throws HERE,
    // inside the catch — never at route eval.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react-native-get-random-values");
    installed = true;
    return true;
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn(
        "[secureRandomSafe] RNGetRandomValues native module unavailable — secure id generation uses the platform crypto or fails closed.",
        err,
      );
    }
    return false;
  }
}
