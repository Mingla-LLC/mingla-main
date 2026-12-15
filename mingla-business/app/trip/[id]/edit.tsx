/**
 * /trip/[id]/edit — status-based dispatch host (ORCH-0876).
 *
 * Loads the trip by id, then routes to one of three operator-side editors
 * based on `trip.status`:
 *
 *   - "draft"                 → TripCreatorWizard (create-mode UX,
 *                               autosave per step transition, Publish dock)
 *   - "scheduled" | "live"    → EditPublishedTripScreen (sectioned
 *                               accordion + Save dock + refund-gate via
 *                               biz_update_live_trip RPC)
 *   - "ended" | "cancelled"   → read-only empty state with "Back to trip"
 *
 * Mirrors the event-side routing pattern at `app/event/[id]/edit.tsx`:
 * the published-edit experience is a different component from the
 * create wizard, not a flag on the same component, so the operator's
 * mental model + the technical architecture (server-side atomic patch
 * via RPC vs. client autosave on step transition) stay aligned.
 *
 * Per SPEC §4.10 + §7 (ORCH-0876 v2 full parity).
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — main render delegates to TripCreatorWizard or EditPublishedTripScreen which apply `paddingTop: insets.top` themselves (proven safe on sim screenshots). Inline loading / error / not-found early-return states render bare `<View>` for brief moments during the trip query resolve — transient flash is acceptable; not worth wrapping each early-return state. Per ORCH-0859 [Tr2 Minimum Viable Trip] REWORK 5b 2026-05-17.

import React, { useCallback, useEffect, useRef } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";

import {
  color,
  space,
  type,
} from "../../../src/constants/designSystem";
import { useCurrentBrand } from "../../../src/hooks/useCurrentBrand";
import { useAuth } from "../../../src/context/AuthContext";
import {
  discardBusinessRecentDraft,
  promoteBusinessRecentDraft,
  useSuccessfulBusinessRecentOpen,
} from "../../../src/hooks/useBusinessRecent";
import {
  useTrip,
  useSoftDeleteTrip,
  useCreateTripDraft,
} from "../../../src/hooks/useTrips";
import { heldDuringDiscard, useDiscardLatch, withDiscardLatch } from "../../../src/hooks/useDiscardLatch";
import { TripCreatorWizard } from "../../../src/components/trip/TripCreatorWizard";
import { TripStartGate } from "../../../src/components/trip/TripStartGate";
import { isFeatureEnabled } from "../../../src/config/featureFlags";
import { defaultTimezoneForBrand, detectDeviceTimezone } from "../../../src/utils/timezones";
import { EditPublishedTripScreen } from "../../../src/components/trip/EditPublishedTripScreen";
import { Button } from "../../../src/components/ui/Button";
import { TRIP_DRAFT_PLACEHOLDER_TITLE } from "../../../src/services/tripsService";
import { markJustPublished } from "../../../src/utils/justPublishedSignal";
import { isSetupReturn, setupReturnWith, withReturnTo } from "../../../src/utils/brandEditReturn";

// #2830 — the way back to Website setup: one on-demand chunk, nothing hoisted.
const LazyCreatorReturnBar = React.lazy(() =>
  import("../../../src/components/sites/setup/CreatorReturnBar"),
);

export default function TripEditRoute(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{
    id: string | string[];
    step?: string | string[];
    returnTo?: string | string[];
  }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;
  // #2830 — Website setup's way back. Anything else behaves as if absent.
  const rawReturnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const setupReturn = isSetupReturn(rawReturnTo) ? (rawReturnTo as string) : null;
  /** Opened from Website setup: go back to that step with the trip. True when it did. */
  const backToSetup = (tripId: string): boolean => {
    if (!setupReturn) return false;
    router.replace(setupReturnWith(setupReturn, "trip", tripId) as never);
    return true;
  };
  // #3645 — `?step=N` reopens the wizard on the step the host left for bank
  // setup. The wizard validates the number; anything else starts at step 1.
  const stepParam = Array.isArray(params.step) ? params.step[0] : params.step;
  const initialStep =
    typeof stepParam === "string" && /^[0-9]{1,2}$/.test(stepParam)
      ? Number(stepParam)
      : undefined;

  // ORCH-0893 [Eager server-draft on creator entry — replace with client-id + lazy autosave]:
  // when the dynamic segment is a client-only `d_<ts36>` id minted by
  // `/trip/create.tsx`, the server has no matching row yet. Trigger
  // `createTripDraft` eagerly on mount and `router.replace` to the
  // server-issued id. This is the NARROWED-SCOPE trip behaviour
  // (eager-on-mount, NOT first-edit-triggered) — see SPEC §15 +
  // DISC-0893-TRIP-FIRST-EDIT for the follow-up that moves this to
  // first-edit-triggered like the event side.
  const isClientOnlyId =
    typeof eventId === "string" && eventId.startsWith("d_");

  const currentBrand = useCurrentBrand();
  const { user } = useAuth();
  const createTripDraftMutation = useCreateTripDraft();
  const tripMigratingIdRef = useRef<string | null>(null);

  // #4522 / DISC-0893 — with the 4-step builder the server draft is created when
  // the host names the trip (TripStartGate below), not when this route mounts.
  const builderV2 = isFeatureEnabled("tripBuilderV2");
  const startDraft = useCallback(
    async (clientId: string, initialTitle?: string): Promise<void> => {
      if (currentBrand === null) return;
      const trip = await createTripDraftMutation.mutateAsync({
        brandId: currentBrand.id,
        ...(initialTitle !== undefined ? { initialTitle } : {}),
        // #4523 S-9 — a new trip lives in the brand's zone (#4522 G-5: the
        // brand's own zone first, then its payout country or currency), else
        // the host's device zone; never UTC by default, so the calendar's
        // "today" is the host's today.
        timezone: defaultTimezoneForBrand({
          brandZone: currentBrand.defaultTimezone ?? null,
          payoutCountry: currentBrand.payoutCountry ?? currentBrand.paymentCountry ?? null,
          currency: currentBrand.defaultCurrency ?? null,
          deviceZone: detectDeviceTimezone(),
        }),
      });
      if (user !== null) {
        promoteBusinessRecentDraft({
          userId: user.id,
          brandId: currentBrand.id,
          entityType: "trip",
          localId: clientId,
          serverId: trip.id,
        });
      }
      if (setupReturn) {
        router.replace(withReturnTo(`/trip/${trip.id}/edit`, setupReturn) as never);
        return;
      }
      router.replace(`/trip/${trip.id}/edit` as never);
    },
    [currentBrand, createTripDraftMutation, router, setupReturn, user],
  );

  useEffect(() => {
    if (builderV2) return;
    if (!isClientOnlyId || typeof eventId !== "string") return;
    if (currentBrand === null) return;
    if (tripMigratingIdRef.current === eventId) return;
    tripMigratingIdRef.current = eventId;
    void startDraft(eventId).catch(() => {
      tripMigratingIdRef.current = null;
    });
  }, [builderV2, currentBrand, eventId, isClientOnlyId, startDraft]);

  // Issue #3801 — the editor sends the trip's revision with every save, and
  // seeds it from the trip it is mounted with. A cached copy can be behind the
  // server (a cover video applied, or a save whose cache update was missed),
  // and its first save would then be refused as "changed somewhere else". So
  // this route always reads the trip again on mount, and mounts an editor only
  // from a read that finished after it opened.
  const tripQuery = useTrip(
    typeof eventId === "string" && !isClientOnlyId ? eventId : null,
    { refetchOnMount: "always" },
  );
  useSuccessfulBusinessRecentOpen({
    brandId: tripQuery.data?.brandId ?? currentBrand?.id ?? null,
    entityType: "trip",
    entityId: typeof eventId === "string" ? eventId : null,
    ready:
      !isClientOnlyId &&
      currentBrand !== null &&
      tripQuery.data != null &&
      !tripQuery.isLoading &&
      !tripQuery.isError,
    title: tripQuery.data?.title,
    coverUrl: tripQuery.data?.coverMediaUrl,
    coverPosterUrl: tripQuery.data?.coverMediaPosterUrl,
    coverType:
      tripQuery.data?.coverMediaType === "image" ||
      tripQuery.data?.coverMediaType === "video" ||
      tripQuery.data?.coverMediaType === "gif"
        ? tripQuery.data.coverMediaType
        : null,
    status: tripQuery.data?.status,
  });
  // ORCH-0874 [Trip surfaces visual parity with Events]: wire useSoftDeleteTrip
  // for the wizard's create-mode-dirty discard ConfirmDialog (chrome X handler).
  const softDeleteMutation = useSoftDeleteTrip();
  // #4764 — up while Discard deletes the trip: the wizard (and its closing
  // Discard dialog) stays mounted against the last trip until its own exit,
  // instead of the route swapping to "Loading trip…" / "Trip not found".
  const discardLatch = useDiscardLatch();
  const lastTripRef = useRef<NonNullable<typeof tripQuery.data> | null>(null);
  if (tripQuery.data !== null && tripQuery.data !== undefined) lastTripRef.current = tripQuery.data;

  if (isClientOnlyId && builderV2 && currentBrand !== null && typeof eventId === "string") {
    return (
      <TripStartGate
        brandName={currentBrand.displayName}
        onStart={(title) => startDraft(eventId, title)}
        onCancel={() => router.back()}
      />
    );
  }

  if (isClientOnlyId) {
    // ORCH-0893: migration in flight — placeholder until `router.replace`
    // hands the route the server-issued id.
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <ActivityIndicator />
        <Text style={styles.body}>Setting up your trip…</Text>
      </ScrollView>
    );
  }

  if (typeof eventId !== "string" || eventId.length === 0) {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <Text style={styles.title}>Trip not found</Text>
        <Text style={styles.body}>This trip link is missing or invalid.</Text>
      </ScrollView>
    );
  }

  if (!discardLatch.leaving && (tripQuery.isLoading || !tripQuery.isFetchedAfterMount)) {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <ActivityIndicator />
        <Text style={styles.body}>Loading trip…</Text>
      </ScrollView>
    );
  }

  if (!discardLatch.leaving && tripQuery.isError) {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <Text style={styles.title}>Couldn&rsquo;t load trip</Text>
        {/* Issue #3801 — the trip read's deadline (`fetchTripDetail`) ends in
            a TimeoutError, whose message is not written for people. */}
        <Text style={styles.body}>
          {(tripQuery.error as { isTimeout?: unknown } | null)?.isTimeout === true
            ? "This is taking too long. Check your connection and try again."
            : tripQuery.error instanceof Error
              ? tripQuery.error.message
              : "Check your connection and try again."}
        </Text>
        {/* Issue #3801 — the route reads the trip again on every open, so an
            offline or failed read lands here; Retry reads it again. */}
        <Button
          label={tripQuery.isFetching ? "Retrying…" : "Retry"}
          variant="secondary"
          size="md"
          onPress={() => {
            void tripQuery.refetch();
          }}
          loading={tripQuery.isFetching}
          disabled={tripQuery.isFetching}
          accessibilityLabel="Try loading this trip again"
          testID="trip-edit-retry"
        />
      </ScrollView>
    );
  }

  const trip = heldDuringDiscard(tripQuery.data ?? null, lastTripRef.current, discardLatch.leaving);
  if (trip === null) {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <Text style={styles.title}>Trip not found</Text>
        <Text style={styles.body}>
          This trip may have been deleted or you don&rsquo;t have access.
        </Text>
      </ScrollView>
    );
  }

  if (currentBrand === null) {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <ActivityIndicator />
        <Text style={styles.body}>Loading brand…</Text>
      </ScrollView>
    );
  }

  // ORCH-0876 — status-based dispatch.
  if (trip.status === "scheduled" || trip.status === "live") {
    return (
      <EditPublishedTripScreen
        trip={trip}
        paymentProvider={
          currentBrand.id === trip.brandId
            ? currentBrand.paymentProvider
            : undefined
        }
      />
    );
  }

  if (trip.status === "ended" || trip.status === "cancelled") {
    return (
      <ScrollView
          style={styles.host}
          contentContainerStyle={styles.hostContent}
        >
        <Text style={styles.title}>
          {trip.status === "ended"
            ? "This trip has ended"
            : "This trip is cancelled"}
        </Text>
        <Text style={styles.body}>
          {trip.status === "ended"
            ? "Edits aren't allowed after a trip ends — buyer records and reports stay frozen for accuracy."
            : "Edits aren't allowed once a trip is cancelled. You can still see traveler details and refunds from the trip page."}
        </Text>
        <Button
          label="Back to trip"
          variant="primary"
          size="md"
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace(`/trip/${trip.id}` as never);
            }
          }}
          accessibilityLabel="Back to trip"
          testID="trip-edit-readonly-back"
        />
      </ScrollView>
    );
  }

  // Default: draft → wizard (create-mode UX).
  // ORCH-0874: derive isCreateMode — true for freshly-created draft trips
  // that haven't been edited yet (no title, no days, no inclusions). Drives
  // wizard chrome X discard semantics per SPEC §3.3.5/§3.3.6.
  // ORCH-1177 — `createTripDraft` seeds the title with TRIP_DRAFT_PLACEHOLDER_TITLE
  // ("Untitled trip"), NOT an empty string, so a fresh never-edited draft failed
  // the `title.length === 0` clause and was misclassified as edit-mode → Close X /
  // Android back silently autosaved + bounced to Home with no "Discard this trip?"
  // confirm. Treat the placeholder title as still-pristine so a fresh draft routes
  // through the proper create-mode discard path (pristine → discard orphan + exit;
  // dirty → confirm). The shared const keeps the seed + this guard from drifting.
  const isCreateMode =
    trip.status === "draft" &&
    (trip.title.length === 0 || trip.title === TRIP_DRAFT_PLACEHOLDER_TITLE) &&
    trip.days.length === 0 &&
    trip.inclusions.length === 0;

  return (
    <>
      {setupReturn ? (
        <React.Suspense fallback={null}>
          <LazyCreatorReturnBar
            onBack={() => router.replace((isCreateMode ? setupReturn : setupReturnWith(setupReturn, "trip", trip.id)) as never)}
          />
        </React.Suspense>
      ) : null}
    <TripCreatorWizard
      trip={trip}
      brand={{
        id: currentBrand.id,
        slug: trip.brandSlug ?? "",
        name: currentBrand.displayName,
        bio: currentBrand.bio ?? null,
        coverMediaUrl: currentBrand.coverMediaUrl ?? null,
        // ORCH-1076 Stream B — thread Stripe-readiness so the wizard can
        // proactively gate a paid trip's Publish (the narrow TripPreviewBrand
        // dropped it before).
        stripeStatus: currentBrand.stripeStatus ?? null,
        paymentProvider: currentBrand.paymentProvider,
        paystackSubaccountCode: currentBrand.paystackSubaccountCode ?? null,
        hasPaystackRecipient: currentBrand.hasPaystackRecipient ?? null,
        payoutHoldCutoverAt: currentBrand.payoutHoldCutoverAt ?? null,
        chargesEnabled: currentBrand.chargesEnabled ?? null,
        payoutsEnabled: currentBrand.payoutsEnabled ?? null,
      }}
      isCreateMode={isCreateMode}
      initialStep={initialStep}
      onDiscardTrip={async () => withDiscardLatch(discardLatch, async () => {
        await softDeleteMutation.mutateAsync({
          eventId: trip.id,
          brandId: trip.brandId,
        });
        if (user !== null) {
          discardBusinessRecentDraft({
            userId: user.id,
            brandId: trip.brandId,
            entityType: "trip",
            localId: trip.id,
          });
        }
      })}
      // issue #3237 — the trip dashboard confirms the publish and offers
      // Share + the public page (it used to open with no confirmation).
      onPublished={(published) => {
        markJustPublished(published.id);
        if (backToSetup(published.id)) return;
        router.replace(`/trip/${published.id}` as never);
      }}
      onExit={() => {
        if (setupReturn) {
          router.replace((isCreateMode ? setupReturn : setupReturnWith(setupReturn, "trip", trip.id)) as never);
          return;
        }
        router.back();
      }}
    />
    </>
  );
}

const styles = StyleSheet.create({
  // #2211 — all seven early-return branches share this centred root; the ended/cancelled one carries the only CTA.
  host: {
    flex: 1,
    backgroundColor: color.canvas,
    // #2211 — clip a mis-measurement here rather than letting it grow the column.
    overflow: "hidden",
  },
  hostContent: {
    // #2211 — EXPLICIT flexGrow (RN defaults content containers to 0).
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[7],
    gap: space[4],
  },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
    textAlign: "center",
  },
  body: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
    textAlign: "center",
  },
});
