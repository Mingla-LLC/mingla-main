/**
 * #4718 — device-storage helpers for unsaved Room and Place drafts.
 *
 * `clearAllStores` (boot bundle) wipes every draft on sign-out (Constitution
 * #6) through this file, without importing the Stay editor, which loads on
 * demand: a draft written in an earlier session must not reach the next
 * account on a shared device, even if that session never opened Stay.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  noteStayDraftWipe,
  STAY_OFFERING_DRAFT_KEY_PREFIX,
} from "./stayOfferingDraftStorageKey";

/** Every draft key stored on this device. */
export async function listStayOfferingDraftKeys(): Promise<string[]> {
  const keys = await AsyncStorage.getAllKeys();
  return keys.filter((key) => key.startsWith(STAY_OFFERING_DRAFT_KEY_PREFIX));
}

/** Sign-out: remove every unsaved Room and Place draft from this device. */
export async function clearStayOfferingDraftsFromDevice(): Promise<void> {
  // First, and synchronously: an open editor's pending write sees it and
  // stops, so nothing lands after the keys below are removed.
  noteStayDraftWipe();
  const keys = await listStayOfferingDraftKeys();
  if (keys.length > 0) await AsyncStorage.multiRemove(keys);
}
