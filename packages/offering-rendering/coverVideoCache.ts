// META-ORCH-1270 Phase 3 (Vector A/C) — native cover-video source resolution.
// issue #4921 — the on-device video cache is OFF for covers.
//
// Pure, dependency-free helpers that decide the VIDEO SOURCE handed to the native
// player. Kept RN-free and import-free (I-MOR-0827-PACKAGE-ISOLATION) so the
// leak-critical behaviour is unit-testable without a renderer or a native module.
// The platform hooks (useCoverVideoSource.ts / .native.ts) wrap these.

// A source shape accepted by expo-video's `player.replaceAsync` (a subset of its
// VideoSource): a bare url (web), a url + on-device cache flag (native), or null
// (no source → nothing is fetched).
export type CoverVideoSource =
  | string
  | { uri: string; useCaching: boolean }
  | null;

// issue #4921 — retry policy for a native cover video that reports a failure.
// One quiet retry after 1.5 s; the second failure is final.
export const COVER_VIDEO_RETRY_DELAY_MS = 1500;
export const COVER_VIDEO_MAX_RETRIES = 1;

// NATIVE: attach the remote uri with expo-video's on-device cache OFF.
// issue #4921 — the persistent disk cache is the suspected cause of covers
// failing on iOS (and was never needed: the clip streams). Covers stream and are
// never written to disk. A null / empty url yields null (no source, no bytes).
export function nativeCoverSource(
  remoteUri: string | null | undefined,
): CoverVideoSource {
  if (typeof remoteUri !== "string" || remoteUri.length === 0) return null;
  return { uri: remoteUri, useCaching: false };
}

// WEB: the browser's HTTP cache already honours the response cache-control, so
// the source is the plain remote url (no app-managed cache layer). Empty → null.
export function webCoverSource(
  remoteUri: string | null | undefined,
): CoverVideoSource {
  if (typeof remoteUri !== "string" || remoteUri.length === 0) return null;
  return remoteUri;
}

export type CoverVideoFailureStep = "retry" | "give_up" | "ignore";

// What to do when a native cover video reports its first failure of an attempt.
// A released player or an unmounted component never retries ("ignore"); the first
// failure retries once; the failure after that is final.
export function nextCoverVideoFailureStep({
  retriesUsed,
  released,
  mounted,
}: {
  retriesUsed: number;
  released: boolean;
  mounted: boolean;
}): CoverVideoFailureStep {
  if (released || !mounted) return "ignore";
  return retriesUsed < COVER_VIDEO_MAX_RETRIES ? "retry" : "give_up";
}
