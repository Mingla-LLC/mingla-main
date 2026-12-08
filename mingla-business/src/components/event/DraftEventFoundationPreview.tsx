import React, { useCallback, useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  EventTicketBox,
  boldFontFamily,
  computeOfferingVariant,
  createThemePalette,
  resolveOfferingCta,
  resolveTheme,
  useResponsiveLayout,
  type PublicBrandProps,
  type PublicEventProps,
} from "@mingla/offering-rendering";

import type { PublicEventOccurrence } from "../../services/publicEventOccurrencesService";
import type { MultiDatePricingMode } from "../../services/publicEventsService";
// #3344 — the same "per day" / "for all days" rule the live page uses.
import { multiDatePricingNote } from "../../utils/multiDatePricingMode";
import { useThemeFont } from "../../theme/useThemeFont";
import { scheduleDayChooserFocusAfterNotice } from "../../utils/publicEventDayRecovery";
import { readRefundPolicyState } from "@mingla/offering-rendering/offeringRefundPolicy";
import { soleLiveOccurrenceId } from "@mingla/offering-rendering/eventDateSchedule";
import type { RefundPolicy } from "../../services/refundPolicyService";
import type { SocialProofSummary } from "@mingla/offering-rendering";
import { FoundationEventPreview } from "./FoundationEventPreview";

// #4420 — the same lazy day chooser the live page loads (PublicEventPage). A
// static import here made it reachable from two chunks, so Metro hoisted it
// into the eager `__common` boot chunk for an affordance only multi-date
// drafts use.
const MultiDateDayChooser = React.lazy(() =>
  import("./MultiDateDayChooser").then((module) => ({
    default: module.MultiDateDayChooser,
  })),
);

interface DraftEventFoundationPreviewProps {
  event: PublicEventProps;
  brand: PublicBrandProps | null;
  occurrences: readonly PublicEventOccurrence[];
  isMultiDate: boolean;
  multiDatePricingMode: MultiDatePricingMode;
  /**
   * issue #3284 — the organiser's draft refund terms (DraftEvent.refundPolicy).
   * Required so the preview's section 9 always shows what guests will see:
   * null → "none" (a paid draft previews the no-policy disclosure), a policy →
   * its ladder.
   */
  refundPolicy: RefundPolicy | null;
  /**
   * issue #3827 going-box — the draft's going box as buyers will see it (from
   * buildDraftPreviewSocialProof): null = no box (nobody going, or private).
   */
  socialProof?: SocialProofSummary | null;
  onClose: () => void;
  onShare: () => void;
  onCheckout: () => void;
  onBlocked: (message: string) => void;
}

export const DraftEventFoundationPreview: React.FC<
  DraftEventFoundationPreviewProps
> = ({
  event,
  brand,
  occurrences,
  isMultiDate,
  multiDatePricingMode,
  refundPolicy,
  socialProof = null,
  onClose,
  onShare,
  onCheckout,
  onBlocked,
}) => {
  const insets = useSafeAreaInsets();
  const { isDesktop } = useResponsiveLayout();
  const resolvedTheme = useMemo(
    () => resolveTheme(brand?.theme ?? null, event.themeOverrides ?? null),
    [brand?.theme, event.themeOverrides],
  );
  const palette = useMemo(() => createThemePalette(resolvedTheme), [resolvedTheme]);
  const boldFamily = boldFontFamily(resolvedTheme);
  useThemeFont(resolvedTheme.fontFamilyValue);
  useThemeFont(boldFamily);

  const [muted, setMuted] = useState(true);
  const refundPolicyState = useMemo(
    () => readRefundPolicyState({ refundPolicy }),
    [refundPolicy],
  );
  const [ticketQuantities, setTicketQuantities] = useState<Record<string, number>>({});
  const [selectedOccurrenceIds, setSelectedOccurrenceIds] = useState<readonly string[]>([]);
  const [dayChoiceMissing, setDayChoiceMissing] = useState(false);

  const variant = useMemo(() => computeOfferingVariant(event, true), [event]);
  const offeringCta = useMemo(
    () => resolveOfferingCta({
      variant,
      bookable: true,
      tickets: event.tickets.filter((ticket) => ticket.visibility !== "hidden"),
      currency: event.currency,
    }),
    [event.currency, event.tickets, variant],
  );
  const isPurchaseEntryKind = offeringCta.kind === "buy" || offeringCta.kind === "free";
  const requiresMultiDatePurchase = isMultiDate && isPurchaseEntryKind;
  // issue #3281 (one-day-left events) — the same rule as the public page: one
  // live date is chosen for the guest with no day box; an all-days pass with
  // one date lists it; zero dates stays an error.
  const allDaysPass = multiDatePricingMode === "all_days";
  const soleLiveDateId =
    isMultiDate && !allDaysPass ? soleLiveOccurrenceId(occurrences) : null;
  const dayIds = soleLiveDateId !== null ? [soleLiveDateId] : selectedOccurrenceIds;
  const dayChooserState =
    (allDaysPass ? occurrences.length > 0 : soleLiveDateId !== null || occurrences.length > 1)
      ? "ready" as const
      : "error" as const;
  const purchaseReady =
    !requiresMultiDatePurchase ||
    (dayChooserState === "ready" && (allDaysPass || dayIds.length > 0));
  const priceMultiplier =
    requiresMultiDatePurchase && multiDatePricingMode === "per_day"
      ? dayIds.length
      : 1;
  // #3344 — the live page shows "$35 per day"; the preview must too.
  const pricingNote = multiDatePricingNote({
    hasDayChoice: isMultiDate && occurrences.length > 1 && soleLiveDateId === null,
    tickets: event.tickets,
    pricingMode: multiDatePricingMode,
  });

  const handleChangeTicketQuantity = useCallback((ticketId: string, qty: number): void => {
    setTicketQuantities((previous) => {
      const next = { ...previous };
      if (qty <= 0) delete next[ticketId];
      else next[ticketId] = qty;
      return next;
    });
  }, []);

  const handleToggleOccurrence = useCallback((occurrenceId: string): void => {
    setSelectedOccurrenceIds((previous) =>
      previous.includes(occurrenceId)
        ? previous.filter((id) => id !== occurrenceId)
        : [...previous, occurrenceId],
    );
    setDayChoiceMissing(false);
  }, []);

  const revealDayChooser = useCallback((): void => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const first = occurrences[0];
    const target = document.getElementById(
      first === undefined
        ? "issue-2399-day-section"
        : `issue-2160-day-row-${first.id}`,
    );
    target?.scrollIntoView({ behavior: "auto", block: "center" });
    target?.focus({ preventScroll: true });
  }, [occurrences]);

  const handleProceed = useCallback((): void => {
    if (!purchaseReady) {
      setDayChoiceMissing(dayChooserState === "ready");
      onBlocked(
        dayChooserState === "ready"
          ? "Choose at least one day you're attending."
          : "We couldn’t load the event days.",
      );
      if (Platform.OS === "web") {
        scheduleDayChooserFocusAfterNotice(revealDayChooser);
      } else {
        revealDayChooser();
      }
      return;
    }
    onCheckout();
  }, [dayChooserState, onBlocked, onCheckout, purchaseReady, revealDayChooser]);

  const dayChooser = requiresMultiDatePurchase && soleLiveDateId === null ? (
    <React.Suspense fallback={null}>
      <MultiDateDayChooser
        framed
        timezone={occurrences[0]?.timezone ?? "UTC"}
        palette={palette}
        fontFamily={boldFamily}
        occurrences={occurrences}
        selectedOccurrenceIds={selectedOccurrenceIds}
        pricingMode={multiDatePricingMode}
        allDaysPass={multiDatePricingMode === "all_days"}
        isPaid={event.tickets.some((ticket) => !ticket.isFree)}
        highlightUnchosen={dayChoiceMissing}
        state={dayChooserState}
        onToggle={handleToggleOccurrence}
      />
    </React.Suspense>
  ) : null;

  const stickyPanel = isDesktop ? (
    <View
      style={[
        styles.desktopPanel,
        { backgroundColor: palette.card, borderColor: palette.panelBorder },
      ]}
    >
      <EventTicketBox
        event={event}
        bookable
        palette={palette}
        theme={resolvedTheme}
        variant={variant}
        ticketQuantities={ticketQuantities}
        onChangeTicketQuantity={handleChangeTicketQuantity}
        onProceedToCart={handleProceed}
        showHeading
        pricingNote={pricingNote}
        leadingPurchaseSection={dayChooser}
        priceMultiplier={priceMultiplier}
        purchaseReady={purchaseReady}
        purchaseBlockedLabel="Pick at least one day above"
        testID="issue-2399-draft-preview-ticket-box"
      />
    </View>
  ) : null;

  return (
    <FoundationEventPreview
      event={event}
      brand={brand}
      socialProof={socialProof}
      variant={variant}
      bookable
      palette={palette}
      theme={resolvedTheme}
      muted={muted}
      onToggleMute={() => setMuted((previous) => !previous)}
      onClose={onClose}
      onShare={onShare}
      stickyPanel={stickyPanel}
      safeAreaTop={insets.top}
      contentBottomInset={insets.bottom + 24}
      hideTicketBox={isDesktop}
      pricingNote={pricingNote}
      leadingPurchaseSection={dayChooser}
      priceMultiplier={priceMultiplier}
      purchaseReady={purchaseReady}
      purchaseBlockedLabel="Pick at least one day above"
      ticketQuantities={ticketQuantities}
      onChangeTicketQuantity={handleChangeTicketQuantity}
      onProceedToCart={handleProceed}
      // issue #3284 — the draft's own terms through the SAME three-state reader
      // the public pages use: null → none, a valid policy → set.
      refundPolicyState={refundPolicyState}
      refundHostName={brand?.displayName ?? null}
      testID="issue-2399-draft-foundation-preview"
    />
  );
};

const styles = StyleSheet.create({
  desktopPanel: {
    borderWidth: 1,
    borderRadius: 20,
    overflow: "hidden",
    padding: 20,
  },
});

export default DraftEventFoundationPreview;
