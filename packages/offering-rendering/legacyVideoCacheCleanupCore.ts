// issue #4921 — one-time clear of the OLD cover-video disk cache (up to 1 GB).
//
// Import-free (I-MOR-0827-PACKAGE-ISOLATION): every dependency is injected, so
// the decisions are provable without a native module. The platform wrapper
// (legacyVideoCacheCleanup.native.ts) injects expo-video's cache calls.
//
// Why the DISK is the flag: covers no longer write to the cache, so after one
// successful clear its size stays under 1 MiB and the clear never runs again.
// Reading an async flag first would let a player (the welcome video, a deck
// cover) exist before the clear starts, and Android refuses to clear while any
// VideoPlayer exists. So the size is read and the clear is STARTED in the same
// tick, before any player can be created.

export const LEGACY_VIDEO_CACHE_MIN_BYTES = 1024 * 1024;
export const LEGACY_VIDEO_CACHE_REPORT_KEY = "@mingla/legacy-video-cache-report-v1";

export type LegacyVideoCacheCleanupApp = "explorer" | "host";
export type LegacyVideoCacheCleanupResult = "skip" | "cleared" | "failed";

export interface LegacyVideoCacheCleanupDeps {
  app: LegacyVideoCacheCleanupApp;
  platform: string;
  /** expo-video getCurrentVideoCacheSize(): bytes, synchronous. */
  getCacheSizeBytes: () => number;
  /** expo-video clearVideoCacheAsync(): the Android clear. */
  clearNativeCache: () => Promise<unknown>;
  /** iOS: delete the whole Library/Caches/expo-video-cache folder (idempotent). */
  deleteIosCacheDirectory: () => Promise<unknown>;
  /** One non-fatal report ("legacy-video-cache"). Called at most once per install. */
  report: (error: unknown, context: Record<string, string>) => void;
  /** AsyncStorage-like store holding the report-once key. */
  storage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
  };
  /** __DEV__-only log; absent in production. */
  log?: (line: string) => void;
}

/**
 * Starts the clear if the old cache is >= 1 MiB. Returns the synchronous
 * decision ("skip" or "started"); the clear itself runs in the background.
 * Never throws and is never awaited by the caller.
 */
export function startLegacyVideoCacheCleanupCore(
  deps: LegacyVideoCacheCleanupDeps,
): "skip" | "started" {
  let before = 0;
  try {
    before = deps.getCacheSizeBytes();
  } catch (error) {
    // A size read that throws is a failure, not a skip: try again next launch.
    reportOnce(deps, error, "size_read_failed");
    deps.log?.(`[legacy-video-cache] before=unknown result=failed`);
    return "skip";
  }
  if (!(before >= LEGACY_VIDEO_CACHE_MIN_BYTES)) {
    deps.log?.(`[legacy-video-cache] before=${before} result=skip`);
    return "skip";
  }
  try {
    // Synchronous start: the call is made before this function returns.
    const pending =
      deps.platform === "ios"
        ? deps.deleteIosCacheDirectory()
        : deps.clearNativeCache();
    Promise.resolve(pending).then(
      () => deps.log?.(`[legacy-video-cache] before=${before} result=cleared`),
      (error: unknown) => {
        deps.log?.(`[legacy-video-cache] before=${before} result=failed`);
        reportOnce(deps, error, "clear_rejected");
      },
    );
  } catch (error) {
    deps.log?.(`[legacy-video-cache] before=${before} result=failed`);
    reportOnce(deps, error, "clear_threw");
  }
  return "started";
}

// One report per install: the key is written once, and a later failure only
// retries the clear (next launch), it does not report again.
function reportOnce(
  deps: LegacyVideoCacheCleanupDeps,
  error: unknown,
  reason: string,
): void {
  try {
    deps.storage.getItem(LEGACY_VIDEO_CACHE_REPORT_KEY).then(
      (existing) => {
        if (existing !== null) return;
        deps.storage
          .setItem(LEGACY_VIDEO_CACHE_REPORT_KEY, "1")
          .catch(() => undefined)
          .then(() => {
            try {
              deps.report(error, {
                app: deps.app,
                platform: deps.platform,
                reason,
              });
            } catch {
              // Reporting must never break startup.
            }
          });
      },
      () => {
        // Storage unreadable: report anyway rather than lose the failure.
        try {
          deps.report(error, { app: deps.app, platform: deps.platform, reason });
        } catch {
          // contained
        }
      },
    );
  } catch {
    // contained
  }
}
