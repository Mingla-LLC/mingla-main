/**
 * EventListCard — row in the founder Events tab list.
 *
 * 76×92 cover (EventCover, hue from event.coverHue) + DRAFT overlay if
 * status="draft" + body (status pill + title + date+venue + progress bar
 * OR series/no-data sub-text) + right rail (manage IconChrome trigger +
 * revenue/soldDelta footer for non-draft).
 *
 * Past events with soldCount=0 render at opacity 0.7 (Q-9-9).
 *
 * Sold count + revenue derive from the server-backed event orders hook.
 * ORCH-0784 keeps both visible for finite, unlimited, zero, and nonzero states.
 *
 * Per Cycle 9 spec §3.A.2.
 */

import React, { useMemo } from "react";
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  radius as radiusTokens,
  color,
  materials,
  space,
  scrim,
} from "../../constants/designSystem";
import type { LiveEvent } from "../../store/liveEventStore";
import type { DraftEvent } from "../../store/draftEventStore";
import type { Brand } from "../../store/currentBrandStore";
import { formatDraftDateLine } from "../../utils/eventDateDisplay";
import { buildEventSalesSummary } from "../../utils/eventSalesSummary";
import { isPerNightCapacity } from "../../utils/perNightCapacity";
import { formatRsvpGoingLabel } from "../../utils/rsvpHubMetrics";
import { deriveEventPhase, withActiveDateFirst } from "../../utils/eventLifecycle";
import { useEventOrders } from "../../hooks/useEventOrders";

import { HUB_CARD_COVER_HEIGHT } from "../../constants/desktopLayout";
import { EventCoverMedia } from "../ui/EventCoverMedia";
import { Icon } from "../ui/Icon";
import { Pill } from "../ui/Pill";
import { DraftSelectCheckbox } from "../offering/DraftSelectCheckbox";
import {
  DraftSelectOverlay,
  useDraftHoldRing,
} from "../offering/DraftSelectOverlay";

export type EventCardStatus = "live" | "upcoming" | "draft" | "past";

export interface EventListCardProps {
  event: LiveEvent | DraftEvent;
  kind: "live" | "draft";
  brand: Brand;
  status: EventCardStatus;
  /** Tap card body → open detail (live) or edit wizard (draft). */
  onOpen: () => void;
  /** Tap manage IconChrome → open EventManageMenu. */
  onManageOpen: () => void;
  // ORCH-1123 [Hub multi-select draft delete] — additive selection props.
  /** When true, the row is in selection mode: tap toggles instead of opening. */
  selectionMode?: boolean;
  selected?: boolean;
  /** Long-press to enter selection mode (drafts only). */
  onLongPress?: () => void;
  /** When false, this row is NOT a draft → long-press no-op + no checkbox + dim. */
  selectable?: boolean;
}

const isLiveEvent = (
  e: LiveEvent | DraftEvent,
  kind: "live" | "draft",
): e is LiveEvent => kind === "live";

const COVER_W = 76;
const COVER_H = HUB_CARD_COVER_HEIGHT;

/**
 * #4928 — the ONE rule for which rows the Hub › Events grid can draw. The card
 * renders only events and RSVPs (an undefined type is a draft or a legacy
 * event); trips and experiences have their own surfaces. The Hub filters its
 * rows with this same predicate so no empty cell is ever left in the grid.
 */
export const isHubEventCardType = (
  eventType: string | null | undefined,
): boolean =>
  eventType === undefined ||
  eventType === null ||
  eventType === "event" ||
  eventType === "rsvp";

/**
 * #4764 — what a Hub › Events row is when it is shared. The share service looks
 * the row up by its type, so an RSVP asked for as an "event" is never found and
 * the host is told that a live RSVP isn't public.
 */
export const hubEventShareKind = (row: {
  event_type?: string;
  isRsvp?: boolean;
}): "event" | "rsvp_event" =>
  row.isRsvp === true || row.event_type === "rsvp" ? "rsvp_event" : "event";

export const EventListCard: React.FC<EventListCardProps> = (props) => {
  const eventType = (props.event as { event_type?: string }).event_type;
  if (!isHubEventCardType(eventType)) {
    return null;
  }
  return <EventListCardBody {...props} />;
};

const EventListCardBody: React.FC<EventListCardProps> = ({
  event,
  kind,
  brand,
  status,
  onOpen,
  onManageOpen,
  selectionMode = false,
  selected = false,
  onLongPress,
  selectable = true,
}) => {
  // ORCH-0865 REWORK 5 — defensive: this card is event-only. If a trip row
  // somehow reaches here (stale cache, future regression past the
  // event_type filter at fetchBusinessEventsForBrand + the
  // routeForEventRow tap-handler discipline), render nothing rather than
  // mis-presenting the trip as an event. Belt-and-braces: filter at the
  // query layer + helper at the tap-handler layer + defensive at the
  // render layer. Trips have their own card surface in /hub/trips.
  const eventType = (event as { event_type?: string }).event_type;
  // ORCH-1150 — the RSVP event renders on this SAME card (Hub parity), with a
  // "N going" metric instead of revenue/tickets-sold. Trips/experiences still
  // bail (they have their own surfaces).
  const isRsvp = eventType === "rsvp" || (event as DraftEvent).isRsvp === true;
  // ----- Computed display values ------------------------------------
  const title = event.name.trim().length > 0 ? event.name : "Untitled event";
  const dateLine = useMemo<string>((): string => {
    // Drafts have all the same date fields as LiveEvent (whenMode, date, etc.)
    // #4677 rework — a live multi-date / recurring event shows its running or
    // next date, never the first (already past) one.
    return formatDraftDateLine(isLiveEvent(event, kind) ? withActiveDateFirst(event) : event);
  }, [event, kind]);
  const venue = useMemo<string | null>((): string | null => {
    if (kind === "draft") {
      const draft = event as DraftEvent;
      return draft.venueName !== null && draft.venueName.length > 0
        ? draft.venueName
        : null;
    }
    const live = event as LiveEvent;
    return live.venueName !== null && live.venueName.length > 0
      ? live.venueName
      : null;
  }, [event, kind]);

  // ----- Sales summary ---------------------------------------------------
  const eventOrdersQuery = useEventOrders(kind === "live" ? event.id : null);
  const salesSummary = useMemo(
    () =>
      buildEventSalesSummary({
        eventId: event.id,
        tickets: event.tickets,
        eventCurrency: isLiveEvent(event, kind) ? event.currency : null,
        brandDefaultCurrency: brand.defaultCurrency,
        orders: eventOrdersQuery.data,
        readStatus: eventOrdersQuery.status,
        isRefreshing: eventOrdersQuery.isRefreshing,
        // issue #3313 — per-night capacity on a live recurring event.
        capacityPerNight:
          isLiveEvent(event, kind) && isPerNightCapacity(event.whenMode),
      }),
    [
      brand.defaultCurrency,
      event,
      eventOrdersQuery.data,
      eventOrdersQuery.isRefreshing,
      eventOrdersQuery.status,
      kind,
    ],
  );
  const pct =
    salesSummary.finiteCapacity !== null && salesSummary.soldCount !== null
      // issue #3827 — the bar is places taken: sales plus guest list.
      ? Math.min(100, Math.round(((salesSummary.issuedCount ?? salesSummary.soldCount) / salesSummary.finiteCapacity) * 100))
      : 0;

  // ORCH-1150 — RSVP "N going" metric (no money/sold). Reads the live
  // confirmed-attending count surfaced on the LiveEvent. Capacity, when set,
  // shows "N / cap going". Drafts show no count yet (nobody's RSVP'd).
  const rsvpGoingCount =
    kind === "live" ? ((event as LiveEvent).rsvpGoingCount ?? 0) : 0;
  const rsvpCapacity =
    isRsvp ? ((event as LiveEvent).rsvpCapacity ?? (event as DraftEvent).rsvpCapacity ?? null) : null;
  const rsvpGoingLabel: string = formatRsvpGoingLabel({
    kind: kind === "live" ? "live" : kind === "draft" ? "draft" : "past",
    goingCount: rsvpGoingCount,
    capacity: rsvpCapacity,
  });
  const cardAccessibilityLabel =
    kind === "draft"
      ? `Open ${title}`
      : isRsvp
        ? `Open ${title}. ${rsvpGoingLabel}.`
        : salesSummary.readStatus === "loading" ||
            salesSummary.readStatus === "disabled"
          ? `Open ${title}. Sales loading.`
          : salesSummary.readStatus === "error"
            ? `Open ${title}. Sales unavailable.`
            : `Open ${title}. ${salesSummary.soldLabel}. ${salesSummary.revenueLabel}.${
                salesSummary.readStatus === "stale-error"
                  ? " Unable to refresh."
                  : ""
              }`;

  // Past + 0 sold → fade per Q-9-9.
  const isFaded =
    status === "past" &&
    salesSummary.readStatus === "ready" &&
    salesSummary.soldCount === 0;

  // ORCH-1123 — selection affordances. A non-selectable row under "All" while
  // selection mode is active dims + goes inert (drafts-only enforced visually).
  const holdRing = useDraftHoldRing(selectable);
  const dimmedInert = selectionMode && !selectable;
  const showCheckbox = selectionMode && selectable;
  const isCheckboxRow = selectionMode && selectable;

  // ----- Render -----------------------------------------------------
  return (
    <Animated.View
      style={[
        styles.host,
        isFaded && styles.hostFaded,
        selected && styles.hostSelected,
        dimmedInert && styles.hostDimmedInert,
        { transform: [{ translateX: holdRing.shakeX }] },
      ]}
      pointerEvents={dimmedInert ? "none" : "auto"}
      {...(dimmedInert
        ? {
            accessibilityElementsHidden: true,
            importantForAccessibility: "no-hide-descendants" as const,
          }
        : {})}
    >
      <Pressable
        onPress={onOpen}
        onLongPress={
          selectable
            ? onLongPress
            : () => {
                holdRing.playNullShake();
              }
        }
        delayLongPress={350}
        onPressIn={holdRing.pressHandlers.onPressIn}
        onPressOut={holdRing.pressHandlers.onPressOut}
        accessibilityRole={isCheckboxRow ? "checkbox" : "button"}
        accessibilityLabel={cardAccessibilityLabel}
        accessibilityState={isCheckboxRow ? { checked: selected } : undefined}
        accessibilityHint={
          selectable && !selectionMode
            ? "Double tap and hold to select multiple"
            : undefined
        }
        style={({ pressed }) => [
          styles.cardBody,
          pressed && styles.cardBodyPressed,
        ]}
      >
        {/* Cover */}
        <View style={styles.coverWrap}>
          <EventCoverMedia
            hue={event.coverHue}
            mediaUrl={event.coverMediaUrl}
            mediaType={event.coverMediaType}
            radius={12}
            label=""
            height={COVER_H}
            width={COVER_W}
          />
          {kind === "draft" ? (
            <View style={styles.draftOverlay}>
              <Text style={styles.draftOverlayText}>DRAFT</Text>
            </View>
          ) : null}
          {showCheckbox ? (
            <View style={styles.checkboxSlot} pointerEvents="none">
              <DraftSelectCheckbox selected={selected} />
            </View>
          ) : null}
        </View>

        {/* Body */}
        <View style={styles.bodyCol}>
          {/* Status pill */}
          <View style={styles.pillRow}>
            <StatusPill
              status={status}
              betweenDates={
                // issue #4677 C — a multi-date event between its dates.
                status === "upcoming" &&
                isLiveEvent(event, kind) &&
                deriveEventPhase(event).betweenDates
              }
              noLiveDates={
                // issue #3281 — every date of the event is cancelled (the
                // event then buckets as past).
                isLiveEvent(event, kind) && deriveEventPhase(event).noLiveDates
              }
              singleDate={event.whenMode === "single"}
            />
          </View>

          {/* Title */}
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>

          {/* Date · venue */}
          <Text style={styles.dateVenue} numberOfLines={1}>
            {dateLine}
            {venue !== null ? ` · ${venue}` : ""}
          </Text>

          {/* Progress bar for finite capacity, explicit sold summary otherwise.
              ORCH-1150 — RSVP rows show "N going" (no money/progress bar). */}
          {isRsvp ? (
            <Text style={styles.subText}>{rsvpGoingLabel}</Text>
          ) : kind === "draft" ? (
            <Text style={styles.subText}>
              {(event as DraftEvent).whenMode === "recurring"
                ? "Series template"
                : "Not published"}
            </Text>
          ) : salesSummary.finiteCapacity !== null && salesSummary.soldCount !== null ? (
            <View style={styles.progressRow}>
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
	                    {
	                      width: `${pct}%`,
	                      backgroundColor: color.accent,
	                    },
                  ]}
                />
              </View>
              <Text style={styles.progressLabel}>
                {salesSummary.soldLabel}
              </Text>
            </View>
          ) : (
            <Text style={styles.subText}>{salesSummary.soldLabel}</Text>
          )}
          {salesSummary.readStatus === "stale-error" ? (
            <Text style={styles.subText}>Unable to refresh</Text>
          ) : null}
        </View>

        {/* Tap affordance — chevron-right at the inner end of the card
            body (NOT the right rail with manage IconChrome). Tells the
            user the card body is tappable and leads somewhere. */}
        <View style={styles.tapAffordance} pointerEvents="none">
          <Icon name="chevR" size={18} color={color.text3} />
        </View>
      </Pressable>

      {/* Right rail: manage icon + revenue/delta footer.
          ORCH-1123 — hidden while in selection mode (no managing during select). */}
      {!selectionMode ? (
        <View style={styles.rightRail} pointerEvents="box-none">
          <Pressable
            onPress={onManageOpen}
            accessibilityRole="button"
            accessibilityLabel={`Manage ${title}`}
            style={({ pressed }) => [
              styles.manageBtn,
              pressed && styles.manageBtnPressed,
            ]}
            hitSlop={6}
          >
            <Icon name="moreH" size={16} color={color.text1} />
          </Pressable>
        </View>
      ) : null}

      {/* Revenue strip (non-draft only). ORCH-1150 — RSVP has no revenue; the
          right rail shows the going count instead of a money figure. */}
      {kind !== "draft" ? (
        <View style={styles.revenueStrip} pointerEvents="none">
          <Text style={styles.revenueValue}>
            {isRsvp ? `${rsvpGoingCount} going` : salesSummary.revenueLabel}
          </Text>
        </View>
      ) : null}

      {/* ORCH-1123 — selected wash + press-and-hold ring overlays (clipped to
          radius by the host's overflow:'hidden'). */}
      {selectionMode || selected ? (
        <DraftSelectOverlay
          selected={selected}
          selectable={selectable}
          ringOpacity={holdRing.ringOpacity}
          ringScale={holdRing.ringScale}
        />
      ) : null}
    </Animated.View>
  );
};

// ---- StatusPill — composed inline ----------------------------------
// Uses kit Pill primitive for known variants; "past" is composed inline
// (per investigation D-INV-CYCLE9-1 — no kit churn for one-off variant).

interface StatusPillProps {
  status: EventCardStatus;
  /** issue #4677 C — reads "Upcoming · next date" between dates. */
  betweenDates?: boolean;
  /** issue #3281 — every date is cancelled: never "Upcoming". */
  noLiveDates?: boolean;
  /** issue #3281 (bundle 7e) — the event has one date: "Date cancelled". */
  singleDate?: boolean;
}

const StatusPill: React.FC<StatusPillProps> = ({
  status,
  betweenDates = false,
  noLiveDates = false,
  singleDate = false,
}) => {
  if (status === "live") {
    return (
      <Pill variant="live" livePulse>
        Live
      </Pill>
    );
  }
  if (status === "upcoming") {
    return (
      <Pill variant="accent">
        {betweenDates ? "Upcoming · next date" : "Upcoming"}
      </Pill>
    );
  }
  if (status === "draft") {
    return (
      <Pill variant="draft">
        Draft
      </Pill>
    );
  }
  // past — composed inline (no kit variant for "ended"). issue #3281: an
  // event whose every date is cancelled buckets as past and says why.
  return (
    <View style={styles.pastPill}>
      <Text style={styles.pastPillText}>
        {noLiveDates ? (singleDate ? "Date cancelled" : "Dates cancelled") : "Ended"}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  host: {
    position: "relative",
    // #4928 — fills its grid cell so a row of cards is one height.
    flex: 1,
    // META-ORCH-1002 Sub-1 (S6): opaque frosted fill on Android (the translucent
    // rgba(255,255,255,0.04) let the corner ring show); kit-consistent rgba(20,22,26,0.92).
    // iOS keeps the translucent profileBase. All children are positioned inside host
    // bounds (no intentional overflow), so clipping to the radius is safe.
    backgroundColor: Platform.select({
      ios: color.fill.inset,
      android: materials.sheet.solidFill,
      default: color.fill.inset,
    }),
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    borderColor: color.line,
    overflow: "hidden",
  },
  hostFaded: {
    opacity: 0.7,
  },
  // ORCH-1123 — selected-row treatment (accent border @1.5 + warm wash overlay).
  hostSelected: {
    borderColor: color.lineStrong,
    borderWidth: 1.5,
  },
  // ORCH-1123 — non-draft row, inert + dimmed while selection mode is active.
  hostDimmedInert: {
    opacity: 0.4,
  },
  cardBody: {
    flexDirection: "row",
    gap: space[2],
    padding: space[2],
    alignItems: "stretch",
  },
  cardBodyPressed: {
    opacity: 0.85,
  },
  coverWrap: {
    width: COVER_W,
    height: COVER_H,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    flexShrink: 0,
  },
  // ORCH-1123 — checkbox overlay, top-left over the cover (inset space[1]).
  checkboxSlot: {
    position: "absolute",
    top: space[1],
    left: space[1],
    zIndex: 2,
  },
  draftOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
  },
  draftOverlayText: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.textSelectedMeta,
  },
  bodyCol: {
    flex: 1,
    minWidth: 0,
    justifyContent: "space-between",
    paddingRight: 44, // clearance for manage IconChrome on right rail
  },
  tapAffordance: {
    width: 28,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 36, // clearance for manage IconChrome on right rail
  },
  pillRow: {
    flexDirection: "row",
    marginBottom: 4,
  },
  // #4931 D4: the dot-less ended / cancelled label uses Pill's sentence-case 13/medium type.
  pastPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  pastPillText: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "500",
    color: color.text3,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: -0.2,
    color: color.text1,
    marginBottom: 2,
  },
  dateVenue: {
    fontSize: 11,
    color: color.text3,
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    marginTop: space[2],
  },
  progressTrack: {
    flex: 1,
    height: 3,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.pressed,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radiusTokens.full,
  },
  progressLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text2,
  },
  subText: {
    marginTop: space[2],
    fontSize: 11,
    color: color.text3,
  },
  rightRail: {
    position: "absolute",
    top: space[2],
    right: space[2],
  },
  manageBtn: {
    width: 32,
    height: 32,
    borderRadius: radiusTokens.full,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: materials.chrome.glassFill,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  manageBtnPressed: {
    opacity: 0.7,
  },
  revenueStrip: {
    position: "absolute",
    bottom: space[2],
    right: space[2],
  },
  revenueValue: {
    fontSize: 13,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
});

export default EventListCard;
