/**
 * #4656 — runtime polyfills the Explorer app installs at app entry on iOS and
 * Android, before any route module evaluates (imported first by index.js).
 *
 * 1. Secure random: `crypto.getRandomValues` via ./secureRandomSafe, so the
 *    first `newUuid()` of a cold start never depends on a third-party SDK
 *    (Mixpanel) having loaded the polyfill first.
 * 2. Intl.Segmenter (decision D2): Hermes has none, and the share note counts
 *    grapheme clusters exactly as the server stores them
 *    (`p_sender_note_grapheme_count`, CHECK 0..120). Pure JS, OTA-safe, and
 *    loaded only when the engine lacks it.
 */
import { ensureSecureRandom } from "./secureRandomSafe.ts";

ensureSecureRandom();

if (typeof (Intl as { Segmenter?: unknown }).Segmenter !== "function") {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@formatjs/intl-segmenter/polyfill-force.js");
  } catch (err) {
    // NOT silent: the share sheet then shows its "notes can't be added" line.
    console.warn("[runtimePolyfills] Intl.Segmenter polyfill failed to load", err);
  }
}
