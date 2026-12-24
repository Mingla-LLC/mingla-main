import AsyncStorage from "@react-native-async-storage/async-storage";
import { queryClient } from "../config/queryClient";
import { useAppStore } from "../store/appStore";
import { supabase } from "../services/supabase";
import { shouldRemoveForAuthChange } from "./queryPersistence";
// ORCH-1313 (§4.B) — AppsFlyer is a plain static module (native-only consumer
// app); import synchronously (not a lazy dynamic import) so logout clears its
// identity + device-dedup cache alongside the other integrations.
import {
  clearAppsFlyerUserId,
  resetAppsFlyerDeviceCache,
} from "../services/appsFlyerService";
import { clearNativeAdAttribution } from "../services/nativeAdAttributionService";
import { LINK_CITY_KEY } from "../services/explorerFunnelLogic";
import { SEEN_MATCHES_KEY_PREFIX } from "../hooks/useSeenSessionMatches";
import { TEAM_BRAND_CACHE_PREFIX } from "../components/connections/teamBrandCache";
import { clearDeckVenueHandoff } from "../components/venuePage/deckVenueHandoff";
import { forgetCheckoutForm } from "../components/forms/checkoutFormRefusal";
import { clearSharedCardArrival } from "../store/sharedCardArrivalStore";

type CleanupOptions = {
  reason: string;
  currentUserId?: string | null;
  previousUserId?: string | null;
  includeIntegrations?: boolean;
};

const REACT_QUERY_PERSIST_KEY = "REACT_QUERY_OFFLINE_CACHE";

export function isPrivateAsyncStorageKey(key: string): boolean {
  if (key === REACT_QUERY_PERSIST_KEY) return true;
  if (key.startsWith("mingla_")) return true;
  if (key.startsWith("mingla:")) return true;
  if (key.startsWith("@mingla")) return true;
  if (key.startsWith("board_cache_")) return true;
  if (key.startsWith("dismissed_cards_")) return true;
  if (key.startsWith("debug_logs_")) return true;
  if (key === "offline_data") return true;
  if (key === "pending_actions") return true;
  if (key === "realtime_offline_queue") return true;
  if (key === "recommendation_cache") return true;
  // Issue #4114 Wave 3: which collab matches this account has opened.
  if (key.startsWith(SEEN_MATCHES_KEY_PREFIX)) return true;
  // Issue #4114: the cached brand-team set (which event chats are host chats).
  if (key.startsWith(TEAM_BRAND_CACHE_PREFIX)) return true;
  return false;
}

// #4814: the link a signed-out person tapped (a shared card, a OneLink) is
// saved here to replay after sign-in and onboarding (approved decision D4).
export const DEFERRED_DEEPLINK_KEY = "mingla_deferred_deeplink";

/**
 * #4814: the AsyncStorage keys a cleanup removes. The cold start with no
 * session ('initial-no-session') keeps the saved deferred link: nobody was
 * signed in, so it holds nothing private, and sweeping it races the link a
 * fresh install is saving. Every real sign-out or account switch removes it.
 */
export function privateKeysToSweep(allKeys: readonly string[], reason: string): string[] {
  return allKeys.filter(isPrivateAsyncStorageKey).filter((key) => !keptOnSweep(key, reason));
}

function keptOnSweep(key: string, reason: string): boolean {
  // #4912: the city an ad link carried waits for onboarding the same way.
  return reason === "initial-no-session" && (key === DEFERRED_DEEPLINK_KEY || key === LINK_CITY_KEY);
}

const SESSION_ALREADY_CHANGED_REASONS: readonly string[] = [
  "auth-user-switch",
  "initial-no-session",
  "auth-state-signed-out",
];

export async function performPrivateAuthCleanup(options: CleanupOptions): Promise<void> {
  const { reason, currentUserId = null, includeIntegrations = true } = options;

  const store = useAppStore.getState();
  store.clearUserData();
  // #4912 — the PostHog city belongs to the person who chose it. On EVERY
  // cleanup, account switches included (those skip the integrations block),
  // or identify() would re-apply it to the next person. First, before any
  // await: it also ends the analytics session, so an answer for this person
  // that lands while the next one signs in is not sent for them.
  try {
    const { postHogService } =
      require("../services/postHogService") as typeof import("../services/postHogService");
    postHogService.forgetCity();
  } catch (error) {
    console.warn(`[AUTH_CLEANUP] PostHog city clear failed (${reason}):`, error);
  }
  // #4347 wave 4: the deck card handed to a venue page belongs to this user.
  clearDeckVenueHandoff();
  // #4541: typed checkout answers and refusals (memory only) belong to this
  // user; the AsyncStorage form drafts go with the `mingla_` sweep below.
  forgetCheckoutForm();
  // #4814: a shared card waiting to open belongs to this user. The saved
  // `mingla_deferred_deeplink` goes with the `mingla_` sweep below.
  clearSharedCardArrival();

  queryClient.cancelQueries({
    predicate: (query) => shouldRemoveForAuthChange(query.queryKey, currentUserId),
  }).catch((error) => {
    console.warn(`[AUTH_CLEANUP] cancelQueries failed (${reason}):`, error);
  });

  queryClient.removeQueries({
    predicate: (query) => shouldRemoveForAuthChange(query.queryKey, currentUserId),
  });

  if (!currentUserId) {
    queryClient.clear();
  }

  // Issue #4275: sender names and their failure marks belong to the signed-in user.
  import("../services/messagingService").then(({ messagingService }) => {
    messagingService.clearSenderNames();
  }).catch((error) => {
    console.warn(`[AUTH_CLEANUP] sender name reset failed (${reason}):`, error);
  });

  // Issue #4275: curated calls queued or in flight belong to the signed-in user.
  import("../services/curatedExperiencesService").then(({ resetCuratedRequests }) => {
    resetCuratedRequests();
  }).catch((error) => {
    console.warn(`[AUTH_CLEANUP] curated request reset failed (${reason}):`, error);
  });

  // Issue #4114 Wave 4: signed chat-media links belong to the signed-in user.
  import("../services/chatMediaUploadService").then(({ clearChatMediaUrlCache }) => {
    clearChatMediaUrlCache();
  }).catch((error) => {
    console.warn(`[AUTH_CLEANUP] chat media link cache clear failed (${reason}):`, error);
  });

  if (includeIntegrations) {
    // #4931 — take this phone off the person's account while their session
    // still works (every caller signs out after this cleanup). Bounded, so it
    // never hangs a sign-out. Lazy require: see the payment clear below.
    // Not after the fact: with no session, or with the next person's, there is
    // nothing to remove, and a late call would undo their registration.
    if (!SESSION_ALREADY_CHANGED_REASONS.includes(reason)) {
      try {
        const { pushRegistration } =
          require("../services/push/pushRuntime") as typeof import("../services/push/pushRuntime");
        await pushRegistration.signOut();
      } catch (error) {
        console.warn(`[AUTH_CLEANUP] push phone removal failed (${reason}):`, error);
      }
    }

    try {
      const { logoutOneSignal } = await import("../services/oneSignalService");
      logoutOneSignal();
    } catch (error) {
      console.warn(`[AUTH_CLEANUP] OneSignal logout failed (${reason}):`, error);
    }

    import("../services/revenueCatService").then(({ logoutRevenueCatIfIdentified }) => {
      logoutRevenueCatIfIdentified().catch((error: unknown) =>
        console.warn(`[AUTH_CLEANUP] RevenueCat logout failed (${reason}):`, error)
      );
    }).catch(() => {});

    import("../services/mixpanelService").then(({ mixpanelService }) => {
      try { mixpanelService.trackLogout(); } catch (error) {
        console.warn(`[AUTH_CLEANUP] Mixpanel reset failed (${reason}):`, error);
      }
    }).catch(() => {});

    // ORCH-1313 (§4.B) — Constitution #6: clear AppsFlyer identity + device-dedup
    // cache on logout / account-switch / JWT-expiry (all route through here), so a
    // subsequent different sign-in registers fresh and does not inherit the prior
    // user's customer_user_id. Both calls are idempotent (no-op if AF not init /
    // Set already empty), so this is safe on every cleanup.
    try {
      clearAppsFlyerUserId();
      resetAppsFlyerDeviceCache();
      void clearNativeAdAttribution();
    } catch (error) {
      console.warn(`[AUTH_CLEANUP] AppsFlyer clear failed (${reason}):`, error);
    }
  }

  try {
    const { realtimeService } = await import("../services/realtimeService");
    realtimeService.clearQueue();
  } catch (error) {
    console.warn(`[AUTH_CLEANUP] realtime queue cleanup failed (${reason}):`, error);
  }

  // issue #2227 QA F-3 — Constitution #6: the native checkout holds the buyer's
  // own Paystack authorization URL in memory so a second tap on the SAME cart
  // re-opens the page they were already given. That URL is a bearer capability
  // to a live payment page and it is scoped to ONE buyer, so it must not
  // survive a sign-out, an account switch or a JWT expiry — all of which route
  // through here. Runs on EVERY cleanup, not only the `includeIntegrations`
  // ones: a private-data clear that skips it is not a private-data clear.
  //
  // LAZY `require`, not a static import and not `await import(...)`:
  //   - static would hoist the Stripe / expo-web-browser graph the flow pulls in
  //     into the auth path at app start (this file is reached from the auth
  //     context on every cold launch) and would land AHEAD of the ORCH-0896
  //     forwardRef silencer in the evaluation order that file depends on;
  //   - `await import(...)` is invisible to jest's CJS runtime (it needs
  //     --experimental-vm-modules), so a test that signs out could never observe
  //     this line running — a clear nothing can falsify is not a clear.
  // Same lazy-require shape as useAuthSimple.ts and queryClient.ts already use.
  try {
    const { clearAllHeldHandoffs } =
      require("../payments/nativeCheckoutFlow") as typeof import("../payments/nativeCheckoutFlow");
    clearAllHeldHandoffs();
  } catch (error) {
    console.warn(`[AUTH_CLEANUP] held payment hand-off clear failed (${reason}):`, error);
  }

  try {
    const { purgeNativeCheckoutRecovery } =
      require("../payments/nativeCheckoutRecovery") as typeof import("../payments/nativeCheckoutRecovery");
    await purgeNativeCheckoutRecovery();
  } catch (error) {
    console.warn(`[AUTH_CLEANUP] checkout recovery clear failed (${reason}):`, error);
  }

  try {
    const allKeys = await AsyncStorage.getAllKeys();
    const privateKeys = allKeys.filter(isPrivateAsyncStorageKey).filter((key) => !keptOnSweep(key, reason));
    if (privateKeys.length > 0) {
      await AsyncStorage.multiRemove(privateKeys);
    }
  } catch (error) {
    console.error(`[AUTH_CLEANUP] AsyncStorage cleanup failed (${reason}):`, error);
  }
}

export async function signOutWithPrivateCleanup(reason: string, previousUserId?: string | null): Promise<{ error: Error | null }> {
  try {
    await performPrivateAuthCleanup({ reason, previousUserId, currentUserId: null });
    return await signOutWithoutPrivateCleanup();
  } catch (error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}

export async function signOutWithoutPrivateCleanup(): Promise<{ error: Error | null }> {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    return { error: null };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }
}
