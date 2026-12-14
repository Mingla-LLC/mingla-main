/**
 * BrandPaystackOnboardView — META-ORCH-1076 Phase 2 brand payout onboarding
 * for Nigeria (Paystack). The Paystack analog of BrandOnboardView.
 *
 * Paystack has no embedded KYC component — this is a Mingla-owned bank-details
 * form: pick bank → enter 10-digit NUBAN → verify holder name → connect. On
 * success the brand gets a paystack_subaccount_code and flips onto the Paystack
 * rail, so the (already-shipped) checkout deferred-split starts routing money.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  findNodeHandle,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import type { PressableStateCallbackType, ViewStyle } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// ORCH-0892: KeyboardAvoidingView must come from react-native-keyboard-controller
// (frame-perfect native animation; drop-in for the RN one).
import { KeyboardAvoidingView } from "../../wrappers/SmartKeyboardAvoidingView";

import {
  bpCompact,
  bpRegular,
  color,
  radius,
  scrim,
  space,
  type,
} from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Material } from "../ui/Material";
import { Input } from "../ui/Input";
import { Spinner } from "../ui/Spinner";
import {
  useBrandBanks,
  useCreatePaystackRecipient,
  useCreatePaystackSubaccount,
  useResolvePaystackAccount,
  useUpdatePaystackRecipient,
  useUpdatePaystackSubaccount,
} from "../../hooks/useBrandPaystack";
import { useAuth } from "../../context/AuthContext";
import { reportNonFatal } from "../../diagnostics/reportNonFatal";
import { PaystackBankListError } from "../../services/brandPaystackService";
// #3260 — payout-failure copy lives in a pure module so it can be asserted
// without mounting this view's reanimated/svg dependency chain.
import { describePaystackConnectError } from "./paystackConnectMessages";
// #1850 — the bank picker's lift is budgeted against the DERIVED Done-bar cost.
import { DONE_BAR_OCCUPIED } from "../../wrappers/SmartScrollView";
// #1890 — whether the Done bar is actually IN this raw <Modal>'s own native
// window, from #1841's measurement rather than from assumption.
import { DONE_BAR_PRESENT_IN_RAW_MODAL } from "../../wrappers/keyboardClearance";
import { MinglaToSAcceptanceGate } from "../onboarding/MinglaToSAcceptanceGate";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";

export interface BrandPaystackOnboardViewProps {
  brandId: string;
  brandName: string;
  /** "create" = first-time onboarding; "update" = change the settlement bank. */
  mode?: "create" | "update";
  /** Fired after the subaccount is created/updated. */
  onConnected?: () => void;
  /** Optional cancel affordance (shown in update mode). */
  onCancel?: () => void;
  /**
   * #3645 — bump this number to move focus to the form's first field (the
   * "Bank" row). The screen's own "Add bank" button uses it after scrolling
   * the form into view. 0 / undefined = do nothing.
   */
  focusFirstFieldSignal?: number;
  /**
   * #4389 — brand setup already said what this step is: show the bank form
   * straight away, without this view's own heading, paragraph or "Choose a
   * different country" row (the country was chosen at its own step).
   */
  hideIntro?: boolean;
  /** #4736 — keep "Choose a different country" even when the intro is hidden. */
  showChooseCountry?: boolean;
  /**
   * #4736 D2 — the parent (brand setup's Get paid step, GetPaidSheet) already
   * took the Organiser Terms acceptance before showing this form, so this view
   * does not ask a second time. Terms are accepted once, in one place.
   */
  termsHandledByParent?: boolean;
}

const ACCOUNT_LEN = 10;
const BANK_PICKER_MAX_WIDTH = 640;
const BANK_PICKER_MIN_HEIGHT = 360;
const BANK_PICKER_MAX_HEIGHT = 720;
const BANK_PICKER_ROW_MIN_HEIGHT = 56;
const BANK_PICKER_SCRIM = scrim.modal;

export const BrandPaystackOnboardView: React.FC<BrandPaystackOnboardViewProps> = ({
  brandId,
  brandName,
  mode = "create",
  onConnected,
  onCancel,
  focusFirstFieldSignal = 0,
  hideIntro = false,
  showChooseCountry = false,
  termsHandledByParent = false,
}) => {
  const isUpdate = mode === "update";
  const { isAuthReady, user } = useAuth();
  // #3645 PR11c — Organiser Terms at the shared Paystack bank-form boundary
  // (onboard, web bank-connect, and Payments page all render this view).
  // No signed-in user yet → skip the gate and show the existing auth/loading
  // bank UI (same as pre-gate). Only a real userId can accept or block.
  const userId =
    typeof user?.id === "string" && user.id.trim().length > 0 ? user.id : null;
  const [tosPassed, setTosPassed] = useState(false);
  const handleTosPassed = useCallback((): void => {
    setTosPassed(true);
  }, []);
  // #4736 (Seth, 2026-12-04): the terms sheet closes without accepting. Nothing
  // is written; the card keeps a "Review the terms" button that reopens it.
  const [tosDismissed, setTosDismissed] = useState(false);
  const showBankForm = userId === null || tosPassed || termsHandledByParent;
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const safeArea = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const banksQuery = useBrandBanks();
  const resolveMutation = useResolvePaystackAccount();
  const createMutation = useCreatePaystackSubaccount();
  const updateMutation = useUpdatePaystackSubaccount();
  const submitMutation = isUpdate ? updateMutation : createMutation;
  const createRecipientMutation = useCreatePaystackRecipient();
  const updateRecipientMutation = useUpdatePaystackRecipient();
  const recipientMutation = isUpdate
    ? updateRecipientMutation
    : createRecipientMutation;

  const [pickerOpen, setPickerOpen] = useState(false);
  // #1834 D2 — on Android an RN <Modal> is a separate Dialog window. At the
  // moment the sheet's children mount that window has not yet been shown, so
  // RN's mount-time autoFocus fires against a window that cannot take focus:
  // the field lights up but no IME appears and the user has to tap the
  // already-focused input a second time. `onShow` is a Modal lifecycle prop
  // (NOT a keyboard API — I-PROPOSED-KEYBOARD-LIBRARY-ONLY is untouched); it
  // fires once the dialog is actually on screen, and flipping this flag
  // changes the Input's `key`, remounting it once so autoFocus re-fires
  // against a focusable window.
  const [pickerShown, setPickerShown] = useState(false);
  const [bankSearch, setBankSearch] = useState("");
  const [bankCode, setBankCode] = useState<string | null>(null);
  const [bankName, setBankName] = useState<string | null>(null);
  const [accountNumber, setAccountNumber] = useState("");
  // #4453 — the account number the last successful connect sent: until the
  // number in the box is that one, it is typed-and-not-saved, and holds a
  // brand switch (the same form for another brand must not keep it).
  const [connectedNumber, setConnectedNumber] = useState<string | null>(null);
  const [resolvedName, setResolvedName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pickerOpenerRef = useRef<React.ElementRef<typeof Pressable>>(null);
  // #3645 — "Add bank" on the status card lands the host on the first field.
  // Web moves keyboard focus; native moves the screen reader's focus (a
  // pressable row has no keyboard focus there). Waits for the Terms step.
  useEffect(() => {
    if (focusFirstFieldSignal <= 0 || !showBankForm) return;
    const opener = pickerOpenerRef.current;
    if (opener === null) return;
    if (Platform.OS === "web") {
      opener.focus();
      return;
    }
    try {
      const node = findNodeHandle(opener);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    } catch {
      // No screen-reader focus on this platform: the form is in view already.
    }
  }, [focusFirstFieldSignal, showBankForm]);
  const lastAnnouncementRef = useRef<string | null>(null);
  const lastReportedBankErrorRef = useRef<unknown>(null);
  const bankRetryInFlightRef = useRef(false);

  // #1834 D2 — iOS is the constant `true`, so the Input's key never changes,
  // no remount ever happens there, and today's immediate mount-time focus is
  // bit-identical. Gating iOS on onShow would delay its keyboard by the sheet
  // slide animation, regressing a cell that already passes.
  const searchAutoFocus = Platform.OS === "android" ? pickerShown : true;
  /** Every close path must disarm, or the next open remounts nothing. */
  const closePicker = useCallback((): void => {
    setPickerOpen(false);
    setPickerShown(false);
    if (Platform.OS === "web") {
      setTimeout(() => pickerOpenerRef.current?.focus(), 0);
    }
  }, []);

  useEffect(() => {
    if (
      !pickerOpen ||
      Platform.OS !== "web" ||
      typeof document === "undefined"
    ) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closePicker();
    };
    document.addEventListener("keydown", onKeyDown);
    return (): void => document.removeEventListener("keydown", onKeyDown);
  }, [closePicker, pickerOpen]);

  // Paystack's /bank list can return multiple entries that share a `code`
  // (same settlement code listed under different slugs). Dedupe by code so the
  // picker shows each bank once and React keys stay unique.
  const banks = useMemo(() => {
    const raw = banksQuery.data ?? [];
    const seen = new Set<string>();
    const out: typeof raw = [];
    for (const b of raw) {
      if (seen.has(b.code)) continue;
      seen.add(b.code);
      out.push(b);
    }
    return out;
  }, [banksQuery.data]);
  const filteredBanks = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    if (q.length === 0) return banks;
    return banks.filter((b) => b.name.toLowerCase().includes(q));
  }, [banks, bankSearch]);
  const trimmedBankSearch = bankSearch.trim();
  const hasBanks = banks.length > 0;
  const authPending = !isAuthReady && !hasBanks;
  const terminalBankError = banksQuery.isError && !hasBanks;
  const providerEmpty = banksQuery.isSuccess && !hasBanks && !terminalBankError;
  const initialBankLoading = isAuthReady && banksQuery.isLoading && !hasBanks;
  const backgroundRefreshError = banksQuery.isError && hasBanks;
  const filteredEmpty =
    hasBanks && trimmedBankSearch.length > 0 && filteredBanks.length === 0;
  const searchInteractive =
    !authPending && !terminalBankError && !providerEmpty;
  const retryingBanks = banksQuery.isFetching === true;

  const handleRetryBanks = useCallback((): void => {
    if (retryingBanks || bankRetryInFlightRef.current) return;
    bankRetryInFlightRef.current = true;
    void banksQuery.refetch().finally(() => {
      // Ref-only cleanup is safe after unmount and unlocks the next deliberate
      // retry without introducing a second visual busy-state owner.
      bankRetryInFlightRef.current = false;
    });
  }, [banksQuery.refetch, retryingBanks]);

  const sheetDynamicStyle = useMemo<ViewStyle>(() => {
    const regular = windowWidth >= bpRegular;
    return {
      height: regular
        ? Math.min(
            BANK_PICKER_MAX_HEIGHT,
            Math.max(BANK_PICKER_MIN_HEIGHT, windowHeight * 0.72),
          )
        : windowHeight * 0.64,
      maxWidth: regular ? BANK_PICKER_MAX_WIDTH : undefined,
      paddingHorizontal: windowWidth < bpCompact ? space[4] : space[6],
      paddingBottom: Math.max(safeArea.bottom, space[4]),
      // #4389 (device r4) — with the keyboard up the avoiding view pads the
      // root by the keyboard height; the fixed height is only the preferred
      // size, so the sheet shrinks to the room left under the top safe area
      // instead of pushing "Search banks" into the status bar.
      flexShrink: 1,
      minHeight: 0,
    };
  }, [safeArea.bottom, windowHeight, windowWidth]);
  /** The picker's root never reaches above the top safe area (plus a gap). */
  const modalRootInsetStyle = useMemo<ViewStyle>(
    () => ({ paddingTop: safeArea.top + space[2] }),
    [safeArea.top],
  );

  const bankRowStyle = useCallback(
    (
      state: PressableStateCallbackType & {
        hovered?: boolean;
        focused?: boolean;
      },
    ): ViewStyle[] => [
      styles.bankRow,
      state.pressed || state.hovered === true
        ? styles.bankRowActive
        : styles.bankRowIdle,
      Platform.OS === "web" && state.focused === true
        ? styles.bankRowFocused
        : styles.bankRowUnfocused,
    ],
    [],
  );

  useEffect(() => {
    if (!banksQuery.isError || banksQuery.error == null) return;
    const cycle = banksQuery.errorUpdatedAt ?? banksQuery.error;
    if (lastReportedBankErrorRef.current === cycle) return;
    lastReportedBankErrorRef.current = cycle;
    const classified =
      banksQuery.error instanceof PaystackBankListError
        ? banksQuery.error
        : new PaystackBankListError("unknown", null);
    reportNonFatal(
      "paystackBankList",
      new Error(`paystack_bank_list_${classified.code}`),
      {
        feature: "paystack_bank_list",
        errorClass: classified.code,
        status: classified.status,
        platform: Platform.OS,
      },
      ["paystack_bank_list", classified.code, String(classified.status)],
    );
  }, [banksQuery.error, banksQuery.errorUpdatedAt, banksQuery.isError]);

  const bankStatusAnnouncement = authPending
    ? "Finishing sign-in…"
    : initialBankLoading
      ? "Loading banks…"
      : terminalBankError
        ? "Couldn't load banks. Banks are unavailable right now."
        : providerEmpty
          ? "No banks are available right now."
          : backgroundRefreshError
            ? "Couldn't refresh banks."
            : filteredEmpty
              ? `No banks match “${trimmedBankSearch}”.`
              : hasBanks
                ? "Banks loaded."
                : null;

  useEffect(() => {
    if (
      !pickerOpen ||
      Platform.OS !== "ios" ||
      bankStatusAnnouncement === null ||
      lastAnnouncementRef.current === bankStatusAnnouncement
    ) {
      return;
    }
    lastAnnouncementRef.current = bankStatusAnnouncement;
    AccessibilityInfo.announceForAccessibility(bankStatusAnnouncement);
  }, [bankStatusAnnouncement, pickerOpen]);

  const accountComplete = accountNumber.length === ACCOUNT_LEN;
  const canVerify =
    bankCode !== null && accountComplete && !resolveMutation.isPending;
  const canConnect =
    resolvedName !== null &&
    !submitMutation.isPending &&
    !recipientMutation.isPending;

  // Re-entering details invalidates a prior verification.
  const onAccountChange = (next: string): void => {
    const digits = next.replace(/\D/g, "").slice(0, ACCOUNT_LEN);
    setAccountNumber(digits);
    if (resolvedName !== null) setResolvedName(null);
    setError(null);
  };

  const onPickBank = (code: string, name: string): void => {
    setBankCode(code);
    setBankName(name);
    closePicker();
    setBankSearch("");
    if (resolvedName !== null) setResolvedName(null);
    setError(null);
  };

  const handleVerify = async (): Promise<void> => {
    setError(null);
    try {
      const res = await resolveMutation.mutateAsync({
        brandId,
        accountNumber,
        bankCode: bankCode as string,
      });
      setResolvedName(res.account_name);
    } catch {
      setResolvedName(null);
      setError(
        "We couldn't verify that account. Check the number and bank, then try again.",
      );
    }
  };

  const handleConnect = async (): Promise<void> => {
    setError(null);
    // #3260 — track which half committed so a partial write is reported as a
    // partial write. See PARTIAL_CONNECT_MESSAGE.
    let bankDetailsSaved = false;
    try {
      const input = {
        brandId,
        accountNumber,
        bankCode: bankCode as string,
      };
      // Create the RCP_ first. If the legacy ACCT_ write then fails, retrying is
      // idempotent and today's at-charge split remains unchanged.
      await recipientMutation.mutateAsync(input);
      bankDetailsSaved = true;
      // #3260 — this resolves only AFTER the canonical brand row has been
      // refetched (useCreatePaystackSubaccount awaits its own invalidation), so
      // the screen this navigates to cannot read a pre-connect snapshot.
      await submitMutation.mutateAsync(input);
      setConnectedNumber(accountNumber);
      onConnected?.();
    } catch (err) {
      // #3192 — this was a BARE `catch {}`. The error object was discarded, so
      // the real cause never reached the UI, Sentry, or any log line. A
      // cross-tenant recipient deletion therefore surfaced to Seth as
      // "try again in a moment" — advice that repeated the damage on every tap.
      // Bind it, log it, and say something the organiser can act on.
      console.error("[BrandPaystackOnboardView] connect failed", {
        brandId,
        bankCode,
        isUpdate,
        bankDetailsSaved,
        message: err instanceof Error ? err.message : String(err),
      });
      setError(describePaystackConnectError(err, isUpdate, bankDetailsSaved));
    }
  };

  useUnsavedChangesGuard({
    dirty: showBankForm && accountNumber.trim() !== "" && accountNumber !== connectedNumber,
    onRequestLeave: () => undefined,
    hardwareBack: false,
  });

  return (
    <GlassCard variant="elevated" padding={space[6]}>
      {/* #3645 PR11c — shared Organiser Terms door for every Paystack bank form
          site (BrandOnboardView, BrandBankConnectBody, BrandPaymentsView). */}
      {userId !== null && !termsHandledByParent && !tosDismissed ? (
        <MinglaToSAcceptanceGate
          brandId={brandId}
          userId={userId}
          onPassed={handleTosPassed}
          onDismiss={(): void => setTosDismissed(true)}
          dismissLabel="Not now"
          subtitle="A quick read before you connect your Nigerian bank."
        />
      ) : null}
      {!showBankForm ? (
        <>
          <Text style={styles.title}>
            {isUpdate ? "Change payout bank" : "Get paid in Nigeria"}
          </Text>
          <Text style={styles.subtitle}>
            Accept the Organiser Terms to continue with bank setup.
          </Text>
          {tosDismissed ? (
            <Button
              label="Review the Organiser Terms"
              variant="primary"
              size="lg"
              fullWidth
              onPress={(): void => setTosDismissed(false)}
              testID="paystack-reopen-terms"
            />
          ) : null}
        </>
      ) : (
        <>
      {onCancel != null && !isUpdate && (!hideIntro || showChooseCountry) ? (
        <View style={styles.backRow}>
          <Button
            label="‹ Choose a different country"
            variant="ghost"
            size="sm"
            onPress={onCancel}
          />
        </View>
      ) : null}
      {!hideIntro ? (
        <>
          <Text style={styles.title}>
            {isUpdate ? "Change payout bank" : "Get paid in Nigeria"}
          </Text>
          <Text style={styles.subtitle}>
            {isUpdate
              ? "Enter the new bank account that should receive your payouts."
              : "Connect your bank account to receive payouts. Ticket sales are released to this account about a day after each payment and typically arrive within 1–2 business days."}
          </Text>
        </>
      ) : null}

      {/* Bank picker */}
      <Text style={styles.label}>Bank</Text>
      <Pressable
        ref={pickerOpenerRef}
        accessibilityRole="button"
        accessibilityLabel="Choose your bank"
        onPress={() => setPickerOpen(true)}
        style={styles.pickerField}
      >
        <Text style={bankName ? styles.pickerValue : styles.pickerPlaceholder}>
          {bankName ?? "Choose your bank"}
        </Text>
      </Pressable>

      {/* Account number */}
      <Text style={styles.label}>Account number</Text>
      <Input
        variant="number"
        value={accountNumber}
        onChangeText={onAccountChange}
        placeholder="10-digit account number"
        maxLength={ACCOUNT_LEN}
        accessibilityLabel="Bank account number"
      />

      {/* Verified name confirmation */}
      {resolvedName !== null ? (
        <View style={styles.verifiedRow}>
          <Text style={styles.verifiedLabel}>Account name</Text>
          <Text style={styles.verifiedName}>{resolvedName}</Text>
          <Text style={styles.verifiedHint}>
            Make sure this is correct — payouts go to this account.
          </Text>
        </View>
      ) : null}

      {error !== null ? <Text style={styles.error}>{error}</Text> : null}

      {/* Actions */}
      <View style={styles.actions}>
        {resolvedName === null ? (
          <Button
            label={resolveMutation.isPending ? "Verifying…" : "Verify account"}
            variant="primary"
            size="lg"
            fullWidth
            disabled={!canVerify}
            loading={resolveMutation.isPending}
            onPress={handleVerify}
          />
        ) : (
          <Button
            label={
              submitMutation.isPending || recipientMutation.isPending
                ? isUpdate
                  ? "Updating…"
                  : "Connecting…"
                : isUpdate
                  ? "Update bank account"
                  : "Connect bank & get paid"
            }
            variant="primary"
            size="lg"
            fullWidth
            disabled={!canConnect}
            loading={submitMutation.isPending}
            onPress={handleConnect}
          />
        )}
        {onCancel != null && isUpdate ? (
          <View style={{ marginTop: space[2] }}>
            <Button
              label="Cancel"
              variant="ghost"
              size="md"
              fullWidth
              onPress={onCancel}
            />
          </View>
        ) : null}
      </View>

      {/* Bank picker overlay */}
      <Modal
        visible={pickerOpen}
        transparent
        animationType={reduceMotion ? "none" : "slide"}
        onRequestClose={closePicker}
        // #1834 D2 — fires once the Android Dialog window is actually on
        // screen and focusable; flipping this remounts the search Input via
        // its key so RN's mount-time autoFocus raises the IME on the first
        // open (no second tap). No-op on iOS: searchAutoFocus is constant true
        // there, so the key never changes.
        onShow={() => setPickerShown(true)}
      >
        {/* #1850 — this offset was a literal 42, and #1850's investigation argued
            it was clearing a bar that could not render inside a Modal's own native
            window at all. #1841's tester SETTLED that by measurement and the
            argument was wrong on iOS: the Done bar renders in the ROOT window and
            is visible THROUGH this transparent Modal (396.0pt measured against
            396.5pt predicted), so the search field genuinely does need clearing
            here. On Android the bar is genuinely absent inside the Modal — and the
            offset is already inert there, because `behavior` is undefined on
            Android and KeyboardAvoidingView ignores the offset without one. So the
            offset applies exactly where the bar is: iOS. The number was still
            wrong. 42 is KEYBOARD_TOOLBAR_HEIGHT (the bar's own height);
            DONE_BAR_OCCUPIED is what it costs above the keyboard — 53 on iOS 26+,
            because the library floats it 11pt clear of the rounded corners.

            #1890 — the occluder is now stated per WINDOW rather than assumed.
            `DONE_BAR_PRESENT_IN_RAW_MODAL` carries #1841's measurement (iOS: the
            bar belongs to the system keyboard window and composites through this
            transparent Modal; Android: absent) instead of leaving the
            bar-is-here assumption implicit in a bare constant. On Android this
            resolves to 0, which is also what the platform already did with
            `behavior` undefined — the difference is that the code now SAYS so,
            so the next reader cannot mistake an inert 42 for a real budget. */}
        <KeyboardAvoidingView
          style={[styles.modalRoot, modalRootInsetStyle]}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          keyboardVerticalOffset={
            DONE_BAR_PRESENT_IN_RAW_MODAL ? DONE_BAR_OCCUPIED : 0
          }
        >
          <Pressable
            style={styles.backdrop}
            accessibilityRole="button"
            accessibilityLabel="Close bank picker"
            onPress={closePicker}
          />
          {/* #4764: the shared sheet surface (visible on Android), keyboard tuning untouched. */}
          <Material kind="sheet" style={[styles.sheet, sheetDynamicStyle]}>
          <View
            style={styles.sheetInner}
            accessibilityViewIsModal
            accessibilityLabel="Choose your bank"
            role="dialog"
          >
            <Text style={styles.sheetTitle}>Choose your bank</Text>
            <Input
              // #1834 D2 — Input is a plain React.FC, not forwardRef, so there
              // is no ref-based .focus() available and converting the shared
              // primitive is out of scope. The key is what re-arms autoFocus:
              // on Android it changes exactly once per open (false -> true on
              // the Modal's onShow), remounting the field against a focusable
              // window; on iOS it is constant, so nothing remounts.
              key={`bank-search-${searchAutoFocus}-${searchInteractive}`}
              variant="search"
              value={bankSearch}
              onChangeText={setBankSearch}
              placeholder="Search banks"
              placeholderTextColor={color.text3}
              clearable
              disabled={!searchInteractive}
              tabIndex={
                Platform.OS === "web" && !searchInteractive ? -1 : undefined
              }
              autoFocus={searchAutoFocus && searchInteractive}
              accessibilityLabel="Search banks"
            />
            {authPending || initialBankLoading ? (
              <View style={styles.noDataState} accessibilityLiveRegion="polite">
                <Spinner size={24} color={color.text1} />
                <Text style={styles.statusText}>
                  {authPending ? "Finishing sign-in…" : "Loading banks…"}
                </Text>
              </View>
            ) : terminalBankError ? (
              <View
                style={styles.noDataState}
                accessibilityRole="alert"
                aria-live="assertive"
              >
                <Text style={styles.errorTitle}>Couldn't load banks</Text>
                <Text style={styles.statusText}>
                  Banks are unavailable right now.
                </Text>
                <Button
                  label={retryingBanks ? "Trying again…" : "Try again"}
                  variant="ghost"
                  size="md"
                  loading={retryingBanks}
                  disabled={retryingBanks}
                  accessibilityLabel="Try loading banks again"
                  onPress={handleRetryBanks}
                  style={styles.retryButton}
                />
              </View>
            ) : providerEmpty ? (
              <View style={styles.noDataState} accessibilityLiveRegion="polite">
                <Text style={styles.statusText}>
                  No banks are available right now.
                </Text>
                <Button
                  label={retryingBanks ? "Trying again…" : "Try again"}
                  variant="ghost"
                  size="md"
                  loading={retryingBanks}
                  disabled={retryingBanks}
                  accessibilityLabel="Try loading banks again"
                  onPress={handleRetryBanks}
                  style={styles.retryButton}
                />
              </View>
            ) : (
              <View style={styles.catalogueRegion}>
                {backgroundRefreshError ? (
                  <View
                    style={styles.refreshNotice}
                    accessibilityLiveRegion="polite"
                  >
                    <Text style={styles.refreshNoticeText}>
                      Couldn't refresh banks.
                    </Text>
                    <Button
                      label={retryingBanks ? "Trying again…" : "Try again"}
                      variant="ghost"
                      size="md"
                      loading={retryingBanks}
                      disabled={retryingBanks}
                      accessibilityLabel="Try loading banks again"
                      onPress={handleRetryBanks}
                    />
                  </View>
                ) : null}
                <ScrollView
                  style={styles.bankList}
                  // #1834 — no Done bar in this raw Modal window (nothing renders
                  // <KeyboardToolbarRoot/> here, and the app-root provider does
                  // not propagate into an RN Modal window), so there is nothing
                  // to pad for. The ORCH-1165 Android 42dp compensator that used
                  // to sit here was padding for a bar that is not there.
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator={false}
                >
                  {filteredBanks.map((b, i) => (
                    <Pressable
                      key={`${b.code}-${i}`}
                      accessibilityRole="button"
                      accessibilityLabel={b.name}
                      accessibilityHint="Select this bank"
                      onPress={() => onPickBank(b.code, b.name)}
                      style={bankRowStyle}
                    >
                      <Text style={styles.bankRowText}>{b.name}</Text>
                    </Pressable>
                  ))}
                  {filteredEmpty ? (
                    <Text
                      style={styles.bankEmpty}
                      accessibilityLiveRegion="polite"
                    >
                      No banks match “{trimmedBankSearch}”.
                    </Text>
                  ) : null}
                </ScrollView>
              </View>
            )}
          </View>
          </Material>
        </KeyboardAvoidingView>
      </Modal>
        </>
      )}
    </GlassCard>
  );
};

const styles = StyleSheet.create({
  backRow: {
    alignItems: "flex-start",
    marginBottom: space[1],
    marginLeft: -space[1],
  },
  title: {
    ...type.h1,
    color: color.text1,
    marginBottom: space[1],
  },
  subtitle: {
    ...type.small,
    color: color.text2,
    marginBottom: space[6],
  },
  label: {
    ...type.caption,
    color: color.text3,
    marginBottom: space[1],
    marginTop: space[4],
  },
  pickerField: {
    height: 48,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
  },
  pickerValue: { ...type.body, color: color.text1 },
  pickerPlaceholder: { ...type.body, color: color.text4 },
  verifiedRow: {
    marginTop: space[4],
    padding: space[4],
    borderRadius: radius.sm,
    backgroundColor: color.fill.inset,
  },
  verifiedLabel: { ...type.caption, color: color.text3 },
  verifiedName: {
    ...type.row,
    color: color.text1,
    marginTop: space[1],
  },
  verifiedHint: {
    ...type.caption,
    color: color.text3,
    marginTop: space[1],
  },
  error: {
    ...type.caption,
    color: color.errorText,
    marginTop: space[4],
  },
  actions: { marginTop: space[6] },
  modalRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: { flex: 1, backgroundColor: BANK_PICKER_SCRIM },
  sheet: {
    alignSelf: "center",
    width: "100%",
    paddingTop: space[6],
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  sheetInner: { flexShrink: 1, minHeight: 0 },
  sheetTitle: {
    ...type.row,
    color: color.text1,
    marginBottom: space[4],
  },
  noDataState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: space[6],
    paddingHorizontal: space[4],
  },
  statusText: {
    ...type.body,
    color: color.text2,
    marginTop: space[2],
    textAlign: "center",
  },
  errorTitle: {
    ...type.row,
    color: color.errorText,
    textAlign: "center",
  },
  retryButton: {
    marginTop: space[4],
  },
  catalogueRegion: {
    flex: 1,
    marginTop: space[4],
  },
  refreshNotice: {
    alignItems: "center",
    backgroundColor: color.errorTint,
    borderRadius: radius.sm,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[1],
    justifyContent: "space-between",
    marginBottom: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  refreshNoticeText: {
    ...type.small,
    color: color.text1,
    flexShrink: 1,
  },
  bankList: { flex: 1 },
  bankRow: {
    minHeight: BANK_PICKER_ROW_MIN_HEIGHT,
    justifyContent: "center",
    paddingVertical: space[4],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  bankRowIdle: { backgroundColor: "transparent" },
  bankRowActive: { backgroundColor: color.fill.inset },
  bankRowFocused: {
    outlineColor: color.paper,
    outlineOffset: -2,
    outlineStyle: "solid",
    outlineWidth: 2,
  },
  bankRowUnfocused: { outlineWidth: 0 },
  bankRowText: { ...type.body, color: color.text1 },
  bankEmpty: {
    ...type.body,
    color: color.text3,
    marginTop: space[6],
    paddingHorizontal: space[4],
    textAlign: "center",
  },
});
