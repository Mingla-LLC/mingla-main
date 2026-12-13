import { Platform } from "react-native";

import { resolvePhoneContactsAvailable, type OptionalModuleLoader } from "./phoneContactsAvailabilityModel";

let cached: boolean | null = null;

/** #4764 — true only on a native binary that carries expo-contacts. */
export function isPhoneContactsAvailable(): boolean {
  if (cached !== null) return cached;
  let loader: OptionalModuleLoader | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require("expo") as { requireOptionalNativeModule?: OptionalModuleLoader };
    loader = typeof expo.requireOptionalNativeModule === "function" ? expo.requireOptionalNativeModule : null;
  } catch {
    loader = null;
  }
  cached = resolvePhoneContactsAvailable(Platform.OS, loader);
  return cached;
}
