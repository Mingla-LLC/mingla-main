// issue #4921 — one-time clear of the OLD cover-video disk cache (NATIVE).
// Metro picks this over legacyVideoCacheCleanup.ts on iOS and Android. The
// decisions live in legacyVideoCacheCleanupCore.ts; this file only wires
// expo-video's cache calls and AsyncStorage into it.
//
// Call it once at module scope of each app's app/_layout.tsx, right after
// Sentry.init: no VideoPlayer exists yet, which Android requires for a clear.
// Fire and forget: it returns void, never throws and is never awaited.
//
// AsyncStorage is loaded lazily (`await import`), like the package's other
// AsyncStorage users (themeMotionPauseStore.ts, googleFontLoader.ts): a
// module-scope import breaks I-MOR-0827 package isolation and throws in hosts
// without the native module. It is only needed on the rare failure path (the
// report-once key), so nothing is loaded on a normal launch.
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

type AsyncStorageLike = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
};

const loadStorage = async (): Promise<AsyncStorageLike> => {
  // A failed load rejects getItem, and the core then reports anyway.
  const mod = await import("@react-native-async-storage/async-storage");
  return mod.default;
};

const lazyStorage: AsyncStorageLike = {
  getItem: async (key) => (await loadStorage()).getItem(key),
  setItem: async (key, value) => (await loadStorage()).setItem(key, value),
};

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
      storage: lazyStorage,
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
