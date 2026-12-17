/**
 * VenueReserveSheet — META-ORCH-1148 sub-ORCH 2.2b (SPEC §4.E.1).
 * ---------------------------------------------------------------------------
 * The consumer 3-step reserve flow, in ONE BaseBottomSheet (theme "dark",
 * opaque Android fill via the BaseBottomSheet system / Android-glass policy):
 *
 *   Step 1 — party size + date (+ #3729 "Where would you like to sit?":
 *            Anywhere, each area, Pick my table).  CTA "See times".
 *   Step 2 — live slot grid from the engine (VenueSlotPicker). CTA "Continue".
 *   Step 2b — #3729, only after "Pick my table": the host's floor in the
 *            venue's theme; one table or a group of tables (seats cover the
 *            party, every table needed). A table lost at confirm brings the
 *            guest back here with every detail kept, nothing charged.
 *   Step 3 — confirm / review (ALWAYS, even FREE — locked decision 3): venue ·
 *            day · time · party. Collect a phone if the signed-in user has none
 *            (the venue contacts the guest). FREE → "Confirm reservation";
 *            FEE → all-in WYSIWYP total + "Confirm & pay" (native PaymentSheet).
 *
 * NO sign-in step (2.2b CORRECTION 2026-06-17): the consumer app is root-auth-
 * gated, so the user is ALREADY signed in; the reservation attaches to the
 * signed-in user server-side. Slots come ONLY from the engine (never fabricated).
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BaseBottomSheet } from "../ui/BaseBottomSheet";
import {
  captureVenueCheckoutFinished,
  tableCheckoutOutcome,
} from "../venueOffers/venueBookAnalytics";
import { Icon } from "../ui/Icon";
import { BOTTOM_NAV_CONTENT_HEIGHT } from "../../hooks/useAppLayout";
import { PhoneInput } from "../onboarding/PhoneInput";
import type { PhoneInputTheme } from "@mingla/phone-input";
import {
  getCountryByCode,
  getDefaultCountryCode,
} from "../../constants/countries";
// issue #3380 — the ONE phone rule set, by deep specifier (no barrel mock).
import {
  parsePhoneEntry,
  resolvePhoneStartCountry,
} from "@mingla/phone-input/phoneNumber";
import { useAppStore } from "../../store/appStore";
import {
  useVenueAvailability,
  type VenueSlot,
} from "../../hooks/useVenueAvailability";
import { useReserveTable } from "../../hooks/useReserveTable";
import { VenueSlotPicker } from "./VenueSlotPicker";
import {
  previewVenueReservation,
  type VenueReservationPreview,
} from "../../services/venueReservationService";
import { discountReasonCopy } from "@mingla/offering-rendering/discountReasonCopy";
import { guestReservationFailureCopy } from "@mingla/brand-rendering/venueFloor/guestTables";
import type { VenueFeatureTablesView } from "@mingla/brand-rendering/venueFeaturePage";
import {
  lostTables,
  lostTablesPrompt,
  pickMoneyLines,
  TABLE_RACE_CODES,
  tableChoice,
} from "@mingla/brand-rendering/venueFloor/guestTables";
import { createThemePalette, type ThemePalette } from "@mingla/offering-rendering/themePalette";
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";
import { useGuestVenueTables } from "../../hooks/useGuestVenueTables";
import { VenueReserveTableStep } from "./VenueReserveTableStep";
import { postHogService } from "../../services/postHogService";
import { activationSessionNow, claimActivationSafely } from "../../services/activationClaim";

export interface VenueReserveSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * META-ORCH-1255(C) — the reservable VENUE's row id (the resolver's
   * additive venue_id). Slots + the reservation create are keyed to THIS
   * venue so a multi-venue brand books the exact place on the card.
   */
  venueId: string;
  /** The reservable venue's brand id (from useVenueReservable). */
  brandId: string;
  /** Venue display name for the review/confirm summary. */
  venueName: string;
  /** Display currency (WYSIWYP), e.g. "USD". */
  currency: string | null;
  /**
   * issue #3380 — the venue's ISO country. The contact-phone picker starts
   * here (a Lagos venue opens on +234); the device region is the fallback.
   */
  countryCode?: string | null;
  /** Fires after a successful booking with the new reservation id. */
  onReserved: (reservationId: string) => void;
  /**
   * #4490 — the venue's own party limit (`pg_public_venue_page.tables.partyMax`,
   * the largest table or join it has, up to 100). Unknown = 12, as before.
   */
  partyMax?: number | null;
  /**
   * #4490 W3 fix 4 (W3-N32) — the sheet's heading: the SAME words as the
   * button that opened it (the venue's table verb from `deriveVenuePage`:
   * "Book a table" with minimum-spend tables, otherwise "Reserve a table").
   */
  title?: string;
  /**
   * #3729 — the venue's tables block from its page (pick a table, seating
   * areas, the group party cap). Absent: today's flow (the venue seats you).
   */
  tables?: VenueFeatureTablesView | null;
  /** #3729 — each space's raw planShape (the rooms the floor draws). */
  spacePlans?: Readonly<Record<string, unknown>>;
  /** #3729 — the venue's theme for the floor (the sheet stays Explorer dark). */
  palette?: ThemePalette | null;
  /** Optional public-venue analytics seam; no guest or slot PII is passed. */
  onAvailabilityResultViewed?: () => void;
  onSlotSelected?: () => void;
  onReservationFailed?: (
    resultClass: "phone_invalid" | "create_failed",
  ) => void;
}

type Step = "party" | "slots" | "table" | "confirm";
const EMPTY_PLANS: Readonly<Record<string, unknown>> = {};

const phoneCountryKnown = (iso: string): boolean =>
  getCountryByCode(iso) !== undefined;

/** issue #3380 — venue country first, then the device region, then US. */
export const reservePhoneStartCountry = (
  venueCountry: string | null | undefined,
): string => {
  let device: string | null = null;
  try {
    device = getDefaultCountryCode();
  } catch {
    device = null;
  }
  return (
    resolvePhoneStartCountry([venueCountry, device], phoneCountryKnown) ?? "US"
  );
};

const SHEET_SNAP_POINTS = ["82%"];
/** The party cap when the venue's own limit isn't known (an old page read). */
const DEFAULT_MAX_PARTY = 12;
/** #4490 P5 — the server's hard ceiling for one table booking. */
const SERVER_MAX_PARTY = 100;

/** #4490 — the party cap follows the venue's limit from its page (`tables.partyMax`). */
export const reservePartyCap = (partyMax: number | null | undefined): number =>
  typeof partyMax === "number" && Number.isFinite(partyMax) && partyMax >= 1
    ? Math.min(SERVER_MAX_PARTY, Math.floor(partyMax))
    : DEFAULT_MAX_PARTY;
const ADVANCE_DAYS = 30;

const formatMoney = (minor: number, currency: string): string => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).format(minor / 100);
  } catch {
    return `${currency} ${(minor / 100).toFixed(2)}`;
  }
};

// Dark PhoneInput theme for the reserve sheet (mirrors the public buyer form's
// PUBLIC_BUYER_PHONE_THEME so contrast reads on the dark sheet surface).
const RESERVE_PHONE_THEME: PhoneInputTheme = {
  backgroundPrimary: "#15181f",
  textPrimary: "rgba(255, 255, 255, 0.96)",
  textTertiary: "rgba(255, 255, 255, 0.52)",
  borderDefault: "rgba(255, 255, 255, 0.14)",
  borderFocused: "#f59e0b",
  borderError: "#ef4444",
  searchBackground: "rgba(255, 255, 255, 0.06)",
  rowPressedBackground: "rgba(255, 255, 255, 0.04)",
  divider: "rgba(255, 255, 255, 0.08)",
  accessoryBackground: "rgba(21, 24, 31, 0.95)",
  accessoryBorder: "rgba(255, 255, 255, 0.08)",
  accent: "#f59e0b",
  errorText: "#ef4444",
};

/** Build the next N selectable local calendar days (YYYY-MM-DD + label). */
function buildDateOptions(): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const now = new Date();
  for (let i = 0; i < ADVANCE_DAYS; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const label =
      i === 0
        ? "Today"
        : i === 1
          ? "Tomorrow"
          : d.toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
            });
    out.push({ value, label });
  }
  return out;
}

export const VenueReserveSheet: React.FC<VenueReserveSheetProps> = ({
  visible,
  onClose,
  venueId,
  brandId,
  venueName,
  currency,
  countryCode: venueCountryCode = null,
  onReserved,
  onAvailabilityResultViewed,
  onSlotSelected,
  onReservationFailed,
  partyMax = null,
  title = "Reserve a table",
  tables = null,
  spacePlans = EMPTY_PLANS,
  palette = null,
}) => {
  const insets = useSafeAreaInsets();
  // #3729 — seating choice; groups lift the cap to the venue's pickable seats (D-8).
  const pickOn = tables?.pickATable === true;
  const seatingAreas = tables?.seatingAreas ?? [];
  const tableMax = reservePartyCap(partyMax ?? tables?.partyMax ?? null);
  const maxParty = pickOn ? Math.max(tableMax, reservePartyCap(tables?.groupPartyMax ?? null)) : tableMax;
  const floorPalette = useMemo(() => palette ?? createThemePalette(resolveTheme(null, null)), [palette]);
  const [seatChoice, setSeatChoice] = useState<string>("any");
  const [chosenIds, setChosenIds] = useState<string[]>([]);
  const [raceNotice, setRaceNotice] = useState<string | null>(null);
  const [raceSpaceId, setRaceSpaceId] = useState<string | null>(null);
  const { user, profile } = useAppStore();
  const reserve = useReserveTable(user?.id);

  const [step, setStep] = useState<Step>("party");
  const [partySize, setPartySize] = useState(2);
  const groupOnly = pickOn && partySize > tableMax;
  const seat = groupOnly ? "pick" : seatChoice;
  const showSeating = (seatingAreas.length > 1 || pickOn) && !groupOnly;
  const seatSpaceId = seat !== "any" && seat !== "pick" ? seat : null;
  const dateOptions = useMemo(buildDateOptions, []);
  const [date, setDate] = useState(dateOptions[0]?.value ?? "");
  const [selectedSlot, setSelectedSlot] = useState<VenueSlot | null>(null);
  // A new party or day clears a table choice that may no longer fit.
  useEffect(() => {
    setChosenIds([]);
    setRaceNotice(null);
    setRaceSpaceId(null);
  }, [partySize, date]);

  // Phone collection (only when the signed-in user has none on file).
  const [phoneInput, setPhoneInput] = useState("");
  const [countryCode, setCountryCode] = useState(() =>
    reservePhoneStartCountry(venueCountryCode),
  );
  const [phoneTouched, setPhoneTouched] = useState(false);
  const phoneCountryChosen = useRef(false);
  useEffect(() => {
    if (phoneCountryChosen.current) return;
    setCountryCode(reservePhoneStartCountry(venueCountryCode));
  }, [venueCountryCode]);
  const selectedCountry = useMemo(
    () => getCountryByCode(countryCode),
    [countryCode],
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [discountDraft, setDiscountDraft] = useState("");
  const [discountCode, setDiscountCode] = useState<string | null>(null);
  const [reviewQuote, setReviewQuote] =
    useState<VenueReservationPreview | null>(null);

  // The engine query — only fires on the slots step with all params set.
  // META-ORCH-1255(C): venue-keyed (p_venue_id) so a multi-venue brand's
  // slots come from THIS venue's tables/hours, never a sibling's.
  const slotsQuery = useVenueAvailability(
    step !== "party" ? venueId : null,
    step !== "party" ? date : null,
    step !== "party" ? partySize : null,
    seatSpaceId,
  );
  // #3729 — the floor for the chosen time (Pick my table only).
  const tablesQuery = useGuestVenueTables({
    venueId,
    date,
    partySize,
    slotStartUtc: selectedSlot?.slotStartUtc ?? null,
    enabled: visible && seat === "pick" && (step === "table" || step === "confirm"),
  });
  const choice = seat === "pick" ? tableChoice(chosenIds, tablesQuery.data ?? [], partySize) : null;
  const pickedIds = choice !== null && choice.ready ? choice.tableIds : null;

  useEffect(() => {
    if (slotsQuery.data === undefined) return;
    onAvailabilityResultViewed?.();
  }, [onAvailabilityResultViewed, slotsQuery.data]);

  // ORCH-1148 [consumer phone blocker] — the signed-in user's phone is sourced
  // from their profile / auth user. The store `user` now mirrors `profiles.phone`
  // (see appStore.setProfile); we also read `profile.phone` directly as a
  // belt-and-suspenders fallback in case the store `user` merge hasn't landed
  // yet (profile loads asynchronously, possibly after this sheet first reads).
  // A user WITH a phone gets needsPhone=false (no prompt, books automatically);
  // a user with NONE gets the contact-phone input.
  //
  // ORCH-1148b [non-US phone blocker] — Supabase Auth stores the onboarding phone
  // in E.164 WITHOUT the leading '+' (e.g. "32466178389"), while the profile /
  // public buyer form store it WITH '+'. The server `normalizePhoneE164` only
  // re-prefixes US numbers (10-digit → +1, 11-digit "1…" → +…), so a bare
  // international number ("32466178389") normalized to null → buyer_phone_required
  // for EVERY non-US consumer. Coerce a bare all-digits stored phone to '+digits'
  // here so the server accepts it. (Already-'+'-prefixed values pass through.)
  const rawStoredPhone = (profile?.phone ?? user?.phone ?? "").trim();
  const profilePhone = rawStoredPhone.startsWith("+")
    ? rawStoredPhone // already E.164 (profile / public buyer form)
    : /^\d{10}$/.test(rawStoredPhone) || /^1\d{10}$/.test(rawStoredPhone)
      ? rawStoredPhone // US national (10) / US E.164 "1…" (11) — let the server add +1
      : /^\d{6,15}$/.test(rawStoredPhone)
        ? `+${rawStoredPhone}` // full international E.164 missing its '+' (Supabase Auth)
        : rawStoredPhone;
  const needsPhone = profilePhone.length === 0;
  // issue #3380 — was `dialCode + digits`, so 0803… under +234 became
  // +23408031234567 and passed. The shared rules drop the trunk 0, refuse a
  // number that belongs to another country, and say why. Mobile rules: the
  // confirmation is texted.
  const phoneEntry = parsePhoneEntry(phoneInput, {
    countryIso: countryCode,
    dialCode: selectedCountry?.dialCode ?? null,
    mode: "mobile",
  });
  const phoneProblem =
    needsPhone && phoneInput.replace(/\D/g, "").length > 0 && !phoneEntry.ok
      ? phoneEntry.message
      : null;
  const composedPhoneE164 = needsPhone
    ? phoneEntry.ok
      ? phoneEntry.e164
      : ""
    : profilePhone;
  const phoneOk = needsPhone ? phoneEntry.ok : profilePhone.length > 0;

  const buyerName =
    (user?.display_name || user?.first_name || "Guest").trim() || "Guest";
  const buyerEmail = (user?.email ?? "").trim();

  const previewInput = selectedSlot
    ? {
        venueId,
        brandId,
        reservedForUtc: selectedSlot.slotStartUtc,
        partySize,
        buyer: {
          name: buyerName,
          email: buyerEmail,
          phone: composedPhoneE164,
          phoneCountryIso: needsPhone ? countryCode : null,
        },
        discountCode,
        tableIds: pickedIds,
        spaceId: seatSpaceId,
      }
    : null;
  const preview = useQuery({
    queryKey: [
      "venueReservationPreview",
      venueId,
      selectedSlot?.slotStartUtc ?? null,
      partySize,
      composedPhoneE164,
      discountCode,
      pickedIds?.join("+") ?? null,
      seatSpaceId,
    ],
    enabled:
      visible &&
      step === "confirm" &&
      previewInput !== null &&
      (seat !== "pick" || pickedIds !== null) &&
      phoneOk &&
      buyerEmail.length > 0,
    queryFn: () => previewVenueReservation(previewInput!),
    retry: false,
  });
  const activePreview = reviewQuote ?? preview.data ?? null;
  const discountAnalyticsRef = useRef(new Set<string>());

  useEffect(() => {
    if (activePreview === null) return;
    const digest =
      activePreview.quoteDigest ??
      `${selectedSlot?.slotStartUtc ?? "slot"}:${partySize}`;
    const captureOnce = (
      event: string,
      suffix: string,
      properties: Readonly<Record<string, string | number>>,
    ): void => {
      const key = `${digest}:${event}:${suffix}`;
      if (discountAnalyticsRef.current.has(key)) return;
      discountAnalyticsRef.current.add(key);
      postHogService.capture(event, properties);
    };
    if (
      discountCode !== null &&
      activePreview.codeOutcome.status === "applied"
    ) {
      captureOnce("discount_code_applied", "code", {
        surface: "explorer_deposit",
      });
    } else if (
      discountCode !== null &&
      activePreview.codeOutcome.status === "rejected" &&
      activePreview.codeOutcome.reason !== null
    ) {
      captureOnce("discount_code_rejected", activePreview.codeOutcome.reason, {
        reason: activePreview.codeOutcome.reason,
        surface: "explorer_deposit",
      });
    }
    const automaticCount = activePreview.discounts.filter(
      (row) => row.kind === "automatic",
    ).length;
    if (automaticCount > 0) {
      captureOnce("discount_auto_applied", String(automaticCount), {
        count: automaticCount,
        surface: "explorer_deposit",
      });
    }
  }, [activePreview, discountCode, partySize, selectedSlot?.slotStartUtc]);

  useEffect(() => {
    setReviewQuote(null);
  }, [discountCode, partySize, selectedSlot?.slotStartUtc, composedPhoneE164]);

  const resetAndClose = (): void => {
    setStep("party");
    setSelectedSlot(null);
    setSeatChoice("any");
    setChosenIds([]);
    setRaceNotice(null);
    setRaceSpaceId(null);
    setError(null);
    setSubmitting(false);
    setDiscountDraft("");
    setDiscountCode(null);
    setReviewQuote(null);
    onClose();
  };

  const handleConfirm = async (): Promise<void> => {
    if (!selectedSlot || submitting) return;
    // #4912 — who is reserving, taken before the request (see claimActivation).
    const claimSession = activationSessionNow();
    if (!phoneOk) {
      setPhoneTouched(true);
      setError(
        phoneProblem ?? "Add a phone number so the venue can reach you.",
      );
      onReservationFailed?.("phone_invalid");
      return;
    }
    setError(null);
    setSubmitting(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      let checkoutPreview = activePreview;
      if (checkoutPreview === null) {
        const refreshedPreview = await preview.refetch();
        if (refreshedPreview.error !== null) {
          throw refreshedPreview.error;
        }
        checkoutPreview = refreshedPreview.data ?? null;
      }
      if (checkoutPreview === null) {
        throw new Error("Couldn't get the reservation price. Tap to try again.");
      }
      const outcome = await reserve(
        {
          venueId,
          brandId,
          reservedForUtc: selectedSlot.slotStartUtc,
          partySize,
          buyer: {
            name: buyerName,
            email: buyerEmail,
            phone: composedPhoneE164,
            phoneCountryIso: needsPhone ? countryCode : null,
          },
          discountCode,
          quoteDigest: checkoutPreview.quoteDigest,
          tableIds: pickedIds,
          spaceId: seatSpaceId,
        },
        // ORCH-1244 (Apple 4.9) — the on-screen venue name becomes the Apple Pay
        // summary line label (not the bare merchant name "Mingla").
        venueName,
      );
      setSubmitting(false);
      // #4490 Explorer W5: the table checkout's outcome (no amounts, names or emails).
      const finished = tableCheckoutOutcome(outcome.outcome);
      if (finished !== null) {
        captureVenueCheckoutFinished({ venueId, offerKind: "table_reservation", outcome: finished });
      }
      if (outcome.outcome === "succeeded") {
        void Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success,
        );
        // #4912 — a first reservation can be the person's activation. Here,
        // the one success path, so every surface that mounts the sheet counts.
        claimActivationSafely("reservation", { brand_id: brandId, venue_id: venueId }, claimSession);
        onReserved(outcome.reservationId);
        resetAndClose();
        return;
      }
      if (outcome.outcome === "canceled") {
        // Stay on the confirm step silently (no booking).
        return;
      }
      if (outcome.outcome === "review") {
        postHogService.capture("checkout_review_required", {
          detail: "discount_changed",
          surface: "explorer_deposit",
        });
        setReviewQuote(outcome.quote);
        setError("Your discount or total changed. Review the updated amount.");
        return;
      }
      // #3729 — a table lost at confirm never stops the booking: nothing was
      // charged (the create failed before any payment), every detail stays,
      // and the guest is back on the floor with the lost table Taken and the
      // rest still chosen. Continue goes straight back here.
      if (seat === "pick" && outcome.code !== undefined && TABLE_RACE_CODES.includes(outcome.code)) {
        const fresh = await tablesQuery.refetch();
        const map = fresh.data ?? [];
        const lost = lostTables(chosenIds, map);
        const kept = chosenIds.filter((id) => !lost.some((o) => o.tableIds[0] === id));
        const seats = map.filter((o) => kept.includes(o.tableIds[0] ?? "")).reduce((sum, o) => sum + o.capacity, 0);
        setChosenIds(kept);
        setRaceSpaceId(lost[0]?.spaceId ?? null);
        setRaceNotice(lost.length > 0 ? lostTablesPrompt(lost, Math.max(0, partySize - seats)) : outcome.message);
        setError(null);
        setStep("table");
        onReservationFailed?.("create_failed");
        return;
      }
      setError(outcome.message);
      onReservationFailed?.("create_failed");
    } catch (caught) {
      setSubmitting(false);
      // #4490 W6 fix 1 (W6-N8): a checkout that throws is a failed checkout too.
      captureVenueCheckoutFinished({ venueId, offerKind: "table_reservation", outcome: "failed" });
      const errorCode = caught instanceof Error ? caught.message : "";
      setError(
        guestReservationFailureCopy(errorCode) ??
          "Couldn't get the reservation price. Tap to try again.",
      );
      onReservationFailed?.("create_failed");
    }
  };

  return (
    <BaseBottomSheet
      visible={visible}
      onClose={resetAndClose}
      theme="dark"
      snapPoints={SHEET_SNAP_POINTS}
      backgroundStyle={styles.sheetBackground}
      handleStyle={styles.handleIndicator}
      accessibilityLabel={title}
      scrollMode="scroll"
      hidesBottomNav
      scrollProps={{
        contentContainerStyle: [
          styles.scrollContent,
          {
            paddingBottom:
              BOTTOM_NAV_CONTENT_HEIGHT + Math.max(insets.bottom, 16),
          },
        ],
        showsVerticalScrollIndicator: false,
      }}
    >
      <View style={styles.headerRow}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {title}
        </Text>
        <Pressable
          style={styles.closeIcon}
          accessibilityLabel="Close"
          accessibilityRole="button"
          hitSlop={12}
          onPress={resetAndClose}
        >
          <Icon name="close" size={20} color="rgba(255,255,255,0.65)" />
        </Pressable>
      </View>
      <Text style={styles.venueName} numberOfLines={1}>
        {venueName}
      </Text>

      {/* ── Step 1 — party + date ─────────────────────────────────────────── */}
      {step === "party" && (
        <View style={styles.stepBody}>
          <Text style={styles.sectionLabel}>PARTY SIZE</Text>
          <View style={styles.stepperRow}>
            <Pressable
              onPress={() => setPartySize((p) => Math.max(1, p - 1))}
              disabled={partySize <= 1}
              accessibilityRole="button"
              accessibilityLabel="Decrease party size"
              style={({ pressed }) => [
                styles.stepperBtn,
                partySize <= 1 && styles.stepperBtnDisabled,
                pressed && styles.stepperBtnPressed,
              ]}
            >
              <Icon name="remove" size={22} color="rgba(255,255,255,0.92)" />
            </Pressable>
            <Text
              style={styles.stepperValue}
              accessibilityLabel={`Party of ${partySize}`}
            >
              {partySize}
            </Text>
            <Pressable
              onPress={() => setPartySize((p) => Math.min(maxParty, p + 1))}
              disabled={partySize >= maxParty}
              accessibilityRole="button"
              accessibilityLabel="Increase party size"
              style={({ pressed }) => [
                styles.stepperBtn,
                partySize >= maxParty && styles.stepperBtnDisabled,
                pressed && styles.stepperBtnPressed,
              ]}
            >
              <Icon name="add" size={22} color="rgba(255,255,255,0.92)" />
            </Pressable>
          </View>
          {partySize >= maxParty ? (
            <Text style={styles.partyCapNote} testID="venue-reserve-party-cap">
              {`Up to ${maxParty} people can book here online. For a bigger group, contact ${venueName}.`}
            </Text>
          ) : null}

          <Text style={[styles.sectionLabel, { marginTop: 20 }]}>DATE</Text>
          <View style={styles.dateGrid}>
            {dateOptions.map((opt) => {
              const sel = opt.value === date;
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setDate(opt.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: sel }}
                  accessibilityLabel={opt.label}
                  style={({ pressed }) => [
                    styles.dateChip,
                    sel && styles.dateChipSelected,
                    pressed && !sel && styles.dateChipPressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.dateChipText,
                      sel && styles.dateChipTextSelected,
                    ]}
                    numberOfLines={1}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {showSeating ? (
            <>
              <Text style={[styles.sectionLabel, { marginTop: 20 }]}>WHERE WOULD YOU LIKE TO SIT?</Text>
              <View style={styles.dateGrid} testID="venue-reserve-seating">
                {[
                  { key: "any", label: "Anywhere" },
                  ...seatingAreas.map((a) => ({ key: a.spaceId, label: a.name })),
                  ...(pickOn ? [{ key: "pick", label: "Pick my table" }] : []),
                ].map((o) => {
                  const sel = seatChoice === o.key;
                  return (
                    <Pressable
                      key={o.key}
                      onPress={() => {
                        setSeatChoice(o.key);
                        setChosenIds([]);
                        setRaceNotice(null);
                      }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: sel }}
                      accessibilityLabel={o.key === "pick" ? "Pick my table on the floor plan" : `Sit ${o.label}`}
                      style={({ pressed }) => [styles.dateChip, sel && styles.dateChipSelected, pressed && !sel && styles.dateChipPressed]}
                      testID={`venue-reserve-seat-${o.key}`}
                    >
                      <Text style={[styles.dateChipText, sel && styles.dateChipTextSelected]} numberOfLines={1}>
                        {o.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          ) : groupOnly ? (
            <Text style={styles.partyCapNote} testID="venue-reserve-group-only">
              {`No single table seats ${partySize}. You'll pick tables that together seat your group.`}
            </Text>
          ) : null}

          <Pressable
            onPress={() => {
              setSelectedSlot(null);
              setStep("slots");
            }}
            accessibilityRole="button"
            accessibilityLabel="See times"
            style={({ pressed }) => [styles.cta, pressed && styles.ctaPressed]}
          >
            <Text style={styles.ctaText}>See times</Text>
          </Pressable>
        </View>
      )}

      {/* ── Step 2 — slot grid ────────────────────────────────────────────── */}
      {step === "slots" && (
        <View style={styles.stepBody}>
          <Text style={styles.sectionLabel}>
            {`PARTY OF ${partySize} · ${dateOptions.find((d) => d.value === date)?.label ?? date}`}
          </Text>
          <VenueSlotPicker
            slots={slotsQuery.data ?? []}
            isLoading={slotsQuery.isLoading}
            isError={slotsQuery.isError}
            onRetry={() => void slotsQuery.refetch()}
            selectedSlotUtc={selectedSlot?.slotStartUtc ?? null}
            onSelect={(slot) => {
              if (slot.slotStartUtc !== selectedSlot?.slotStartUtc) {
                setChosenIds([]);
                setRaceNotice(null);
              }
              setSelectedSlot(slot);
              setStep(seat === "pick" ? "table" : "confirm");
              onSlotSelected?.();
            }}
          />
          <Pressable
            onPress={() => setStep("party")}
            accessibilityRole="button"
            accessibilityLabel="Back to party and date"
            style={styles.backLink}
          >
            <Icon name="chevron-back" size={16} color="rgba(255,255,255,0.6)" />
            <Text style={styles.backLinkText}>Party &amp; date</Text>
          </Pressable>
        </View>
      )}

      {/* ── Step 2b — #3729 pick your table(s) ────────────────────────────── */}
      {step === "table" && selectedSlot && (
        <VenueReserveTableStep
          palette={floorPalette}
          options={tablesQuery.data}
          isLoading={tablesQuery.isLoading}
          isError={tablesQuery.isError}
          onRetry={() => void tablesQuery.refetch()}
          spacePlans={spacePlans}
          chosenIds={chosenIds}
          onChange={(ids) => {
            setChosenIds(ids);
            setRaceNotice(null);
          }}
          party={partySize}
          money={(m) => formatMoney(m, currency ?? "NGN")}
          notice={raceNotice}
          initialSpaceId={raceSpaceId}
          onContinue={() => setStep("confirm")}
          onChooseAnywhere={() => {
            setSeatChoice("any");
            setChosenIds([]);
            setStep("confirm");
          }}
          onBack={() => setStep("slots")}
        />
      )}

      {/* ── Step 3 — confirm / review (ALWAYS, even FREE) ─────────────────── */}
      {step === "confirm" && selectedSlot && (
        <View style={styles.stepBody}>
          <Text style={styles.sectionLabel}>REVIEW</Text>
          <View style={styles.summaryCard}>
            <SummaryRow icon="business-outline" text={venueName} />
            <SummaryRow
              icon="calendar-outline"
              text={`${dateOptions.find((d) => d.value === date)?.label ?? date} · ${selectedSlot.label}`}
            />
            <SummaryRow icon="people-outline" text={`Party of ${partySize}`} />
            {choice !== null && choice.ready ? (
              <SummaryRow icon="restaurant-outline" text={choice.title} />
            ) : seatSpaceId !== null ? (
              <SummaryRow icon="restaurant-outline" text={seatingAreas.find((a) => a.spaceId === seatSpaceId)?.name ?? "Your area"} />
            ) : null}
          </View>
          {choice !== null && choice.ready ? (
            <View style={styles.tableMoney} testID="venue-reserve-confirm-table-money">
              {(() => {
                const lines = pickMoneyLines(choice.options, partySize, (m) => formatMoney(m, currency ?? "NGN"));
                return (
                  <>
                    {lines.minSpend !== null ? <Text style={styles.confirmNote}>{lines.minSpend}</Text> : null}
                    {lines.holdTotal !== null ? <Text style={styles.confirmNote}>{`${lines.holdTotal}.`}</Text> : null}
                    {lines.hold !== null ? <Text style={styles.confirmNote}>{lines.hold}</Text> : null}
                  </>
                );
              })()}
              <Pressable onPress={() => setStep("table")} accessibilityRole="button" accessibilityLabel="Change your tables" style={styles.backLink}>
                <Text style={styles.backLinkText}>Change tables</Text>
              </Pressable>
            </View>
          ) : null}

          {needsPhone && (
            <View style={styles.phoneBlock}>
              <Text style={styles.sectionLabel}>CONTACT PHONE</Text>
              <PhoneInput
                smartEntry
                required
                value={phoneInput}
                countryCode={countryCode}
                onChangePhone={(next: string) => {
                  if (next.length > 0) phoneCountryChosen.current = true;
                  setPhoneInput(next);
                }}
                onChangeCountry={(next: string) => {
                  phoneCountryChosen.current = true;
                  setCountryCode(next);
                }}
                onBlur={() => setPhoneTouched(true)}
                error={phoneTouched ? phoneProblem : null}
                disabled={submitting}
                theme={RESERVE_PHONE_THEME}
                phoneInputAccessibilityLabel="Mobile number for your booking"
              />
            </View>
          )}

          {preview.isLoading || preview.isFetching ? (
            <View style={styles.quoteLoading}>
              <ActivityIndicator color="#f59e0b" size="small" />
              <Text style={styles.confirmNote}>Getting your exact price…</Text>
            </View>
          ) : preview.isError ? (
            <View style={styles.quoteErrorCard}>
              <Text style={styles.errorText} accessibilityRole="alert">
                Couldn&apos;t get the reservation price.
              </Text>
              <Pressable
                onPress={() => void preview.refetch()}
                accessibilityRole="button"
                style={styles.retryButton}
              >
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            </View>
          ) : activePreview !== null ? (
            <View style={styles.priceCard}>
              {activePreview.requiresPayment ? (
                <>
                  <View style={styles.priceRow}>
                    <Text style={styles.priceLabel}>Deposit</Text>
                    <Text
                      style={[
                        styles.priceValue,
                        activePreview.discountCents > 0 && styles.listPrice,
                      ]}
                    >
                      {formatMoney(
                        activePreview.depositListCents,
                        activePreview.currency,
                      )}
                    </Text>
                  </View>
                  {activePreview.discounts.map((discount) => (
                    <View key={discount.discountId} style={styles.priceRow}>
                      <Text style={styles.priceLabel}>{discount.name}</Text>
                      <Text style={styles.discountValue}>
                        −
                        {formatMoney(
                          discount.amountMinor,
                          activePreview.currency,
                        )}
                      </Text>
                    </View>
                  ))}
                  {activePreview.feesAndTaxCents > 0 ? (
                    <View style={styles.priceRow}>
                      <Text style={styles.priceLabel}>Fees and tax</Text>
                      <Text style={styles.priceValue}>
                        {formatMoney(
                          activePreview.feesAndTaxCents,
                          activePreview.currency,
                        )}
                      </Text>
                    </View>
                  ) : null}
                  <View style={styles.priceRow}>
                    <Text style={styles.totalLabel}>Total</Text>
                    <Text style={styles.totalLabel}>
                      {formatMoney(
                        activePreview.totalCents,
                        activePreview.currency,
                      )}
                    </Text>
                  </View>
                  <View style={styles.discountInputRow}>
                    <TextInput
                      value={discountDraft}
                      onChangeText={(next) =>
                        setDiscountDraft(next.toUpperCase())
                      }
                      placeholder="Discount code"
                      placeholderTextColor="rgba(255,255,255,0.38)"
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={32}
                      accessibilityLabel="Discount code"
                      style={styles.discountInput}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Apply discount code"
                      disabled={discountDraft.trim().length === 0}
                      onPress={() =>
                        setDiscountCode(
                          discountDraft.replace(/[\s-]+/g, "").toUpperCase(),
                        )
                      }
                      style={({ pressed }) => [
                        styles.applyButton,
                        discountDraft.trim().length === 0 && styles.ctaDisabled,
                        pressed && styles.ctaPressed,
                      ]}
                    >
                      <Text style={styles.applyText}>Apply</Text>
                    </Pressable>
                  </View>
                  {discountCode !== null &&
                  activePreview.codeOutcome.status === "rejected" &&
                  activePreview.codeOutcome.reason !== null ? (
                    <Text style={styles.errorText} accessibilityRole="alert">
                      {discountReasonCopy({
                        reason: activePreview.codeOutcome.reason,
                        code: discountCode,
                        required:
                          activePreview.codeOutcome.required === null
                            ? null
                            : formatMoney(
                                activePreview.codeOutcome.required,
                                activePreview.currency,
                              ),
                        withName: activePreview.codeOutcome.with,
                      })}
                    </Text>
                  ) : null}
                  {discountCode !== null &&
                  activePreview.codeOutcome.status === "applied" ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${discountCode}`}
                      onPress={() => {
                        setDiscountCode(null);
                        setDiscountDraft("");
                      }}
                    >
                      <Text style={styles.removeCode}>
                        Remove {discountCode}
                      </Text>
                    </Pressable>
                  ) : null}
                </>
              ) : (
                <Text style={styles.priceLabel}>
                  No deposit is required. Discount codes aren&apos;t needed for
                  this reservation.
                </Text>
              )}
            </View>
          ) : null}

          {error ? (
            <Text style={styles.errorText} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}

          <Pressable
            onPress={() => void handleConfirm()}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel="Confirm reservation"
            style={({ pressed }) => [
              styles.cta,
              submitting && styles.ctaDisabled,
              pressed && !submitting && styles.ctaPressed,
            ]}
          >
            {submitting ? (
              <ActivityIndicator color="#1a1305" />
            ) : (
              <Text style={styles.ctaText}>
                {activePreview?.requiresPayment
                  ? reviewQuote === null
                    ? "Confirm & pay"
                    : "Confirm updated total"
                  : "Confirm reservation"}
              </Text>
            )}
          </Pressable>
          <Text style={styles.confirmNote}>
            We&apos;ll hold your table for the time you picked
            {currency ? ` in ${currency.toUpperCase()}` : ""}.
          </Text>

          <Pressable
            onPress={() => setStep("slots")}
            accessibilityRole="button"
            accessibilityLabel="Back to times"
            style={styles.backLink}
            disabled={submitting}
          >
            <Icon name="chevron-back" size={16} color="rgba(255,255,255,0.6)" />
            <Text style={styles.backLinkText}>Times</Text>
          </Pressable>
        </View>
      )}
    </BaseBottomSheet>
  );
};

const SummaryRow: React.FC<{ icon: string; text: string }> = ({
  icon,
  text,
}) => (
  <View style={styles.summaryRow}>
    <Icon name={icon} size={18} color="rgba(255,255,255,0.6)" />
    <Text style={styles.summaryText} numberOfLines={1}>
      {text}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  sheetBackground: {
    backgroundColor: "#15181f",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  handleIndicator: {
    backgroundColor: "rgba(255, 255, 255, 0.35)",
    width: 44,
  },
  scrollContent: {
    paddingHorizontal: 24,
    paddingTop: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  headerTitle: {
    flex: 1,
    color: "rgba(255, 255, 255, 0.96)",
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 26,
  },
  closeIcon: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 16,
    backgroundColor: "rgba(255, 255, 255, 0.08)",
  },
  venueName: {
    color: "rgba(255,255,255,0.6)",
    fontSize: 14,
    marginTop: 2,
    marginBottom: 18,
  },
  stepBody: {
    gap: 4,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: "rgba(255, 255, 255, 0.52)",
    letterSpacing: 1.4,
    marginBottom: 10,
  },
  stepperRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 24,
    alignSelf: "flex-start",
  },
  stepperBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.08)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
  },
  partyCapNote: {
    marginTop: 10,
    fontSize: 13,
    lineHeight: 18,
    color: "rgba(255,255,255,0.7)",
    textAlign: "center",
  },
  stepperBtnDisabled: {
    opacity: 0.4,
  },
  stepperBtnPressed: {
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  stepperValue: {
    minWidth: 36,
    textAlign: "center",
    fontSize: 28,
    fontWeight: "700",
    color: "rgba(255,255,255,0.95)",
  },
  dateGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  dateChip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    backgroundColor: "rgba(255,255,255,0.05)",
  },
  dateChipSelected: {
    borderColor: "#f59e0b",
    backgroundColor: "rgba(245,158,11,0.16)",
  },
  dateChipPressed: {
    backgroundColor: "rgba(255,255,255,0.10)",
  },
  dateChipText: {
    fontSize: 14,
    fontWeight: "600",
    color: "rgba(255,255,255,0.85)",
  },
  dateChipTextSelected: {
    color: "#fbbf24",
  },
  cta: {
    marginTop: 24,
    backgroundColor: "#f59e0b",
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaPressed: {
    backgroundColor: "#d97706",
  },
  ctaDisabled: {
    opacity: 0.7,
  },
  ctaText: {
    color: "#1a1305",
    fontSize: 16,
    fontWeight: "700",
  },
  confirmNote: {
    marginTop: 10,
    textAlign: "center",
    fontSize: 12,
    color: "rgba(255,255,255,0.5)",
  },
  tableMoney: { gap: 4, marginTop: 10 },
  summaryCard: {
    gap: 14,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    backgroundColor: "rgba(255,255,255,0.04)",
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  summaryText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: "rgba(255,255,255,0.92)",
  },
  phoneBlock: {
    marginTop: 18,
  },
  errorText: {
    marginTop: 14,
    color: "#fca5a5",
    fontSize: 14,
  },
  quoteLoading: {
    marginTop: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  quoteErrorCard: {
    marginTop: 14,
    gap: 10,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(252,165,165,0.3)",
  },
  retryButton: { alignSelf: "flex-start", paddingVertical: 6 },
  retryText: { color: "#fbbf24", fontWeight: "700" },
  priceCard: {
    marginTop: 14,
    gap: 12,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
    backgroundColor: "rgba(255,255,255,0.04)",
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  priceLabel: { flex: 1, color: "rgba(255,255,255,0.66)", fontSize: 14 },
  priceValue: { color: "rgba(255,255,255,0.92)", fontWeight: "600" },
  listPrice: { textDecorationLine: "line-through" },
  discountValue: { color: "#86efac", fontWeight: "700" },
  totalLabel: {
    color: "rgba(255,255,255,0.96)",
    fontSize: 16,
    fontWeight: "700",
  },
  discountInputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  discountInput: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.14)",
    borderRadius: 10,
    paddingHorizontal: 12,
    color: "rgba(255,255,255,0.96)",
    backgroundColor: "rgba(255,255,255,0.05)",
  },
  applyButton: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 16,
    backgroundColor: "#f59e0b",
  },
  applyText: { color: "#1a1305", fontWeight: "700" },
  removeCode: { color: "#fbbf24", fontWeight: "700" },
  backLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "center",
    marginTop: 18,
    paddingVertical: 8,
  },
  backLinkText: {
    color: "rgba(255,255,255,0.6)",
    fontSize: 14,
    fontWeight: "600",
  },
});

export default VenueReserveSheet;
