// issue #4921 — one-time clear of the OLD cover-video disk cache (WEB / default).
// The web video uses the browser's HTTP cache and never had an expo-video disk
// cache, so there is nothing to clear: a no-op. Deliberately imports nothing, so
// no expo-video reaches a web bundle. The NATIVE sibling
// (legacyVideoCacheCleanup.native.ts) does the work.

export interface StartLegacyVideoCacheCleanupInput {
  app: "explorer" | "host";
  deleteIosCacheDirectory: () => Promise<unknown>;
  report: (error: unknown, context: Record<string, string>) => void;
}

export function startLegacyVideoCacheCleanup(
  _input: StartLegacyVideoCacheCleanupInput,
): void {
  // intentionally empty on web
}
