/**
 * /event/[id]/blasts — Event Blasts tab (ORCH-0815-A2-ui, renamed
 * "Buyers" → "Blasts" 2026-05-12 for bottom-nav consistency).
 *
 * Surface §2 of the dual-surface Marketing Hub (DEC-149). Same row layout
 * as Brand Blasts tab (BuyerRow is the single-source component per
 * I-PROPOSED-BT), scoped to one event's ticket buyers. Sticky "Blast these
 * N buyers →" CTA pre-fills the composer audience.
 *
 * Note on naming: tab label says "Blasts" (destination/action). Count
 * label inside still describes the data accurately as "buyers" — the
 * data IS buyers; Blasts is the verb. e.g. "247 buyers · 231 reachable"
 * + "Blast these 231 buyers".
 *
 * Phase A: composer route doesn't exist yet (sub-ORCH-B) — CTA shows
 * "Composer ships next" toast on press.
 *
 * SPEC reference: SPEC §5.8. DESIGN reference: §7.8.
 *
 * #4596: the header count, card label and button count come from the server's
 * one event audience owner (useEventAudienceCount): paid buyers plus going RSVP
 * guests. The roster below lists names only. An RSVP event says GUESTS, a paid
 * event BUYERS, an event with both PEOPLE.
 */

import React, { useCallback, useMemo } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BlastCustomersCta } from "../../../../src/components/marketing/BlastCustomersCta";
import { BuyerRow } from "../../../../src/components/marketing/BuyerRow";
import { EmptyState } from "../../../../src/components/ui/EmptyState";
import { GlassCard } from "../../../../src/components/ui/GlassCard";
import { TopBar } from "../../../../src/components/ui/TopBar";
import {
  color,
  space,
  type,
} from "../../../../src/constants/designSystem";
import { useEventAudienceCount } from "../../../../src/hooks/marketing/useEventAudienceCount";
import {
  eventCardLabel,
  eventHeaderCounts,
} from "../../../../src/features/marketing/eventAudienceCopy";
import {
  BOOK_REVIEW_ROUTE,
  REVIEW_IN_BOOK_LABEL,
  beingAddedFooter,
  eventBlastsCaption,
  realReviewFooter,
} from "../../../../src/features/marketing/eventBlastsNotes";
import { useCurrentBrandStore } from "../../../../src/store/currentBrandStore";
import type { BlastAudienceKind } from "../../../../src/components/marketing/BlastCustomersCta";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import { LazyInvitePeopleController } from "../../../../src/components/invites/LazyInvitePeopleEntry";
import { nextToastEntryId, useToastStore } from "../../../../src/components/ui/toastStore";
import {
  BLAST_EMPTY_TITLE,
  blastEmptyBody,
  invitedToast,
  inviteesComposeRoute,
} from "../../../../src/features/marketing/inviteesBlastsCopy";
import { formatShortDate } from "../../../../src/utils/eventDateDisplay";

export default function EventBlastsRoute(): React.ReactElement {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const idParam = Array.isArray(params.id) ? params.id[0] : params.id;
  const eventId =
    typeof idParam === "string" && idParam.length > 0 ? idParam : null;

  const countQuery = useEventAudienceCount(eventId);
  // #4764 — the empty audience invites people instead of a dead end.
  const routeEvent = useManagedEventRoute(eventId);
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const inviteEvent = routeEvent.event !== null
    ? {
      id: routeEvent.event.id,
      name: routeEvent.event.name,
      dateLabel: routeEvent.event.date ? formatShortDate(routeEvent.event.date) : "",
      isDraft: false,
    }
    : null;
  const handleInvited = useCallback(
    (r: { textCount: number; otherCount: number }): void => {
      if (eventId === null) return;
      const id = nextToastEntryId();
      useToastStore.getState().upsert({
        id,
        kind: "success",
        message: invitedToast(r.textCount + r.otherCount),
        onDismiss: () => useToastStore.getState().remove(id),
      });
      router.push(inviteesComposeRoute(eventId) as never);
    },
    [eventId, router],
  );

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else if (eventId !== null) router.replace(`/event/${eventId}` as never);
  }, [router, eventId]);

  const handleBlast = useCallback(
    (kind: BlastAudienceKind, targetId: string): void => {
      // ORCH-0815-B Phase 2 — composer route is live. Navigate with the
      // audience pre-fill query param shape `{kind}:{id}` (I-PROPOSED-BU).
      router.push(
        `/marketing/campaigns/compose?audience=${kind}:${targetId}` as never,
      );
    },
    [router],
  );

  const count = countQuery.data;
  // Fix pass 3: the roster is the count's own list (same owner, same de-dup).
  const roster = count?.roster;
  const isRsvpEvent = countQuery.eventType === "rsvp";
  // #4828 — a guest still being added counts as a guest here; reach says "yet".
  const headerCounts = useMemo(() => {
    if (count === undefined) return null;
    return eventHeaderCounts(
      count.shape,
      count.peopleCount + count.addingCount,
      count.reachableEmail,
      count.addingCount,
    );
  }, [count]);
  const addingFooter = count === undefined ? null : beingAddedFooter(count);
  const pendingNote = count === undefined ? null : realReviewFooter(count);
  const zeroCaption = count === undefined ? null : eventBlastsCaption(count);
  // The review queue lives in People and reads the current brand: point it at
  // this event's brand before opening it.
  const setCurrentBrandId = useCurrentBrandStore((s) => s.setCurrentBrandId);
  const reviewBrandId = count?.brandId ?? null;
  const handleReviewInBook = useCallback((): void => {
    if (reviewBrandId !== null) setCurrentBrandId(reviewBrandId);
    router.push(BOOK_REVIEW_ROUTE as never);
  }, [reviewBrandId, router, setCurrentBrandId]);

  if (
    countQuery.isLoading && count === undefined && !countQuery.isError
  ) {
    return (
      <View style={[styles.host, { paddingTop: insets.top }]}>
        <View style={styles.barWrap}>
          <TopBar
            leftKind="back"
            title="Blasts"
            onBack={handleBack}
            rightSlot={null}
          />
        </View>
        <View style={styles.centerHost}>
          <ActivityIndicator size="small" color={color.text2} />
        </View>
      </View>
    );
  }

  if (countQuery.isError) {
    return (
      <View style={[styles.host, { paddingTop: insets.top }]}>
        <View style={styles.barWrap}>
          <TopBar
            leftKind="back"
            title="Blasts"
            onBack={handleBack}
            rightSlot={null}
          />
        </View>
        <View style={styles.centerHost}>
          <EmptyState
            illustration="users"
            title={isRsvpEvent ? "Couldn't load guests." : "Couldn't load buyers"}
            description="Pull to retry, or come back in a moment."
          />
        </View>
      </View>
    );
  }

  if (
    roster !== undefined &&
    roster.length === 0 &&
    (count === undefined || count.peopleCount === 0)
  ) {
    return (
      <View style={[styles.host, { paddingTop: insets.top }]}>
        <View style={styles.barWrap}>
          <TopBar
            leftKind="back"
            title="Blasts"
            onBack={handleBack}
            rightSlot={null}
          />
        </View>
        <View style={styles.centerHost}>
          <EmptyState
            illustration="users"
            title={BLAST_EMPTY_TITLE}
            description={blastEmptyBody(inviteEvent?.name ?? "this event")}
            cta={routeEvent.brand !== null && inviteEvent !== null
              ? { label: "Invite people", onPress: () => setInviteOpen(true), variant: "primary" }
              : undefined}
            testID="event-blasts-empty"
          />
        </View>
        {routeEvent.brand !== null && inviteEvent !== null ? (
          <LazyInvitePeopleController open={inviteOpen} brandId={routeEvent.brand.id}
            brandName={routeEvent.brand.displayName} event={inviteEvent}
            onClose={() => setInviteOpen(false)} onSent={handleInvited} />
        ) : null}
      </View>
    );
  }

  return (
    <View style={[styles.host, { paddingTop: insets.top }]}>
      <View style={styles.barWrap}>
        <TopBar
          leftKind="back"
          title="Blasts"
          onBack={handleBack}
          rightSlot={null}
        />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          zeroCaption !== null ? styles.scrollContentWithCaption : null,
        ]}
        showsVerticalScrollIndicator={false}
      >
        <GlassCard variant="base" padding={0}>
          {headerCounts !== null ? (
            <>
              <View style={styles.cardHeader}>
                <Text style={styles.cardHeaderLabel}>
                  {count !== undefined ? eventCardLabel(count.shape) : "BUYERS"}
                </Text>
                <Text style={styles.cardHeaderCounts}>{headerCounts}</Text>
              </View>
              <View style={styles.cardDivider} />
            </>
          ) : null}
          {roster !== undefined
            ? roster.map((buyer) => (
                <BuyerRow key={buyer.contact_key} buyer={buyer} />
              ))
            : null}
          {addingFooter !== null ? (
            <>
              <View style={styles.cardDivider} />
              <Text style={styles.pendingNote} testID="event-blasts-being-added">
                {addingFooter}
              </Text>
            </>
          ) : null}
          {pendingNote !== null ? (
            <>
              <View style={styles.cardDivider} />
              <View style={styles.reviewRow}>
                <Text style={styles.reviewNote} testID="event-blasts-pending-review">
                  {pendingNote}
                </Text>
                <Pressable
                  onPress={handleReviewInBook}
                  accessibilityRole="link"
                  accessibilityLabel={REVIEW_IN_BOOK_LABEL}
                  hitSlop={8}
                  style={({ pressed }) => [styles.reviewLink, pressed && styles.reviewLinkPressed]}
                  testID="event-blasts-review-in-book"
                >
                  <Text style={styles.reviewLinkText}>{REVIEW_IN_BOOK_LABEL}</Text>
                </Pressable>
              </View>
            </>
          ) : null}
        </GlassCard>
      </ScrollView>

      {count !== undefined ? (
        <View style={styles.ctaWrap}>
          <BlastCustomersCta
            audienceKind="event"
            audienceTargetId={eventId ?? ""}
            reachableCount={count.reachableEmail}
            onPress={handleBlast}
            caption={zeroCaption}
            testID="event-blasts-cta"
          />
        </View>
      ) : null}

    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  // Matches the home/events/account barWrap pattern so the TopBar glass
  // capsule sits inset from screen edges with breathing space above + below
  // (NOT flush — flush reads as "zoomed-in" per operator visual review).
  barWrap: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
  },
  centerHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[6],
  },
  // Card header inside the GlassCard wrapping the buyer list. Replaces
  // the old "bare bodyLg text floating on canvas" pattern that read as
  // orphaned per operator visual review 2026-05-12.
  cardHeader: {
    paddingHorizontal: space[4],
    paddingVertical: space[4],
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space[2],
  },
  cardHeaderLabel: {
    ...type.label,
    color: color.text3,
  },
  cardHeaderCounts: {
    ...type.small,
    color: color.text2,
  },
  pendingNote: {
    ...type.small,
    color: color.text3,
    paddingHorizontal: space[4],
    paddingVertical: space[3],
  },
  // #4828 — the real-review sentence with its "Review in Book" link.
  reviewRow: {
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    gap: space[2],
  },
  reviewNote: {
    ...type.small,
    color: color.text3,
  },
  reviewLink: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
  },
  reviewLinkPressed: {
    opacity: 0.6,
  },
  reviewLinkText: {
    ...type.small,
    fontWeight: "600",
    color: color.text1,
    textDecorationLine: "underline",
  },
  cardDivider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  scrollContent: {
    paddingHorizontal: space[4], // page margin around the GlassCard
    paddingTop: space[2],
    paddingBottom: 140, // breathe room for sticky CTA (60pt + 8pt + safe-area + buffer)
  },
  // #4596 — room for the one caption line under a disabled button.
  scrollContentWithCaption: {
    paddingBottom: 172,
  },
  ctaWrap: {
    // CTA is glass — DO NOT set an opaque backgroundColor here. The glass
    // chrome's backdrop blur handles content-behind-glass legibility; an
    // opaque wrap would defeat the aesthetic. Safe-area inset is owned by
    // the BlastCustomersCta component itself (see its useSafeAreaInsets).
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
});
