/**
 * #4691 — the Stay readiness and publish card, on a hotel's Overview.
 *
 * Hotels open in the ordinary venue layout now (the Stay workspace is
 * retired). What its Overview did — the checklist a Stay needs before guests
 * can book rooms, and the Publish Stay action — sits at the top of the venue
 * Overview instead. Each row opens the venue module that fixes it: Stay rules
 * (Settings), Rooms, Availability & pricing, Requests, or payouts.
 *
 * Once the Stay is live the card hides: the rail already reaches Rooms,
 * Availability & pricing, Requests and Settings, and the header chip says Live.
 *
 * It is a render prop so the phone layout can pin Publish Stay under the
 * Overview scroll (`StayActionBar`), while the card itself scrolls with the
 * Overview as its header. Loaded on intent from the Host venue owner.
 *
 * Every glyph comes from the in-app `Icon` roster, not lucide (#1532 §6: a
 * lucide glyph registered here would land in the eager web `__common` chunk).
 */

import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";

import {
  color,
  radius,
  space,
  stayOverviewGridBasis,
  stayOverviewRowMinWidth,
  type,
} from "../../constants/designSystem";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useBrandDiscoveryCurrency } from "../../hooks/useBrandDiscoveryCurrency";
import {
  ORGANISER_TERMS_PUBLISH_RETRY_TOAST,
  useOrganiserTermsPublishGate,
} from "../../hooks/useOrganiserTermsPublishGate";
import { usePublishStay, useStayInventory } from "../../hooks/useStayInventory";
import {
  isOrganiserTermsRefusalMessage,
  organiserTermsUnresolvedCopy,
} from "../../utils/paidPublishGuards";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import type { IconName } from "../ui/Icon";
import { Toast } from "../ui/Toast";
import { StayActionBar } from "./StayActionBar";
import { isStaySettingsComplete } from "./staySettingsReadiness";

/** Where a readiness row takes the host in the venue layout. */
export type StayReadinessTarget =
  | "stay_rules"
  | "rooms"
  | "availability"
  | "requests"
  | "settings";

export function publishErrorCopy(
  error: Error | null,
  termsUnresolved: string | null = null,
): string | null {
  if (error === null) return null;
  // #3645 — the server asks for the Organiser Terms. The acceptance sheet
  // opens for this (see handlePublishStay); the line under the button says the
  // same thing in plain words, never the server's code. When the sheet has
  // nothing to offer (the terms already read as accepted, or could not be
  // read) the line says that instead of asking for something already done.
  if (isOrganiserTermsRefusalMessage(error.message)) {
    return termsUnresolved ?? "Accept the Organiser Terms to publish this Stay.";
  }
  if (error.message.includes("stay_authoring_disabled")) {
    return "Stay publishing is not active yet.";
  }
  if (error.message.includes("paid_currency_not_ready")) {
    return "Connect a compatible bank for this brand before publishing.";
  }
  if (error.message.includes("stay_publish_incomplete")) {
    return "At least one Room or Place still needs photos, pricing, policy, and open availability.";
  }
  if (error.message.includes("stay_venue_not_approved")) {
    return "Mingla must approve the venue listing before Reserve can go live.";
  }
  return "We couldn’t publish this Stay. Review the blockers and try again.";
}

interface ChecklistRowProps {
  title: string;
  detail: string;
  complete: boolean;
  optional?: boolean;
  onPress: () => void;
  icon: IconName;
  testID: string;
  /** #1484 — wide-desktop grid cell (multi-column reflow). */
  wide?: boolean;
}

function ChecklistRow({
  title,
  detail,
  complete,
  optional = false,
  onPress,
  icon,
  testID,
  wide = false,
}: ChecklistRowProps): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      // #1532 — the state is said in words, not only by a glyph.
      accessibilityLabel={`${title}. ${detail}. ${
        optional ? "Optional" : complete ? "Done" : "Still to do"
      }`}
      onPress={onPress}
      style={({ pressed }) => [
        styles.checkRow,
        wide ? styles.checkRowDesktop : null,
        pressed && styles.pressed,
      ]}
      testID={testID}
    >
      <View style={styles.rowIcon}>
        <Icon name={icon} size={18} color={color.text2} />
      </View>
      <View style={styles.rowCopy}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowDetail}>{detail}</Text>
      </View>
      {optional ? (
        <Text style={styles.optional}>Optional</Text>
      ) : complete ? (
        <Icon name="check" size={19} color={color.success} />
      ) : (
        // A plain outline ring: `Icon` has no bare circle and a lucide
        // `Circle` would put an eager glyph back in `__common`.
        <View style={styles.pendingDot} accessibilityElementsHidden />
      )}
      <Icon name="chevR" size={18} color={color.text3} />
    </Pressable>
  );
}

export interface StayReadinessProps {
  brandId: string;
  venueId: string;
  /** Mingla approved the venue listing (claim verified). */
  venueApproved: boolean;
  onSelect: (target: StayReadinessTarget) => void;
  /**
   * Receives the card (null once the Stay is live) and returns the Overview
   * it heads. The phone's pinned Publish Stay bar renders after it.
   */
  children: (card: React.ReactNode) => React.ReactElement;
}

export function StayReadiness({
  brandId,
  venueId,
  venueApproved,
  onSelect,
  children,
}: StayReadinessProps): React.ReactElement {
  const router = useRouter();
  // #1484 — desktop gate ONLY via the canonical hook (I-DESKTOP-GATE-VIA-HOOK).
  const { isWideDesktop } = useResponsiveLayout();
  const inventory = useStayInventory(venueId);
  const currency = useBrandDiscoveryCurrency(brandId);
  const publish = usePublishStay(venueId);
  // #3645 PR11c — stays that can publish always have a current price (paid).
  const {
    blockPaidPublishUntilAccepted,
    acceptTermsAfterServerRefusal,
    gateElement: organiserTermsGateElement,
  } = useOrganiserTermsPublishGate(brandId);
  const [organiserTermsToast, setOrganiserTermsToast] = useState(false);
  // #3645 — set when the server refused for the terms and the sheet could not
  // help; cleared by the next press of Publish.
  const [termsUnresolved, setTermsUnresolved] = useState<string | null>(null);
  const snapshot = inventory.data ?? null;
  const settings = snapshot?.settings ?? null;
  const offerings = snapshot?.offerings ?? [];
  const basicsReady = isStaySettingsComplete(settings);
  const detailsReady =
    (settings?.amenities?.length ?? 0) > 0 ||
    (settings?.accessibility_features?.length ?? 0) > 0;
  const supplyReady = offerings.length > 0;
  const availabilityReady = offerings.some(
    (offering) =>
      offering.hasOpenAvailability === true &&
      offering.currentPrice !== null &&
      offering.currentPrice !== undefined &&
      offering.currentPolicy !== null &&
      offering.currentPolicy !== undefined &&
      (offering.media ?? []).some(
        (media) => media.is_cover === true && media.status === "ready",
      ),
  );
  const liveSupply = offerings.some((offering) => offering.status === "live");
  const bankReady =
    currency.data?.authority === "settlement" &&
    currency.data.canAcceptPaidReservations;
  const mandatoryChecks = [
    basicsReady,
    supplyReady,
    availabilityReady,
    bankReady,
    venueApproved,
  ];
  const completeCount = mandatoryChecks.filter(Boolean).length;
  const isActive = settings?.booking_state === "active" && liveSupply;
  const publishBlocked =
    !basicsReady ||
    !supplyReady ||
    !availabilityReady ||
    !bankReady ||
    !venueApproved ||
    settings === null;

  // #3645 — accepting the Organiser Terms continues the publish that opened
  // them. The ref holds the latest handler so the resumed run reads current
  // settings.
  const resumePublishStayRef = React.useRef<() => void>(() => undefined);
  const handlePublishStay = useCallback((): void => {
    if (settings === null) return;
    // Stay publish requires a current price → always paid for Organiser Terms.
    if (
      blockPaidPublishUntilAccepted(true, () => {
        setOrganiserTermsToast(false);
        resumePublishStayRef.current();
      })
    ) {
      setOrganiserTermsToast(true);
      return;
    }
    setTermsUnresolved(null);
    publish.mutate(
      { expectedVersion: settings.version },
      {
        // #3645 — the server refused for want of the Organiser Terms although
        // the app thought they were accepted. Open the acceptance sheet and
        // publish again once accepted.
        onError: (error) => {
          if (!isOrganiserTermsRefusalMessage(error.message)) return;
          acceptTermsAfterServerRefusal(
            () => resumePublishStayRef.current(),
            (reason) => setTermsUnresolved(organiserTermsUnresolvedCopy(reason)),
          );
        },
      },
    );
  }, [
    settings,
    blockPaidPublishUntilAccepted,
    acceptTermsAfterServerRefusal,
    publish,
  ]);
  React.useEffect(() => {
    resumePublishStayRef.current = handlePublishStay;
  }, [handlePublishStay]);

  let card: React.ReactNode = null;
  if (inventory.isLoading || currency.isLoading) {
    card = (
      <GlassCard
        variant="base"
        padding={space[4]}
        style={styles.cardSpacing}
        contentStyle={styles.stateRow}
        testID="stay-readiness-loading"
      >
        <ActivityIndicator color={color.accent} />
        <Text style={styles.helper}>Checking Stay readiness…</Text>
      </GlassCard>
    );
  } else if (inventory.isError || currency.isError || snapshot === null) {
    card = (
      <GlassCard
        variant="base"
        padding={space[4]}
        style={styles.cardSpacing}
        contentStyle={styles.stateStack}
        testID="stay-readiness-error"
      >
        <Text style={styles.rowTitle}>Stay setup could not load</Text>
        <Text style={styles.helper}>
          Check your connection, then try again. Nothing has been changed.
        </Text>
        <Button
          label="Try again"
          onPress={() => {
            void inventory.refetch();
            void currency.refetch();
          }}
          variant="secondary"
          size="sm"
        />
      </GlassCard>
    );
  } else if (!isActive) {
    // Declared ONCE and rendered by both branches, so the desktop grid and the
    // phone column can never drift apart.
    const readinessRows = (
      <>
        <ChecklistRow
          title="Stay basics"
          detail={
            basicsReady
              ? "Summary, local time and arrival times saved"
              : "Add a summary, timezone and arrival times"
          }
          complete={basicsReady}
          onPress={() => onSelect("stay_rules")}
          icon="home"
          testID="stay-check-basics"
          wide={isWideDesktop}
        />
        <ChecklistRow
          title="Amenities & accessibility"
          detail={
            detailsReady
              ? "Property-level guest details added"
              : "Describe amenities and accessibility"
          }
          complete={detailsReady}
          optional
          onPress={() => onSelect("stay_rules")}
          icon="sparkle"
          testID="stay-check-amenities"
          wide={isWideDesktop}
        />
        <ChecklistRow
          title="Rooms"
          detail={
            supplyReady
              ? `${offerings.length} room type${offerings.length === 1 ? "" : "s"} or place${offerings.length === 1 ? "" : "s"} added`
              : "Add at least one room type or reservable place"
          }
          complete={supplyReady}
          onPress={() => onSelect("rooms")}
          icon="grid"
          testID="stay-check-inventory"
          wide={isWideDesktop}
        />
        <ChecklistRow
          title="Availability & pricing"
          detail={
            availabilityReady
              ? "At least one room has a cover, policy, price and open dates"
              : "Open dates and finish pricing"
          }
          complete={availabilityReady}
          onPress={() => onSelect("availability")}
          icon="calendar"
          testID="stay-check-availability"
          wide={isWideDesktop}
        />
        <ChecklistRow
          title="Bank & currency"
          detail={
            bankReady
              ? `${currency.data?.currencyCode ?? ""} is fixed by the connected payout account`
              : currency.data?.authority === "provisional"
                ? `${currency.data.currencyCode ?? ""} is provisional · connect a bank to accept reservations`
                : "Connect a compatible bank to accept paid reservations"
          }
          complete={bankReady}
          onPress={() => router.push(`/brand/${brandId}/payments` as never)}
          icon="bank"
          testID="stay-check-bank"
          wide={isWideDesktop}
        />
        <ChecklistRow
          title="Venue review"
          detail={
            venueApproved
              ? "Mingla has approved this venue listing"
              : "Venue verification is still pending"
          }
          complete={venueApproved}
          onPress={() => onSelect("settings")}
          icon="shield"
          testID="stay-check-review"
          wide={isWideDesktop}
        />
      </>
    );
    card = (
      <GlassCard
        variant="base"
        padding={space[4]}
        style={styles.cardSpacing}
        contentStyle={styles.readinessCard}
        testID="stay-readiness-card"
      >
        <View style={styles.readinessHead}>
          <View style={styles.flexOne}>
            <Text style={styles.cardTitle}>Ready to take room bookings</Text>
            <Text style={styles.helper}>
              {completeCount} of {mandatoryChecks.length} required checks
              complete
            </Text>
          </View>
          <Text style={styles.readinessCount}>
            {Math.round((completeCount / mandatoryChecks.length) * 100)}%
          </Text>
        </View>
        <View style={styles.progressTrack}>
          <View
            style={[
              styles.progressFill,
              { width: `${(completeCount / mandatoryChecks.length) * 100}%` },
            ]}
          />
        </View>
        {/* #1484 P1-2 — the grid style sits on the element that directly
            PARENTS the rows (GlassCard wraps children in its own inner View).
            The phone branch emits the rows as a bare fragment. */}
        {isWideDesktop ? (
          <View style={styles.readinessGrid} testID="stay-readiness-grid">
            {readinessRows}
          </View>
        ) : (
          readinessRows
        )}
        {publish.isError ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {publishErrorCopy(publish.error, termsUnresolved)}
          </Text>
        ) : null}
        {isWideDesktop ? (
          <View style={styles.publishRow}>
            <Button
              label="Publish Stay"
              onPress={handlePublishStay}
              disabled={publishBlocked}
              loading={publish.isPending}
              size="md"
              testID="stay-publish"
            />
          </View>
        ) : null}
      </GlassCard>
    );
  }

  const showPinnedPublish =
    !isWideDesktop &&
    !isActive &&
    !inventory.isLoading &&
    !inventory.isError &&
    snapshot !== null;

  return (
    <View style={styles.root} testID="stay-readiness">
      {children(card)}
      {/* #1532 D5 — on phone the primary action is PINNED under the Overview
          scroll, not buried below the dashboard. */}
      {showPinnedPublish ? (
        <StayActionBar testID="stay-overview-action-bar">
          <Button
            label="Publish Stay"
            onPress={handlePublishStay}
            disabled={publishBlocked}
            loading={publish.isPending}
            fullWidth
            size="lg"
            testID="stay-publish"
          />
        </StayActionBar>
      ) : null}
      {organiserTermsGateElement}
      {organiserTermsToast ? (
        <View style={styles.toastWrap} pointerEvents="box-none">
          <Toast
            visible
            kind="info"
            message={ORGANISER_TERMS_PUBLISH_RETRY_TOAST}
            onDismiss={() => setOrganiserTermsToast(false)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  flexOne: { flex: 1 },
  cardSpacing: { marginBottom: space[4] },
  stateRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  stateStack: { alignItems: "flex-start", gap: space[2] },
  readinessCard: { gap: space[2] },
  // #1484 P1-2 — WIDE DESKTOP ONLY, on the wrapper that directly parents the
  // rows, so `checkRowDesktop`'s `flexBasis` resolves against a ROW axis.
  readinessGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    columnGap: space[6],
  },
  readinessHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
  },
  cardTitle: { ...type.row, color: color.text1 },
  helper: { ...type.small, color: color.text2 },
  readinessCount: {
    ...type.h2,
    color: color.text1,
    fontWeight: "700",
  },
  progressTrack: {
    height: 6,
    borderRadius: radius.full,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    marginVertical: space[2],
  },
  progressFill: {
    height: "100%",
    borderRadius: radius.full,
    backgroundColor: color.accent,
  },
  checkRow: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  // #1484 — WIDE DESKTOP ONLY grid cell: at most 3 columns, 2 as it narrows.
  checkRowDesktop: {
    flexGrow: 1,
    flexBasis: stayOverviewGridBasis,
    minWidth: stayOverviewRowMinWidth,
  },
  pressed: { opacity: 0.78 },
  rowIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
  },
  rowCopy: { flex: 1, minWidth: 0 },
  rowTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "600",
  },
  rowDetail: { ...type.caption, color: color.text2 },
  optional: { ...type.caption, color: color.text3 },
  pendingDot: {
    width: 18,
    height: 18,
    borderRadius: radius.full,
    borderWidth: 1.75,
    borderColor: color.text3,
  },
  error: { ...type.small, color: color.danger },
  publishRow: { flexDirection: "row", justifyContent: "flex-end", paddingTop: space[2] },
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    paddingTop: space[6],
    paddingHorizontal: space[4],
  },
});

export default StayReadiness;
