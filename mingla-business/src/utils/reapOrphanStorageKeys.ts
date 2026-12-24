/**
 * Cycle 17d §D — Orphan-key safety net for AsyncStorage.
 *
 * Lists AsyncStorage keys at app start, filters to mingla-business namespace,
 * compares against known store whitelist. Logs orphans via console.warn (DEV)
 * + Sentry breadcrumb (production). Does NOT auto-clear in 17d.
 *
 * Operator promotes to auto-clear in a future cycle once log-only telemetry
 * confirms no false-positive orphan detection.
 *
 * Per Cycle 17d §D; D-17d-7.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Sentry from "../diagnostics/sentry";

// Cycle 2 / ORCH-0743 (RC-2) — every store's persist `name:` literal MUST
// appear here. Out-of-sync entries cause the LIVE blob to be reported as
// orphan, which today is log-only but is catastrophic if the reaper is ever
// promoted to delete-mode. The companion unit test
// (reapOrphanStorageKeys.test.ts) pins this whitelist to the current persist
// version. META-ORCH-0744-PROCESS will codify the workspace-wide CI gate as
// I-PROPOSED-M (PERSIST-KEY-WHITELIST-SYNC).
const KNOWN_MINGLA_KEYS = new Set<string>([
  "mingla-business.currentBrand.v14", // ORCH-0742 bumped from v13 → v14
  "mingla-business.draftEvent.v1",
  "mingla-business.liveEvent.v1",
  "mingla-business.orderStore.v1",
  "mingla-business.guestStore.v1",
  "mingla-business.eventEditLog.v1",
  "mingla-business.notificationPrefsStore.v1",
  "mingla-business.scanStore.v1",
  "mingla-business.liveSectionCollapse.v1", // ORCH-1143: home live-section accordion collapse
  "mingla-business.todoToggleCollapse.v1", // #882: To-Do toggle collapse position (Home/Hub shared)
  "mingla-business.ariConversationSelection.v1", // #1985: account+brand-scoped active Ari thread pointer
  "mingla-business.lastPushUser.v1", // #4931: whose push may be held while the app opens
  "mingla-business.firstRun.v1", // #4304: per-account First Home unlock + remembered first-run intent
  // ORCH-1050: brandTeamStore.v1 was removed from the persist allowlist.
  // The store is now in-memory optimistic only (canonical state lives in
  // public.brand_invitations via React Query). The reaper now sweeps any
  // residual `mingla-business.brandTeamStore.v1` key from prior installs.
  // ORCH-1051/1060: scannerInvitationsStore.v2 likewise removed — scanner
  // invitations are now React-Query server state (public.scanner_invitations),
  // not a persisted store. The reaper sweeps any residual key from prior installs.
]);

const SUPABASE_AUTH_KEY_PATTERN = /^sb-.+-auth-token$/;

export interface OrphanReapResult {
  orphanCount: number;
  orphanKeys: string[];
}

export const reapOrphanStorageKeys = async (): Promise<OrphanReapResult> => {
  let allKeys: readonly string[];
  try {
    allKeys = await AsyncStorage.getAllKeys();
  } catch (error) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.error("[reapOrphanStorageKeys] getAllKeys failed:", error);
    }
    return { orphanCount: 0, orphanKeys: [] };
  }

  const orphanKeys: string[] = [];

  for (const key of allKeys) {
    // Phase 1: filter to relevant namespaces
    const isMinglaKey = key.startsWith("mingla-business.");
    const isSupabaseAuthKey = SUPABASE_AUTH_KEY_PATTERN.test(key);
    if (!isMinglaKey && !isSupabaseAuthKey) continue;

    // Phase 2: check whitelist
    if (isMinglaKey && !KNOWN_MINGLA_KEYS.has(key)) {
      orphanKeys.push(key);
    }
    // Note: Supabase auth keys are dynamic (project-ref prefix) — accepted as
    // load-bearing even though pattern-matched only.
  }

  if (orphanKeys.length > 0) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[reapOrphanStorageKeys] Found ${orphanKeys.length} orphan AsyncStorage key(s):`,
        orphanKeys,
      );
    }
    // Sentry breadcrumb in production for telemetry. Sentry SDK is no-op
    // if init wasn't called per Cycle 16a env-absent guard.
    Sentry.addBreadcrumb({
      category: "storage.orphan",
      level: "warning",
      message: `Orphan AsyncStorage keys: ${orphanKeys.length}`,
      data: { keys: orphanKeys },
    });
  }

  return { orphanCount: orphanKeys.length, orphanKeys };
};
