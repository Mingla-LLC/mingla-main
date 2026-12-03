/**
 * /partner/earnings — Mingla partner earnings screen. ORCH-1052 + ORCH-1054.
 *
 * Visible only to flagged Mingla partners (creator_accounts.partner_enabled =
 * true). Surfaces:
 *  - Partner Stripe Connect status (not connected → CTA, onboarding → resume,
 *    active → managed)
 *  - ORCH-1054: live partner_splits ledger. Per-currency totals (no FX),
 *    per-month + per-brand breakdowns, status badges, empty state on no
 *    splits yet. Multi-currency safe — each currency renders in its own
 *    section.
 *
 * Non-partners hit a friendly empty state directing them to support.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { showAlert } from "../../src/components/ui/showAlert";
import { describeUserFacingError } from "../../src/utils/paidPublishGuards";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useRouter } from "expo-router";
// ORCH-1081 — AsyncStorage for the one-time welcome-to-portfolio toast.
import AsyncStorage from "@react-native-async-storage/async-storage";
// ORCH-1331 — the screen gains its first text input (the NG bank form), so the
// body ScrollView routes through the canonical SmartScrollView wrapper
// (ORCH-0892-B: native = react-native-keyboard-controller's
// KeyboardAwareScrollView at the wrapper's DERIVED DEFAULT_BOTTOM_OFFSET;
// web = plain RN ScrollView). Focused-field keyboard avoidance is owned by
// the wrapper — no bespoke KAV plumbing, and the boot-fragile library import
// stays inside the SAFELISTED .native wrapper (ORCH-1296).
//
// #1834 [keyboard-blocks-bank-field] — that offset was documented here as a
// flat `bottomOffset=54` until it was measured on glass. It is now DERIVED in
// src/wrappers/SmartScrollView.native.tsx from three named terms:
//   DONE_BAR_OCCUPIED (KEYBOARD_TOOLBAR_HEIGHT - the library's OPENED_OFFSET —
//   53 on iOS 26+, 42 elsewhere) + INPUT_CHROME_BELOW_TEXT_FRAME (iOS 13.5 /
//   Android 3.16, measured) + MIN_VISIBLE_CLEARANCE (12)
//   => 78.5 iOS 26+ / 67.5 iOS <26 / 57.16 Android.
// 54 budgeted 1pt of visible clearance on iOS 26+, not 12, which put the
// focused field BEHIND the Done bar. Read the wrapper; never re-type a total.
import { ScrollView } from "../../src/wrappers/SmartScrollView";
// ORCH-1331 — success haptic on Paystack connect (native only).
import * as Haptics from "expo-haptics";

import {
  useDetachPartnerStripe,
  usePartnerStripeStatus,
  useRefreshPartnerAccountSession,
  useStartPartnerStripeOnboarding,
} from "../../src/hooks/usePartnerStripe";
// ORCH-1331 — Nigeria/Paystack payout rail (partner Transfer Recipient).
import {
  useDisconnectPartnerPaystack,
  usePartnerPaystackStatus,
} from "../../src/hooks/usePartnerPaystack";
import { PartnerPaystackOnboardForm } from "../../src/components/partner/PartnerPaystackOnboardForm";
import {
  usePartnerEarningsSummary,
  usePartnerSplits,
} from "../../src/hooks/usePartnerSplits";
// ORCH-1081 — partner_brand_links drives the "Ready to earn" nudge + the
// smarter splits empty-state copy.
import { usePartnerBrandLinks } from "../../src/hooks/usePartnerBrandLinks";
import type {
  PartnerSplitRow,
  PartnerSplitStatus,
} from "../../src/services/partnerSplitsService";
import {
  color,
  radius,
  space,
  type,
} from "../../src/constants/designSystem";
import { Button } from "../../src/components/ui/Button";
import { GlassCard } from "../../src/components/ui/GlassCard";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { BrandStripeCountryPicker } from "../../src/components/brand/BrandStripeCountryPicker";
import { getStripeSupportedCountry } from "../../src/constants/stripeSupportedCountries";
// #4736 — partner payouts stay in the app on a phone: the native secure setup
// for onboarding, the in-app failure / "on a computer" state otherwise.
// Never a browser (I-4736-PHONE-NO-BROWSER-BANK).
import {
  ConnectOnboardingNative,
  isNativeConnectModuleAvailable,
} from "../../src/components/stripe/ConnectOnboardingNative";
import {
  decideConnectOnboardingSurface,
  secureSetupFailureReason,
  unavailableSurfaceReason,
  type SecureSetupFailureReason,
  type SecureSetupSurface,
} from "../../src/components/stripe/nativeConnectOnboarding";
import { ConnectSetupFailedState } from "../../src/components/stripe/ConnectSetupFailedState";
import { useNativeConnectOnboardingRelease } from "../../src/hooks/useNativeConnectOnboardingRelease";
import { reportSecureSetupFailure } from "../../src/components/brand/brandSetupAnalytics";
// #4736 (OD-1 b) — partner payout management on a phone: native payouts component.
import { NativePayoutsFlow } from "../../src/components/stripe/NativePayoutsFlow";
import { secureSetupT } from "../../src/components/stripe/secureSetupCopy";
import { refreshPartnerAccountSession } from "../../src/services/partnerStripeService";

const PARTNER_SUPPORT_MAILTO = "mailto:partners@usemingla.com" as const;

const RETURN_DEEP_LINK = "mingla-business://partner-onboarding-complete";

export default function PartnerEarningsScreen(): React.ReactElement {
  const router = useRouter();
  const statusQuery = usePartnerStripeStatus();
  const startOnboarding = useStartPartnerStripeOnboarding();
  const refreshSession = useRefreshPartnerAccountSession();
  const detachStripe = useDetachPartnerStripe();
  // #4736 — native secure setup for partner onboarding, and the in-app state
  // when it cannot open (or for management, which has no in-app screen yet).
  const nativeConnect = useNativeConnectOnboardingRelease(null, "partner");
  const [partnerNativeSecret, setPartnerNativeSecret] = useState<string | null>(null);
  const [partnerPayoutsOpen, setPartnerPayoutsOpen] = useState(false);
  const mintPartnerPayoutsSecret = useCallback(
    async (): Promise<string> => (await refreshPartnerAccountSession("payouts")).client_secret,
    [],
  );
  const partnerLoadFailedRef = useRef(false);
  const partnerOpenedAtRef = useRef<number | null>(null);
  const partnerAttemptRef = useRef(0);
  const [partnerFailure, setPartnerFailure] = useState<{
    variant: "failed" | "paused" | "computer";
    surface: SecureSetupSurface;
  } | null>(null);
  const showPartnerFailure = useCallback(
    (reason: SecureSetupFailureReason | null, surface: SecureSetupSurface, variant: "failed" | "paused" | "computer"): void => {
      if (reason !== null) {
        partnerAttemptRef.current += 1;
        const openedAt = partnerOpenedAtRef.current;
        partnerOpenedAtRef.current = null;
        reportSecureSetupFailure({
          surface,
          reason,
          platform: Platform.OS,
          brandId: null,
          secondsFromOpen: openedAt === null ? null : (Date.now() - openedAt) / 1000,
          attempt: partnerAttemptRef.current,
        });
      }
      setPartnerFailure({ variant, surface });
    },
    [],
  );
  // ORCH-1331 — Paystack rail status + detach (Nigeria).
  const paystackQuery = usePartnerPaystackStatus();
  const disconnectPaystack = useDisconnectPartnerPaystack();

  // Country selection — pre-onboarding. Hydrates from persisted
  // partner_country if set, else null so the user MUST pick explicitly.
  // Locked once a Stripe account exists (Accounts v2 doesn't allow changing
  // country post-create).
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  useEffect(() => {
    if (
      typeof statusQuery.data?.partner_country === "string" &&
      statusQuery.data.partner_country.length > 0
    ) {
      setSelectedCountry(statusQuery.data.partner_country);
    }
  }, [statusQuery.data?.partner_country]);

  // ORCH-1331 — "‹ Choose a different country" re-opens the country sheet
  // immediately on return (the picker's defaultOpen affordance; design §1.4).
  const [reopenPickerOnReturn, setReopenPickerOnReturn] = useState(false);

  const stripeAccountStatus = statusQuery.data?.status ?? "not_connected";
  const paystackConnected = paystackQuery.data?.connected === true;
  // ORCH-1331 — either active rail locks the country choice (design §2 row 4).
  const countryLocked = stripeAccountStatus !== "not_connected" ||
    paystackConnected;

  const handleSelectCountry = useCallback((code: string): void => {
    setReopenPickerOnReturn(false);
    setSelectedCountry(code);
  }, []);

  const handleNgCancel = useCallback((): void => {
    setSelectedCountry(null);
    setReopenPickerOnReturn(true);
  }, []);

  const handleNgConnected = useCallback((): void => {
    if (Platform.OS !== "web") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
  }, []);

  const handleDisconnectPaystack = useCallback((): void => {
    showAlert(
      "Disconnect bank?",
      "Your bank account will be unlinked from Mingla partner payouts. Splits already paid stay in your bank. You can reconnect anytime — with the same or a different account.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: async () => {
            try {
              await disconnectPaystack.mutateAsync();
              // Fresh, explicit choice on return (design §4.2).
              setSelectedCountry(null);
              await paystackQuery.refetch();
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              showAlert("Couldn't disconnect", message);
            }
          },
        },
      ],
    );
  }, [disconnectPaystack, paystackQuery]);

  const handleStartOnboarding = useCallback(async () => {
    if (!statusQuery.data) return;
    if (selectedCountry === null) {
      console.warn("[partner/earnings] start tapped with no country selected");
      return;
    }
    try {
      const result = await startOnboarding.mutateAsync({
        country: selectedCountry,
        returnUrl: RETURN_DEEP_LINK,
      });
      if (Platform.OS === "web") {
        // Web: navigate inline.
        if (typeof window !== "undefined") {
          window.location.href = result.onboarding_url;
        }
        return;
      }
      // #4736 — phone: the native secure setup, or the in-app state.
      const surfaceInput = {
        os: Platform.OS,
        flagLive: nativeConnect.flagLive,
        devForce: nativeConnect.devForce,
        moduleAvailable: isNativeConnectModuleAvailable(),
        loadFailed: partnerLoadFailedRef.current,
      };
      if (decideConnectOnboardingSurface(surfaceInput) === "native") {
        partnerOpenedAtRef.current = Date.now();
        setPartnerNativeSecret(result.client_secret);
        return;
      }
      const reason = unavailableSurfaceReason(surfaceInput);
      showPartnerFailure(reason, "partner_onboarding", reason === "sdk_load_error" ? "failed" : "paused");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[partner/earnings] onboarding launch failed:", message);
      showAlert("Couldn't start payout setup", "Check your connection and try again.");
    }
  }, [statusQuery, startOnboarding, selectedCountry, nativeConnect.flagLive, nativeConnect.devForce, showPartnerFailure]);

  const handlePartnerNativeExit = useCallback((): void => {
    setPartnerNativeSecret(null);
    partnerOpenedAtRef.current = null;
    void statusQuery.refetch();
  }, [statusQuery]);

  const handlePartnerNativeLoadError = useCallback((event: unknown): void => {
    partnerLoadFailedRef.current = true;
    setPartnerNativeSecret(null);
    const reason = secureSetupFailureReason(event);
    showPartnerFailure(reason, "partner_onboarding", reason === "native_unavailable" ? "paused" : "failed");
  }, [showPartnerFailure]);

  const handlePartnerRetry = useCallback((): void => {
    partnerLoadFailedRef.current = false;
    setPartnerFailure(null);
    void handleStartOnboarding();
  }, [handleStartOnboarding]);

  const fetchPartnerFreshSecret = useCallback(async (): Promise<string> => {
    const fresh = await refreshSession.mutateAsync("onboarding");
    return fresh.client_secret;
  }, [refreshSession]);

  const handleManageStripe = useCallback(async () => {
    if (!statusQuery.data) return;
    if (Platform.OS !== "web") {
      // #4736 (OD-1 b) — the native payouts component inside the app.
      setPartnerPayoutsOpen(true);
      return;
    }
    try {
      const result = await refreshSession.mutateAsync("account_management");
      // Edge fn already builds the full URL with session + account_id +
      // return_to. The return_to it sets is the onboarding-complete deep
      // link, which iOS auth-session honors for dismissal — same effect.
      if (typeof window !== "undefined") {
        window.location.href = result.target_url;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("[partner/earnings] manage launch failed:", message);
    }
  }, [statusQuery, refreshSession]);

  const handleDisconnectStripe = useCallback((): void => {
    showAlert(
      "Disconnect your payout account?",
      "Your partner payout account will be unlinked from Mingla. Already-paid splits remain on the existing account. You can reconnect anytime — possibly with a different country or business.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Disconnect",
          style: "destructive",
          onPress: async () => {
            try {
              await detachStripe.mutateAsync();
              statusQuery.refetch();
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              showAlert("Couldn't disconnect", message);
            }
          },
        },
      ],
    );
  }, [detachStripe, statusQuery]);

  // ORCH-1052 hotfix — modal presentation + explicit close button so the
  // screen is dismissable (was unreachable to back out of without crashing
  // the back-stack).
  const handleClose = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/account" as never);
    }
  }, [router]);

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <Stack.Screen
        options={{
          // Push (not modal). Modal pageSheet on iOS caused a compress-and-
          // restore animation when ASWebAuthenticationSession prepared its
          // consent dialog over the modal — visible as a swipe glitch right
          // before the iOS browser popup. We render our own header + close X
          // below, so swipe-down-to-dismiss isn't needed.
          headerShown: false,
        }}
      />
      {/* Canonical ChromeRow header — close (LEFT) → centered title → right
          spacer. Matches VenueCreatorWizard + the app/account/* screens. */}
      <View style={styles.header}>
        <IconChrome
          icon="close"
          size={36}
          onPress={handleClose}
          accessibilityLabel="Close partner earnings"
          testID="partner-earnings-close-button"
        />
        <View style={styles.headerMid}>
          <Text style={styles.headerTitle}>Earnings</Text>
        </View>
        <View style={styles.headerRightSlot} />
      </View>

      {/* ORCH-1081 — welcome-to-portfolio toast: fires once per (partner,
          brand_id) pair when the link first goes accepted. Tracks dismissal
          via AsyncStorage so it never replays. */}
      <PortfolioWelcomeToast />

      {/* ORCH-1331 — SmartScrollView body (design §2 row 7): the wrapper's
          KeyboardAwareScrollView keeps the NG form's account input above the
          keyboard; keyboardShouldPersistTaps so the Verify CTA fires on the
          first tap with the keyboard up; drag dismisses. */}
      {partnerNativeSecret !== null ? (
        <ConnectOnboardingNative
          key={partnerNativeSecret}
          brandId=""
          clientSecret={partnerNativeSecret}
          fetchFreshClientSecret={fetchPartnerFreshSecret}
          onExit={handlePartnerNativeExit}
          onLoadError={handlePartnerNativeLoadError}
        />
      ) : null}
      {Platform.OS !== "web" ? (
        <NativePayoutsFlow
          open={partnerPayoutsOpen}
          title={secureSetupT("secureSetup.payoutsTitle.partner")}
          surface="partner_management"
          brandId={null}
          mintSecret={mintPartnerPayoutsSecret}
          native={nativeConnect}
          onClose={(): void => {
            setPartnerPayoutsOpen(false);
            void statusQuery.refetch();
          }}
          onSupport={(): void => {
            void Linking.openURL(PARTNER_SUPPORT_MAILTO);
          }}
        />
      ) : null}
      {partnerFailure !== null && Platform.OS !== "web" ? (
        <ScrollView contentContainerStyle={styles.scroll}>
          <ConnectSetupFailedState
            variant={partnerFailure.variant}
            surface={partnerFailure.surface}
            attempt={Math.max(1, partnerAttemptRef.current)}
            onRetry={partnerFailure.variant === "failed" ? handlePartnerRetry : undefined}
            onBack={(): void => setPartnerFailure(null)}
            onSupport={(): void => {
              void Linking.openURL(PARTNER_SUPPORT_MAILTO);
            }}
          />
        </ScrollView>
      ) : (
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        {statusQuery.isLoading ? (
          <View style={styles.center}>
            <ActivityIndicator color={color.text1} />
          </View>
        ) : statusQuery.error ? (
          <GlassCard variant="elevated" radius="md" padding={space[6]}>
            <Text style={styles.cardTitle}>Couldn't load partner status</Text>
            <Text style={styles.cardBody}>
              {describeUserFacingError(statusQuery.error, {
                screen: "partner_earnings_status",
                fallback: "Pull down or tap Try again.",
              })}
            </Text>
            <View style={{ marginTop: space[4] }}>
              <Button
                variant="secondary"
                size="md"
                label="Retry"
                onPress={() => {
                  void statusQuery.refetch();
                }}
              />
            </View>
          </GlassCard>
        ) : statusQuery.data?.partner_enabled === false ? (
          <GlassCard variant="elevated" radius="md" padding={space[6]}>
            <Text style={styles.cardTitle}>Not a Mingla partner yet</Text>
            <Text style={styles.cardBody}>
              Mingla partners earn a share of every paid event they help bring
              in. Want in? Email{" "}
              <Text
                style={styles.link}
                onPress={() => Linking.openURL("mailto:partners@usemingla.com")}
              >
                partners@usemingla.com
              </Text>
              .
            </Text>
          </GlassCard>
        ) : paystackQuery.isLoading ? (
          // ORCH-1331 — the paystack status joins the screen-level loading
          // gate AFTER the partner gate (non-partners never reach it).
          <View style={styles.center}>
            <ActivityIndicator color={color.text1} />
          </View>
        ) : paystackQuery.error ? (
          // ORCH-1331 — joins the same screen-level error branch (design §4.1).
          <GlassCard variant="elevated" radius="md" padding={space[6]}>
            <Text style={styles.cardTitle}>Couldn't load partner status</Text>
            <Text style={styles.cardBody}>
              {describeUserFacingError(paystackQuery.error, {
                screen: "partner_earnings_paystack",
                fallback: "Pull down or tap Try again.",
              })}
            </Text>
            <View style={{ marginTop: space[4] }}>
              <Button
                variant="secondary"
                size="md"
                label="Retry"
                onPress={() => {
                  void paystackQuery.refetch();
                }}
              />
            </View>
          </GlassCard>
        ) : (
          <>
            <StatusBlock
              status={statusQuery.data?.status ?? "not_connected"}
              country={statusQuery.data?.country ?? null}
              externalCurrencies={
                statusQuery.data?.external_account_currencies ?? []
              }
              onStart={handleStartOnboarding}
              starting={startOnboarding.isPending}
              startError={startOnboarding.error?.message ?? null}
              selectedCountry={selectedCountry}
              onSelectCountry={handleSelectCountry}
              countryLocked={countryLocked}
              reopenPicker={reopenPickerOnReturn}
              onManage={handleManageStripe}
              managing={refreshSession.isPending}
              onDisconnect={handleDisconnectStripe}
              disconnecting={detachStripe.isPending}
              paystackConnected={paystackConnected}
              paystackBankName={paystackQuery.data?.bank_name ?? null}
              paystackAccountMasked={paystackQuery.data?.account_number_masked ??
                null}
              paystackAccountName={paystackQuery.data?.account_name ?? null}
              onDisconnectPaystack={handleDisconnectPaystack}
              disconnectingPaystack={disconnectPaystack.isPending}
              onNgCancel={handleNgCancel}
              onNgConnected={handleNgConnected}
            />
            {/* ORCH-1081 — Ready-to-earn nudge. Visible only when the partner is
                connected (status=active) AND has zero partner_brand_links. */}
            {statusQuery.data?.status === "active" ? <ReadyToEarnNudge /> : null}
            <PartnerSplitsSection />
          </>
        )}
      </ScrollView>
      )}
    </SafeAreaView>
  );
}

/**
 * ORCH-1081 — Ready-to-earn nudge card. Renders only when the active partner
 * has ZERO partner_brand_links. CTA drives them to the brand-creation wizard
 * with partner_mode=client so step 1 lands with mode='client' already set.
 */
function ReadyToEarnNudge(): React.ReactElement | null {
  const router = useRouter();
  const linksQuery = usePartnerBrandLinks();
  if (linksQuery.isLoading) return null;
  const links = linksQuery.data ?? [];
  if (links.length > 0) return null;
  return (
    <GlassCard variant="elevated" radius="md" padding={space[6]}>
      <Text style={styles.nudgeEyebrow}>✨ READY TO START EARNING?</Text>
      <Text style={styles.cardTitle}>Set up your first partner brand</Text>
      <Text style={styles.cardBody}>
        Partners earn 0.15% of every ticket sold on brands you help set up.
      </Text>
      <Text style={styles.nudgeStep}>① Create a brand for a venue you know</Text>
      <Text style={styles.nudgeStep}>② Build it out (events, cover, etc.)</Text>
      <Text style={styles.nudgeStep}>③ Invite the real owner</Text>
      <View style={{ marginTop: space[4] }}>
        <Button
          variant="primary"
          size="md"
          fullWidth
          label="Set up your first partner brand"
          trailingIcon="chevR"
          onPress={() => router.push("/brand/new?partner_mode=client" as never)}
          accessibilityLabel="Set up your first partner brand"
        />
      </View>
    </GlassCard>
  );
}

/**
 * ORCH-1081 — Welcome-to-portfolio toast. On first /partner/earnings open
 * AFTER a partner_brand_links row went accepted, we surface a celebratory
 * dismissable toast. Dismissal is persisted per (link.id) so it never
 * replays — we treat each accepted link as a one-shot.
 */
const WELCOME_DISMISSED_KEY = "mingla-business:partner:portfolio:welcomeDismissed:v1";

function PortfolioWelcomeToast(): React.ReactElement | null {
  const linksQuery = usePartnerBrandLinks();
  const [showLink, setShowLink] = useState<{ id: string; brand: string } | null>(
    null,
  );
  const [dismissedIds, setDismissedIds] = useState<Set<string> | null>(null);

  // Load dismissed ids once.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem(WELCOME_DISMISSED_KEY);
        if (cancelled) return;
        if (raw === null) {
          setDismissedIds(new Set());
          return;
        }
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setDismissedIds(new Set(parsed.filter((v): v is string => typeof v === "string")));
        } else {
          setDismissedIds(new Set());
        }
      } catch {
        if (!cancelled) setDismissedIds(new Set());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Pick the first un-dismissed accepted link.
  useEffect(() => {
    if (dismissedIds === null) return;
    const links = linksQuery.data ?? [];
    const accepted = links.find(
      (r) => r.accepted_at !== null && !dismissedIds.has(r.id),
    );
    if (accepted) {
      setShowLink({
        id: accepted.id,
        brand: accepted.brand?.name ?? "your brand",
      });
    }
  }, [linksQuery.data, dismissedIds]);

  const handleDismiss = useCallback((): void => {
    if (showLink === null || dismissedIds === null) return;
    const next = new Set(dismissedIds);
    next.add(showLink.id);
    setDismissedIds(next);
    setShowLink(null);
    void AsyncStorage.setItem(
      WELCOME_DISMISSED_KEY,
      JSON.stringify(Array.from(next)),
    ).catch(() => undefined);
  }, [showLink, dismissedIds]);

  if (showLink === null) return null;
  return (
    <View style={styles.welcomeToastWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss welcome message"
        onPress={handleDismiss}
        style={styles.welcomeToast}
      >
        <Text style={styles.welcomeToastText}>
          🎉 Welcome aboard, partner of {showLink.brand}. You'll see splits
          here once they connect payouts and sell their first ticket.
        </Text>
        <Text style={styles.welcomeToastClose}>Tap to dismiss</Text>
      </Pressable>
    </View>
  );
}

/**
 * ORCH-1054 — partner_splits live ledger UI.
 *
 * Renders:
 *  - per-currency totals (transferred + pending + reversed; no FX between
 *    currencies per I-PROPOSED-PARTNER-TRANSFER-SOURCE-CURRENCY)
 *  - month + currency filter chips
 *  - per-split rows with status badge
 *  - empty state when the partner has no splits yet
 */
function PartnerSplitsSection(): React.ReactElement {
  const [currencyFilter, setCurrencyFilter] = useState<string | null>(null);
  const summaryQuery = usePartnerEarningsSummary();
  const splitsQuery = usePartnerSplits(
    currencyFilter ? { currency: currencyFilter } : {},
  );
  // ORCH-1081 — varies the empty-state copy depending on whether the partner
  // already has brands in flight.
  const linksQuery = usePartnerBrandLinks();

  const availableCurrencies = useMemo(() => {
    const set = new Set<string>();
    for (const bucket of summaryQuery.data?.totals_by_currency ?? []) {
      set.add(bucket.currency);
    }
    return Array.from(set).sort();
  }, [summaryQuery.data]);

  if (summaryQuery.isLoading) {
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <Text style={styles.cardTitle}>Splits</Text>
        <ActivityIndicator color={color.text1} />
      </GlassCard>
    );
  }

  if (summaryQuery.error) {
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <View style={styles.statusIndicatorRow}>
          <View style={styles.statusDotMuted} />
          <Text style={styles.statusLabelMuted}>SPLITS UNAVAILABLE</Text>
        </View>
        <Text style={styles.cardTitle}>Couldn't load splits</Text>
        <Text style={styles.cardBody}>
          {describeUserFacingError(summaryQuery.error, {
            screen: "partner_earnings_splits",
            fallback: "Your splits will show here once they load.",
          })}
        </Text>
      </GlassCard>
    );
  }

  const totals = summaryQuery.data?.totals_by_currency ?? [];
  const splits = splitsQuery.data ?? [];

  if (totals.length === 0) {
    // ORCH-1081 — copy varies based on partner_brand_links state.
    const links = linksQuery.data ?? [];
    const hasLinks = links.length > 0;
    const firstBrandName = hasLinks
      ? (links[0].brand?.name ?? "your brand")
      : null;
    const copy = hasLinks
      ? `Almost there. You've set up ${firstBrandName}. You'll see your first split as soon as their payouts are connected and tickets sell.`
      : "You'll see your first split as soon as a brand you set up makes a sale.";
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <Text style={styles.cardTitle}>Splits</Text>
        <Text style={styles.cardBody}>{copy}</Text>
      </GlassCard>
    );
  }

  return (
    <>
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <Text style={styles.cardTitle}>Earnings by currency</Text>
        {totals.map((bucket) => (
          <View key={bucket.currency} style={styles.currencyRow}>
            <Text style={styles.currencyLabel}>
              {bucket.currency.toUpperCase()}
            </Text>
            <View style={styles.currencyValues}>
              <Text style={styles.currencyTransferred}>
                Paid {formatCents(bucket.transferred_cents, bucket.currency)}
              </Text>
              {bucket.pending_cents > 0 ? (
                <Text style={styles.currencyPending}>
                  Pending {formatCents(bucket.pending_cents, bucket.currency)}
                </Text>
              ) : null}
              {bucket.reversed_cents > 0 ? (
                <Text style={styles.currencyReversed}>
                  Reversed {formatCents(bucket.reversed_cents, bucket.currency)}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </GlassCard>

      {availableCurrencies.length > 1 ? (
        <View style={styles.filterRow}>
          <Pressable
            accessibilityLabel="Show all currencies"
            style={[
              styles.filterChip,
              currencyFilter === null && styles.filterChipActive,
            ]}
            onPress={() => setCurrencyFilter(null)}
          >
            <Text
              style={
                currencyFilter === null
                  ? styles.filterChipTextActive
                  : styles.filterChipText
              }
            >
              All
            </Text>
          </Pressable>
          {availableCurrencies.map((cur) => (
            <Pressable
              key={cur}
              accessibilityLabel={`Filter ${cur}`}
              style={[
                styles.filterChip,
                currencyFilter === cur && styles.filterChipActive,
              ]}
              onPress={() => setCurrencyFilter(cur)}
            >
              <Text
                style={
                  currencyFilter === cur
                    ? styles.filterChipTextActive
                    : styles.filterChipText
                }
              >
                {cur.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <Text style={styles.cardTitle}>Recent splits</Text>
        {splits.length === 0 ? (
          <Text style={styles.cardBody}>
            No splits in this filter. Try clearing the currency filter.
          </Text>
        ) : (
          splits.map((row) => <SplitRow key={row.id} row={row} />)
        )}
      </GlassCard>
    </>
  );
}

function SplitRow({ row }: { row: PartnerSplitRow }): React.ReactElement {
  return (
    <View style={styles.splitRow}>
      <View style={styles.splitRowLeft}>
        <Text style={styles.splitAmount}>
          {formatCents(row.partner_share_cents, row.transfer_currency)}
        </Text>
        <Text style={styles.splitMeta}>
          {new Date(row.created_at).toLocaleDateString()} · order {row.order_id.slice(0, 8)}
        </Text>
      </View>
      <StatusBadge status={row.status} />
    </View>
  );
}

function StatusBadge({ status }: { status: PartnerSplitStatus }): React.ReactElement {
  // ORCH-1052 hotfix — semantic-token alignment so badges read on dark canvas.
  const map: Record<PartnerSplitStatus, { label: string; color: string; bg: string }> = {
    transferred: { label: "Transferred", color: color.success, bg: color.successTint },
    pending: { label: "Pending", color: color.warning, bg: color.warningTint },
    blocked_currency_mismatch: { label: "Blocked — currency", color: color.danger, bg: color.errorTint },
    blocked_no_stripe: { label: "Blocked — no payout account", color: color.danger, bg: color.errorTint },
    // ORCH-1331 — Paystack rail: no active Transfer Recipient at sale time.
    blocked_no_paystack: { label: "Blocked — no Nigerian bank", color: color.danger, bg: color.errorTint },
    failed: { label: "Failed", color: color.danger, bg: color.errorTint },
    reversed: { label: "Reversed", color: color.text3, bg: color.fill.tile },
    reversed_pending: { label: "Reversed (pending)", color: color.text3, bg: color.fill.tile },
  };
  const cfg = map[status];
  return (
    <View style={[styles.badge, { backgroundColor: cfg.bg }]}>
      <Text style={[styles.badgeText, { color: cfg.color }]}>{cfg.label}</Text>
    </View>
  );
}

function formatCents(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency.toUpperCase(),
      currencyDisplay: "narrowSymbol",
    }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

function StatusBlock(props: {
  status: string;
  country: string | null;
  externalCurrencies: string[];
  onStart: () => void;
  starting: boolean;
  startError: string | null;
  selectedCountry: string | null;
  onSelectCountry: (code: string) => void;
  countryLocked: boolean;
  /** ORCH-1331 — re-open the country sheet on mount (returning from the NG form). */
  reopenPicker: boolean;
  onManage: () => void;
  managing: boolean;
  onDisconnect: () => void;
  disconnecting: boolean;
  /** ORCH-1331 — Paystack rail state + actions. */
  paystackConnected: boolean;
  paystackBankName: string | null;
  paystackAccountMasked: string | null;
  paystackAccountName: string | null;
  onDisconnectPaystack: () => void;
  disconnectingPaystack: boolean;
  onNgCancel: () => void;
  onNgConnected: () => void;
}): React.ReactElement {
  const {
    status,
    country,
    externalCurrencies,
    onStart,
    starting,
    startError,
    selectedCountry,
    onSelectCountry,
    countryLocked,
    reopenPicker,
    onManage,
    managing,
    onDisconnect,
    disconnecting,
    paystackConnected,
    paystackBankName,
    paystackAccountMasked,
    paystackAccountName,
    onDisconnectPaystack,
    disconnectingPaystack,
    onNgCancel,
    onNgConnected,
  } = props;

  const selectedCountryMeta = selectedCountry
    ? getStripeSupportedCountry(selectedCountry)
    : null;
  const partnerCurrency = selectedCountryMeta?.defaultCurrency ?? null;
  const currencyHelper = partnerCurrency
    ? `You'll be paid in ${partnerCurrency}. You'll only be able to partner with brands that sell in ${partnerCurrency}; invitations in other currencies will be blocked.`
    : "Pick the country where you'll get paid out. It's locked after setup, and you'll only be able to partner with brands selling in the matching currency.";

  if (status === "active") {
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <View style={styles.statusIndicatorRow}>
          <View style={styles.statusDotSuccess} />
          <Text style={styles.statusLabelSuccess}>PAYOUTS READY</Text>
        </View>
        <Text style={styles.cardTitle}>You're earning</Text>
        <Text style={styles.cardBody}>
          Your payout account is active
          {country ? ` (${country})` : ""}.
          {externalCurrencies.length > 0
            ? ` We can settle in ${externalCurrencies.join(", ").toUpperCase()}.`
            : ""}
        </Text>
        <View style={{ marginTop: space[4] }}>
          <Button
            variant="primary"
            size="md"
            fullWidth
            label={managing ? "Opening…" : "Manage payout account"}
            loading={managing}
            disabled={managing || disconnecting}
            onPress={onManage}
            accessibilityLabel="Manage payout account"
          />
        </View>
        <View style={{ marginTop: space[4] }}>
          <Button
            variant="secondary"
            size="md"
            fullWidth
            label={disconnecting ? "Disconnecting…" : "Disconnect payout account"}
            labelStyle={{ color: color.danger }}
            loading={disconnecting}
            disabled={disconnecting || managing}
            onPress={onDisconnect}
            accessibilityLabel="Disconnect payout account"
          />
        </View>
      </GlassCard>
    );
  }

  // ORCH-1331 — PAYOUTS READY (Paystack). Same slot + card grammar as the
  // Stripe active card. Takes precedence over every Stripe branch except a
  // genuinely active Stripe account (mutually exclusive by backend 409s; if
  // both ever read true, the Stripe card above wins — defensive, unreachable).
  if (paystackConnected) {
    return (
      <GlassCard
        variant="elevated"
        radius="md"
        padding={space[6]}
        testID="partner-paystack-ready-card"
      >
        <View style={styles.statusIndicatorRow}>
          <View style={styles.statusDotSuccess} />
          <Text style={styles.statusLabelSuccess}>PAYOUTS READY</Text>
        </View>
        <Text style={styles.cardTitle}>You're earning</Text>
        <Text style={styles.cardBody}>
          Your partner payouts go to {paystackBankName ?? "your bank"}{" "}
          {paystackAccountMasked ?? ""} (NGN).
        </Text>
        <Text style={styles.paystackHolderRow}>
          Account holder: {paystackAccountName ?? "—"}
        </Text>
        <View style={{ marginTop: space[4] }}>
          <Button
            variant="secondary"
            size="md"
            fullWidth
            label={disconnectingPaystack ? "Disconnecting…" : "Disconnect bank"}
            labelStyle={{ color: color.danger }}
            loading={disconnectingPaystack}
            disabled={disconnectingPaystack}
            onPress={onDisconnectPaystack}
            accessibilityLabel="Disconnect Nigerian bank account"
            testID="partner-paystack-disconnect"
          />
        </View>
      </GlassCard>
    );
  }

  if (status === "restricted") {
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <View style={styles.statusIndicatorRow}>
          <View style={styles.statusDotWarning} />
          <Text style={styles.statusLabelWarning}>ACTION NEEDED</Text>
        </View>
        <Text style={styles.cardTitle}>Your payout account needs more info</Text>
        <Text style={styles.cardBody}>
          Resume setup to finish the details our payment partner is
          waiting on.
        </Text>
        <View style={{ marginTop: space[4] }}>
          <Button
            variant="primary"
            size="md"
            fullWidth
            label={starting ? "Opening…" : "Resume onboarding"}
            loading={starting}
            disabled={starting}
            onPress={onStart}
            accessibilityLabel="Resume bank setup"
          />
        </View>
        {startError ? (
          <View style={styles.inlineError}>
            <Text style={styles.inlineErrorText}>{startError}</Text>
          </View>
        ) : null}
      </GlassCard>
    );
  }

  if (status === "onboarding") {
    return (
      <GlassCard variant="elevated" radius="md" padding={space[6]}>
        <View style={styles.statusIndicatorRow}>
          <View style={styles.statusDotInfo} />
          <Text style={styles.statusLabelInfo}>IN PROGRESS</Text>
        </View>
        <Text style={styles.cardTitle}>Finish setting up payouts</Text>
        <Text style={styles.cardBody}>
          You started bank setup. Pick up where you left off.
        </Text>
        <View style={{ marginTop: space[4] }}>
          <Button
            variant="primary"
            size="md"
            fullWidth
            label={starting ? "Opening…" : "Resume onboarding"}
            loading={starting}
            disabled={starting}
            onPress={onStart}
            accessibilityLabel="Resume bank setup"
          />
        </View>
        {startError ? (
          <View style={styles.inlineError}>
            <Text style={styles.inlineErrorText}>{startError}</Text>
          </View>
        ) : null}
      </GlassCard>
    );
  }

  // ORCH-1331 — NG fork (design §1.4): picking Nigeria REPLACES the
  // not-connected card with the Paystack bank form; the picker is NOT
  // rendered in this state (its frozen trigger has no NG label — the form's
  // ghost back button returns to a re-opened country sheet instead).
  if (status === "not_connected" && selectedCountry === "NG" && !paystackConnected) {
    return (
      <PartnerPaystackOnboardForm
        onConnected={onNgConnected}
        onCancel={onNgCancel}
      />
    );
  }

  // not_connected
  const connectDisabled = starting || selectedCountry === null;
  return (
    <GlassCard variant="elevated" radius="md" padding={space[6]}>
      <View style={styles.statusIndicatorRow}>
        <View style={styles.statusDotMuted} />
        <Text style={styles.statusLabelMuted}>NOT CONNECTED</Text>
      </View>
      <Text style={styles.cardTitle}>Connect your payout account</Text>
      <Text style={styles.cardBody}>
        Mingla pays partners through our payment partner. Set up your
        payout account once — your bank details go straight to our payment
        partner, never to Mingla.
      </Text>
      <View style={styles.countryPickerWrap}>
        <BrandStripeCountryPicker
          value={selectedCountry}
          onChange={onSelectCountry}
          disabled={countryLocked || starting}
          helperText={currencyHelper}
          // ORCH-1331 — Nigeria rides the designed extraOptions slot; NG is
          // NEVER added to STRIPE_SUPPORTED_COUNTRIES (I-PROPOSED-T).
          extraOptions={[
            { code: "NG", name: "Nigeria", currency: "NGN", sublabel: "Bank transfer" },
          ]}
          // Returning from the NG form re-opens the sheet for a fresh pick.
          defaultOpen={reopenPicker}
        />
      </View>
      <View style={{ marginTop: space[4] }}>
        <Button
          variant="primary"
          size="md"
          fullWidth
          label={
            starting
              ? "Opening…"
              : selectedCountry === null
                ? "Pick a country first"
                : "Connect bank"
          }
          loading={starting}
          disabled={connectDisabled}
          onPress={onStart}
          accessibilityLabel="Connect bank"
        />
      </View>
      {startError ? (
        <View style={styles.inlineError}>
          <Text style={styles.inlineErrorText}>{startError}</Text>
        </View>
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  // ORCH-1052 hotfix — Mingla brand alignment. Dark canvas + white-alpha text
  // + accent.warm for primary actions + GlassCard for sections (used in JSX
  // instead of bespoke white cards). Mirrors account.tsx / brand screens.
  safe: { flex: 1, backgroundColor: color.canvas },
  scroll: {
    paddingHorizontal: space[4],
    paddingTop: space[4],
    paddingBottom: space[9],
    gap: space[4],
  },
  center: { paddingVertical: space[9], alignItems: "center" },

  // Canonical ChromeRow header — close (LEFT) + centered title + right spacer.
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    gap: space[2],
  },
  headerMid: {
    flex: 1,
    alignItems: "center",
  },
  headerTitle: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  headerRightSlot: {
    width: 36,
  },

  // Card body content
  cardTitle: {
    ...type.h1,
    color: color.text1,
    marginTop: space[1],
  },
  cardBody: {
    ...type.body,
    color: color.text2,
    marginTop: space[1],
  },
  // #4420 — links are text, not orange (orange is Create / nav / progress only).
  link: {
    color: color.text1,
    textDecorationLine: "underline",
  },

  // Status indicator row (dot + label above title)
  statusIndicatorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  statusDotSuccess: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.success,
  },
  statusDotWarning: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.warning,
  },
  statusDotInfo: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.info,
  },
  statusDotMuted: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.text3,
  },
  statusLabelSuccess: { ...type.label, color: color.success },
  // ORCH-1331 — PAYOUTS READY (Paystack) holder caption.
  paystackHolderRow: {
    ...type.caption,
    color: color.text3,
    marginTop: space[1],
  },
  statusLabelWarning: { ...type.label, color: color.warning },
  statusLabelInfo: { ...type.label, color: color.info },
  statusLabelMuted: { ...type.label, color: color.text3 },

  countryPickerWrap: {
    marginTop: space[4],
    marginBottom: space[4],
  },

  // Inline error pill — shows under primary button when Stripe call fails
  inlineError: {
    marginTop: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.errorTint,
    borderWidth: 1,
    borderColor: color.danger,
  },
  inlineErrorText: {
    ...type.small,
    color: color.danger,
  },

  // ORCH-1054 partner_splits ledger
  currencyRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: space[2],
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  currencyLabel: {
    ...type.row,
    color: color.text1,
  },
  currencyValues: { alignItems: "flex-end" },
  currencyTransferred: {
    ...type.row,
    color: color.success,
  },
  currencyPending: {
    ...type.small,
    color: color.warning,
  },
  currencyReversed: {
    ...type.small,
    color: color.text3,
  },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    marginTop: space[2],
  },
  filterChip: {
    paddingVertical: space[1] + 2,
    paddingHorizontal: space[2] + 4,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
  },
  // #4420 — the selected chip is the selected material, not an orange fill.
  filterChipActive: {
    backgroundColor: color.card3,
    borderColor: color.lineStrong,
  },
  filterChipText: {
    ...type.caption,
    color: color.text2,
  },
  filterChipTextActive: {
    ...type.caption,
    color: color.text1,
  },
  splitRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: space[2] + 2,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  splitRowLeft: { flex: 1, paddingRight: space[2] },
  splitAmount: {
    ...type.row,
    color: color.text1,
  },
  splitMeta: {
    ...type.caption,
    color: color.text3,
    marginTop: 2,
  },
  badge: {
    paddingVertical: space[1],
    paddingHorizontal: space[2] + 2,
    borderRadius: radius.full,
  },
  badgeText: {
    ...type.label,
  },
  // ORCH-1081 — Ready-to-earn nudge typography.
  nudgeEyebrow: {
    ...type.label,
    color: color.text3,
    marginBottom: space[1],
  },
  nudgeStep: {
    ...type.body,
    color: color.text2,
    marginTop: 4,
  },
  welcomeToastWrap: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
  },
  welcomeToast: {
    backgroundColor: color.successTint,
    borderRadius: radius.md,
    paddingVertical: space[2] + 2,
    paddingHorizontal: space[4],
    borderWidth: 1,
    borderColor: color.line,
  },
  welcomeToastText: {
    ...type.body,
    color: color.text1,
  },
  welcomeToastClose: {
    ...type.caption,
    color: color.text3,
    marginTop: 4,
  },
});
