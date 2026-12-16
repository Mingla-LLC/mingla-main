// issue #4921 — one-time clear of the OLD cover-video disk cache (NATIVE).
// Metro picks this over legacyVideoCacheCleanup.ts on iOS and Android. The
// decisions live in legacyVideoCacheCleanupCore.ts; this file only wires
// expo-video's cache calls and AsyncStorage into it.
//
// Call it once at module scope of each app's app/_layout.tsx, right after
// Sentry.init: no VideoPlayer exists yet, which Android requires for a clear.
// Fire and forget: it returns void, never throws and is never awaited.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { clearVideoCacheAsync, getCurrentVideoCacheSize } from "expo-video";

import {
  type LegacyVideoCacheCleanupApp,
  startLegacyVideoCacheCleanupCore,
} from "./legacyVideoCacheCleanupCore";

export interface StartLegacyVideoCacheCleanupInput {
  app: LegacyVideoCacheCleanupApp;
  /**
   * iOS only. Deletes the whole Library/Caches/expo-video-cache folder
   * (`deleteAsync(cacheDirectory + "expo-video-cache", { idempotent: true })`
   * from `expo-file-system/legacy`). It avoids the native clear, which can stop
   * partway on iOS and refuses while a player exists.
   */
  deleteIosCacheDirectory: () => Promise<unknown>;
  /** Wired by the app to its existing reportNonFatal("legacy-video-cache", ...). */
  report: (error: unknown, context: Record<string, string>) => void;
}

export function startLegacyVideoCacheCleanup(
  input: StartLegacyVideoCacheCleanupInput,
): void {
  try {
    startLegacyVideoCacheCleanupCore({
      app: input.app,
      platform: Platform.OS,
      getCacheSizeBytes: getCurrentVideoCacheSize,
      clearNativeCache: clearVideoCacheAsync,
      deleteIosCacheDirectory: input.deleteIosCacheDirectory,
      report: input.report,
      storage: AsyncStorage,
      log:
        typeof __DEV__ !== "undefined" && __DEV__
          ? (line) => console.info(line)
          : undefined,
    });
  } catch (error) {
    // The core contains its own failures; this is the last guard so a cache
    // clear can never stop the app from starting.
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      console.info("[legacy-video-cache] start failed", error);
    }
  }
}
