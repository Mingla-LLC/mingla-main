/**
 * #4656 — install the secure random source at app entry on iOS and Android,
 * so the first `newUuid()` of a cold start never depends on which screen
 * happened to load the polyfill. A missing native module is logged once by
 * secureRandomSafe; ID creation then fails closed with a named error.
 */
import { ensureSecureRandom } from "./secureRandomSafe";

ensureSecureRandom();
