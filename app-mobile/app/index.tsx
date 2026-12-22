import * as Sentry from "@sentry/react-native";
import Feather from "@expo/vector-icons/Feather";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  AppState,
  InteractionManager,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { vs, ms, s } from "../src/utils/responsive";
import { GlassBottomNav, type BottomNavPage } from "../src/components/GlassBottomNav";
import { TabSwitchHost, type TabSwitchHostHandle } from "../src/components/navigation/TabSwitchHost";
import { markTabSwitch } from "../src/utils/tabSwitchPerf";
import { useAppLayout } from "../src/hooks/useAppLayout";
import * as Linking from "expo-linking";
import { useStripe } from "@stripe/stripe-react-native";
import { useAppHandlers } from "../src/components/AppHandlers";
import { useAppState } from "../src/components/AppStateManager";
import { useFriends } from "../src/hooks/useFriends";
import ErrorBoundary from "../src/components/ErrorBoundary";
import HomePage from "../src/components/HomePage";
import DiscoverScreen from "../src/components/DiscoverScreen";
// ORCH-1016 — in-app trip detail overlay + its seed type.
import ConsumerTripDetailScreen from "../src/screens/Trip/ConsumerTripDetailScreen";
import type { DiscoverTripRow } from "../src/services/tripsDiscoveryService";
import PreferencesSheet from "../src/components/PreferencesSheet";
import ProfilePage from "../src/components/ProfilePage";
import WelcomeScreen from "../src/components/signIn/WelcomeScreen";
import AccountSettings from "../src/components/profile/AccountSettings";

import ViewFriendProfileScreen from "../src/components/profile/ViewFriendProfileScreen";
import {
  resolveFriendProfileReturn,
  type FriendProfileNavOptions,
  type FriendProfileReturnTo,
} from "../src/utils/friendProfileReturn";
import OnboardingLoader from "../src/components/onboarding/OnboardingLoader";
import LikesPage from "../src/components/LikesPage";
import SavedExperiencesPage from "../src/components/SavedExperiencesPage";
import ConnectionsPage from "../src/components/ConnectionsPage";
import { NavigationProvider } from "../src/contexts/NavigationContext";
import { MobileFeaturesProvider } from "../src/components/MobileFeaturesProvider";
import { CardsCacheProvider } from "../src/contexts/CardsCacheContext";
import { RecommendationsProvider } from "../src/contexts/RecommendationsContext";
import { SessionManagementProvider } from "../src/contexts/SessionManagementContext";
import { ToastContainer } from "../src/components/ui/ToastContainer";
import { toastManager } from "../src/components/ui/Toast";
import { ToastProvider } from "../src/components/ToastManager";
import { canReplayDeferredLink } from "../src/utils/deferredLinkGate";
import { DEFERRED_DEEPLINK_KEY } from "../src/utils/authCleanup";
import { usePublishSharedCardArrivalShell } from "../src/components/share/SharedCardArrivalHost";
import { hasSurfaceEntry, runAfterClosingWindowsGone, useNativeSurfaceStore, useRetainedWhilePresented } from "../src/store/nativeSurfaceStore";

/** #4832 — the Preferences sheets' ids in nativeSurfaceStore (stay mounted until their window has gone). */
const PREFERENCES_SURFACE_ID = "sheet:preferences";
const COLLAB_PREFERENCES_SURFACE_ID = "sheet:collab-preferences";
const PAYWALL_SURFACE_ID = "paywall:app";
import { useAppStore } from "../src/store/appStore";
import { useBottomNavHidden } from "../src/store/bottomNavStore";
import { messagingService } from "../src/services/messagingService";
import { BoardMessageService } from "../src/services/boardMessageService";
import { muteService } from "../src/services/muteService";
import ShareModal from "../src/components/ShareModal";

import PostExperienceModal from "../src/components/PostExperienceModal";
import { usePostExperienceCheck } from "../src/hooks/usePostExperienceCheck";
import {
  usePlaceReviewDisplayRequest,
  usePlaceReviewPromptPresentable,
  confirmPlaceReviewRequest,
  cancelPlaceReviewRequest,
  markPlaceReviewPromptShown,
  markPlaceReviewPromptDismissed,
  watchPlaceReviewPresentation,
  PLACE_REVIEW_SURFACE_ID,
} from "../src/store/placeReviewRequestStore";
import { CoachMarkProvider, useCoachMarkContext } from "../src/contexts/CoachMarkContext";
import { useCoachMark } from "../src/hooks/useCoachMark";
import SpotlightOverlay from "../src/components/SpotlightOverlay";
import { CustomPaywallScreen } from "../src/components/CustomPaywallScreen";
import { configureRevenueCat, loginRevenueCat, logoutRevenueCatIfIdentified } from "../src/services/revenueCatService";
import {
  initializeOneSignal,
  loginToOneSignal,
  logoutOneSignal,
  onNotificationClicked,
  onForegroundNotification,
  resumeInAppMessages,
} from "../src/services/oneSignalService";
import { initializeAppsFlyer, startAppsFlyer, setAppsFlyerUserId, registerAppsFlyerDevice, logAppsFlyerEvent, logAppsFlyerAuthOutcome, subscribeOneLinkDeepLink, triggerAndroidDeferredResolution } from "../src/services/appsFlyerService";
import { sanitizeReferralCode, type OneLinkDestination } from "../src/services/oneLinkResolver";
// Issue #4261 — personal invite links and group links (pure decisions).
import { groupChatUrl, groupJoinAction } from "../src/utils/friendShareLink";
import { router, useLocalSearchParams } from "expo-router";
import type { Href } from "expo-router";
import { ensureAttRequested, requestPostTourPermissions, requestReturningUserPushPermission, whenAttResolved } from "../src/services/permissionOrchestrator";
import { useCustomerInfoListener } from "../src/hooks/useRevenueCat";
import { useTrialExpiryTracking } from "../src/hooks/useSubscription";
import * as SplashScreen from 'expo-splash-screen';
import AppLoadingScreen from '../src/components/AppLoadingScreen';
import { AttendanceClaimSheet } from "../src/components/AttendanceClaimSheet";
import {
  attendanceClaimAuthAction,
  attendanceClaimHandoffIsLive,
  attendanceClaimReviewModalPolicy,
} from "../src/utils/attendanceClaimDeepLink";
import {
  isAttendanceClaimUrl,
  clearAttendanceClaimIntent,
  parseAttendanceClaimUrl,
  readAttendanceClaimIntent,
  saveAttendanceClaimIntent,
  resolveAttendanceOfferingPath,
  resolvePendingClaimCode,
  loadWelcomePendingClaim,
  savePendingClaimCode,
  cachePendingClaim,
  clearPendingClaimIntent,
  pendingClaimCodeFromUrl,
  settlePendingClaimForAccount,
  type AttendanceClaimIntent,
  type ClaimNoun,
  type PendingClaim,
  // #3524 — the deliberate-account-handoff marker. It is what keeps a pending
  // claim alive across the sign-out the mismatch flow performs on purpose.
  readAttendanceClaimHandoffMarker,
  clearAttendanceClaimHandoffMarker,
  ATTENDANCE_CLAIM_HANDOFF_TTL_MS,
} from "../src/services/attendanceClaimService";

// ORCH-1125: PersistQueryClientProvider + AnimatedSplashScreen + asyncStoragePersister
// + shouldDehydrateMinglaQuery imports were removed here when the provider/gate/splash
// apparatus moved to app/_layout.tsx. `queryClient` is retained — it is still used by
// this route (prefetchQuery + dismissCollaborationInviteNotifications).
import { queryClient } from "../src/config/queryClient";
import { BoardSessionService } from "../src/services/boardSessionService";
import {
  getSupabaseFunctionHeaders,
  supabase,
  supabaseUrl,
} from "../src/services/supabase";
import { readMyProfile } from "../src/services/profileAccessService";
import type { User as ProfileUser } from "../src/types";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { colors } from "../src/constants/colors";
import { logger } from "../src/utils/logger";
// V2: inAppNotificationService is no longer imported — server-synced notifications
// are handled by useNotifications hook + Supabase Realtime. The old service file
// stays in place but is no longer referenced from the app root.
import { mixpanelService } from "../src/services/mixpanelService";
// META-ORCH-1187 [Growth Analytics Hub] Phase 1 — PostHog runs ALONGSIDE
// Mixpanel/AppsFlyer (parallel run; do NOT remove them). Event-name strings are
// kept IDENTICAL across PostHog/Mixpanel so the eventual Mixpanel retirement is
// a 1:1 mapping.
import { postHogService } from "../src/services/postHogService";
import { screenNameForApp } from "../src/services/screenTracking";
import { captureExplorerSearchOutcome } from "../src/services/searchOutcome";
import { useTranslation } from 'react-i18next';
import i18n from '../src/i18n';
import { persistLanguage } from '../src/i18n';
import { consumeContentShareAttributionAfterIdentity, subscribeContentShareAttributionWrites } from '../src/services/contentShareAttribution';
import { useForegroundRefresh } from "../src/hooks/useForegroundRefresh";
import { useOtaUpdates } from "../src/hooks/useOtaUpdates";
import { OtaUpdateBanner } from "../src/components/ui/OtaUpdateBanner";
import RealtimeSubscriptions from "../src/components/RealtimeSubscriptions";
import { TicketFoundBanner } from "../src/components/purchases/TicketFoundBanner";
import { onboardingClaimHandoff } from "../src/components/purchases/missingTicketModel";
import { osLinkPushIsDuplicate } from "../src/components/purchases/purchaseDetailNav";
import { claimLinkNounFromUrl } from "../src/components/signIn/welcomeClaimModel";
import {
  rememberWelcomeLinkedClaim,
  welcomeLinkedClaim,
} from "../src/services/pendingClaimPolicy";
import { lastAttachedClaimSweep } from "../src/services/claimSweep";
import { ClaimLinkLandedSheet } from "../src/components/purchases/ClaimLinkLandedSheet";
import { signedInClaimLinkOutcome } from "../src/utils/claimLinkOwnership";
import { useClaimRecheck } from "../src/hooks/useClaimRecheck";
import type { OnboardingMode } from "../src/hooks/ticketFirstLogic";
import * as friendsService from "../src/services/friendsService";
import { parseDeepLink, executeDeepLink, typeFallbackDestination, registerOpenDirectMessageSink, registerShellDestinationSink, shellSkipsRouterLink, deferredLinkRecord, type NavigationHandlers } from "../src/services/deepLinkService";
import { redirectSystemPath } from "./+native-intent";

// #4508 — true when expo-router itself opens this OS link (a served route).
const routerServesLink = (url: string): boolean =>
  redirectSystemPath({ path: url, initial: false }) !== "/";
import {
  dismissCollaborationInviteNotifications,
  type ServerNotification,
} from "../src/hooks/useNotifications";

type Friend = {
  id: string;
  name?: string;
  username?: string;
  avatar?: string | null;
  status?: string;
};

const TAB_BAR_ICON_SIZE = ms(20);

/** Wraps the tab bar and disables it when the coach mark is loading, pending, or active.
 *  ORCH-0589 v6 (U1) + v6.2 tune: paddingBottom: 6 — slim safety gap above the home
 *  indicator zone. v6 had 0 (flush); v6.1 tried 5px; v6.2 bumped to 6px for a touch more
 *  breathing room. `layout.bottomNavPadding` prop kept for rollback. */
function CoachMarkNavigationGate({ layout, children }: { layout: any; children: React.ReactNode }) {
  // #4562: the tabs lock only while the overlay has drawn a bubble with a way out.
  const { isTourExitOnScreen } = useCoachMarkContext();
  const locked = isTourExitOnScreen;
  // ORCH-0610 fix: iOS overlaps the home-indicator zone for tight bezel-hugging;
  // Android respects insets.bottom so the nav clears the system navigation panel
  // (gesture bar or 3-button nav).
  const navBottom = Platform.OS === 'android' ? layout.insets.bottom + 6 : 11;
  return (
    <View
      style={[
        styles.bottomNavigation,
        { bottom: navBottom, paddingBottom: 0 },
      ]}
      pointerEvents={locked ? 'none' : 'auto'}
    >
      {children}
    </View>
  );
}

/**
 * ORCH-0635: GlassBottomNav wrapped with the step-3 (Likes tab) coach-mark hook.
 * Must live UNDER CoachMarkProvider — AppContent itself runs OUTSIDE the provider
 * because the provider is mounted inside AppContent's return JSX. This wrapper
 * renders inside the provider's subtree so the hook resolves correctly.
 */
function GlassBottomNavWithCoach(
  props: Omit<React.ComponentProps<typeof GlassBottomNav>, 'coachLikesRef'>,
): React.ReactElement {
  const coachLikes = useCoachMark(3, 12);
  return <GlassBottomNav {...props} coachLikesRef={coachLikes.targetRef} />;
}

// ── ORCH-0679 Wave 2B-2: Sentry init moved to app/_layout.tsx ───────────────
// I-SENTRY-SINGLE-INIT — Sentry.init() must be called exactly once across the
// entire app-mobile/ codebase. The previous duplicate init here was deleted;
// configs (enableNativeFramesTracking, enableAutoSessionTracking, tracesSampleRate,
// maxBreadcrumbs, enabled:!__DEV__) are merged into _layout.tsx.
// CI gate: scripts/ci/check-single-sentry-init.sh.
// ─────────────────────────────────────────────────────────────────────────────

const persistValidatedReferralCode = async (value: unknown): Promise<boolean> => {
  const referralCode = sanitizeReferralCode(value);
  if (referralCode === null) return false;
  await AsyncStorage.setItem('@mingla_referral_code', referralCode);
  return true;
};

let nextCollaborationPillOwnerInstance = 0;

function AppContent() {
  const collaborationPillOwnerRef = useRef<number | null>(null);
  if (collaborationPillOwnerRef.current === null) {
    collaborationPillOwnerRef.current = ++nextCollaborationPillOwnerInstance;
  }
  const collaborationPillEpochRef = useRef(0);

  const state = useAppState();
  const handlers = useAppHandlers(state);
  // ORCH-0679 Wave 2.5: useAppHandlers returns a fresh object every render
  // (audit D-WAVE2-IMPL-2 / TS-1.5 — fix deferred to a separate wave). To let
  // useCallback wraps below have stable identity without busting on `handlers`
  // as a dep, callbacks read handlers via this ref. The ref is updated every
  // render so the latest handlers are always used inside callback bodies.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const layout = useAppLayout();
  // ORCH-1016 — hide the floating nav while a full detail/checkout sheet is open.
  const bottomNavHidden = useBottomNavHidden();
  const { t } = useTranslation(['navigation', 'common']);
  const routeParams = useLocalSearchParams<{
    finishSetup?: string | string[];
    tab?: string | string[];
    conversationId?: string | string[];
    eventId?: string | string[];
  }>();

  // ORCH-0837: Stripe URL-callback handler. Used by the Linking listener
  // below to forward Stripe redirect URLs (Apple Pay return, 3DS return,
  // future re-enabled BNPL/wallet redirects) into Stripe's SDK so the
  // PaymentSheet completion handler resolves. Without this wiring,
  // presentPaymentSheet would hang indefinitely after any redirect-method
  // selection (proven by operator's failed PIs which attached Klarna,
  // Affirm, Cash App, Amazon Pay before the card-only fix shipped in this
  // same ORCH). Invariant: I-PROPOSED-STRIPE-CALLBACK-WIRED.
  // useStripe() must be called inside <StripeNativeProvider> tree — that
  // wrapping happens in app/_layout.tsx, so AppContent is a valid descendant.
  const { handleURLCallback } = useStripe();

  // CRITICAL: Destructure immediately after useAppState(). useEffect dependency
  // arrays below reference these variables during render. If the destructuring
  // is moved below any useEffect that depends on these values, Babel's
  // const→var transform causes var-hoisting, making deps permanently undefined,
  // silently breaking OneSignal, RevenueCat, AppsFlyer, and notification routing.
  const {
    isAuthenticated,
    isLoadingAuth,
    _hasHydrated,
    user,
    profile,
    handleSignOut,
    handleGoogleSignIn,
    handleAppleSignIn,
    // #3524 — sign in by emailed code, so a guest can prove the purchase address.
    signInWithEmailCode,
    verifyEmailCode,
    currentPage,
    setCurrentPage,
    showPreferences,
    setShowPreferences,
    showCollabPreferences,
    setShowCollabPreferences,
    showAccountSettings,
    setShowAccountSettings,
    showShareModal,
    setShowShareModal,
    shareData,
    setShareData,
    preSelectedFriend,
    setPreSelectedFriend,
    activeSessionData,
    setActiveSessionData,
    userPreferences,
    setUserPreferences,
    notifications,
    setNotifications,
    collaborationPreferences,
    setCollaborationPreferences,
    notificationsEnabled,
    setNotificationsEnabled,
    activityNavigation,
    setActivityNavigation,
    deepLinkParams,
    setDeepLinkParams,
    userIdentity,
    setUserIdentity,
    accountPreferences,
    setAccountPreferences,
    calendarEntries,
    setCalendarEntries,
    savedCards,
    setSavedCards,
    removedCardIds,
    setRemovedCardIds,
    boardsSessions,
    setBoardsSessions,
    isLoadingBoards,
    setIsLoadingBoards,
    preferencesRefreshKey,
    setPreferencesRefreshKey,
    viewingFriendProfileId,
    setViewingFriendProfileId,
    updateBoardsSessions,
    handleUserIdentityUpdate,
    safeAsyncStorageSet,
    isLoadingSavedCards,
    isSavedCardsError,
    refetchSavedCards,
    isLoadingCalendarEntries,
    showOnboardingFlow,
    setShowOnboardingFlow,
    hasCompletedOnboarding,
    setHasCompletedOnboarding,
    onboardingData,
    setOnboardingData,
  } = state;

  // #4063 — a purchase detail route can return to the existing Connections
  // shell with an event conversation selected. This is the same one-shot shape
  // used by claim and notification routing; clear URL params after consuming it
  // so a later root render cannot reopen a stale chat.
  useEffect(() => {
    const first = (value: string | string[] | undefined): string | null => {
      const candidate = Array.isArray(value) ? value[0] : value;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    const conversationId = first(routeParams.conversationId);
    if (!conversationId || first(routeParams.tab) !== "messages") return;
    const params: Record<string, string> = { tab: "messages", conversationId };
    const eventId = first(routeParams.eventId);
    if (eventId) params.eventId = eventId;
    setDeepLinkParams(params);
    setCurrentPage("connections");
    router.setParams({ tab: undefined, conversationId: undefined, eventId: undefined });
  }, [
    routeParams.conversationId,
    routeParams.eventId,
    routeParams.tab,
    setCurrentPage,
    setDeepLinkParams,
  ]);

  const [totalUnreadMessages, setTotalUnreadMessages] = useState<number>(0);
  // ORCH-1016 — in-app trip detail overlay slot (mirrors viewingFriendProfileId).
  const [viewingTrip, setViewingTrip] = useState<{
    brandSlug: string;
    tripSlug: string;
    seed: DiscoverTripRow | null;
  } | null>(null);
  const handleOpenTripFromDiscover = useCallback((seed: DiscoverTripRow): void => {
    setViewingTrip({ brandSlug: seed.brandSlug, tripSlug: seed.tripSlug, seed });
  }, []);
  const [totalUnreadBoardMessages, setTotalUnreadBoardMessages] =
    useState<number>(0);
  const [isCreatingSession, setIsCreatingSession] = useState<boolean>(false);
  const [showPaywall, setShowPaywall] = useState<boolean>(false);
  const { pendingReview, showReviewModal, dismissReview, deferScheduledPrompt, recheckPending } = usePostExperienceCheck();
  // #4381 — the request the single prompt RENDERS: it stays set after a cancel
  // or confirm until the prompt has natively dismissed, so the presented modal
  // is not unmounted mid-presentation and the expanded card re-presents only
  // after it. `voluntaryPromptPresentable` is false while an RN-Modal host (the
  // expanded card) still holds the iOS presentation slot.
  const voluntaryPlaceReview = usePlaceReviewDisplayRequest();
  const voluntaryPromptPresentable = usePlaceReviewPromptPresentable();
  const [attendanceClaimIntent, setAttendanceClaimIntent] =
    useState<AttendanceClaimIntent | null>(null);
  const [attendanceClaimVisible, setAttendanceClaimVisible] = useState(false);
  const [attendanceClaimInvalid, setAttendanceClaimInvalid] = useState(false);
  const [attendanceClaimPresentationPending, setAttendanceClaimPresentationPending] =
    useState(false);
  const beginAttendanceClaimPresentation = useCallback((): void => {
    // Suppress without clearing either review rail. Periodic and voluntary
    // targets may continue to update while the claim is open, then recover
    // normally as soon as the claim presentation closes.
    setAttendanceClaimPresentationPending(true);
  }, []);
  const closeAttendanceClaimPresentation = useCallback((): void => {
    setAttendanceClaimVisible(false);
    setAttendanceClaimPresentationPending(false);
  }, []);
  const attendanceClaimUserRef = useRef<string | null | undefined>(undefined);
  /**
   * #3524 — true while a DELIBERATE account handoff is in flight.
   *
   * A ref, not state, and read synchronously: the auth-change effect fires the
   * instant GoTrue drops the session, and an async SecureStore read would resolve
   * after that effect had already cleared the pending claim.
   *
   * Seeded from SecureStore on mount so the marker survives a cold start between
   * the sign-out and the new sign-in, and set by the sheet's own action before it
   * calls signOut.
   */
  const attendanceClaimHandoffActiveRef = useRef(false);
  /**
   * #3524 — WHEN the handoff started, so the flag can age out the way the
   * SecureStore marker does.
   *
   * The marker has a 30-minute TTL and deletes itself on a stale read. The ref
   * had no TTL at all: it was seeded once on mount and cleared in exactly one
   * place, so a flag set at 09:00 was still true at 17:00. Keeping the instant
   * beside the boolean lets the decision below apply the same 30 minutes
   * SYNCHRONOUSLY — an async SecureStore read there would resolve after the
   * auth effect had already decided, which is the whole reason this is a ref.
   */
  const attendanceClaimHandoffStartedAtRef = useRef<number | null>(null);
  /**
   * #3524 — THE ONE PLACE THAT ANSWERS "is a deliberate handoff in flight?".
   *
   * Both halves, together: the flag must be set, AND it must not have outlived
   * the marker's 30 minutes. Reading it disarms a stale flag, exactly as
   * `readAttendanceClaimHandoffMarker` deletes a stale marker, so the two
   * cannot drift apart.
   */
  const attendanceClaimHandoffLive = useCallback((): boolean => {
    const live = attendanceClaimHandoffIsLive(
      attendanceClaimHandoffActiveRef.current,
      attendanceClaimHandoffStartedAtRef.current,
      Date.now(),
      ATTENDANCE_CLAIM_HANDOFF_TTL_MS,
    );
    if (!live && attendanceClaimHandoffActiveRef.current) {
      // Aged out. Disarm both halves so the stale flag cannot answer again,
      // mirroring the stale-marker delete in readAttendanceClaimHandoffMarker.
      attendanceClaimHandoffActiveRef.current = false;
      attendanceClaimHandoffStartedAtRef.current = null;
      void clearAttendanceClaimHandoffMarker();
    }
    return live;
  }, []);
  /**
   * #3524 — the claim is over, whatever the outcome. Disarms the in-memory twin
   * of the marker the sheet just deleted. Without this the flag outlived the
   * claim for the rest of the app session and the NEXT, unrelated account
   * change preserved a pending claim it should have cleared — showing a
   * stranger's masked purchase address to whoever signed in next.
   */
  const attendanceClaimSettled = useCallback((): void => {
    attendanceClaimHandoffActiveRef.current = false;
    attendanceClaimHandoffStartedAtRef.current = null;
  }, []);
  /** Opens the sign-in screen with the email-code panel already expanded, so a
   * guest sent here by "that's not me" does not have to find it. */
  const [attendanceClaimWantsEmailSignIn, setAttendanceClaimWantsEmailSignIn] =
    useState(false);
  // #3682 Wave 2.5 — follow_invite OneLink → WelcomeScreen code step.
  const [followInviteWelcome, setFollowInviteWelcome] = useState<{
    brandName: string;
    email: string;
  } | null>(null);
  const [ticketClaim, setTicketClaim] = useState<PendingClaim | null>(null);
  const [ticketClaimResolving, setTicketClaimResolving] = useState(false);
  // #4490 W2-N33 — the noun the link carried, for "Opening your …".
  const [ticketClaimResolvingNoun, setTicketClaimResolvingNoun] = useState<ClaimNoun | null>(null);
  // #4473 — a signed-in account opened a /c link the sweep did not attach:
  // "Is this your ticket?" asks it to prove the purchase contact.
  const [linkLandedClaim, setLinkLandedClaim] = useState<PendingClaim | null>(null);
  const pendingClaimLoadGenerationRef = useRef(0);
  const [onboardingModeOverride, setOnboardingModeOverride] =
    useState<OnboardingMode | null>(null);
  const handledFinishSetupParamRef = useRef(false);
  const beginFinishSetup = useCallback((): void => {
    setOnboardingModeOverride("finish_setup");
    setShowOnboardingFlow(true);
  }, [setShowOnboardingFlow]);

  useEffect(() => {
    const value = Array.isArray(routeParams.finishSetup)
      ? routeParams.finishSetup[0]
      : routeParams.finishSetup;
    if (value !== "1" || handledFinishSetupParamRef.current) return;
    handledFinishSetupParamRef.current = true;
    beginFinishSetup();
    router.setParams({ finishSetup: undefined });
  }, [beginFinishSetup, routeParams.finishSetup]);

  // #4490 W2-N26 — the signed-out welcome checks the saved /c code before its
  // card shows (loadWelcomePendingClaim): a code an account carried, or one
  // whose purchase is gone or whose link expired, is forgotten; offline keeps
  // the last good copy (cached) and a foreground retries it. Nothing is read
  // until the session check has settled, so a signed-in account's code is
  // never judged by the signed-out rules during boot.
  const [welcomeClaimRetry, setWelcomeClaimRetry] = useState(0);
  const ticketClaimCachedRef = useRef(false);
  useEffect(() => {
    const generation = ++pendingClaimLoadGenerationRef.current;
    if (isAuthenticated) {
      ticketClaimCachedRef.current = false;
      setTicketClaim(null);
      setTicketClaimResolving(false);
      return;
    }
    if (isLoadingAuth) return;
    const background = welcomeClaimRetry > 0;
    if (!background) setTicketClaimResolving(true);
    const maxWait = setTimeout(() => {
      if (pendingClaimLoadGenerationRef.current === generation) {
        setTicketClaimResolving(false);
      }
    }, 2_000);
    void loadWelcomePendingClaim()
      .then(({ claim, cached }) => {
        if (pendingClaimLoadGenerationRef.current === generation) {
          ticketClaimCachedRef.current = cached && claim !== null;
          setTicketClaim(claim);
        }
      })
      .catch(() => {
        // Storage or network threw: keep whatever the screen shows.
      })
      .finally(() => {
        clearTimeout(maxWait);
        if (pendingClaimLoadGenerationRef.current === generation) {
          setTicketClaimResolving(false);
        }
      });
    return () => clearTimeout(maxWait);
  }, [isAuthenticated, isLoadingAuth, welcomeClaimRetry]);

  // #4490 W2-N26 — "keep it, show the card, retry later": a card shown from
  // the cached copy is checked again whenever the app comes back to the front.
  useEffect(() => {
    if (isAuthenticated) return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active" && ticketClaimCachedRef.current) {
        setWelcomeClaimRetry((count) => count + 1);
      }
    });
    return () => subscription.remove();
  }, [isAuthenticated]);

  // #4490 W2-N26 part 4 — "Use a different account" under the card: this
  // person is not the purchase's owner, so the code is forgotten and the
  // normal welcome stays.
  const dismissWelcomeTicketClaim = useCallback((): void => {
    pendingClaimLoadGenerationRef.current += 1;
    ticketClaimCachedRef.current = false;
    rememberWelcomeLinkedClaim(null);
    setTicketClaim(null);
    setTicketClaimResolving(false);
    void clearPendingClaimIntent();
  }, []);

  // #4490 N157 — the purchase the signed-out welcome showed, kept across the
  // sign-in so the found-purchase banner's View opens THAT one when the sweep
  // attaches several.
  // W2-N31: signing in REMOUNTS AppContent (SessionManagementProvider is keyed
  // on the user id, bottom of this file), so the claim lives in module memory
  // (rememberWelcomeLinkedClaim) and the signed-in instance reads it on mount.
  const [linkedBannerClaim, setLinkedBannerClaim] = useState<PendingClaim | null>(
    () => (isAuthenticated ? welcomeLinkedClaim() : null),
  );
  useEffect(() => {
    if (isAuthenticated) return;
    // Signed out: hold exactly what the card shows (null clears it).
    rememberWelcomeLinkedClaim(ticketClaim);
    setLinkedBannerClaim(null);
  }, [isAuthenticated, ticketClaim]);

  useEffect(() => {
    void readAttendanceClaimHandoffMarker().then((marker) => {
      attendanceClaimHandoffActiveRef.current = marker !== null;
      attendanceClaimHandoffStartedAtRef.current = marker?.startedAt ?? null;
      if (marker !== null) setAttendanceClaimWantsEmailSignIn(true);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;
    void (async () => {
      const {
        hydratePendingFollowInvite,
        subscribePendingFollowInvite,
        getPendingFollowInvite,
      } = await import("../src/services/pendingFollowInvite");
      await hydratePendingFollowInvite();
      const peek = async (): Promise<void> => {
        const pending = getPendingFollowInvite();
        if (!pending?.token || cancelled) return;
        try {
          const base = supabaseUrl.replace(/\/$/, "");
          const res = await fetch(
            `${base}/functions/v1/resolve-follow-invite?token=${encodeURIComponent(pending.token)}`,
            {
              headers: {
                apikey: getSupabaseFunctionHeaders().apikey,
              },
            },
          );
          if (!res.ok || cancelled) return;
          const body = (await res.json()) as {
            email?: string | null;
            brandName?: string;
            expired?: boolean;
          };
          if (body.expired || !body.email || !body.brandName) return;
          setFollowInviteWelcome({
            email: body.email,
            brandName: body.brandName,
          });
        } catch {
          /* peek is best-effort */
        }
      };
      unsub = subscribePendingFollowInvite(() => {
        void peek();
      });
      await peek();
    })();
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  // #3682 Wave 2.5 — after OTP/session, attach pending follow_invite once.
  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    let cancelled = false;
    void (async () => {
      const {
        getPendingFollowInvite,
        clearPendingFollowInvite,
        hydratePendingFollowInvite,
        setPendingFollowInvite,
      } = await import("../src/services/pendingFollowInvite");
      await hydratePendingFollowInvite();
      const pending = getPendingFollowInvite();
      if (!pending?.token || cancelled) return;
      try {
        const sessionEmail = (user.email ?? "").trim().toLowerCase();
        const base = supabaseUrl.replace(/\/$/, "");
        const peekRes = await fetch(
          `${base}/functions/v1/resolve-follow-invite?token=${encodeURIComponent(pending.token)}`,
          {
            headers: {
              apikey: getSupabaseFunctionHeaders().apikey,
            },
          },
        );
        if (!peekRes.ok || cancelled) return;
        const peek = (await peekRes.json()) as {
          email?: string | null;
          brandName?: string;
          emailMismatch?: boolean;
        };
        const invited = (peek.email ?? "").trim().toLowerCase();
        // O6 — invited email differs from this session: confirm before attach.
        if (
          invited.length > 0 &&
          sessionEmail.length > 0 &&
          invited !== sessionEmail
        ) {
          await setPendingFollowInvite({
            token: pending.token,
            email: invited,
            brandName: peek.brandName,
          });
          const ok = await new Promise<boolean>((resolve) => {
            Alert.alert(
              `Follow ${peek.brandName ?? "this brand"} on this account?`,
              `This invite was for ${invited}. You're signed in as ${sessionEmail}.`,
              [
                { text: "Not now", style: "cancel", onPress: () => resolve(false) },
                { text: "Follow here", onPress: () => resolve(true) },
              ],
              { cancelable: true, onDismiss: () => resolve(false) },
            );
          });
          if (!ok || cancelled) return;
        }
        const { supabase } = await import("../src/services/supabase");
        const { data, error } = await supabase.functions.invoke(
          "resolve-follow-invite",
          { body: { token: pending.token } },
        );
        if (error || cancelled) return;
        await clearPendingFollowInvite();
        setFollowInviteWelcome(null);
        const slug = (data as { brandSlug?: string } | null)?.brandSlug;
        if (slug) {
          router.push(`/b/${encodeURIComponent(slug)}` as never);
        }
      } catch (e) {
        console.warn("[follow_invite] post-auth attach failed:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, user?.id, user?.email]);

  // #4111 Wave D — beside the follow-invite attach: an email sign-in claims the
  // web enquiries and "Stay in the loop" sign-ups made with that address
  // (claim_brand_enquiries_for_user + claim_brand_subscriptions_for_user).
  // Once per account per session; failures are reported and retried.
  useEffect(() => {
    if (!isAuthenticated || !user?.id || !user?.email) return;
    void (async () => {
      const { runBrandContactClaimForSession } = await import(
        "../src/services/brandContactClaim"
      );
      await runBrandContactClaimForSession(user.id, user.email);
    })();
  }, [isAuthenticated, user?.id, user?.email]);

  // #4490 06-W4 fix 1 (W4-N4; spec 06 §13 item 5): a session that ended in the
  // middle of a venue checkout kept that checkout in memory. Signed in again
  // as the SAME account: back to the same venue tab (or Purchases booking),
  // where the sheet reopens on the same offer and step with the picks kept.
  // Another account: it is dropped, unseen. Never stored on the device.
  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    void (async () => {
      const { venueCheckoutRouteAfterSignIn } = await import(
        "../src/components/venueOffers/venueCheckoutResume"
      );
      const back = venueCheckoutRouteAfterSignIn(user.id);
      if (back !== null) router.push(back as never);
    })();
  }, [isAuthenticated, user?.id]);

  /**
   * #3524 — WHOSE ACCOUNT THE SHEET IS ABOUT TO USE.
   *
   * The email first, the E.164 phone when there is no email, and `null` when
   * neither resolves (the sheet then falls back to the old generic sentence
   * rather than rendering "Connect this ticket to null?").
   */
  const attendanceClaimSignedInIdentifier = useMemo<string | null>(() => {
    const email = user?.email?.trim();
    if (email) return email;
    const phone = user?.phone?.trim();
    return phone ? phone : null;
  }, [user?.email, user?.phone]);

  /**
   * #3524 — "that's not me / use a different account".
   *
   * THE REF IS SET SYNCHRONOUSLY, BEFORE ANY AWAIT. `handleSignOut` is async and
   * the GoTrue auth listener fires while it is still in flight; if the ref were
   * set after the await, the auth effect would have already taken the `"clear"`
   * branch and destroyed the pending claim. That is the whole bug this guards.
   *
   * The SecureStore marker is written by the sheet itself, immediately before it
   * calls this, so the preserve decision also survives a cold start between the
   * sign-out and the new sign-in.
   *
   * `handleSignOut` is the app's ONE sign-out path — it runs
   * `performPrivateAuthCleanup` (which is what `signOut({skipPrivateCleanup:
   * false})` composes to) and resets the shell's own UI state. Neither touches
   * SecureStore, so the pending claim and its marker survive.
   */
  const attendanceClaimUseDifferentAccount = useCallback((): void => {
    attendanceClaimHandoffActiveRef.current = true;
    attendanceClaimHandoffStartedAtRef.current = Date.now();
    setAttendanceClaimWantsEmailSignIn(true);
    closeAttendanceClaimPresentation();
    void handleSignOut();
  }, [closeAttendanceClaimPresentation, handleSignOut]);

  /**
   * #3524 — the signed-out arm's `Sign in`.
   *
   * It used to be wired to `closeAttendanceClaimPresentation` alone: a button
   * labelled "Sign in" that only dismissed the sheet. The sign-in surface is
   * already mounted underneath (AppContent renders `WelcomeScreen` whenever
   * `!isAuthenticated`), so reaching it means closing the sheet AND asking for
   * the email-code panel — which is the one method that can prove the purchase
   * address. Google and Apple stay exactly where they are, above it.
   */
  const attendanceClaimGoToSignIn = useCallback((): void => {
    setAttendanceClaimWantsEmailSignIn(true);
    closeAttendanceClaimPresentation();
  }, [closeAttendanceClaimPresentation]);

  /**
   * #3524 — route to the event's group chat after a successful claim.
   *
   * Uses the EXISTING `conversation` deep-link shape — `setDeepLinkParams({tab:
   * 'messages', conversationId, eventId})` then `setCurrentPage('connections')`
   * — rather than a second router. `deepLinkService` is untouched.
   *
   * Returns false instead of throwing when there is nothing to open, so the sheet
   * can say "you're connected, but we couldn't open the chat" and never make a
   * routing failure look like a claim failure.
   */
  const attendanceClaimOpenChat = useCallback(
    async (conversationId: string): Promise<boolean> => {
      if (!conversationId) return false;
      const params: Record<string, string> = {
        tab: "messages",
        conversationId,
      };
      const eventId = attendanceClaimIntent?.eventId;
      if (eventId) params.eventId = eventId;
      closeAttendanceClaimPresentation();
      setDeepLinkParams(params);
      setCurrentPage("connections");
      return true;
    },
    [
      attendanceClaimIntent?.eventId,
      closeAttendanceClaimPresentation,
      setCurrentPage,
      setDeepLinkParams,
    ],
  );
  // #4063 — one shared claim sweep owns sign-in, foreground throttling, cache
  // invalidation, and the actionable ticket-found banner. During onboarding the
  // result is cached for the ticket-first decision and the banner stays hidden.
  const {
    recheck: recheckClaims,
    bannerResult: ticketFoundBannerResult,
    dismissBanner: dismissTicketFoundBanner,
  } = useClaimRecheck({
    userId: user?.id,
    onboardingActive:
      showOnboardingFlow || profile?.has_completed_onboarding === false,
  });
  // #4490 W2-N27 — a /c link can arrive while the session check is still
  // running (cold start). Deciding "signed out" then would show the welcome
  // card to a signed-in person, or skip the signed-in sweep, so the handler
  // waits for the check to settle (bounded, never a hang).
  const authSettledRef = useRef(!isLoadingAuth);
  authSettledRef.current = !isLoadingAuth;
  const authSettleWaitersRef = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (isLoadingAuth) return;
    for (const resolve of authSettleWaitersRef.current.splice(0)) resolve();
  }, [isLoadingAuth]);
  const waitForAuthSettled = useCallback((): Promise<void> => {
    if (authSettledRef.current) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      authSettleWaitersRef.current.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }, []);
  // #4490 W2-N26 part 2 — onboarding (or a profile not loaded yet) keeps the
  // saved code for the ticket-first prefill; the app proper clears it.
  const pendingClaimOnboardingActive =
    !profile || showOnboardingFlow || profile.has_completed_onboarding !== true;
  const pendingClaimOnboardingActiveRef = useRef(pendingClaimOnboardingActive);
  pendingClaimOnboardingActiveRef.current = pendingClaimOnboardingActive;
  useEffect(() => {
    if (!user?.id) return;
    void settlePendingClaimForAccount(user.id, pendingClaimOnboardingActive);
  }, [user?.id, pendingClaimOnboardingActive]);

  const handleIncomingClaimCode = useCallback(
    (code: string, noun: ClaimNoun | null = null): void => {
      setTicketClaimResolvingNoun(noun);
      void (async () => {
        // #4508 1.16 — a /c/ code may be an RSVP guest link ("{Inviter} saved
        // you a spot"). Ask claim-link first; any status but not_found opens
        // the guest claim screen. A failed check falls through to the ticket
        // claim path below, which reports its own failure.
        try {
          const { resolveRsvpGuestLink } = await import("../src/services/rsvpGuestLinkService");
          const guest = await resolveRsvpGuestLink(code);
          if (guest.status !== "not_found") {
            const { rsvpGuestRoutePath } = await import("../src/utils/rsvpGuestClaim");
            // Signed out, the screen shows the invite and holds the code when
            // the person taps Get my pass (it reopens after sign-in).
            router.push(rsvpGuestRoutePath(code) as never);
            return;
          }
        } catch (e) {
          console.warn("[ClaimLink] RSVP guest check failed; trying the ticket claim", e);
        }
        const generation = ++pendingClaimLoadGenerationRef.current;
        await waitForAuthSettled();
        const accountAtOpen = userIdRef.current ?? null;
        let maxWait: ReturnType<typeof setTimeout> | null = null;
        if (!accountAtOpen) {
          // W2-N27: the welcome shows "Opening your pass…" while the link
          // resolves, never longer than the saved-code read allows.
          ticketClaimCachedRef.current = false;
          setTicketClaimResolving(true);
          maxWait = setTimeout(() => {
            if (pendingClaimLoadGenerationRef.current === generation) {
              setTicketClaimResolving(false);
            }
          }, 2_000);
        }
        try {
          await savePendingClaimCode(code, accountAtOpen);
          const resolution = await resolvePendingClaimCode(code);
          if (resolution.status === "redirect") {
            await clearPendingClaimIntent();
            if (pendingClaimLoadGenerationRef.current === generation) {
              setTicketClaim(null);
              setTicketClaimResolving(false);
            }
            await Linking.openURL(resolution.url);
            return;
          }
          if (resolution.status === "not_found") {
            // Mingla answered: no claimable purchase behind this code.
            await clearPendingClaimIntent();
          }
          if (resolution.status === "claim" && !userIdRef.current) {
            await cachePendingClaim(resolution.claim);
            if (pendingClaimLoadGenerationRef.current === generation) {
              setTicketClaim(resolution.claim);
              setTicketClaimResolving(false);
            }
            return;
          }
          if (pendingClaimLoadGenerationRef.current === generation) {
            setTicketClaimResolving(false);
          }
          const signedInUserId = userIdRef.current;
          if (signedInUserId) {
            const sweep = await recheckClaims("claim_link");
            // #4995: the account's own pass link opens the pass (a pending
            // RSVP opens its pending screen); "Is this your ticket?" is only
            // for a link that is not already this account's.
            const outcome = signedInClaimLinkOutcome(
              resolution.status === "claim" ? resolution.claim : null,
              sweep === null ? null : sweep.count,
            );
            if (pendingClaimLoadGenerationRef.current === generation) {
              if (outcome.action === "open") {
                router.push(outcome.path as never);
              } else if (outcome.action === "landed" && resolution.status === "claim") {
                setLinkLandedClaim(resolution.claim);
              }
            }
            // W2-N26 part 2: the sweep (success or idempotent repeat) has run
            // for this account; outside onboarding the code is done.
            await settlePendingClaimForAccount(
              signedInUserId,
              pendingClaimOnboardingActiveRef.current,
            );
          }
        } finally {
          if (maxWait) clearTimeout(maxWait);
        }
      })().catch((error) => {
        setTicketClaimResolving(false);
        console.warn("[ClaimLink] Failed to resolve incoming claim link", error);
      });
    },
    [recheckClaims, waitForAuthSettled],
  );
  useEffect(() => {
    const nextUserId = user?.id ?? null;
    const previousUserId = attendanceClaimUserRef.current;
    attendanceClaimUserRef.current = nextUserId;
    const authAction = attendanceClaimAuthAction(
      previousUserId,
      nextUserId,
      attendanceClaimIntent !== null,
      // #3524 — the marker is read SYNCHRONOUSLY from the ref that the sheet's
      // "use a different account" action set before calling signOut. A SecureStore
      // read here would be async and this effect would already have cleared the
      // claim by the time it resolved, which is precisely the bug.
      attendanceClaimHandoffLive(),
    );
    // #3524 — "preserve" performs NO state change. This flow caused the account
    // change, so the intent, the marker and the sheet are all left exactly as
    // they are; the following null -> new-user-id transition is an ordinary
    // "resume". The claim still cannot land on the new account unless that account
    // independently proves it owns the purchase email or phone. Two guards.
    if (authAction === "preserve") return;
    if (authAction === "clear") {
      void clearAttendanceClaimIntent();
      // #4490 W2-N20 — the /c link code this device saved belongs to the
      // account that just left: forget it too, so the signed-out welcome no
      // longer shows that purchase (title, date, masked email) or hides plain
      // email sign-up. A link opened BEFORE any account still survives an app
      // restart (no account change happens), and a deliberate "use a
      // different account" handoff takes "preserve" above, so it keeps it.
      // The generation bump drops a pending-claim read already in flight.
      void clearPendingClaimIntent().then(() => {
        pendingClaimLoadGenerationRef.current += 1;
        setTicketClaim(null);
        setTicketClaimResolving(false);
      });
      void clearAttendanceClaimHandoffMarker();
      attendanceClaimHandoffActiveRef.current = false;
      attendanceClaimHandoffStartedAtRef.current = null;
      setAttendanceClaimIntent(null);
      closeAttendanceClaimPresentation();
    } else if (authAction === "resume") {
      beginAttendanceClaimPresentation();
      setCurrentPage("home");
      setViewingTrip(null);
      setViewingFriendProfileId(null);
      setShowPaywall(false);
      setShowPreferences(false);
      setShowCollabPreferences(false);
      setShowAccountSettings(false);
      setShowShareModal(false);
      void new Promise<void>((resolve) => InteractionManager.runAfterInteractions(() => resolve()))
        .then(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
        .then(() => runAfterClosingWindowsGone(() => {
          setAttendanceClaimVisible(true);
          setAttendanceClaimPresentationPending(false);
        }));
    }
  }, [
    attendanceClaimIntent, setCurrentPage, setShowAccountSettings,
    setShowCollabPreferences, setShowPreferences, setShowShareModal,
    setViewingFriendProfileId, beginAttendanceClaimPresentation,
    closeAttendanceClaimPresentation, user?.id,
  ]);
  // ORCH-1080: session deep-link target removed. A session/collab notification
  // now lands in the session's GROUP CHAT (Messages tab) via the `session`
  // executor branch in deepLinkService (setDeepLinkParams({tab:'messages',
  // sessionId}) + setCurrentPage('connections')), where ConnectionsPage resolves
  // sessionId → group conversation and the in-chat CTA reaches the deck
  // (META-ORCH-0929: deck lives in CollabDeckSheet, not Home). The former
  // ORCH-1030 Home-landing session seam was a no-op and is deleted.
  const [pendingOpenDmUserId, setPendingOpenDmUserId] = useState<string | null>(null);
  const [pendingConnectionsPanel, setPendingConnectionsPanel] = useState<"friends" | "add" | "blocked" | null>(null);
  const [collabPreferencesTarget, setCollabPreferencesTarget] = useState<{
    sessionId: string;
    sessionName: string;
  } | null>(null);

  /**
   * #1687 — the VOLUNTARY entry into the SAME modal instance.
   *
   * `PostExperienceModal` is mounted exactly once, below, and must stay that way:
   * ORCH-1063 was a total app freeze caused by a second RN <Modal> instance being
   * unmounted mid-presentation. The deck's "Been here" control therefore does not
   * mount its own — it writes a request into `placeReviewRequestStore`, which this
   * mount reads and turns into the same modal's props.
   *
   * Precedence: a voluntary request wins while it is open. The scheduled prompt is
   * a locked full-screen modal, so the deck is unreachable while it is up; the
   * only overlap is the 3-second arming window after a pending review is found,
   * and a tap the user just made outranks a prompt that has not appeared yet. The
   * scheduled prompt re-arms on its own next check.
   */
  const voluntaryReviewTarget = useMemo(
    () =>
      voluntaryPlaceReview
        ? {
            cardId: voluntaryPlaceReview.cardId,
            placeName: voluntaryPlaceReview.placeName,
            placeAddress: voluntaryPlaceReview.placeAddress,
            placeCategory: voluntaryPlaceReview.placeCategory,
            placeImage: voluntaryPlaceReview.placeImage,
            placePoolId: voluntaryPlaceReview.placePoolId,
            googlePlaceId: voluntaryPlaceReview.googlePlaceId,
          }
        : null,
    [voluntaryPlaceReview],
  );
  const activeReviewTarget = voluntaryReviewTarget ?? pendingReview;
  // #4381 — safety net: a voluntary request that is never natively shown is
  // cancelled (whatever stepped aside comes back) and the user is told.
  useEffect(
    () =>
      watchPlaceReviewPresentation(() => {
        toastManager.error(i18n.t('modals:post_experience.open_failed_toast'));
      }),
    [],
  );
  const attendanceClaimSuppressesReview =
    attendanceClaimPresentationPending || attendanceClaimVisible;
  const reviewModalPolicy = attendanceClaimReviewModalPolicy(
    attendanceClaimSuppressesReview,
    activeReviewTarget !== null,
  );
  // #4832 (I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT): the review prompt is a
  // plain RN Modal mounted only while the policy renders a target. Submitting
  // (the target clears) or an attendance claim arriving (the policy stops
  // rendering) used to unmount it with its window up; it now stays mounted
  // with visible=false until the window has natively gone.
  const { value: retainedReviewTarget } = useRetainedWhilePresented(
    reviewModalPolicy.render ? activeReviewTarget : null,
    PLACE_REVIEW_SURFACE_ID,
  );
  const viewShotRef = useRef<any>(null);
  // V2: pending deep link from push notification received before auth
  const pendingDeepLinkRef = useRef<string | null>(null);
  // Ref that always holds the current user ID. Allows notification listeners
  // (registered once with [] deps) to read the latest auth state without
  // stale closures — setters from useState are stable, but derived values
  // like isAuthenticated are not.
  const userIdRef = useRef<string | undefined>(undefined);
  userIdRef.current = user?.id;
  // Issue #4261 — links opened before onboarding is done wait for it.
  const onboardedRef = useRef(false);
  onboardedRef.current = profile?.has_completed_onboarding === true;
  const groupJoinInFlightRef = useRef(false);
  const userEmailRef = useRef<string | undefined>(undefined);
  userEmailRef.current = user?.email?.trim().toLowerCase() || undefined;
  // Generation counter for refreshAllSessions() concurrency protection.
  // Declared here (top of component) so it persists stably across renders and is
  // visible to any future developer extracting refreshAllSessions to a custom hook.
  const refreshGenerationRef = useRef(0);

  // Initialize Mixpanel on mount + track cold open
  const lastActiveRef = useRef(Date.now());
  const receiveAttendanceClaimUrl = useCallback(async (url: string): Promise<boolean> => {
    if (!isAttendanceClaimUrl(url)) return false;
    const intent = parseAttendanceClaimUrl(url);
    if (intent !== null) await saveAttendanceClaimIntent(intent);
    setAttendanceClaimIntent(intent);
    setAttendanceClaimInvalid(intent === null);
    beginAttendanceClaimPresentation();
    setViewingTrip(null);
    setViewingFriendProfileId(null);
    setShowPaywall(false);
    setShowPreferences(false);
    setShowCollabPreferences(false);
    setShowAccountSettings(false);
    setShowShareModal(false);
    setCurrentPage("home");
    await new Promise<void>((resolve) => InteractionManager.runAfterInteractions(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    // #4969: the claim window opens once the windows closed above are really gone.
    await new Promise<void>((resolve) => runAfterClosingWindowsGone(() => {
      setAttendanceClaimVisible(true);
      setAttendanceClaimPresentationPending(false);
      resolve();
    }));
    return true;
  }, [
    setCurrentPage, setShowAccountSettings, setShowCollabPreferences,
    setShowPreferences, setShowShareModal, setViewingFriendProfileId,
    beginAttendanceClaimPresentation,
  ]);

  useEffect(() => {
    void readAttendanceClaimIntent().then((intent) => {
      if (!intent) return;
      setAttendanceClaimIntent(intent);
      beginAttendanceClaimPresentation();
      setCurrentPage("home");
      setViewingTrip(null);
      setViewingFriendProfileId(null);
      setShowPaywall(false);
      setShowPreferences(false);
      setShowCollabPreferences(false);
      setShowAccountSettings(false);
      setShowShareModal(false);
      void new Promise<void>((resolve) => InteractionManager.runAfterInteractions(() => resolve()))
        .then(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
        .then(() => {
          setAttendanceClaimVisible(true);
          setAttendanceClaimPresentationPending(false);
        });
    });
  }, [
    setCurrentPage, setShowAccountSettings, setShowCollabPreferences,
    setShowPreferences, setShowShareModal, setViewingFriendProfileId,
    beginAttendanceClaimPresentation,
  ]);

  useEffect(() => {
    mixpanelService.initialize().then(() => {
      mixpanelService.trackAppOpened({ source: 'cold' });
    });
    // META-ORCH-1187 — init PostHog alongside Mixpanel (idempotent; the root
    // provider also calls this). No-ops gracefully when the key is absent.
    // ORCH-1192 — fire the cold-start `app_opened` once init has resolved, so
    // the DAU/WAU/MAU + retention dashboards key on a real session event
    // (mirrors the mixpanel cold trackAppOpened above). capture() no-ops
    // gracefully when the key is absent / analytics is opted out.
    void postHogService.initialize().then(() => {
      postHogService.capture("app_opened", {
        cold_start: true,
        surface: "consumer_app",
      });
    });
  }, []);

  // ── RevenueCat ─────────────────────────────────────────────────────────────
  // Configure the SDK once at mount. Pass the Supabase user ID if already known
  // (persisted session on cold start) — avoids an anonymous → identified merge.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    configureRevenueCat(user?.id ?? null);
  }, []); // intentionally once

  // Log in / out of RevenueCat whenever the Supabase auth state changes.
  useEffect(() => {
    if (isLoadingAuth) return;
    if (user?.id) {
      loginRevenueCat(user.id).catch((err) =>
        console.warn("[RevenueCat] loginRevenueCat failed:", err)
      );
    } else {
      logoutRevenueCatIfIdentified().catch((err) =>
        console.warn("[RevenueCat] logoutRevenueCatIfIdentified failed:", err)
      );
    }
  }, [user?.id, isLoadingAuth]);

  // Keep React Query's CustomerInfo cache in sync with RC's real-time updates.
  useCustomerInfoListener();
  // ───────────────────────────────────────────────────────────────────────────

  // ── OneSignal ──────────────────────────────────────────────────────────────
  // Initialize SDK once at mount (does NOT request permission yet).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    initializeOneSignal();
  }, []); // intentionally once

  // Link device to user identity (no permission dialog).
  // Permission is deferred to after the coach mark tour (ORCH-0349).
  // Logout path: only fires after isLoadingAuth is false, to prevent
  // premature logout while auth is still resolving a cached session.
  useEffect(() => {
    if (user?.id) {
      console.log('[OneSignal] Calling loginToOneSignal for:', user.id);
      loginToOneSignal(user.id).catch((err) =>
        console.warn('[OneSignal] loginToOneSignal failed:', err)
      );
    } else if (!isLoadingAuth) {
      logoutOneSignal();
    }
  }, [user?.id, isLoadingAuth]);
  // ───────────────────────────────────────────────────────────────────────────

  // ── AppsFlyer ──────────────────────────────────────────────────────────────
  // Initialize once at mount with manualStart: true — SDK loads but does not
  // transmit until startAppsFlyer() is called. Transmission begins after the
  // coach mark tour completes (or is skipped) via permissionOrchestrator,
  // which fires the iOS ATT prompt first, then starts AppsFlyer with the
  // now-resolved IDFA state, then fires the OneSignal push permission prompt.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    initializeAppsFlyer();
    // ORCH-1318 — register the OneLink destination sink in the SAME effect that
    // owns initializeAppsFlyer, so the sink exists before the buffered-flush
    // (SPEC §A.4.3 / §B.3). The service resolves a FOUND OneLink payload to a
    // typed destination and forwards it here; dispatchOneLinkDestination routes
    // it to the ONE nav system that owns the target. The service never navigates.
    subscribeOneLinkDeepLink(dispatchOneLinkDestination);
  }, []); // intentionally once

  // Set the AppsFlyer customer user ID when the user signs in.
  // Fire af_complete_registration (first-time) or af_login (returning user).
  const afEventFiredRef = useRef(false);
  useEffect(() => {
    if (isLoadingAuth) return;
    if (user?.id) {
      setAppsFlyerUserId(user.id);
      registerAppsFlyerDevice(user.id);

      // Fire attribution event once per auth session.
      // #4238 W6-7: af_complete_registration once per user (persisted flag,
      // not once per app session), with the real provider as the method.
      if (!afEventFiredRef.current && profile) {
        afEventFiredRef.current = true;
        void logAppsFlyerAuthOutcome({
          userId: user.id,
          provider: (user as { app_metadata?: { provider?: unknown } }).app_metadata?.provider,
          completedOnboarding: profile.has_completed_onboarding === true,
          country: profile.country || '',
        });
      }
    } else {
      afEventFiredRef.current = false;
    }
  }, [user?.id, isLoadingAuth, profile]);

  // Issue #4261 — a personal invite link or group link opened before sign-up
  // runs once this account has finished onboarding (spec 5.2). Once per
  // signed-in account per app run; the claims are idempotent server-side.
  const heldLinksRunForRef = useRef<string | null>(null);
  useEffect(() => {
    const id = user?.id ?? null;
    if (!id || profile?.has_completed_onboarding !== true) return;
    if (heldLinksRunForRef.current === id) return;
    heldLinksRunForRef.current = id;
    void (async () => {
      await claimHeldFriendShare({ announce: true });
      await joinHeldGroupInvite();
    })().catch((e) => console.warn('[OneLink] held invite links failed:', e));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hoisted helpers read refs
  }, [user?.id, profile?.has_completed_onboarding]);

  // Issue #4261 — logout clears the held invite and group link tokens
  // (Constitution #6): the AsyncStorage copies go with the private-key sweep,
  // the in-memory copies go here, so the next account never inherits them.
  const heldLinksUserRef = useRef<string | null>(null);
  useEffect(() => {
    const id = user?.id ?? null;
    const previous = heldLinksUserRef.current;
    heldLinksUserRef.current = id;
    if (!previous || id) return;
    heldLinksRunForRef.current = null;
    void (async () => {
      const [{ clearPendingFriendInvite }, { clearPendingGroupInvite }] = await Promise.all([
        import("../src/services/pendingFriendInvite"),
        import("../src/services/pendingGroupInvite"),
      ]);
      await Promise.all([clearPendingFriendInvite(), clearPendingGroupInvite()]);
    })().catch((e) => console.warn('[OneLink] logout clear of held links failed:', e));
  }, [user?.id]);

  // Fire trial_expired_no_conversion once if trial lapsed without converting.
  useTrialExpiryTracking(user?.id);
  // ───────────────────────────────────────────────────────────────────────────

  // V2: Update user timezone on authentication for server-side quiet hours
  useEffect(() => {
    if (user?.id) {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      supabase
        .from('profiles')
        .update({ timezone })
        .eq('id', user.id)
        .then(() => {});
    }
  }, [user?.id]);

  // V2 Push notification listeners — server-synced notifications.
  // The server creates notification rows via triggers/edge functions.
  // Push payloads now include notificationId and deepLink.
  // Registered once on mount. Uses userIdRef for current auth state.
  useEffect(() => {
    // ORCH-1030: the push routing handlers — same NavigationHandlers shape as the
    // in-app `notificationHandlers`, including setDeepLinkParams +
    // setViewingFriendProfileId (previously absent here, which is why push
    // session/profile taps silently failed). All members are React-stable
    // setState setters, safe to capture in this mount-once effect closure.
    // ORCH-1080: the session-open handler was removed — session taps now route
    // to the group chat via setDeepLinkParams({tab:'messages', sessionId}).
    const pushNavigationHandlers: NavigationHandlers = {
      setCurrentPage: setCurrentPage as (page: string) => void,
      setViewingFriendProfileId: (id: string) => setViewingFriendProfileId(id),
      setShowPaywall: (show: boolean) => setShowPaywall(show),
      setDeepLinkParams: (params: Record<string, string>) => setDeepLinkParams(params),
      openRouterPath: (path: string) => router.push(path as never),
      handleClaimCode: handleIncomingClaimCode,
    };

    /**
     * V2 processNotification: handles push data from OneSignal.
     * Server already created the notification row — we just mark as read and navigate.
     */
    function processNotification(data: Record<string, unknown>) {
      if (!userIdRef.current) {
        // Stash the deep link for after auth.
        // ORCH-1030 F-13: ALSO persist to AsyncStorage (same key/shape as the OS
        // Linking path) so a tap that triggers a COLD launch survives the
        // auth+onboarding gate and replays at the onboarding-gated effect — the
        // in-memory ref alone is lost on a cold start. The paired_user_saved_card
        // synthetic URL is dropped: the typed profile/pairedDeck routes now handle
        // it from `data.deepLink` (or the type fallback) directly.
        const stashUrl = (data.deepLink as string | undefined) ?? null;
        if (stashUrl) {
          pendingDeepLinkRef.current = stashUrl;
          AsyncStorage.setItem(
            'mingla_deferred_deeplink',
            JSON.stringify({ url: stashUrl, ts: Date.now() })
          ).catch((err) => {
            console.warn('[processNotification] Failed to persist cold-start deep link:', err);
          });
        }
        return;
      }

      const notificationId = data.notificationId as string | undefined;
      const deepLink = data.deepLink as string | undefined;
      const actionId = data.actionId as string | undefined;

      // Handle push action buttons (Accept/Decline from system tray)
      if (actionId === 'accept') {
        handlePushAccept(data);
        return;
      }
      if (actionId === 'decline') {
        handlePushDecline(data);
        return;
      }

      // Mark as read + record click on server (fire-and-forget)
      if (notificationId) {
        supabase
          .from('notifications')
          .update({
            is_read: true,
            read_at: new Date().toISOString(),
            push_clicked: true,
            push_clicked_at: new Date().toISOString(),
          })
          .eq('id', notificationId)
          .then(() => {});
      }

      // Analytics: track which notification type drove re-engagement
      mixpanelService.track('Push Notification Clicked', {
        notification_type: (data.type as string) ?? 'unknown',
        notification_id: notificationId ?? 'unknown',
      });

      // ORCH-1030: ONE canonical pipeline, identical to the in-app sheet tap —
      // server deepLink first, typed fallback second. The paired_user_saved_card
      // push special-case is DELETED; `data.deepLink` (mingla://discover?paired=
      // true) routes to the paired deck, and the type fallback resolves a
      // profile target from actor_id when there is no deepLink. `setPendingSession
      // Open` + `setViewingFriendProfileId` are now wired so push session/profile
      // taps actually reach the container (previously missing — push session/
      // profile taps silently failed). `navigationTarget` (legacy NAV_TARGETS
      // string) is no longer needed — the typed fallback covers every type.
      const dest = (deepLink ? parseDeepLink(deepLink) : null)
        ?? typeFallbackDestination(data.type as string, data);
      executeDeepLink(dest, pushNavigationHandlers);
    }

    /**
     * Resolve entity ID from push data. Push payloads include the full
     * notification data JSONB plus `notificationId` and `type` added by
     * notify-dispatch. We check the type-specific key first, then fall
     * back to `relatedId` (always populated by notify-dispatch).
     */
    function resolveEntityId(data: Record<string, unknown>, ...keys: string[]): string {
      for (const key of keys) {
        const val = data[key];
        if (typeof val === 'string' && val) return val;
      }
      return '';
    }

    /** Handle push accept button (from system tray action) */
    async function handlePushAccept(data: Record<string, unknown>) {
      const type = data.type as string;
      const notificationId = data.notificationId as string | undefined;

      try {
        switch (type) {
          case 'friend_request_received': {
            const requestId = resolveEntityId(data, 'requestId', 'relatedId');
            if (requestId) {
              await supabase.rpc('accept_friend_request_atomic', {
                p_request_id: requestId,
              });
            }
            break;
          }
          case 'pair_request_received': {
            const requestId = resolveEntityId(data, 'requestId', 'relatedId');
            const { acceptPairRequest: acceptPairSvc } = await import('../src/services/pairingService');
            await acceptPairSvc(requestId);
            break;
          }
          case 'collaboration_invite_received': {
            const inviteId = resolveEntityId(data, 'inviteId', 'relatedId');
            const { acceptCollaborationInvite } = await import('../src/services/collaborationInviteService');
            await acceptCollaborationInvite({
              userId: userIdRef.current!,
              inviteId,
            });
            break;
          }
        }
        // Delete the notification after successful action
        if (notificationId) {
          await supabase.from('notifications').delete().eq('id', notificationId);
        }
      } catch (err) {
        console.warn('[processNotification] Push accept failed:', err);
      }
    }

    /** Handle push decline button (from system tray action) */
    async function handlePushDecline(data: Record<string, unknown>) {
      const type = data.type as string;
      const notificationId = data.notificationId as string | undefined;

      try {
        switch (type) {
          case 'friend_request_received': {
            const requestId = resolveEntityId(data, 'requestId', 'relatedId');
            if (requestId) {
              await supabase
                .from('friend_requests')
                .update({ status: 'declined' })
                .eq('id', requestId);
            }
            break;
          }
          case 'pair_request_received': {
            const requestId = resolveEntityId(data, 'requestId', 'relatedId');
            const { declinePairRequest: declinePairSvc } = await import('../src/services/pairingService');
            await declinePairSvc(requestId);
            break;
          }
          case 'collaboration_invite_received': {
            const inviteId = resolveEntityId(data, 'inviteId', 'relatedId');
            const { declineCollaborationInvite } = await import('../src/services/collaborationInviteService');
            await declineCollaborationInvite({
              userId: userIdRef.current!,
              inviteId,
            });
            break;
          }
        }
        if (notificationId) {
          await supabase.from('notifications').delete().eq('id', notificationId);
        }
      } catch (err) {
        console.warn('[processNotification] Push decline failed:', err);
      }
    }

    // ORCH-1030: the legacy `NAV_TARGETS` string→page fallback map is DELETED.
    // It was the third routing authority (alongside parseDeepLink and the in-app
    // special-cases) and could disagree with both. Its job is now done by the
    // typed `typeFallbackDestination(type, data)` in deepLinkService, which
    // returns the SAME `Destination` kinds the parser produces (so push, in-app,
    // and deferred replay can never diverge — I-NOTIF-FALLBACK-AGREES).

    // ORCH-0407: NO foreground listener registered. Without a listener, the
    // OneSignal native SDK auto-displays ALL push notifications in the system
    // tray, even when the app is foregrounded (RNOneSignal.java:380-382).
    //
    // Previously a foregroundWillDisplay listener was registered that called
    // prevent() on non-message types. This was a design choice (not a bug fix)
    // to avoid "double notification" (push banner + Realtime in-app). Removed
    // because: (1) the user wants the app to feel alive, (2) OneSignal SDK v5.3.3
    // has a timing bug where display() from JS arrives after the native callback
    // returns — making JS-controlled display impossible.
    //
    // If filtering is needed later, use Android notification channels (OS-level
    // control) instead of the SDK's broken foreground listener.
    //
    // History: added in f224813f (Notifications V2), removed in ORCH-0407.

    // Background/tap: user taps a push notification
    const removeClicked = onNotificationClicked((data) => {
      if (!data?.type) return;
      processNotification(data);
    });

    // ORCH-0448D: Foreground push handler — reacts to pushes while app is active.
    // Session-deleted pushes now display only; collab decks live in their group chat.
    // Uses refs to avoid stale closure over state.
    const removeForeground = onForegroundNotification((data, prevent, display) => {
      if (data.type === 'session_deleted') {
        display();
        return;
      }
      // All other notification types: show the system banner as normal
      display();
    });

    return () => {
      removeClicked();
      removeForeground();
    };
  }, []);

  // Load all sessions (including pending invites) on mount
  useEffect(() => {
    if (user?.id) {
      refreshAllSessions({ showLoading: true });
    }
  }, [user?.id]);

  // Debounce ref for Realtime-triggered refreshes.
  // Collapses rapid database events into a single refreshAllSessions() call.
  const realtimeRefreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Realtime subscription: keep the collaboration pill bar live.
  // Subscribes to three tables that cover all pill state changes:
  //   1. collaboration_sessions (created_by=userId) — user's own sessions: status change, name, archive
  //   2. session_participants (user_id=userId) — user added/removed/accepted in any session
  //   3. collaboration_invites (invited_user_id=userId) — invites received, accepted, declined
  //
  // On any event: debounce 500ms → refreshAllSessions() with generation protection.
  // The owner+epoch suffix is deliberate. Supabase removes channels
  // asynchronously and reuses an existing channel with the same topic. Auth
  // refreshes can therefore start the replacement effect while the prior
  // subscribed channel is still being removed. A lifecycle-scoped topic keeps
  // that overlap crash-safe while cleanup retires the exact prior channel.
  //
  // STALE CLOSURE CONTRACT — READ BEFORE MODIFYING:
  // refreshAllSessions is intentionally NOT in the dep array. It creates a new function
  // reference every render; adding it would tear down and rebuild the subscription on every
  // render, hammering the Supabase Realtime server. The closed-over version is safe ONLY as
  // long as refreshAllSessions reads user.id exclusively (not user.email, user.user_metadata,
  // or any other field that can change without user.id changing). If refreshAllSessions ever
  // needs other volatile user fields, either wrap it in useCallback (with user.id as its dep)
  // or migrate boardsSessions to React Query and call queryClient.invalidateQueries() instead.
  useEffect(() => {
    if (!user?.id) return;

    const userId = user.id;
    const channelEpoch = ++collaborationPillEpochRef.current;
    const channelName =
      `collaboration_pill_changes_${userId}:${collaborationPillOwnerRef.current}:${channelEpoch}`;

    const triggerDebouncedRefresh = () => {
      if (realtimeRefreshDebounceRef.current) {
        clearTimeout(realtimeRefreshDebounceRef.current);
      }
      realtimeRefreshDebounceRef.current = setTimeout(() => {
        realtimeRefreshDebounceRef.current = null;
        // refreshAllSessions is captured from the closure at subscription setup.
        // It is safe to call because user.id hasn't changed (effect dep hasn't changed).
        refreshAllSessions();
      }, 500);
    };

    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'collaboration_sessions',
          filter: `created_by=eq.${userId}`,
        },
        triggerDebouncedRefresh,
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'session_participants',
          filter: `user_id=eq.${userId}`,
        },
        triggerDebouncedRefresh,
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'collaboration_invites',
          filter: `invited_user_id=eq.${userId}`,
        },
        triggerDebouncedRefresh,
      )
      .subscribe();

    return () => {
      // Cancel any pending debounced refresh before tearing down the channel.
      // Without this, a lingering timeout could call refreshAllSessions()
      // after the subscription is gone (e.g., after user signs out).
      if (realtimeRefreshDebounceRef.current) {
        clearTimeout(realtimeRefreshDebounceRef.current);
        realtimeRefreshDebounceRef.current = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [user?.id]); // Re-subscribe only when userId changes (login/logout)

  // V2: Process pending deep link after auth resolves (warm-process login —
  // the user was signed out when the push arrived but did NOT cold-launch, so
  // the in-memory ref survived). ORCH-1030: routes through the ONE canonical
  // pipeline with the FULL handler set (setDeepLinkParams +
  // setViewingFriendProfileId included) so a deferred session/profile tap
  // reaches its container instead of silently no-op'ing. ORCH-1080: session taps
  // route to the group chat via setDeepLinkParams. The legacy ORCH-0435
  // paired→notificationId-lookup branch is removed: no producer emits
  // `notificationId` in the deepLink, and `mingla://discover?paired=true` now
  // parses to the typed `pairedDeck` Destination directly.
  useEffect(() => {
    if (user?.id && pendingDeepLinkRef.current) {
      const dest = parseDeepLink(pendingDeepLinkRef.current);
      executeDeepLink(dest, {
        setCurrentPage: setCurrentPage as (page: string) => void,
        setViewingFriendProfileId: (id: string) => setViewingFriendProfileId(id),
        setShowPaywall: (show: boolean) => setShowPaywall(show),
        setDeepLinkParams: (params: Record<string, string>) => setDeepLinkParams(params),
      openRouterPath: (path: string) => router.push(path as never),
      handleClaimCode: handleIncomingClaimCode,
      });
      pendingDeepLinkRef.current = null;
    }
  }, [user?.id]);

  // OTA update checker — checks on foreground resume, shows banner when ready. ORCH-0406.
  const { isUpdateReady, isDismissed, checkForUpdate, applyUpdate, dismissBanner } = useOtaUpdates();

  // Centralized foreground resume: auth-first sequence, aggressive Realtime remount,
  // query invalidation AFTER auth, refreshAllSessions gated on valid JWT.
  // See useForegroundRefresh for the full resume state machine. ORCH-0336.
  const { resumeCount, realtimeEpoch } = useForegroundRefresh(user?.id, () => {
    refreshAllSessions();
  }, checkForUpdate);

  // Sync i18n language from profile (handles cross-device language changes)
  useEffect(() => {
    if (profile?.preferred_language && profile.preferred_language !== i18n.language) {
      i18n.changeLanguage(profile.preferred_language)
      persistLanguage(profile.preferred_language)
    }
  }, [profile?.preferred_language])

  // Realtime subscriptions moved to <RealtimeSubscriptions /> component below,
  // keyed by realtimeEpoch for clean unmount/remount after long background.
  // Duplicate useSocialRealtime call removed here (was in both AppStateManager + here).
  // See ORCH-0336, ORCH-0337.

  // ── Prefetch friends list while user is idle on Home ──
  // After 3 seconds on Home, prefetch the friends list so the Connect tab
  // switch feels instant. The 3s delay avoids competing with deck card fetch
  // (highest-priority request). Failures are silently ignored — normal fetch
  // handles it on tab mount.
  // NOTE: Discover prefetch was removed because DiscoverScreen manages its own
  // state outside React Query — the prefetch data was never read.
  //
  // #1637 — a sentence used to follow here claiming the keep-warm cron took
  // care of edge-function warming on its own. It was FALSE for the whole time
  // it stood, and being false is exactly what made the problem invisible: it
  // read as coverage, so nobody checked. (It is not reproduced verbatim: a CI
  // gate now fails on that exact wording, however it is reflowed or recased.)
  // Warming is not automatic. The pg_cron job `keep-functions-warm` (*/5) calls
  // the `keep-warm` edge function, and the ONLY functions it warms are the ones
  // hardcoded in `FUNCTIONS_TO_WARM` in supabase/functions/keep-warm/index.ts.
  // Discover's two endpoints — `discover-merged-events` and `ticketmaster-events`
  // — were NOT in that list, so both were cold on every real Discover open
  // (1.5-4s isolate boot vs ~90-120ms warm; zero invocations logged in 24h).
  // They are in the list now.
  //
  // If you add an edge function to a cold-open path, add it to
  // supabase/functions/keep-warm/index.ts — nothing else warms it — and give it
  // a `warmPing` short-circuit so the ping does not answer 400. Coverage for
  // Discover's two is enforced by
  // .github/scripts/strict-grep/issue-1637-discover-keep-warm-coverage.mjs.
  //
  // This comment does NOT claim Discover is fast. Warming removes the server-side
  // cold start only; the client-side two-phase fetch that paints Ticketmaster
  // first and reshuffles Mingla events in later is untouched and still open on
  // #1637.
  useEffect(() => {
    if (currentPage !== 'home' || !user?.id) return;

    const prefetchTimer = setTimeout(() => {
      queryClient.prefetchQuery({
        queryKey: ['friends', 'list', user.id],
        queryFn: () => friendsService.fetchFriends(user.id),
        staleTime: 30_000, // 30s (matches useFriendsList)
      });
    }, 3000);

    return () => clearTimeout(prefetchTimer);
  }, [currentPage, user?.id]);

  // Process deferred deep links after auth + onboarding complete.
  // Links are deferred when they arrive while the user is unauthenticated (F-05).
  // Stale links (>24 hours old) are discarded to prevent confusing navigation.
  const hasProcessedDeferredLinkRef = useRef(false);
  // Reset the guard when user signs out so the next sign-in can process links.
  // AppContent is never unmounted, so the ref persists across auth transitions.
  useEffect(() => {
    if (!isAuthenticated) {
      hasProcessedDeferredLinkRef.current = false;
    }
  }, [isAuthenticated]);
  useEffect(() => {
    // #4814 (RC-4c): wait until the profile is loaded and onboarding is done,
    // so a saved link is not replayed (and deleted) before onboarding opens.
    if (!canReplayDeferredLink({ isAuthenticated, isLoadingAuth, showOnboardingFlow, profile })) return;
    if (hasProcessedDeferredLinkRef.current) return;
    hasProcessedDeferredLinkRef.current = true;

    AsyncStorage.getItem(DEFERRED_DEEPLINK_KEY).then(raw => {
      if (!raw) return;
      AsyncStorage.removeItem(DEFERRED_DEEPLINK_KEY);
      try {
        const parsed = JSON.parse(raw);
        const { url, ts } = parsed;
        // ORCH-1318 (SPEC §B.4) — a deferred OneLink ENTITY target is persisted
        // with a `router:true` marker + a leading-slash expo-route path (e.g.
        // `/e/brand/event`). deepLinkService.parseDeepLink returns null for those
        // paths (they belong to the expo-router file routes, a separate nav
        // system), so replaying them through handleDeepLink would silently drop
        // them. Route the marked target through router.push instead.
        const isRouterTarget = parsed.router === true;
        const ageMs = Date.now() - (ts ?? 0);
        const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
        if (ageMs > MAX_AGE_MS) {
          console.log('[DEEPLINK] Discarded stale deferred link:', url);
          return;
        }
        if (isRouterTarget && typeof url === 'string' && url.length > 0) {
          console.log('[DEEPLINK] Processing deferred entity route:', url);
          router.push(url as never);
          return;
        }
        console.log('[DEEPLINK] Processing deferred link:', url);
        handleDeepLink(url);
      } catch (e) {
        console.warn('[DEEPLINK] Failed to parse deferred link:', e);
      }
    });
  }, [isAuthenticated, isLoadingAuth, showOnboardingFlow, profile?.has_completed_onboarding]);

  // #4508 1.16 — an RSVP guest code held through install, sign-up and
  // onboarding reopens its claim screen once the person is in the app.
  useEffect(() => {
    if (!isAuthenticated || isLoadingAuth || showOnboardingFlow) return;
    let cancelled = false;
    void (async () => {
      try {
        const { takePendingRsvpGuest } = await import("../src/services/pendingRsvpGuest");
        const { rsvpGuestRoutePath } = await import("../src/utils/rsvpGuestClaim");
        const code = await takePendingRsvpGuest();
        if (code !== null && !cancelled) router.push(rsvpGuestRoutePath(code) as never);
      } catch (e) {
        console.warn("[DEEPLINK] held RSVP guest link failed", e);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, isLoadingAuth, showOnboardingFlow]);

  // #4541 — once signed in: reopen a form held through sign-in (R2.3
  // S-SIGNIN) and tell the server, at most daily, that this phone can open
  // the form screen (R2.11; a failure is ignored).
  useEffect(() => {
    if (!isAuthenticated || isLoadingAuth || showOnboardingFlow) return;
    let cancelled = false;
    void (async () => {
      try {
        const { takePendingFormRoute, reportFormCapabilityDaily } = await import("../src/components/forms/formsStartup");
        const { default: Constants } = await import("expo-constants");
        const path = await takePendingFormRoute();
        if (path !== null && !cancelled) router.push(path as never);
        await reportFormCapabilityDaily(Platform.OS, Constants.expoConfig?.version);
      } catch (e) {
        console.warn("[forms] signed-in startup skipped", e instanceof Error ? e.name : "unknown");
      }
    })();
    return () => { cancelled = true; };
  }, [isAuthenticated, isLoadingAuth, showOnboardingFlow]);

  // Get friends from useFriends hook for session creation
  const { friends: dbFriends, fetchFriends, loadFriendRequests, friendRequests } = useFriends();
  
  // Fetch friends when component mounts
  useEffect(() => {
    if (user) {
      fetchFriends();
    }
  }, [user, fetchFriends]);

  // Check for new incoming friend requests and fire notifications
  useEffect(() => {
    if (!user?.id || !isAuthenticated) return;

    const checkFriendRequests = async () => {
      try {
        await loadFriendRequests();
      } catch (error) {
        console.error("Error checking friend requests:", error);
      }
    };

    // Check immediately on mount
    checkFriendRequests();

    // Then check every 60 seconds
    const interval = setInterval(checkFriendRequests, 60000);
    return () => clearInterval(interval);
  }, [user?.id, isAuthenticated, loadFriendRequests]);

  // V2: Friend request notifications are now server-created.
  // The polling loop above (loadFriendRequests) still fetches request data
  // for the FriendRequestsModal, but we no longer create local notifications.
  // The server-side notification trigger handles it.

  // Check if user needs onboarding (for authenticated users)
  // Show onboarding if user is authenticated but hasn't completed onboarding
  const needsOnboarding =
    isAuthenticated &&
    user &&
    profile &&
    profile.has_completed_onboarding === false;

  // Email verification removed — all users are now OAuth (inherently verified)

  // ── ATT (App Tracking Transparency) — ORCH-1228 / ORCH-1257 / ORCH-1258 / ORCH-1313 ──
  // (Apple Guideline 2.1). Apple rejected build 29 because the reviewer could not
  // locate the ATT prompt: it previously fired ONLY after the coach-mark tour
  // completed/was skipped, and on the reviewer's iPad the tour never reached that
  // point. ORCH-1257 moved it earlier (post-onboarding). ORCH-1258 made ATT the
  // FIRST permission prompt the user sees, right after sign-in.
  //
  // ORCH-1313: ATT fires at first-open (anonymous) — do NOT auth-gate.
  // This effect was previously auth-gated (`if (!isAuthenticated || !user?.id) return`),
  // so an install that bounced before sign-up NEVER triggered ATT — which on iOS also
  // blocked startAppsFlyer() AND PostHog (both wait on whenAttResolved), making every
  // anonymous install invisible to attribution (ORCH-1313 G-1). It now fires ONCE at
  // cold app-open regardless of auth state (AppContent is mounted for anonymous users),
  // so every install is capturable. Identity still binds later on sign-in via the
  // separate effect above (setAppsFlyerUserId / registerAppsFlyerDevice on user?.id).
  //
  // ensureAttRequested() is AppState-`active` gated INTERNALLY (ORCH-1257): it waits
  // for the first foreground-`active` transition before issuing the prompt (iOS would
  // otherwise silently drop an off-`active` request). It is also single-flight — it
  // never double-prompts, and both the onboarding location step (which awaits
  // whenAttResolved) and requestPostTourPermissions() route through the same gate, so
  // the anonymous-first path and the post-onboarding path can never double-prompt or
  // double-start. On a previously-answered install iOS resolves it without showing the
  // dialog again. After ATT resolves we start AppsFlyer transmission with the now-final
  // IDFA state. PostHog awaits the same gate (whenAttResolved) before it initializes,
  // so no tracking SDK transmits before ATT — the ATT-before-tracking ordering Apple
  // requires. This is the FIRST of three separate system dialogs; iOS queues them one
  // at a time: ATT → location (onboarding) → notifications.
  const attFiredRef = useRef(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (attFiredRef.current) return;
    // ORCH-1313: fire once at first app-open for ANY session (anonymous included).
    attFiredRef.current = true;
    // ORCH-1260: hold ALL OneSignal In-App Messages until the ATT decision resolves,
    // then resume — so the ATT prompt is the SOLE first prompt at launch (a dashboard
    // IAM was auto-rendering on app-open and clustering with ATT). IAMs are paused at
    // OneSignal init; whenAttResolved() resolves once ATT has been requested (iOS) or
    // immediately on non-iOS (ATT is a no-op there), so IAMs are NEVER left permanently
    // paused — resume runs exactly once (attFiredRef gate) on BOTH iOS (after ATT is
    // answered) and non-iOS (right away). Fail-open: the ATT gate always resolves.
    whenAttResolved().then(() => resumeInAppMessages());
    ensureAttRequested()
      .then(() => {
        // Begin AppsFlyer transmission with the resolved IDFA state (idempotent).
        startAppsFlyer();
        // ORCH-1318 (SPEC §A.3) — Android-only: force the deferred onDeepLink
        // resolution pass AFTER startAppsFlyer, so it runs post-ATT with the
        // settled GAID state. No-op on iOS (AppDelegate hooks resolve there).
        triggerAndroidDeferredResolution();
      })
      .catch((err) => {
        console.warn("[ATT] ensureAttRequested failed:", err);
        // Even if ATT failed, AppsFlyer should still start (gate is open).
        startAppsFlyer();
        triggerAndroidDeferredResolution();
      });
    // ORCH-1313: intentionally-once at mount ([] deps) — no auth gate. attFiredRef +
    // ensureAttRequested single-flight + startAppsFlyer _started guard keep it idempotent.
  }, []);

  // #4517: returning user (onboarding already completed) who has never been asked
  // for notifications gets the gated request once per app session on reaching home,
  // after ATT. Users still in onboarding are asked by the onboarding onComplete call.
  // Single-flight inside requestReturningUserPushPermission shares its gate with that
  // call, so the two never double-prompt.
  useEffect(() => {
    if (!_hasHydrated || isLoadingAuth || !isAuthenticated || !user?.id) return;
    if (showOnboardingFlow || profile?.has_completed_onboarding !== true) return;
    requestReturningUserPushPermission().catch((e) =>
      console.warn('[AppContent] Returning-user push request failed:', e)
    );
  }, [_hasHydrated, isLoadingAuth, isAuthenticated, user?.id, showOnboardingFlow, profile?.has_completed_onboarding]);
  // ───────────────────────────────────────────────────────────────────────────

  // Structured navigation logging
  useEffect(() => {
    if (isLoadingAuth) {
      logger.nav('Screen: AuthLoading');
    } else if (!isAuthenticated) {
      logger.nav('Screen: WelcomeScreen (not authenticated)');
    } else if (showOnboardingFlow || needsOnboarding) {
      logger.nav('Screen: OnboardingFlow', { showOnboardingFlow, needsOnboarding, hasCompletedOnboarding: profile?.has_completed_onboarding });
    } else if (showPreferences) {
      logger.nav('Modal: PreferencesSheet');
    } else {
      logger.nav(`Page: ${currentPage}`, { userId: user?.id });
    }
  }, [
    currentPage,
    isAuthenticated,
    profile,
    isLoadingAuth,
    user,
    showOnboardingFlow,
    needsOnboarding,
    showPreferences,
  ]);

  // Track main screen visits in Mixpanel
  useEffect(() => {
    if (isAuthenticated && !isLoadingAuth && currentPage) {
      mixpanelService.trackScreenViewed(currentPage);
    }
  }, [currentPage, isAuthenticated, isLoadingAuth]);

  // #4226: one PostHog screen view per in-app screen (welcome, onboarding,
  // preferences, each page). Routes outside this file are tracked by
  // <RouteScreenTracker /> in app/_layout.tsx. Stable names, no personal data.
  useEffect(() => {
    postHogService.screen(
      screenNameForApp({
        isLoadingAuth,
        isAuthenticated,
        inOnboarding: Boolean(showOnboardingFlow || needsOnboarding),
        showPreferences: Boolean(showPreferences),
        currentPage: String(currentPage ?? ''),
      }),
    );
  }, [currentPage, isAuthenticated, isLoadingAuth, showOnboardingFlow, needsOnboarding, showPreferences]);

  // Identify user in Mixpanel once authenticated — sets user properties + super properties
  const signupFiredRef = useRef(false);
  const abandonedFiredRef = useRef(false);
  useEffect(() => {
    if (isAuthenticated && user?.id) {
      mixpanelService.trackLogin({
        id: user.id,
        email: user.email,
        provider: (user as any).app_metadata?.provider ?? "email",
        displayName: profile?.display_name ?? profile?.first_name ?? undefined,
        country: profile?.country ?? undefined,
        city: (profile as any)?.city ?? (profile as any)?.location ?? undefined,
        onboardingCompleted: profile?.has_completed_onboarding ?? false,
        friendsCount: dbFriends?.length ?? 0,
      });
      // META-ORCH-1187 — bind PostHog identity (distinct_id = Supabase user.id,
      // SC-7) at the SAME site Mixpanel identifies.
      postHogService.identify(user.id, {
        provider: (user as any).app_metadata?.provider ?? "email",
        onboarding_completed: profile?.has_completed_onboarding ?? false,
      });

      // Track Signup Completed for new users (not yet onboarded)
      if (!profile?.has_completed_onboarding && !signupFiredRef.current) {
        mixpanelService.trackSignupCompleted({
          method: (user as any).app_metadata?.provider ?? 'email',
          country: profile?.country ?? undefined,
        });
        // META-ORCH-1187 — signup conversion (event name identical to the
        // Mixpanel intent for a clean 1:1 retirement mapping later).
        postHogService.capture("signup_completed", {
          method: (user as any).app_metadata?.provider ?? "email",
          country: profile?.country ?? undefined,
        });
        const accountCreatedAt = Date.parse(user.created_at ?? "");
        if (Number.isFinite(accountCreatedAt) && Date.now() - accountCreatedAt < 30_000) {
          captureExplorerSearchOutcome("sign_up", {
            audience: "explorer",
            page_family: "explorer_pillar",
            action_state: "succeeded",
          });
        }
        signupFiredRef.current = true;
      }

      // Detect Onboarding Abandoned — user started onboarding before but hasn't completed
      if (!profile?.has_completed_onboarding && !abandonedFiredRef.current) {
        import("../src/utils/onboardingPersistence").then(({ loadOnboardingData }) => {
          loadOnboardingData().then((saved) => {
            if (saved && !abandonedFiredRef.current) {
              mixpanelService.track("Onboarding Abandoned", {
                last_step: (saved as any).step ?? "unknown",
              });
              abandonedFiredRef.current = true;
            }
          }).catch(() => {});
        }).catch(() => {});
      }
    }
  }, [isAuthenticated, user?.id, profile?.has_completed_onboarding]);

  // Consume the opaque installed-direct activation only after Mixpanel,
  // PostHog and AppsFlyer have been bound to the authenticated identity. The
  // subscription also covers an /s route that resolves after this effect ran.
  useEffect(() => {
    if (!isAuthenticated || isLoadingAuth || !user?.id) return;
    const consume = (): void => {
      void consumeContentShareAttributionAfterIdentity(AsyncStorage, (event, properties) => {
        mixpanelService.track(event, properties);
        logAppsFlyerEvent(event, properties);
      }).catch((error: unknown) => {
        console.warn('[ContentShare] Failed to consume identified activation:', error);
      });
    };
    consume();
    return subscribeContentShareAttributionWrites(consume);
  }, [isAuthenticated, isLoadingAuth, user?.id]);

  // Transform friends to Friend format for session creation
  // dbFriends from useFriends has: id, friend_user_id, username, display_name, first_name, last_name, avatar_url
  // ORCH-0679 Wave 2.7 RC-2: useMemo wrap — without it, the .map() rebuilt a fresh
  // array every render, busting HomePage memo on every parent re-render
  // (independent of TS-1.5 / handlers.X). Forensics audit confirmed this was the
  // second root cause of the post-Wave-2 render storm.
  const availableFriendsForSessions = useMemo<Friend[]>(
    () => (dbFriends || []).map((friend: any) => ({
      id: friend.friend_user_id || friend.id,
      name: friend.display_name ||
            (friend.first_name && friend.last_name ? `${friend.first_name} ${friend.last_name}` : null) ||
            friend.first_name ||
            friend.username ||
            'Unknown',
      username: friend.username,
      avatar: friend.avatar_url,
      status: 'offline' as const,
    })),
    [dbFriends]
  );

  // ORCH-1030: the single NavigationHandlers object shared by EVERY routing
  // call site — in-app sheet tap, OneSignal push tap, OS Linking, and the
  // deferred onboarding-gated replay. Threading one object guarantees in-app
  // and push produce identical navigation (kills the 3-authority drift).
  // All members are React-stable setState setters, so this memo never changes.
  const notificationHandlers = useMemo<NavigationHandlers>(() => ({
    setCurrentPage: setCurrentPage as (page: string) => void,
    setViewingFriendProfileId: (id: string) => setViewingFriendProfileId(id),
    setShowPaywall: (show: boolean) => setShowPaywall(show),
    setDeepLinkParams: (params: Record<string, string>) => setDeepLinkParams(params),
    openRouterPath: (path: string) => router.push(path as never),
    handleClaimCode: handleIncomingClaimCode,
  }), [
    handleIncomingClaimCode,
    setCurrentPage,
    setViewingFriendProfileId,
    setShowPaywall,
    setDeepLinkParams,
  ]);

  // ORCH-1341 P1-2 REWORK (META-ORCH-1337) — register the open-DM sink: the
  // ONE way deeply-nested components (the guest-list sheet's Message default)
  // open a DM thread from anywhere. NEVER via Linking.openURL — `mingla://` is
  // not a registered scheme (app.json scheme is com.mingla.app.v2, so iOS
  // rejects it with "Unable to open URL") and `chat` has no expo-router file
  // route (a raw scheme open lands on "Unmatched Route"). The sink rides the
  // PROVEN Discover-map Message rail (handleOpenChatWithUserFromDiscover
  // below: setPendingOpenDmUserId + page 'connections' → ConnectionsPage
  // opens MessageInterface same-frame with a cold-start DB fallback) — NOT
  // the conversation-id deepLinkParams rail, which runtime-proof showed lands
  // a just-ensured, message-less DM on the Messages LIST (the ORCH-1080
  // unresolvable-conversation fallback), not the thread. A pushed expo-router
  // file route (/e, /t, /exp, /b) sits ABOVE this shell in the stack, so pop
  // back to it first (dismissAll → the stack root = this index). Mirrors the
  // ORCH-1318 OneLink sink registration.
  useEffect(() => {
    registerOpenDirectMessageSink((userId: string): void => {
      try {
        if (router.canGoBack()) {
          router.dismissAll();
        }
      } catch (e) {
        console.warn("[DEEPLINK] open-DM sink route pop failed:", e);
      }
      setPendingOpenDmUserId(userId);
      setCurrentPage("connections");
    });
    // All closure deps are React-stable setState setters — register once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // #4111 Wave D — a pushed route (brand page, message sheet) opens a shell
  // page (Likes → Calendar for "Can't find my tickets"). Same pop-then-execute
  // rail as the open-DM sink above, through the ONE deep-link executor.
  const notificationHandlersRef = useRef<NavigationHandlers | null>(null);
  notificationHandlersRef.current = notificationHandlers;
  useEffect(() => {
    registerShellDestinationSink((dest) => {
      try {
        if (router.canGoBack()) {
          router.dismissAll();
        }
      } catch (e) {
        console.warn("[DEEPLINK] shell-destination sink route pop failed:", e);
      }
      const handlers = notificationHandlersRef.current;
      if (handlers !== null) executeDeepLink(dest, handlers);
    });
    return () => registerShellDestinationSink(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ORCH-1080: the former ORCH-1030 Home-landing session effect is
  // deleted. Session/collab notifications now route to the session's group chat
  // (Messages tab) via deepLinkService's `session` executor branch; the deck is
  // reached via the in-chat CTA (META-ORCH-0929). No Home seam remains.

  // Handle notification tap → navigate to the relevant page (V2: ServerNotification)
  // ORCH-0679 Wave 2.5: useCallback-wrapped — all closure deps are setState
  // setters (React-stable) so identity is permanently stable.
  const handleNotificationNavigate = useCallback((notification: ServerNotification) => {
    const deepLink = notification.data?.deepLink as string | undefined;
    logger.action('Notification tapped', { type: notification.type, deepLink });

    // ORCH-1030: ONE canonical pipeline — server deepLink first, typed
    // fallback second. The legacy in-app special-cases (paired_user_*,
    // holiday_reminder, friend_request_*, pair_request_*, direct_message_*)
    // and the collaboration_/session_ → Connections misroute (F-01) are
    // DELETED; their targets are expressed as parser routes / typed-fallback
    // Destinations so the server link is genuinely canonical and the in-app
    // path can never disagree with the push path.
    //
    // `notification.data` carries the entity ids (sessionId, conversationId,
    // actor_id, …). Fold actor_id into the fallback data so the typed fallback
    // can resolve a paired/DM/profile target when there is no deepLink.
    const fallbackData: Record<string, unknown> = {
      ...(notification.data ?? {}),
      ...(notification.actor_id ? { actor_id: notification.actor_id } : {}),
    };
    const dest = (deepLink ? parseDeepLink(deepLink) : null)
      ?? typeFallbackDestination(notification.type, fallbackData);
    executeDeepLink(dest, notificationHandlers);
  }, [notificationHandlers]);

  // Helper function to refresh all sessions (active + pending)
  // ORCH-0679 Wave 2A: useCallback-wrapped so its identity is stable across renders.
  // Without this, every parent re-render rebuilds this fn → all consumers (HomePage,
  // ConnectionsPage props) see a new ref → memo barriers bust → render storm.
  const refreshAllSessions = useCallback(async (options?: { showLoading?: boolean }) => {
    if (!user?.id) {
      setIsLoadingBoards(false);
      return;
    }

    // Increment generation. If two calls race, only the latest-starting one
    // will find its generation still current when it finishes.
    const generation = ++refreshGenerationRef.current;

    // Only show loading indicator on explicit request (e.g., initial mount,
    // user-triggered actions). Foreground resume should NOT flash a loading
    // state over cached data — cached pills remain visible while refreshing.
    if (options?.showLoading) {
      setIsLoadingBoards(true);
    }
    // Always clear board-session dedupe before fetching. Realtime-driven refreshes
    // call refreshAllSessions() without showLoading; if we skipped invalidation,
    // fetchUserBoardSessions could return a stale list for up to 5s (e.g. after
    // accepting a collab invite from the notification modal).
    BoardSessionService.invalidateBoardSessionCache();
    try {
      // Fetch all session types in parallel for better performance
      const [activeBoards, createdResult, invitedResult] = await Promise.all([
        BoardSessionService.fetchUserBoardSessions(user.id),
        supabase
          .from('collaboration_sessions')
          .select('*, session_participants(user_id, has_accepted)')
          .eq('created_by', user.id)
          .eq('status', 'pending'),
        supabase
          .from('collaboration_invites')
          .select(`
            session_id,
            inviter_id,
            status,
            collaboration_sessions!inner(id, name, status, created_by, created_at)
          `)
          .eq('invited_user_id', user.id)
          .eq('status', 'pending')
          .eq('pending_friendship', false),
      ]);

      // Discard this result if a newer call has already started.
      // This prevents a slow network from causing stale data to overwrite fresh data.
      if (generation !== refreshGenerationRef.current) {
        return;
      }

      const createdPendingSessions = createdResult.data;
      const invitedSessions = invitedResult.data;

      // ORCH-0437: Fetch profiles for pending session participants so the invite
      // modal can show names and acceptance status.
      const allPendingParticipantIds = new Set<string>();
      for (const s of (createdPendingSessions || [])) {
        for (const p of (s.session_participants || [])) {
          if (p.user_id !== user.id) allPendingParticipantIds.add(p.user_id);
        }
      }
      let pendingParticipantProfiles: Record<string, any> = {};
      if (allPendingParticipantIds.size > 0) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('id, first_name, last_name, username, avatar_url')
          .in('id', Array.from(allPendingParticipantIds));
        for (const p of (profiles || [])) {
          pendingParticipantProfiles[p.id] = p;
        }
      }

      // Transform pending created sessions
      // Only include sessions where the user is actually a participant (prevents ghost sessions
      // from failed creation attempts from appearing as duplicate pills)
      const pendingCreatedSessions = (createdPendingSessions || [])
        .filter((s: any) =>
          (s.session_participants || []).some((p: any) => p.user_id === user.id)
        )
        .map((s: any) => {
          const participantsWithProfiles = (s.session_participants || [])
            .filter((p: any) => p.user_id !== user.id)
            .map((p: any) => {
              const profile = pendingParticipantProfiles[p.user_id];
              const name = profile
                ? (profile.first_name && profile.last_name
                    ? `${profile.first_name} ${profile.last_name}`
                    : profile.first_name || profile.username || 'Invited')
                : 'Invited';
              return {
                user_id: p.user_id,
                id: p.user_id,
                name,
                avatar_url: profile?.avatar_url,
                has_accepted: p.has_accepted,
              };
            });

          return {
            id: s.id,
            name: s.name,
            status: s.status,
            creatorId: s.created_by,
            created_by: s.created_by,
            participants: participantsWithProfiles,
            createdAt: s.created_at,
          };
        });

      // Fetch inviter profiles for invited sessions.
      // Note: the Supabase query above already filters by status='pending', so the
      // null-guard (|| []) is the only defence needed here — no redundant .filter().
      const invitedSessionsList = invitedSessions || [];
      // filter(Boolean) guards against corrupt rows where inviter_id is null —
      // prevents SQL `WHERE id IN (null)` which silently matches nothing.
      const inviterIds = [...new Set(
        invitedSessionsList
          .map((inv: any) => inv.inviter_id)
          .filter(Boolean)
      )];

      let inviterProfiles: any[] = [];
      if (inviterIds.length > 0) {
        const { data: profiles } = await supabase
          .from('profiles')
          .select('id, username, first_name, last_name, avatar_url')
          .in('id', inviterIds);
        inviterProfiles = profiles || [];
      }

      // Check generation again after the second round of async work.
      // A Realtime event could have fired during the inviter profile fetch.
      if (generation !== refreshGenerationRef.current) {
        return;
      }

      // Helper to get inviter profile name
      const getInviterName = (inviterId: string | undefined) => {
        const profile = inviterProfiles.find((p: any) => p.id === inviterId);
        if (!profile) return 'Someone';
        if (profile.first_name && profile.last_name) {
          return `${profile.first_name} ${profile.last_name}`;
        }
        return profile.first_name || profile.username || 'Someone';
      };

      // Transform pending/accepted invited sessions with inviter profile
      // Show as grey pills only if the user hasn't accepted yet (status = 'pending')
      // Once accepted, they will appear in activeBoards instead
      const pendingInvitedSessions = invitedSessionsList
        .map((inv: any) => {
          const inviterId = inv.inviter_id;
          const inviterProfile = inviterProfiles.find((p: any) => p.id === inviterId);
          const inviterName = getInviterName(inviterId);

          return {
            id: inv.collaboration_sessions.id,
            name: inv.collaboration_sessions.name,
            status: 'pending',
            creatorId: inv.collaboration_sessions.created_by,
            created_by: inv.collaboration_sessions.created_by,
            invitedBy: inviterId,
            inviterProfile: {
              id: inviterId,
              name: inviterName,
              username: inviterProfile?.username,
              avatar: inviterProfile?.avatar_url,
            },
            createdAt: inv.collaboration_sessions.created_at,
          };
        });

      // Combine and deduplicate by id.
      // ORCH-0437: pendingCreatedSessions and pendingInvitedSessions come FIRST so their
      // status='pending' wins dedup over activeBoards (which maps pending→active).
      // Without this, the creator's pending session appears as 'active' and can be opened
      // before any invitee has accepted.
      const allSessions = [...pendingCreatedSessions, ...pendingInvitedSessions, ...activeBoards];
      const uniqueSessions = allSessions.reduce((acc: any[], session: any) => {
        if (!acc.find((s: any) => s.id === session.id)) {
          acc.push(session);
        }
        return acc;
      }, []);

      // ORCH-0666: enrich each session with `pendingInviteeIds` — the friend IDs
      // for whom the current user has outstanding pending invites. AddToBoardModal
      // uses this to filter out friends who already have a pending invite to a
      // given session (CF-2 close — pre-flight idempotency UX).
      // Caller-scoped only (current user is the inviter); cross-user pending
      // invitees are not surfaced — the RPC's `already_invited` outcome handles
      // those cases gracefully at confirm time.
      let pendingByInviter: { session_id: string; invited_user_id: string }[] = [];
      try {
        const { data: pendingRows } = await supabase
          .from('collaboration_invites')
          .select('session_id, invited_user_id')
          .eq('inviter_id', user.id)
          .eq('status', 'pending');
        pendingByInviter = pendingRows || [];
      } catch (e) {
        // Non-fatal — filter just becomes a no-op.
        console.warn('[refreshAllSessions] pendingInviteeIds fetch failed:', e);
      }
      const pendingMap = new Map<string, string[]>();
      for (const row of pendingByInviter) {
        const list = pendingMap.get(row.session_id) ?? [];
        list.push(row.invited_user_id);
        pendingMap.set(row.session_id, list);
      }
      const enriched = uniqueSessions.map((s: any) => ({
        ...s,
        pendingInviteeIds: pendingMap.get(s.id) ?? [],
      }));

      updateBoardsSessions(enriched);
    } finally {
      // Only clear loading if this is still the current generation.
      // If a newer call took over, it will clear loading when it finishes.
      if (generation === refreshGenerationRef.current) {
        setIsLoadingBoards(false);
      }
    }
  }, [user?.id, updateBoardsSessions, setIsLoadingBoards]);

  // ORCH-0679 Wave 2.5: useCallback-wrapped. Body uses handlers.handleModeChange
  // via handlersRef.current; refreshAllSessions is already useCallback-wrapped
  // from Wave 2A. Other deps are setState setters (React-stable) and user?.id.
  const handleCreateGroupChat = useCallback(async (sessionName: string, selectedFriends: Friend[] = [], phoneInvitees?: { phoneE164: string }[]) => {
    if (!user?.id) throw new Error('You must be signed in to create a group chat.');
    logger.action('Create session pressed', { name: sessionName, friendCount: selectedFriends.length });
    setIsCreatingSession(true);
    let createdSessionId: string | null = null;
    try {
      // Issue #4435: one server call creates a live group with its board, the
      // creator and every picked friend as accepted members (15 cap, friends
      // only, blocks skipped). No client inserts, no duplicate-name refusal and
      // no ghost cleanup: the server writes all of it or nothing.
      const { createGroupChat } = await import('../src/services/groupChatService');
      const created = await createGroupChat(sessionName, selectedFriends.map((friend) => friend.id));
      createdSessionId = created.sessionId;
      const session = { id: created.sessionId };
      const successfulInvites = created.added.length;
      // Issue #4435 (Q3): the friends the server actually added get one push.
      const creatorProfile = useAppStore.getState().profile;
      const { notifyAddedToGroup } = await import('../src/services/boardNotificationService');
      notifyAddedToGroup({
        sessionId: created.sessionId,
        sessionName,
        actorId: user.id,
        actorFirstName: creatorProfile?.first_name || creatorProfile?.display_name || '',
        addedUserIds: created.added,
      });

      // Process phone invitees — tie pending invites to this session
      if (createdSessionId && phoneInvitees && phoneInvitees.length > 0) {
        const { createPendingSessionInvite } = await import('../src/services/phoneLookupService');
        for (const invitee of phoneInvitees) {
          try {
            await createPendingSessionInvite(createdSessionId, user.id, invitee.phoneE164);
          } catch (inviteErr) {
            console.error('Error creating pending session invite for', invitee.phoneE164, inviteErr);
            // Non-fatal — don't fail session creation for this
          }
        }
      }

      // Refresh all sessions (active + pending)
      await refreshAllSessions({ showLoading: true });

      const conversation = { id: created.conversationId };

      // Show success toast
      const friendCount = selectedFriends.length;
      const message = friendCount > 0
        ? `"${sessionName}" is live. ${successfulInvites} friend${successfulInvites === 1 ? ' is' : 's are'} in.`
        : `"${sessionName}" is live.`;
      toastManager.success(message);
      captureExplorerSearchOutcome("plan_created", {
        audience: "explorer",
        page_family: "explorer_pillar",
        action_state: "succeeded",
        content_kind: "plan",
      });

      return { conversationId: conversation.id, sessionId: session.id };
    } catch (error) {
      console.error('Error creating session:', error);
      const code = error instanceof Error ? error.message : '';
      toastManager.error(code === 'conflict_group_full'
        ? 'A group holds up to 15 people. Pick fewer friends.'
        : "Couldn't create the group. Nothing was created. Try again.");
      throw error;
    } finally {
      setIsCreatingSession(false);
    }
  }, [user?.id, refreshAllSessions, setIsCreatingSession]);

  const handleAcceptInvite = useCallback(async (sessionId: string, inviteId?: string) => {
    if (!user?.id) return;
    logger.action('Accept invite pressed', { sessionId });
    try {
      const { acceptCollaborationInvite } = await import('../src/services/collaborationInviteService');
      const result = await acceptCollaborationInvite({ userId: user.id, sessionId, inviteId });

      if (!result.success) {
        toastManager.error(result.error ?? 'Failed to accept invite.');
        return;
      }

      await dismissCollaborationInviteNotifications(user.id, queryClient, {
        sessionId: result.sessionId,
        inviteId: result.inviteId || undefined,
      });

      // Refresh all sessions so the pill bar reflects the new active session
      await refreshAllSessions({ showLoading: true });
      toastManager.success(`Joined "${result.sessionName}" successfully!`);
    } catch (error) {
      console.error('Error accepting invite:', error);
      toastManager.error('Failed to accept invite.');
    }
  }, [user?.id, queryClient, refreshAllSessions]);

  // ORCH-0679 Wave 2.5: useCallback-wrapped.
  const handleDeclineInvite = useCallback(async (sessionId: string, inviteId?: string) => {
    if (!user?.id) return;
    logger.action('Decline invite pressed', { sessionId });
    try {
      const { declineCollaborationInvite } = await import('../src/services/collaborationInviteService');
      const result = await declineCollaborationInvite({ userId: user.id, sessionId, inviteId });

      if (!result.success) {
        toastManager.error(result.error ?? 'Failed to decline invite.');
        return;
      }

      if (result.sessionId) {
        await dismissCollaborationInviteNotifications(user.id, queryClient, {
          sessionId: result.sessionId,
          inviteId: result.inviteId,
        });
      }

      // Refresh all sessions so the pill bar removes the declined invite
      await refreshAllSessions({ showLoading: true });
      toastManager.success('Invite declined.');
    } catch (error) {
      console.error('Error declining invite:', error);
      toastManager.error('Failed to decline invite.');
    }
  }, [user?.id, queryClient, refreshAllSessions]);

  // Handle deep links for OAuth callback + Stripe redirect-flow completion.
  // ORCH-0837: route incoming URLs to Stripe's handleURLCallback FIRST so any
  // Stripe redirect-flow payment method (Apple Pay return, 3DS return, future
  // re-enabled Klarna/Affirm/Cash App/etc.) can complete properly. Stripe's
  // handleURLCallback returns `true` if it consumed the URL — in that case
  // we DO NOT fall through to handleDeepLink. If it returns `false`, the URL
  // is a Mingla deep link (OAuth, invite, etc.) and goes to the existing
  // handler. The Stripe callback URL is `com.mingla.app.v2://stripe-redirect`
  // per nativeCheckoutFlow.ts; OAuth uses paths under `auth/callback`;
  // invites use `/invite/...`. The three are non-overlapping.
  // The try/catch around handleURLCallback preserves the OAuth/invite flow
  // if any future Stripe SDK regression causes it to throw (Constitution #3:
  // no silent failures — the catch logs and falls through, never swallows).
  // Invariant: I-PROPOSED-STRIPE-CALLBACK-WIRED.
  useEffect(() => {
    // Handle initial URL (if app was opened via deep link)
    Linking.getInitialURL().then(async (url) => {
      if (!url) return;
      if (await receiveAttendanceClaimUrl(url)) return;
      try {
        const handledByStripe = await handleURLCallback(url);
        if (!handledByStripe) {
          handleDeepLink(url, { routerOpened: routerServesLink(url) });
        }
      } catch (err) {
        console.warn('[Deeplink] handleURLCallback threw; falling back to handleDeepLink', err);
        handleDeepLink(url, { routerOpened: routerServesLink(url) });
      }
    });

    // Listen for deep links while app is running
    const subscription = Linking.addEventListener("url", async (event) => {
      if (await receiveAttendanceClaimUrl(event.url)) return;
      try {
        const handledByStripe = await handleURLCallback(event.url);
        if (!handledByStripe) {
          handleDeepLink(event.url, { routerOpened: routerServesLink(event.url) });
        }
      } catch (err) {
        console.warn('[Deeplink] handleURLCallback threw; falling back to handleDeepLink', err);
        handleDeepLink(event.url, { routerOpened: routerServesLink(event.url) });
      }
    });

    return () => {
      subscription.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receiveAttendanceClaimUrl]);

  // #4508: `opts.routerOpened` = expo-router serves this exact OS link (+native-intent).
  // W2-N32 (#4490): only the OS link paths pass `opts`, so its presence is the
  // `source` "os" (the OS handed this URL to the app: initial URL or "url"
  // event); a replay (deferred link after sign-in) passes none.
  const handleDeepLink = async (url: string, opts?: { routerOpened?: boolean }) => {
    const source: "os" | "replay" = opts === undefined ? "replay" : "os";
    console.log("Deep link received:", url);

    // #4508 — expo-router already opened a served route for this OS link
    // (+native-intent); pushing it again stacked a second copy.
    if (shellSkipsRouterLink(parseDeepLink(url), opts?.routerOpened === true)) return;

    // OAuth callbacks MUST run immediately — they ARE the auth flow.
    // All other deep links: if the user isn't authenticated, defer to
    // AsyncStorage and process after login completes. This prevents
    // invite/navigation links from being silently discarded.
    const isOAuthCallback = url.includes("auth/callback");
    // #4490 W2-N27 — a claim link (`com.mingla.app.v2://c/<code>` or
    // `https://usemingla.com/c/<code>`, cold or warm) is the sign-in path
    // itself, so it is never deferred: the signed-out welcome shows THAT
    // purchase at once, and a signed-in account runs the claim sweep.
    // handleIncomingClaimCode reads the live session after it settles, so the
    // stale `user` of this closure cannot misroute it.
    const claimLinkCode = isOAuthCallback ? null : pendingClaimCodeFromUrl(url);
    if (claimLinkCode && !userIdRef.current) {
      handleIncomingClaimCode(claimLinkCode, claimLinkNounFromUrl(url));
      return;
    }
    if (!isOAuthCallback && !user) {
      try {
        // Store the link with a timestamp so we can discard stale links (>24h)
        // #4814: a content share is saved as `/s/<code>?resume=1` (router).
        const deferred = JSON.stringify(deferredLinkRecord(url, Date.now()));
        await AsyncStorage.setItem(DEFERRED_DEEPLINK_KEY, deferred);
        console.log('[DEEPLINK] Deferred (unauthenticated):', url);
      } catch (err) {
        console.error('[DEEPLINK] Failed to defer:', err);
      }
      return;
    }

    // Handle invite deep links
    if (url.includes('/invite/') || url.includes('invite/')) {
      try {
        const parts = url.split('/invite/')
        const referralCode = parts[parts.length - 1]?.split('?')[0]
        await persistValidatedReferralCode(referralCode)
      } catch (err) {
        console.error('Error handling invite deep link:', err)
      }
      return
    }

    // Check if it's an OAuth callback
    if (url.includes("auth/callback")) {
      try {
        console.log("Processing OAuth callback deep link...");

        // Parse the URL - Supabase puts tokens in hash or query params
        const parsedUrl = Linking.parse(url);
        console.log("Parsed URL:", parsedUrl);

        // Try query params first
        const queryParams = parsedUrl.queryParams || {};
        const {
          access_token,
          refresh_token,
          error: errorParam,
          code,
        } = queryParams;

        // Also try parsing from hash if available
        let accessToken = access_token;
        let refreshToken = refresh_token;
        let error = errorParam;

        // If tokens not in query params, try parsing hash manually
        if (!accessToken && url.includes("#")) {
          const hashIndex = url.indexOf("#");
          const hash = url.substring(hashIndex + 1);
          const hashParams = new URLSearchParams(hash);
          accessToken = hashParams.get("access_token") || undefined;
          refreshToken = hashParams.get("refresh_token") || undefined;
          error = hashParams.get("error") || undefined;
        }

        if (error) {
          console.error("OAuth error from deep link:", error);
          Alert.alert(t('navigation:alerts.sign_in_error_title'), String(error));
          return;
        }

        if (accessToken && refreshToken) {
          console.log("Tokens found in deep link, setting session...");
          // Use supabase directly to set session
          const { useAppStore } = await import("../src/store/appStore");
          const { setProfile } = useAppStore.getState();

          const { data, error: sessionError } = await supabase.auth.setSession({
            access_token: String(accessToken),
            refresh_token: String(refreshToken),
          });

          if (sessionError) {
            console.error("Error setting session:", sessionError);
            Alert.alert(
              t('navigation:alerts.error_title'),
              t('navigation:alerts.failed_sign_in') + sessionError.message
            );
          } else if (data.session?.user) {
            console.log("✅ Session set successfully via deep link");

            // Load profile
            const { data: profile, error: profileError } = await readMyProfile()
              .eq("id", data.session.user.id)
              .single<ProfileUser>();

            if (profileError) {
              console.error("Error loading profile after deep-link sign-in:", profileError);
            } else if (profile) {
              setProfile(profile);
            }
          }
        } else if (code) {
          // Handle authorization code if needed
          console.log("Authorization code received:", code);
        } else {
          console.log("No tokens or code found in deep link. URL:", url);
          // Session might be created server-side, just log and continue
        }
      } catch (error: any) {
        console.error("Error handling deep link:", error);
        console.error("Error stack:", error.stack);
        // Don't show alert - let the app continue, session might still be created
      }
      return;
    }

    // ORCH-1030: OS Linking + the F-13 cold-start deferred replay (which calls
    // handleDeepLink with the persisted URL) route through the ONE canonical
    // pipeline with the FULL handler set — including setDeepLinkParams +
    // setViewingFriendProfileId — so a `mingla://session/{id}` (→ group chat,
    // ORCH-1080) or `mingla://profile/{id}` cold-start tap reaches its container.
    const action = parseDeepLink(url);
    // #4490 W2-N32: a purchase detail opened from an OS link is already on
    // screen (expo-router opened it); pushing it again stacked two copies and
    // made the header back look dead.
    if (osLinkPushIsDuplicate(source, action?.kind)) {
      console.log("[DEEPLINK] Purchase link opened by the router; no second push");
      return;
    }
    executeDeepLink(action, {
      setCurrentPage: setCurrentPage as (page: string) => void,
      setViewingFriendProfileId: (id: string) => setViewingFriendProfileId(id),
      setShowPaywall: (show: boolean) => setShowPaywall(show),
      setDeepLinkParams: (params: Record<string, string>) => setDeepLinkParams(params),
      openRouterPath: (path: string) => router.push(path as never),
      handleClaimCode: handleIncomingClaimCode,
    });
  };

  // ORCH-1318 — a live ref to handleDeepLink so the mount-registered OneLink sink
  // always invokes the CURRENT closure (correct auth state), not the stale one
  // captured at mount. handleDeepLink itself defers-when-unauthenticated, so the
  // `internal` OneLink kind reuses that proven pipeline unchanged.
  const handleDeepLinkRef = useRef(handleDeepLink);
  handleDeepLinkRef.current = handleDeepLink;

  // ORCH-1318 (SPEC §B.3) — the ONE dispatcher that reconciles the two consumer
  // nav systems for a resolved OneLink destination. The service resolves the
  // payload (ONE resolver, I-ONELINK-SINGLE-RESOLVER) and forwards the typed
  // destination here; this routes each kind to exactly ONE system:
  //   • entity brand/event/trip/experience → expo-router file routes (/b,/e,/t,/exp)
  //   • internal (mingla://…)               → the existing deepLinkService pipeline
  //   • referral / any entity w/ referralCode → capture @mingla_referral_code
  //     (ATTRIBUTION-ONLY for this build — no credit-apply RPC; SPEC §E.1(b)).
  // Declared as a hoisted function so the mount effect that registers the sink
  // (above) can reference it; it reads live refs, never stale render state.
  // Issue #4261 — claim a held personal invite link (friend_share) for the
  // signed-in account. Skips a token this account already claimed. With
  // `announce`, a new friendship toasts "You and {name} are friends".
  async function claimHeldFriendShare(opts: { announce: boolean }): Promise<void> {
    if (!userIdRef.current) return;
    const { hydratePendingFriendInvite, claimPendingFriendInvite } = await import(
      "../src/services/pendingFriendInvite"
    );
    const held = await hydratePendingFriendInvite();
    if (!held || held.kind !== 'share' || held.inviterId) return;
    const claim = await claimPendingFriendInvite();
    if (claim.status === 'error') {
      // Kept held: the next launch retries.
      console.warn('[OneLink] friend_share claim failed:', claim.message);
      return;
    }
    if (claim.status === 'refused') {
      console.warn('[OneLink] friend_share claim refused:', claim.reason);
      return;
    }
    if (claim.status !== 'claimed' || !claim.connected || !opts.announce) return;
    const { fetchPersonName } = await import("../src/services/friendShareLinkService");
    const name = await fetchPersonName(claim.inviterId);
    if (name) toastManager.success(i18n.t('connections:invite_connected', { name }));
  }

  // Issue #4261 — join a held group link: connect to whoever shared it first,
  // then join_group_by_link, then open the chat / accept the session invite /
  // say a member will let them in (spec 5.2).
  async function joinHeldGroupInvite(): Promise<void> {
    const me = userIdRef.current;
    if (!me || groupJoinInFlightRef.current) return;
    const { hydratePendingGroupInvite, clearPendingGroupInvite } = await import(
      "../src/services/pendingGroupInvite"
    );
    const held = await hydratePendingGroupInvite();
    if (!held) return;
    groupJoinInFlightRef.current = true;
    try {
      if (held.shareToken) await claimHeldFriendShare({ announce: false });
      const { previewGroupLink, joinGroupByLink } = await import("../src/services/groupLinkService");
      const name = await previewGroupLink(held.groupToken)
        .then((preview) => preview.name)
        .catch(() => null);
      let result: Awaited<ReturnType<typeof joinGroupByLink>> | null = null;
      let code: string | null = null;
      try {
        result = await joinGroupByLink(held.groupToken, held.shareToken ?? null);
      } catch (e) {
        code = e instanceof Error ? e.message : 'unknown';
      }
      const action = groupJoinAction(result, code);
      // A server answer (a result or an RPC refusal) is final; a transport
      // failure keeps the link held for the next launch.
      const finalCodes = ['not_found', 'unavailable', 'not_allowed', 'conflict_group_full', 'invalid_input'];
      if (!code || finalCodes.includes(code)) await clearPendingGroupInvite();
      switch (action.type) {
        case 'open_chat':
          handleDeepLinkRef.current(groupChatUrl(action.conversationId, action.sessionId));
          return;
        case 'accept_then_open': {
          const { acceptCollaborationInvite } = await import("../src/services/collaborationInviteService");
          const accepted = await acceptCollaborationInvite({ userId: me, inviteId: action.inviteId });
          if (!accepted.success) {
            toastManager.error(i18n.t('chat:plan_action_failed'));
            return;
          }
          handleDeepLinkRef.current(groupChatUrl(action.conversationId, action.sessionId));
          return;
        }
        case 'toast': {
          const message = action.key === 'chat:group_join_requested'
            ? (name ? i18n.t(action.key, { name }) : i18n.t('chat:group_join_requested_unnamed'))
            : i18n.t(action.key);
          if (action.tone === 'info') toastManager.info(message);
          else toastManager.error(message);
          return;
        }
        default: {
          const never: never = action;
          return never;
        }
      }
    } finally {
      groupJoinInFlightRef.current = false;
    }
  }

  function dispatchOneLinkDestination(dest: OneLinkDestination): void {
    if (!dest) return;
    try {
      switch (dest.kind) {
        case 'content_share': {
          const path = `/s/${encodeURIComponent(dest.code)}`;
          if (!userIdRef.current) {
            // #4814: `resume=1` tells the /s/ route this link waited through
            // sign-in, so the card opens with the arrival toast.
            AsyncStorage.setItem(DEFERRED_DEEPLINK_KEY, JSON.stringify({ url: `${path}?resume=1`, ts: Date.now(), router: true }))
              .catch((e) => console.warn('[OneLink] Failed to defer content share:', e));
            return;
          }
          router.push(path as never);
          return;
        }
        case 'share': {
          if (dest.referralCode) {
            persistValidatedReferralCode(dest.referralCode).catch((e) =>
              console.warn('[OneLink] Failed to persist referral code:', e),
            );
          }
          const path = `/p/${encodeURIComponent(dest.shareId)}`;
          if (!userIdRef.current) {
            AsyncStorage.setItem('mingla_deferred_deeplink', JSON.stringify({ url: path, ts: Date.now(), router: true }))
              .catch((e) => console.warn('[OneLink] Failed to defer share link:', e));
            return;
          }
          router.push(path as never);
          return;
        }
        case 'referral':
          persistValidatedReferralCode(dest.referralCode).catch((e) =>
            console.warn('[OneLink] Failed to persist referral code:', e),
          );
          return;

        case 'internal':
          handleDeepLinkRef.current(dest.url);
          return;

        case 'claim':
          handleIncomingClaimCode(dest.code);
          return;

        case 'city':
          // #4912 — appsFlyerService already kept the city for onboarding to
          // preset; there is nothing to open.
          return;

        case 'rsvp_guest': {
          // #4508 1.16 — an RSVP guest link after install. Hold the code (it
          // survives sign-up and onboarding) and open the claim screen, which
          // shows the invite signed out and claims once signed in.
          void (async () => {
            try {
              const { setPendingRsvpGuest } = await import("../src/services/pendingRsvpGuest");
              const { rsvpGuestRoutePath } = await import("../src/utils/rsvpGuestClaim");
              if (!userIdRef.current || !onboardedRef.current) {
                await setPendingRsvpGuest(dest.code);
                if (!userIdRef.current) return;
              }
              router.push(rsvpGuestRoutePath(dest.code) as never);
            } catch (e) {
              console.warn('[OneLink] rsvp_guest handling failed:', e);
            }
          })();
          return;
        }

        case 'friend_invite': {
          // Issue #4114 — a friend's text invite. Hold the token the way
          // follow_invite does (it survives install + onboarding), keep the
          // inviter's referral code the way `referral` does. Signed out: the
          // onboarding phone step claims it (claim_friend_invite) and the
          // friends step shows the inviter. Signed in: claim now and open the
          // friends sheet on Requests.
          if (dest.referralCode) {
            persistValidatedReferralCode(dest.referralCode).catch((e) =>
              console.warn('[OneLink] Failed to persist referral code:', e),
            );
          }
          void (async () => {
            try {
              const { setPendingFriendInvite, claimPendingFriendInvite } = await import(
                "../src/services/pendingFriendInvite"
              );
              await setPendingFriendInvite(dest.token);
              if (!userIdRef.current) return;
              const claim = await claimPendingFriendInvite();
              if (claim.status === "error") {
                console.warn('[OneLink] friend_invite claim failed:', claim.message);
              }
              handleDeepLinkRef.current('mingla://connections?tab=requests');
            } catch (e) {
              console.warn('[OneLink] friend_invite handling failed:', e);
            }
          })();
          return;
        }

        case 'friend_share': {
          // Issue #4261 — someone's personal invite link. Held like
          // friend_invite (survives install + onboarding); keep their referral
          // code. Signed in and onboarded: claim now (connects straight away),
          // say who, open Friends. Otherwise the onboarding friends step
          // claims it and shows "You're friends with {name}".
          if (dest.referralCode) {
            persistValidatedReferralCode(dest.referralCode).catch((e) =>
              console.warn('[OneLink] Failed to persist referral code:', e),
            );
          }
          void (async () => {
            try {
              const { setPendingFriendShare } = await import("../src/services/pendingFriendInvite");
              await setPendingFriendShare(dest.token);
              if (!userIdRef.current || !onboardedRef.current) return;
              await claimHeldFriendShare({ announce: true });
              handleDeepLinkRef.current('mingla://connections');
            } catch (e) {
              console.warn('[OneLink] friend_share handling failed:', e);
            }
          })();
          return;
        }

        case 'group_invite': {
          // Issue #4261 — a group chat's link, optionally carrying the
          // sharer's personal token (the joiner is connected to them first).
          if (dest.referralCode) {
            persistValidatedReferralCode(dest.referralCode).catch((e) =>
              console.warn('[OneLink] Failed to persist referral code:', e),
            );
          }
          void (async () => {
            try {
              const { setPendingGroupInvite } = await import("../src/services/pendingGroupInvite");
              await setPendingGroupInvite(dest.groupToken, dest.shareToken);
              if (dest.shareToken) {
                const { setPendingFriendShare } = await import("../src/services/pendingFriendInvite");
                await setPendingFriendShare(dest.shareToken);
              }
              if (!userIdRef.current || !onboardedRef.current) return;
              await joinHeldGroupInvite();
            } catch (e) {
              console.warn('[OneLink] group_invite handling failed:', e);
            }
          })();
          return;
        }

        case 'follow_invite': {
          // #3682 Wave 2.5 — hold token; signed-in attach peeks first (O6).
          void (async () => {
            const {
              setPendingFollowInvite,
              clearPendingFollowInvite,
            } = await import("../src/services/pendingFollowInvite");
            await setPendingFollowInvite({ token: dest.token });
            if (!userIdRef.current) return;
            try {
              const base = supabaseUrl.replace(/\/$/, "");
              const peekRes = await fetch(
                `${base}/functions/v1/resolve-follow-invite?token=${encodeURIComponent(dest.token)}`,
                {
                  headers: {
                    apikey: getSupabaseFunctionHeaders().apikey,
                  },
                },
              );
              if (!peekRes.ok) return;
              const peek = (await peekRes.json()) as {
                email?: string | null;
                brandName?: string;
                brandSlug?: string | null;
              };
              const invited = (peek.email ?? "").trim().toLowerCase();
              const sessionEmail = userEmailRef.current ?? "";
              if (
                invited.length > 0 &&
                sessionEmail.length > 0 &&
                invited !== sessionEmail
              ) {
                await setPendingFollowInvite({
                  token: dest.token,
                  email: invited,
                  brandName: peek.brandName,
                  brandSlug: peek.brandSlug ?? undefined,
                });
                const ok = await new Promise<boolean>((resolve) => {
                  Alert.alert(
                    `Follow ${peek.brandName ?? "this brand"} on this account?`,
                    `This invite was for ${invited}. You're signed in as ${sessionEmail}.`,
                    [
                      {
                        text: "Not now",
                        style: "cancel",
                        onPress: () => resolve(false),
                      },
                      { text: "Follow here", onPress: () => resolve(true) },
                    ],
                    { cancelable: true, onDismiss: () => resolve(false) },
                  );
                });
                if (!ok) return;
              }
              const { supabase } = await import("../src/services/supabase");
              const { data, error } = await supabase.functions.invoke(
                "resolve-follow-invite",
                { body: { token: dest.token } },
              );
              if (!error && data?.brandSlug) {
                await clearPendingFollowInvite();
                router.push(
                  `/b/${encodeURIComponent(data.brandSlug)}` as never,
                );
              }
            } catch (e) {
              console.warn("[OneLink] follow_invite attach failed:", e);
            }
          })();
          return;
        }

        case 'entity': {
          // Any entity may piggyback a referral code — capture it before nav.
          if (dest.referralCode) {
            persistValidatedReferralCode(dest.referralCode).catch((e) =>
              console.warn('[OneLink] Failed to persist referral code:', e),
            );
          }
          // Build the expo-router path with the publicUrls.ts SHAPE, encoding
          // each segment (SPEC §B.5.5 — never raw-concat). Never `/e/brand/undefined`.
          let path: string | null = null;
          const seg = (s: string) => encodeURIComponent(s);
          if (dest.entity === 'brand') {
            path = dest.brandSlug ? `/b/${seg(dest.brandSlug)}` : null;
          } else if (dest.brandSlug && dest.entitySlug) {
            const b = seg(dest.brandSlug);
            const e = seg(dest.entitySlug);
            path =
              dest.entity === 'event'
                ? `/e/${b}/${e}`
                : dest.entity === 'trip'
                  ? `/t/${b}/${e}`
                  : dest.entity === 'venue'
                    ? `/b/${b}/v/${e}`
                    : `/exp/${b}/${e}`;
            // ORCH-1342 [web-see-whos-going-funnel] — the landing rides INSIDE
            // the path string at this ONE composition point (SPEC §4.6), so the
            // authed router.push AND the unauthenticated deferral below carry it
            // automatically. The deferred-replay effect (above) is DO-NOT-TOUCH:
            // it already router.push-es the persisted url VERBATIM, so
            // `?landing=guest-list` survives the install→defer→replay cycle by
            // construction. The typed field comes ONLY from the resolver
            // (I-PROPOSED-1342-LANDING-SINGLE-PARSE).
            if (dest.landing === 'guest-list') {
              path = `${path}?landing=guest-list`;
            }
          }
          if (!path) return;

          if (!userIdRef.current) {
            // Deferred entity link (installed via a OneLink, first open while
            // unauthenticated): persist the resolved expo-route target with the
            // existing {url, ts} + 24h TTL shape PLUS a `router:true` marker, so
            // the post-auth replay router.push-es it after onboarding (SPEC §B.4).
            AsyncStorage.setItem(
              'mingla_deferred_deeplink',
              JSON.stringify({ url: path, ts: Date.now(), router: true }),
            ).catch((e) => console.warn('[OneLink] Failed to defer entity link:', e));
            return;
          }
          router.push(path as never);
          return;
        }
      }
    } catch (e) {
      console.warn('[OneLink] dispatch failed:', e);
    }
  }

  // Fetch unread message count on app load (excluding muted users)
  useEffect(() => {
    const fetchUnreadCount = async () => {
      if (!isAuthenticated || !user?.id) {
        setTotalUnreadMessages(0);
        return;
      }

      try {
        // Get muted user IDs first
        const { data: mutedUserIds } = await muteService.getMutedUserIds();
        const mutedSet = new Set(mutedUserIds || []);

        const { conversations, error } =
          await messagingService.getConversations(user.id);
        if (!error && conversations) {
          const totalUnread = conversations.reduce(
            (sum, conv) => {
              // Check if the OTHER participant (not current user) is muted
              const otherParticipant = conv.participants?.find(
                (p: any) => p.user_id !== user.id
              );
              const isMuted = otherParticipant ? mutedSet.has(otherParticipant.user_id) : false;
              return sum + (isMuted ? 0 : (conv.unread_count || 0));
            },
            0
          );
          setTotalUnreadMessages(totalUnread);
        }
      } catch (error) {
        console.error("Error fetching unread count:", error);
      }
    };

    fetchUnreadCount();
  }, [isAuthenticated, user?.id]);

  // Fetch unread board messages count on app load
  useEffect(() => {
    const fetchUnreadBoardCount = async () => {
      if (!isAuthenticated || !user?.id) {
        setTotalUnreadBoardMessages(0);
        return;
      }

      try {
        const { count, error } =
          await BoardMessageService.getTotalUnreadBoardMessages(user.id);
        if (!error) {
          setTotalUnreadBoardMessages(count);
        }
      } catch (error) {
        console.error("Error fetching unread board messages count:", error);
      }
    };

    fetchUnreadBoardCount();

    // Set up real-time listener for board messages
    // This will update when new messages arrive
    const interval = setInterval(() => {
      fetchUnreadBoardCount();
    }, 30000); // Refresh every 30 seconds

    return () => clearInterval(interval);
  }, [isAuthenticated, user?.id]);


  // ─── ORCH-0679 Wave 2.6 — Hot-fix: hooks moved here from after early returns ───
  // Wave 2A originally placed these AFTER `if (!_hasHydrated...) return` (line ~2026
  // post-Wave-2.5), `if (showOnboardingFlow...)`, `if (!isAuthenticated)`, and
  // `if (user && !profile)` early-return guards. That caused a Rules of Hooks
  // violation when auth state transitioned (render 1: early return hit, hooks
  // never called; render 2: hooks called for the first time → "Rendered more
  // hooks than during the previous render"). Founder caught the crash on first
  // dev-client cold start. This relocation puts every hook above all early
  // returns. Static prevention: ESLint react-hooks/rules-of-hooks rule (added
  // to CI in this wave). closeProfileOverlays moved from line ~2438 too.
  // ─── ORCH-0679 Wave 2A — Hoisted tab props (I-TAB-PROPS-STABLE) ─────────────
  // Every prop passed to a memoized tab below MUST be a stable reference.
  // Inline arrow functions and object literals bust the React.memo barrier.
  // CI gate: scripts/ci/check-no-inline-tab-props.sh (region-scoped — see gate).

  // #4832 rework 4: tell the stable arrival mount (above this keyed shell) whether
  // the person is in the app proper. Before any early return (rules of hooks).
  const showDeckForArrival = useCallback(() => setCurrentPage("home"), [setCurrentPage]);
  const accountPreferencesForArrival = useMemo(() => ({
    currency: accountPreferences?.currency || "USD",
    measurementSystem: (accountPreferences?.measurementSystem as "Metric" | "Imperial") || "Imperial",
  }), [accountPreferences?.currency, accountPreferences?.measurementSystem]);
  usePublishSharedCardArrivalShell({
    ready: canReplayDeferredLink({ isAuthenticated, isLoadingAuth, showOnboardingFlow, profile }),
    userId: user?.id,
    accountPreferences: accountPreferencesForArrival,
    showDeck: showDeckForArrival,
  });

  // #4832 rework 4 (P2, I-4832-NO-UNMOUNT-WHILE-PRESENTED): Preferences used to
  // be mounted only while open (`showPreferences ? <PreferencesSheet visible />`),
  // so closing it (swipe-down now commits at release, R-1) unmounted the sheet
  // with its RN Modal still presented: "[native-surface] unmounted while
  // presented sheet:«ro»". Each sheet now stays mounted with visible=false until
  // its window has natively gone, then leaves.
  const preferencesSurfaceUp = useNativeSurfaceStore((s) => hasSurfaceEntry(s, PREFERENCES_SURFACE_ID));
  const paywallSurfaceUp = useNativeSurfaceStore((s) => hasSurfaceEntry(s, PAYWALL_SURFACE_ID));
  const { value: collabPreferencesShown } = useRetainedWhilePresented(
    showCollabPreferences && collabPreferencesTarget ? collabPreferencesTarget : null,
    COLLAB_PREFERENCES_SURFACE_ID,
  );

  const accountPreferencesMemo = useMemo(
    () => ({
      currency: accountPreferences?.currency || "USD",
      measurementSystem:
        (accountPreferences?.measurementSystem as "Metric" | "Imperial") || "Imperial",
    }),
    [accountPreferences?.currency, accountPreferences?.measurementSystem]
  );

  // ── Logging-only no-op handlers (no closure deps — empty array safe) ──
  const handleAddToCalendar = useCallback((experienceData: any) => {
    console.log("Add to calendar:", experienceData);
  }, []);
  const handlePurchaseComplete = useCallback((experienceData: any, purchaseOption: any) => {
    console.log("Purchase complete:", experienceData, purchaseOption);
  }, []);
  const handleGenerateNewMockCard = useCallback(() => {
    console.log("Generate new card");
  }, []);
  const handleScheduleFromSaved = useCallback((card: any) => {
    console.log("Scheduling from saved:", card);
  }, []);
  const handlePurchaseFromSavedSaved = useCallback((card: any, option: any) => {
    console.log("Purchasing from saved:", card, option);
  }, []);
  const handlePurchaseFromSavedLikes = useCallback((card: any, purchaseOption: any) => {
    console.log("Purchasing from saved:", card, purchaseOption);
  }, []);
  const handleAddToCalendarFromLikes = useCallback((entry: any) => {
    console.log("Adding to calendar:", entry);
  }, []);
  const handleShowQRCode = useCallback((entryId: string) => {
    console.log("Showing QR code for:", entryId);
  }, []);
  // ── State-touching handlers ──
  const handleResetCards = useCallback(() => {
    setRemovedCardIds([]);
  }, [setRemovedCardIds]);

  const handleOpenPreferences = useCallback(() => {
    logger.action('Open preferences pressed');
    setShowPreferences(true);
  }, [setShowPreferences]);

  const handleOpenCollabPreferences = useCallback((sessionId?: string, sessionName?: string) => {
    logger.action('Open collab preferences pressed');
    if (sessionId) {
      setCollabPreferencesTarget({
        sessionId,
        sessionName: sessionName || 'Collaboration session',
      });
      setShowCollabPreferences(true);
    }
  }, [setShowCollabPreferences]);

  const handleOpenChatWithUserFromDiscover = useCallback((friendUserId: string) => {
    setPendingOpenDmUserId(friendUserId);
    setCurrentPage("connections");
  }, [setPendingOpenDmUserId, setCurrentPage]);

  // Issue #4114 (D13): "paired" opens the profile at birthday, holidays and saves.
  const [friendProfileFocus, setFriendProfileFocus] = useState<'paired' | null>(null);
  // Issue #4832: the chat a profile was opened from; leaving the profile reopens it.
  // Kept with the profile it belongs to, so a profile opened another way (push,
  // deep link) over or after it never inherits a stale chat.
  const [friendProfileReturnTo, setFriendProfileReturnTo] = useState<{ userId: string; returnTo: FriendProfileReturnTo } | null>(null);
  useEffect(() => {
    if (!viewingFriendProfileId) setFriendProfileReturnTo(null);
  }, [viewingFriendProfileId]);
  const handleViewFriendProfile = useCallback((friendUserId: string, options?: FriendProfileNavOptions) => {
    setFriendProfileFocus(options?.focus ?? null);
    setFriendProfileReturnTo(options?.returnTo ? { userId: friendUserId, returnTo: options.returnTo } : null);
    setViewingFriendProfileId(friendUserId);
  }, [setViewingFriendProfileId]);
  // Issue #4832: ONE path for the on-screen back and Android Back. Opened from
  // a chat, it reopens that chat (the messages deep link, else the DM opener);
  // from anywhere else it just closes, back to the host underneath.
  const handleFriendProfileBack = useCallback(() => {
    const action = friendProfileReturnTo && friendProfileReturnTo.userId === viewingFriendProfileId
      ? resolveFriendProfileReturn(friendProfileReturnTo.returnTo)
      : null;
    setFriendProfileFocus(null);
    setFriendProfileReturnTo(null);
    setViewingFriendProfileId(null);
    if (action?.kind === 'conversation') {
      setDeepLinkParams({ tab: 'messages', conversationId: action.conversationId });
      setCurrentPage('connections');
    } else if (action?.kind === 'dm') {
      setPendingOpenDmUserId(action.userId);
      setCurrentPage('connections');
    }
  }, [friendProfileReturnTo, setCurrentPage, setDeepLinkParams, setPendingOpenDmUserId, setViewingFriendProfileId, viewingFriendProfileId]);

  const discoverDeepLinkParams = useMemo(
    () => (currentPage === 'discover' ? deepLinkParams : null),
    [currentPage, deepLinkParams]
  );
  const connectionsDeepLinkParams = useMemo(
    () => (currentPage === 'connections' ? deepLinkParams : null),
    [currentPage, deepLinkParams]
  );
  // ORCH-1030: calendar/review notification deep links route to Likes → Calendar.
  const likesDeepLinkParams = useMemo(
    () => (currentPage === 'likes' ? deepLinkParams : null),
    [currentPage, deepLinkParams]
  );

  const handleDeepLinkHandled = useCallback(() => {
    setDeepLinkParams(null);
  }, [setDeepLinkParams]);

  const handleFriendAccepted = useCallback(() => {
    refreshAllSessions({ showLoading: false });
  }, [refreshAllSessions]);

  const handleOpenDirectMessageHandled = useCallback(() => {
    setPendingOpenDmUserId(null);
  }, [setPendingOpenDmUserId]);

  const handleInitialPanelHandled = useCallback(() => {
    setPendingConnectionsPanel(null);
  }, []);

  const handleNavigationComplete = useCallback(() => {
    setActivityNavigation(null);
  }, [setActivityNavigation]);

  const handleSignOutFromProfile = useCallback(async () => {
    logger.action('Sign out pressed');
    await handleSignOut();
  }, [handleSignOut]);

  // Issue #4265: Likes "Find something" (empty) / "Find similar" (ended event).
  const handleNavigateToExploreFromLikes = useCallback(() => {
    logger.action('Navigate to explore from likes');
    setCurrentPage("discover");
  }, [setCurrentPage]);

  const handleNavigateToConnectionsFromProfile = useCallback(() => {
    logger.action('Navigate to connections from profile');
    setPendingConnectionsPanel("friends");
    setCurrentPage("connections");
  }, [setCurrentPage]);

  const savedExperiencesCountMemo = useMemo(
    () => savedCards?.length ?? 0,
    [savedCards]
  );

  const scheduledCountMemo = useMemo(
    () => calendarEntries?.length ?? 0,
    [calendarEntries]
  );

  // Ensure any full-screen profile overlays are closed when switching tabs/pages
  // ORCH-0679 Wave 2.5: useCallback-wrapped — stable identity passed to
  // GlassBottomNavWithCoach. Wave 2.6: relocated to above early returns.
  const closeProfileOverlays = useCallback(() => {
    setViewingFriendProfileId(null);
  }, [setViewingFriendProfileId]);

  // Issue #1638 — imperative handle into the tab-switch host. A ref (not state, not
  // context) on purpose: the host must be told about the tap WITHOUT re-rendering this
  // 2900-line shell, which is the very work the switch is trying to get out of the way.
  const tabSwitchHostRef = useRef<TabSwitchHostHandle>(null);

  // Issue #1638 — one memoized label map, shared by the bottom nav and by the pending
  // state's screen-reader announcement. Previously an inline object literal in the
  // GlassBottomNav JSX, i.e. a fresh object on every shell render.
  const tabLabels = useMemo(
    () => ({
      home: t('navigation:tabs.explore'),
      discover: t('navigation:tabs.discover'),
      connections: t('navigation:tabs.chats'),
      likes: t('navigation:tabs.likes'),
      profile: t('navigation:tabs.profile'),
    }),
    [t],
  );

  // ─── ORCH-0679 Wave 2.7 — handlers.X stabilization (RC-1) ──────────────────
  // useAppHandlers returns a fresh object every render (TS-1.5 — god-hook fix
  // deferred). These wrappers read via handlersRef.current so empty dep arrays
  // give permanently stable identity. Forensics audit
  // (INVESTIGATION_ORCH-0679_WAVE2_DIAG_AUDIT.md) confirmed this was busting
  // memo on 5 of 6 tabs (every tab with at least one handlers.X JSX prop).
  // The 9 in-AppContent helpers were already wrapped in Wave 2.5; THESE are
  // the JSX-prop-passed handlers.X that Wave 2.5 missed.
  const stableHandleSaveCard = useCallback(
    (card: any): Promise<boolean> => handlersRef.current.handleSaveCard(card),
    []
  );
  const stableHandleShareCard = useCallback(
    (experienceData: any): void => handlersRef.current.handleShareCard(experienceData),
    []
  );
  const stableHandleShareSavedCard = useCallback(
    (friend: any, suppressNotification?: boolean): void =>
      handlersRef.current.handleShareSavedCard(friend, suppressNotification),
    []
  );
  const stableHandleRemoveFriend = useCallback(
    (friend: any, suppressNotification?: boolean): void =>
      handlersRef.current.handleRemoveFriend(friend, suppressNotification),
    []
  );
  const stableHandleBlockUser = useCallback(
    (friend: any, suppressNotification?: boolean): void =>
      handlersRef.current.handleBlockUser(friend, suppressNotification),
    []
  );
  const stableHandleReportUser = useCallback(
    (friend: any, suppressNotification?: boolean, reason?: string, details?: string): void =>
      handlersRef.current.handleReportUser(friend, suppressNotification, reason, details),
    []
  );
  const stableHandleRemoveFromCalendar = useCallback(
    (entry: any): Promise<void> => handlersRef.current.handleRemoveFromCalendar(entry),
    []
  );
  const stableHandleNavigateToActivity = useCallback(
    (tab: "saved" | "calendar"): void => handlersRef.current.handleNavigateToActivity(tab),
    []
  );
  const stableHandleNotificationsToggle = useCallback(
    (enabled: boolean): Promise<void> => handlersRef.current.handleNotificationsToggle(enabled),
    []
  );
  // ─── End ORCH-0679 Wave 2A/2.5/2.6/2.7 hoists ──────────────────────────────

  // RELIABILITY: Gate on !_hasHydrated || isLoadingAuth. This ensures the profile
  // gate below sees the Zustand-persisted profile value (from AsyncStorage rehydration)
  // instead of the default null. Without this, Android cold start with expired token
  // shows permanent "Getting things ready" because profile fetch fails but persisted
  // profile hasn't loaded yet.
  const attendanceClaimOverlay = (
    <AttendanceClaimSheet
      visible={attendanceClaimVisible}
      intent={attendanceClaimIntent}
      initialInvalid={attendanceClaimInvalid}
      signedIn={isAuthenticated}
      // #3524 — the sheet NAMES the account it is about to use, offers a way to
      // reject it, and routes to the chat it actually joined.
      signedInIdentifier={attendanceClaimSignedInIdentifier}
      onClose={closeAttendanceClaimPresentation}
      onSignIn={attendanceClaimGoToSignIn}
      onUseDifferentAccount={attendanceClaimUseDifferentAccount}
      onOpenChat={attendanceClaimOpenChat}
      onClaimSettled={attendanceClaimSettled}
      onSeeGuestList={async (eventId) => {
        const path = await resolveAttendanceOfferingPath(eventId);
        if (path === null) return false;
        closeAttendanceClaimPresentation();
        router.push(path as Href);
        return true;
      }}
    />
  );

  if (!_hasHydrated || isLoadingAuth) {
    logger.nav('Render: AuthLoading screen', { hydrated: _hasHydrated, authLoading: isLoadingAuth });
    return <AppLoadingScreen message="Welcome back" testID="auth-loading" />;
  }
  // Show onboarding loader if active OR if user needs onboarding.
  // OnboardingLoader owns the async resume/loading state — AppContent never renders
  // OnboardingFlow directly.
  // Guard: onAuthStateChange (JWT expiry, force sign-out) can null out `user` in the
  // same render frame before the cleanup effect in AppStateManager runs. Without this
  // guard, user!.id would throw a TypeError that crashes the whole React tree.
  if (showOnboardingFlow || needsOnboarding) {
    if (!user || !profile) return null;

    logger.nav('Render: OnboardingFlow', { showOnboardingFlow, needsOnboarding, hasCompletedOnboarding: profile?.has_completed_onboarding });

    return (
      <ErrorBoundary>
        <OnboardingLoader
          userId={user.id}
          profile={profile}
          modeOverride={onboardingModeOverride}
          onComplete={(result) => {
            logger.nav('OnboardingFlow completed — transitioning to home');
            setHasCompletedOnboarding(true);
            setShowOnboardingFlow(false);
            setOnboardingModeOverride(null);
            setCurrentPage(result?.landing ? "profile" : "home");
            if (result?.landing?.route) {
              requestAnimationFrame(() => {
                router.push(result.landing?.route as never);
              });
            } else {
              // #4490 N157 / W2-N31 — a new account made through a claim
              // link's welcome card lands on THAT purchase's detail once
              // onboarding ends. The link's claim comes from the welcome card
              // (module memory survives the sign-in remount) or onboarding's
              // own pending claim; the rows from the last sweep that attached.
              const claimUserId = userIdRef.current;
              const handoff = onboardingClaimHandoff(
                linkedBannerClaim ?? result?.claim?.pendingClaim ?? null,
                (claimUserId ? lastAttachedClaimSweep(claimUserId)?.claimed : null) ??
                  result?.claim?.attached ?? null,
              );
              // Durable, non-personal proof for device passes (no code, email or id).
              logger.nav('[ClaimHandoff] onboarding done', {
                reason: handoff.reason,
                kind: handoff.kind,
                navigated: handoff.path !== null,
              });
              if (handoff.path !== null) {
                const path = handoff.path;
                rememberWelcomeLinkedClaim(null);
                setLinkedBannerClaim(null);
                // The person is taken to it; the banner would sit over its header.
                dismissTicketFoundBanner();
                requestAnimationFrame(() => {
                  router.push(path as never);
                });
              }
            }
            // ORCH-1257 (Apple 2.1): fire the deferred permission sequence HERE —
            // right after onboarding, BEFORE the coach-mark tour — so the reviewer
            // encounters the ATT prompt within seconds, not the 1–5 minutes it took
            // when this fired only after the 11-step tour completed/was skipped.
            // requestPostTourPermissions() is idempotent (single-flight ATT +
            // idempotent AppsFlyer start), so the home-screen ATT effect and this
            // call never double-prompt. The two coach-mark call sites were removed.
            requestPostTourPermissions().catch((e) =>
              console.warn('[AppContent] Post-onboarding permissions failed:', e)
            );
            refreshAllSessions({ showLoading: true });
          }}
        />
      </ErrorBoundary>
    );
  }

  // Show welcome screen ONLY if truly not authenticated.
  // If user exists but profile hasn't loaded yet, keep showing the loading state —
  // do NOT flash the WelcomeScreen.
  if (!isAuthenticated) {
    logger.nav('Render: WelcomeScreen (not authenticated)');
    return (
      <>
      <ErrorBoundary>
        <WelcomeScreen
          onGoogleSignIn={handleGoogleSignIn}
          onAppleSignIn={handleAppleSignIn}
          // #3524 — the third way in. Google and Apple above are untouched:
          // same props, same handlers, same order on the screen.
          onSendEmailCode={signInWithEmailCode}
          onVerifyEmailCode={verifyEmailCode}
          emailPanelInitiallyOpen={attendanceClaimWantsEmailSignIn}
          followInvite={followInviteWelcome}
          ticketClaim={ticketClaim}
          ticketClaimResolving={ticketClaimResolving}
          ticketClaimResolvingNoun={ticketClaimResolvingNoun}
          onDismissTicketClaim={dismissWelcomeTicketClaim}
        />
      </ErrorBoundary>
      {attendanceClaimOverlay}
      </>
    );
  }

  // User is authenticated but profile hasn't loaded yet — show a loading indicator,
  // NOT the WelcomeScreen
  if (user && !profile) {
    logger.nav('Render: ProfileLoading (user exists, waiting for profile)', { userId: user.id });
    return <AppLoadingScreen message="Getting things ready" testID="profile-loading" />;
  }

  // Whether any full-screen overlay is active (hides tab container)
  const isOverlayActive =
    !!viewingFriendProfileId || !!viewingTrip || (showPaywall && !!user?.id);

  // ORCH-0679 Wave 2.8 Path B left a 196-line dead `renderCurrentPage()` here — an
  // unreferenced second copy of the tab switch, still written in the pre-Wave-2A style
  // it replaced: inline arrow props, inline object literals and raw unstable
  // `handlers.X` on every tab. Nothing called it (the live switch is the
  // `switch (currentPage)` IIFE below); it was a loaded gun that would restore the
  // ORCH-0679 render storm wholesale for anyone who re-wired it, and it diluted the
  // region scoping of the I-NO-INLINE-MAP-IN-APPCONTENT gate. Deleted by issue #1638.

  // closeProfileOverlays useCallback was originally here — relocated to above
  // early returns by Wave 2.6 hot-fix (Rules of Hooks compliance).

  // Show main app if user is authenticated AND has completed onboarding
  if (
    isAuthenticated &&
    user &&
    profile &&
    profile.has_completed_onboarding === true
  ) {
    return (
      <>
        {/* Realtime subscriptions keyed by realtimeEpoch — on long-background resume,
            epoch increments, React unmounts (removes old channels) and remounts
            (fresh channels with fresh .on() bindings). ORCH-0336 / I-RT-BIND-01. */}
        {user?.id && (
          <React.Fragment key={realtimeEpoch}>
            <RealtimeSubscriptions userId={user.id} />
          </React.Fragment>
        )}
        <TicketFoundBanner
          result={ticketFoundBannerResult}
          onDismiss={dismissTicketFoundBanner}
          linkedClaim={linkedBannerClaim}
        />
        <ClaimLinkLandedSheet
          claim={linkLandedClaim}
          onClose={() => setLinkLandedClaim(null)}
          userId={user?.id ?? null}
        />
      <ToastProvider>
        <CardsCacheProvider>
          <RecommendationsProvider
            currentMode="solo"
            refreshKey={preferencesRefreshKey}
            persistedSessionId={null}
            onSessionLost={() => {}}
          >
            <MobileFeaturesProvider>
              <NavigationProvider>
                <CoachMarkProvider navigateToTab={(tab: string) => setCurrentPage(tab as any)}>
                <ErrorBoundary>
                  <View style={styles.rootView}>
                    <StatusBar
                      barStyle={currentPage === "home" || currentPage === "discover" || currentPage === "connections" || currentPage === "likes" ? "light-content" : "dark-content"}
                      translucent={true}
                      backgroundColor="transparent"
                    />
                    <View style={styles.container}>
                      {/* Issue #1638 — the tab-switch host wraps mainContent and renders the
                          pending scaffold as mainContent's SIBLING, not as a child of the tab
                          subtree. Placement is the whole point: the scaffold must cover the
                          ENTIRE outgoing page (which runs edge to edge and under the floating
                          nav) while the nav itself stays painted and tappable on top of it —
                          the spotlight pill has already moved, so hiding the nav would be a
                          worse lie than the one being fixed. Sitting here, between mainContent
                          and CoachMarkNavigationGate, that ordering falls out of plain sibling
                          draw order plus the existing zIndex ladder (mainContent 0 → scaffold
                          40 → bottomNavigation 50) instead of depending on Android elevation,
                          which does not respect the view hierarchy. */}
                      <TabSwitchHost
                        ref={tabSwitchHostRef}
                        currentPage={currentPage}
                        labels={tabLabels}
                      >
                      {/* ORCH-0589 v2 (G3) + ORCH-0590 Phase 3 + ORCH-0600 + ORCH-0610: Swipe,
                          Profile, Discover, Connections, and Likes all render full-bleed —
                          paddingTop 0 so the glass header extends under the status bar.
                          ORCH-0610 fix: Home is the only page that reserves bottom nav space
                          — the swipe card sits ABOVE the nav (flush with screen bezels). Other
                          pages keep paddingBottom: 0 so their content scrolls under the floating
                          glass nav. */}
                      <View
                        style={[
                          styles.mainContent,
                          {
                            paddingTop: (currentPage === "profile" || currentPage === "home" || currentPage === "discover" || currentPage === "connections" || currentPage === "likes") ? 0 : layout.insets.top,
                            paddingBottom: currentPage === "home" ? layout.bottomNavContentHeight + (Platform.OS === 'android' ? layout.insets.bottom + 18 : 23) : 0,
                          },
                        ]}
                      >
                        {/* Full-screen overlays render ON TOP of tabs */}
                        {viewingTrip ? (
                          <ConsumerTripDetailScreen
                            brandSlug={viewingTrip.brandSlug}
                            tripSlug={viewingTrip.tripSlug}
                            seed={viewingTrip.seed}
                            onBack={() => setViewingTrip(null)}
                            // ORCH-1016 REWORK — in-app overlay sits BELOW the
                            // floating GlassBottomNav; tabBarAware pads the sheet
                            // body so the last Day + Reserve CTA clear the nav.
                            tabBarAware
                            accountPreferences={accountPreferencesMemo}
                          />
                        ) : viewingFriendProfileId ? (
                          <ViewFriendProfileScreen
                            key={`${viewingFriendProfileId}:${friendProfileFocus ?? ''}`}
                            userId={viewingFriendProfileId}
                            initialFocus={friendProfileFocus ?? undefined}
                            // #1669: replaces the screen's hard-coded
                            // USD/Imperial on its ExpandedCardModal mount.
                            accountPreferences={accountPreferencesMemo}
                            onBack={handleFriendProfileBack}
                            onMessage={(userId) => {
                              setFriendProfileFocus(null);
                              setFriendProfileReturnTo(null);
                              setViewingFriendProfileId(null);
                              setPendingOpenDmUserId(userId);
                              setCurrentPage("connections");
                            }}
                          />
                        ) : null}

                        {/* #4832 (I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT): the
                            paywall is a page-sheet window. It used to be the last
                            arm of the trip / friend-profile chain above, so closing
                            it (or a trip or profile opening under it) unmounted the
                            presented window. It now sits outside the chain and
                            stays mounted until its window has natively gone. */}
                        {user?.id && (showPaywall || paywallSurfaceUp) ? (
                          <CustomPaywallScreen
                            isVisible={showPaywall}
                            surfaceId={PAYWALL_SURFACE_ID}
                            userId={user.id}
                            onClose={() => setShowPaywall(false)}
                          />
                        ) : null}

                        {/* ORCH-0679 Wave 2.8 Path B — only the active tab is mounted.
                            Hidden tabs literally don't exist → no React.memo concerns,
                            no context-propagation re-renders, no god-hook impact.
                            Per-tab state preservation: scroll/filter/panel state lives
                            in Zustand registry (see useTabScrollRegistry hook + appStore
                            tabScroll/discoverFilters/savedFilters/connectionsActivePanel/
                            connectionsFriendsModalTab/likesActiveTab fields).
                            CI gate: scripts/ci/check-active-tab-only.sh enforces no
                            regression to the all-mounted pattern.
                            Hidden when a full-screen overlay is active. */}
                        {!isOverlayActive && (
                          <View style={{ flex: 1 }}>
                            {(() => {
                              switch (currentPage) {
                                case 'home':
                                  return (
                                    <HomePage
                                      onOpenPreferences={handleOpenPreferences}
                                      userPreferences={userPreferences}
                                      accountPreferences={accountPreferencesMemo}
                                      onAddToCalendar={handleAddToCalendar}
                                      savedCards={savedCards}
                                      onSaveCard={stableHandleSaveCard}
                                      onShareCard={stableHandleShareCard}
                                      onPurchaseComplete={handlePurchaseComplete}
                                      removedCardIds={removedCardIds}
                                      onResetCards={handleResetCards}
                                      generateNewMockCard={handleGenerateNewMockCard}
                                      refreshKey={preferencesRefreshKey}
                                      onNotificationNavigate={handleNotificationNavigate}
                                      userId={user?.id}
                                      finishSetupRequired={profile.setup_deferred_at != null}
                                      onFinishSetup={beginFinishSetup}
                                    />
                                  );
                                case 'discover':
                                  return (
                                    <DiscoverScreen
                                      isTabVisible={true}
                                      onOpenChatWithUser={handleOpenChatWithUserFromDiscover}
                                      onViewFriendProfile={handleViewFriendProfile}
                                      onOpenTrip={handleOpenTripFromDiscover}
                                      accountPreferences={accountPreferencesMemo}
                                      preferencesRefreshKey={preferencesRefreshKey}
                                      deepLinkParams={discoverDeepLinkParams}
                                      onDeepLinkHandled={handleDeepLinkHandled}
                                    />
                                  );
                                case 'connections':
                                  return (
                                    <ConnectionsPage
                                      isTabVisible={true}
                                      onShareSavedCard={stableHandleShareSavedCard}
                                      onRemoveFriend={stableHandleRemoveFriend}
                                      onBlockUser={stableHandleBlockUser}
                                      onReportUser={stableHandleReportUser}
                                      accountPreferences={accountPreferences}
                                      onCardLike={stableHandleSaveCard}
                                      onAddToCalendar={handleAddToCalendar}
                                      onShareCard={stableHandleShareCard}
                                      onPurchaseComplete={handlePurchaseComplete}
                                      boardsSessions={boardsSessions}
                                      onRefreshSessions={refreshAllSessions}
                                      onCreateGroupChat={handleCreateGroupChat}
                                      onAcceptPendingInvite={handleAcceptInvite}
                                      onDeclinePendingInvite={handleDeclineInvite}
                                      availableFriendsForCreate={availableFriendsForSessions}
                                      isCreatingGroupChat={isCreatingSession}
                                      userPreferences={userPreferences}
                                      savedCards={savedCards}
                                      onOpenPreferences={handleOpenPreferences}
                                      onOpenCollabPreferences={handleOpenCollabPreferences}
                                      onUnreadCountChange={setTotalUnreadMessages}
                                      onNavigateToFriendProfile={handleViewFriendProfile}
                                      onFriendAccepted={handleFriendAccepted}
                                      openDirectMessageWithUserId={pendingOpenDmUserId}
                                      onOpenDirectMessageHandled={handleOpenDirectMessageHandled}
                                      initialPanel={pendingConnectionsPanel}
                                      onInitialPanelHandled={handleInitialPanelHandled}
                                      deepLinkParams={connectionsDeepLinkParams}
                                      onDeepLinkHandled={handleDeepLinkHandled}
                                    />
                                  );
                                case 'saved':
                                  return (
                                    <SavedExperiencesPage
                                      isTabVisible={true}
                                      savedCards={savedCards}
                                      isLoading={isLoadingSavedCards}
                                      userPreferences={userPreferences}
                                      onScheduleFromSaved={handleScheduleFromSaved}
                                      onPurchaseFromSaved={handlePurchaseFromSavedSaved}
                                      onShareCard={stableHandleShareCard}
                                    />
                                  );
                                case 'likes':
                                  return (
                                    <LikesPage
                                      isTabVisible={true}
                                      savedCards={savedCards}
                                      isLoadingSavedCards={isLoadingSavedCards}
                                      isSavedCardsError={isSavedCardsError}
                                      onRetrySavedCards={refetchSavedCards}
                                      isLoadingCalendarEntries={isLoadingCalendarEntries}
                                      calendarEntries={calendarEntries}
                                      userPreferences={userPreferences}
                                      accountPreferences={accountPreferences}
                                      navigationData={activityNavigation}
                                      onNavigationComplete={handleNavigationComplete}
                                      deepLinkParams={likesDeepLinkParams}
                                      onDeepLinkHandled={handleDeepLinkHandled}
                                      onPurchaseFromSaved={handlePurchaseFromSavedLikes}
                                      onRemoveFromCalendar={stableHandleRemoveFromCalendar}
                                      onShareCard={stableHandleShareCard}
                                      onAddToCalendar={handleAddToCalendarFromLikes}
                                      onShowQRCode={handleShowQRCode}
                                      onExplore={handleNavigateToExploreFromLikes}
                                    />
                                  );
                                case 'profile':
                                  return (
                                    <ProfilePage
                                      isTabVisible={true}
                                      onSignOut={handleSignOutFromProfile}
                                      onUserIdentityUpdate={handleUserIdentityUpdate}
                                      onNavigateToActivity={stableHandleNavigateToActivity}
                                      onNavigateToConnections={handleNavigateToConnectionsFromProfile}
                                      onViewFriendProfile={handleViewFriendProfile}
                                      savedExperiences={savedExperiencesCountMemo}
                                      scheduledCount={scheduledCountMemo}
                                      notificationsEnabled={notificationsEnabled}
                                      onNotificationsToggle={stableHandleNotificationsToggle}
                                      userIdentity={userIdentity}
                                      onFinishSetup={beginFinishSetup}
                                    />
                                  );
                                default:
                                  return null;
                              }
                            })()}
                          </View>
                        )}
                      </View>
                      </TabSwitchHost>

                      {/* Coach Mark Spotlight Overlay */}
                      <SpotlightOverlay />
                      {attendanceClaimOverlay}

                      {/* Bottom Navigation — ORCH-0589 floating glass capsule with orange spotlight.
                          ORCH-1016: hidden while a full detail/checkout sheet is open
                          (bottomNavHidden) so its content/CTA isn't painted over by the nav. */}
                      {!bottomNavHidden && (
                      <CoachMarkNavigationGate layout={layout}>
                        <View style={styles.glassNavWrapper}>
                          <GlassBottomNavWithCoach
                            currentPage={currentPage as BottomNavPage}
                            onNavigate={(page: BottomNavPage) => {
                              markTabSwitch('T2a.onNavigate');
                              logger.action(`Tab pressed: ${page}`);
                              markTabSwitch('T2b.afterLog');
                              // Issue #1638 — raise the pending state on the URGENT lane,
                              // BEFORE the transition below is scheduled. This is the half
                              // ORCH-0995 never had: the transition de-prioritizes the
                              // mount, but React keeps the PREVIOUS UI committed for the
                              // whole render, and with no Suspense boundary and no
                              // isPending consumer there was nothing to show in the gap —
                              // so the pill moved, the haptic fired, and the user kept
                              // staring at the screen they had just left (measured on a
                              // Samsung SM-A725F: 694ms p50 / 1576ms p90 from tap to the
                              // destination's first frame). This paints the DESTINATION's
                              // own structure on the tap frame; TabSwitchHost clears it
                              // from the destination's own commit, never from a timer.
                              // Imperative-by-ref so this 2900-line shell does not
                              // re-render to show it.
                              tabSwitchHostRef.current?.beginSwitch(page);
                              // Closing profile overlays is URGENT — it must commit
                              // synchronously so the overlay is gone before the new
                              // screen paints.
                              closeProfileOverlays();
                              // ORCH-0995 IMPLEMENT-2: de-prioritize the heavy screen
                              // mount. The switch(currentPage) IIFE unmounts the old
                              // screen and mounts the new (often heavy) one synchronously
                              // when currentPage commits. Wrapping it in a transition lets
                              // the urgent optimistic nav highlight (GlassBottomNav
                              // pendingPage) + spotlight animation commit first; the mount
                              // is interruptible and no longer blocks tap feedback. The
                              // mount structure is unchanged — only WHEN setCurrentPage
                              // commits is deferred.
                              //
                              // Issue #1638 RE-AFFIRMED THIS, WITH NUMBERS, rather than
                              // reversing it. Samsung SM-A725F, 53 cold-launched switches:
                              // the transition costs 48ms p50 / 106ms p90 of pure
                              // scheduling gap (T4−T3) — 7% of the 694ms p50 tap-to-frame
                              // total — while the JS thread blocks for 256ms p50 / 703ms
                              // p90 during the commit anyway, so the transition buys no
                              // responsiveness. What it DOES buy is ORDERING: it is the
                              // only reason an urgent update (the pending scaffold above,
                              // and the nav highlight) can commit and PAINT before the
                              // heavy mount. Delete it and both land in the same render
                              // pass — the scaffold could never paint first and ORCH-0995's
                              // "highlight is hostage to the mount" defect returns.
                              // Re-render restarts were ruled out as a reason to remove it:
                              // pre-commit render passes measured p50 1 / p90 1 / max 2.
                              React.startTransition(() => {
                                markTabSwitch('T3.schedule');
                                setCurrentPage(page);
                              });
                            }}
                            labels={tabLabels}
                            badges={{
                              connections: totalUnreadMessages,
                              likes: totalUnreadBoardMessages,
                            }}
                          />
                        </View>
                      </CoachMarkNavigationGate>
                      )}
                    </View>

                    {/* Share Modal */}
                    <ShareModal
                      isOpen={showShareModal}
                      onClose={() => { logger.action('Share modal closed'); setShowShareModal(false) }}
                      experienceData={shareData?.experienceData}
                      dateTimePreferences={shareData?.dateTimePreferences}
                      userPreferences={userPreferences}
                      accountPreferences={accountPreferences}
                    />



                    {/* Post-Experience Review Modal — ONE instance (ORCH-1063), fed by
                        BOTH entries: the scheduled calendar poll (locked, opens on
                        "did you go?") and #1687's voluntary "Been here" tap
                        (dismissible, opens on the rating step). */}
                    {retainedReviewTarget && (
                      <PostExperienceModal
                        visible={
                          reviewModalPolicy.render &&
                          activeReviewTarget !== null &&
                          (voluntaryPlaceReview ? voluntaryPromptPresentable : showReviewModal)
                        }
                        review={retainedReviewTarget}
                        voluntaryVisit={voluntaryPlaceReview}
                        dismissible={!!voluntaryPlaceReview}
                        onNativeShow={markPlaceReviewPromptShown}
                        onNativeDismiss={markPlaceReviewPromptDismissed}
                        onComplete={() => {
                          if (voluntaryPlaceReview) {
                            // The write already landed — arm the deck control's
                            // "Thank you" flash and clear the request.
                            confirmPlaceReviewRequest();
                            deferScheduledPrompt();
                            return;
                          }
                          dismissReview();
                          // Check for next pending review after a brief delay
                          setTimeout(() => recheckPending(), 1000);
                        }}
                        onCancel={() => {
                          if (voluntaryPlaceReview) {
                            // Nothing was written, so nothing is undone and the
                            // control returns to rest with no flash.
                            cancelPlaceReviewRequest();
                            // #1687 rework (P2-2) — a scheduled prompt that armed
                            // during the voluntary session must NOT be handed the
                            // same modal instance in this commit. Pressing ✕ would
                            // open a LOCKED prompt the user cannot dismiss. It goes
                            // back to arming and presents on its own delay.
                            deferScheduledPrompt();
                            return;
                          }
                          dismissReview();
                        }}
                      />
                    )}

                  </View>
                </ErrorBoundary>

                {collabPreferencesShown ? (
          <ErrorBoundary>
            <PreferencesSheet
              visible={showCollabPreferences && collabPreferencesTarget !== null}
              surfaceId={COLLAB_PREFERENCES_SURFACE_ID}
              onClose={() => {
                logger.action('Close collab preferences');
                setShowCollabPreferences(false);
                setCollabPreferencesTarget(null);
                // ORCH-0902 follow-up (2026-05-21): the ORCH-0446B refreshKey
                // bump is retired. Under CR-1+CR-3+CR-9 the deck is driven by
                // `collaboration_sessions.deck_version`; the server-side
                // recompute_deck_version_after_prefs_change trigger bumps it
                // only on a real hash change, and RecommendationsContext's
                // deck-version transition effect honors CR-3 ("each client
                // finishes V_n before transitioning"). Unconditionally
                // resetting the local deck on every sheet close (including
                // cancel/backdrop dismiss) wiped recommendations even when
                // nothing changed — visible to operator as "No spots match
                // right now" the moment the sheet closed.
              }}
              sessionId={collabPreferencesShown.sessionId}
              sessionName={collabPreferencesShown.sessionName}
              accountPreferences={{
                currency: accountPreferences?.currency || "USD",
                measurementSystem:
                  (accountPreferences?.measurementSystem as
                    | "Metric"
                    | "Imperial") || "Imperial",
              }}
            />
          </ErrorBoundary>
        ) : showPreferences || preferencesSurfaceUp ? (
          <ErrorBoundary>
            <PreferencesSheet
              visible={showPreferences}
              surfaceId={PREFERENCES_SURFACE_ID}
              onClose={() => {
                logger.action('Close preferences');
                setShowPreferences(false);
              }}
              onSave={handlers.handleSavePreferences}
              accountPreferences={{
                currency: accountPreferences?.currency || "USD",
                measurementSystem:
                  (accountPreferences?.measurementSystem as
                    | "Metric"
                    | "Imperial") || "Imperial",
              }}
            />
          </ErrorBoundary>
                ) : null}

                {/* #4814 / #4832 — the shared-card arrival is mounted ONCE above
                    this session-keyed shell (SessionManagedAppContent), so a shell
                    remount or loading screen can never unmount a presented card.
                    The shell only publishes readiness (usePublishSharedCardArrivalShell). */}

              </CoachMarkProvider>
              </NavigationProvider>
            </MobileFeaturesProvider>
          </RecommendationsProvider>
        </CardsCacheProvider>
        <ToastContainer />
        <OtaUpdateBanner
          isVisible={isUpdateReady && !isDismissed}
          onApply={applyUpdate}
          onDismiss={dismissBanner}
        />
      </ToastProvider>
      </>
    );
  }
}

const styles = StyleSheet.create({
  // ORCH-0589 v3 (R1): the transparent bottomNavigation from v2 was showing this
  // wrapper through. Page-level backgrounds cover this on non-Swipe pages; the
  // Swipe page (HomePage) already uses a near-black bg so no change is visible there.
  // ORCH-1191: recolored pure #000 → #0c0e12 (the app's canonical dark sheet base).
  // The deck-card detail sheets mount via `wrapInRNModal` (a SEPARATE OS overlay
  // window). When gorhom's sheet bg stops short of the physical bottom, the strip
  // below it is THIS root showing through the transparent modal — an in-modal
  // filler can't reach outside the modal frame, so the root must carry the color.
  // At #0c0e12 the strip blends with the dark detail sheets instead of a pure-black
  // band. Visually identical to #000 on the Swipe deck (5% lift, imperceptible).
  rootView: {
    flex: 1,
    backgroundColor: "#0c0e12",
  },
  profileLoadingContainer: {
    flex: 1,
    backgroundColor: colors.gray50,
    justifyContent: 'center',
    alignItems: 'center',
  },
  profileLoadingInner: {
    alignItems: 'center',
  },
  profileLoadingIcon: {
    width: 64,
    height: 64,
    backgroundColor: colors.primary,
    borderRadius: 32,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  profileLoadingEmoji: {
    color: colors.white,
    fontSize: 24,
  },
  profileLoadingText: {
    color: colors.gray500,
    fontSize: 16,
  },
  container: {
    flex: 1,
  },
  mainContent: {
    flex: 1,
  },
  // ORCH-0679 Wave 2.8 Path B: tabVisible/tabHidden styles deleted.
  // The all-tabs-always-mounted pattern was replaced with a switch(currentPage)
  // IIFE that mounts only the active tab. CI gate: check-active-tab-only.sh
  // enforces these style names cannot return.
  // ORCH-0589 v5 (T5): paddingTop 8 → 0. Nav now sits flush above the safe-area
  // bottom (home-indicator zone), giving the card 8pt more vertical space.
  // paddingBottom (via layout.bottomNavPadding on CoachMarkNavigationGate) is
  // preserved to keep home-indicator clearance.
  // ORCH-0600: position absolute so page content extends full-bleed under the
  // nav. Pages that need bottom clearance use layout.bottomNavTotalHeight.
  bottomNavigation: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "transparent",
    paddingTop: 0,
    zIndex: 50,
    elevation: 0,
  },
  // ORCH-0589 v5 (T1a): paddingHorizontal 20 → 8. Nav capsule visibly wider to
  // match the card's full-bleed horizontal reach, while still floating (not edge-to-edge).
  glassNavWrapper: {
    paddingHorizontal: 8,
  },
  // Floating Help Button styles
  floatingButtonContainer: {
    position: "absolute",
    // bottom is applied inline via layout.bottomNavTotalHeight + vs(24)
    right: s(24),
  },
  floatingButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 8,
  },
  dismissButton: {
    position: "absolute",
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#6b7280",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1,
    borderWidth: 2,
    borderColor: "white",
  },
});

// ORCH-1125 [cold deep-link "No QueryClient set" crash]: the App() wrapper that
// previously owned the PersistQueryClientProvider, the cacheReady cache-size
// gate, the persist options, and the AnimatedSplashScreen overlay was MOVED to
// the expo-router root layout (app/_layout.tsx) so the provider wraps <Stack/>
// and therefore EVERY route — including cold-routed public deep-links (/t/, /b/,
// /brand/) that never mount this Home route. AppContent now simply consumes the
// ambient root-level providers (StripeNativeProvider + PersistQueryClientProvider).
// Do NOT re-add a QueryClient provider here — the strict-grep gate
// scripts/ci/check-rq-provider-at-root-layout.sh enforces single-ownership at root.
function SessionManagedAppContent() {
  const sessionOwnerId = useAppStore(
    (state) => state.user?.id ?? "signed-out",
  );

  return (
    <>
      <SessionManagementProvider key={sessionOwnerId}>
        <AppContent />
      </SessionManagementProvider>
      {/* #4832: the shared-card arrival is mounted once in app/_layout.tsx,
          outside every screen (this shell is per index screen and is remounted
          on a session change); AppContent only publishes readiness. */}
    </>
  );
}

export default Sentry.wrap(SessionManagedAppContent);
