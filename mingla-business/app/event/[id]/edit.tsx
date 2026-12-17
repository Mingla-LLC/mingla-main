/**
 * /event/[id]/edit — wizard resume entry (J-E4).
 *
 * Reads dynamic `id` segment + optional `?step=N` query param. Resolves
 * draft via useDraftEventStore.getDraft(id). When draft exists →
 * renders EventCreatorWizard at the requested step (or
 * draft.lastStepReached if no step query). When draft NOT found →
 * bounces to /(tabs)/home.
 *
 * Format-agnostic ID resolver per Cycle 2 invariant I-11.
 * Host-bg cascade per Cycle 2 invariant I-12 (the wizard sets it
 * itself, but the redirect-state View also honours it).
 *
 * Per Cycle 3 spec §3.5 route 2.
 */

import React, { useEffect, useMemo } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  color,
  space,
  type,
} from "../../../src/constants/designSystem";
import { Spinner } from "../../../src/components/ui/Spinner";
import { Toast } from "../../../src/components/ui/Toast";
import { useDraftFollowsBrandCurrency } from "../../../src/hooks/useDraftFollowsBrandCurrency";
import { heldDuringDiscard, useDiscardLatch, withDiscardLatch } from "../../../src/hooks/useDiscardLatch";
import { Button } from "../../../src/components/ui/Button";
import {
  EventCreatorWizard,
  type WizardExitMode,
} from "../../../src/components/event/EventCreatorWizard";
// #4420 — the published editor is on-intent; its own chunk, not __common.
import {
  EditPublishedScreen,
  loadEditPublishedScreen,
  type EditPublishedScreenProps,
} from "../../../src/components/event/LazyEditPublishedScreen";
import {
  eventBuyerCountKeys,
  useEventBuyerCount,
} from "../../../src/hooks/useEventBuyerCount";
// issue #3827 — whether buyers are emailed about a live edit, and the words.
import { useEventBuyerNoticeStatus } from "../../../src/hooks/useEventBuyerNoticeStatus";
import {
  buyerNoticeSavedToast,
  lastNoticeLine,
} from "../../../src/utils/buyerNoticeCopy";
import { useBrandList } from "../../../src/store/currentBrandStore";
import {
  useDraftById,
  useDraftEventStore,
  type DraftEvent,
} from "../../../src/store/draftEventStore";
import { useLiveEventStore } from "../../../src/store/liveEventStore";
import {
  eventDraftKeys,
  useDiscardServerDraft,
  useServerDraftAutosave,
  useServerDraftById,
} from "../../../src/hooks/useServerDraftEvents";
import {
  useBusinessEventById,
  usePublishBusinessEventDraft,
} from "../../../src/hooks/useBusinessEvents";
import {
  discardBusinessRecentDraft,
  promoteBusinessRecentDraft,
  useSuccessfulBusinessRecentOpen,
} from "../../../src/hooks/useBusinessRecent";
// Issue #976 [event-name-focus] — the d_*→server promotion routes through the
// single-flight registry (one createServerDraft per d_* id, live-merge swap);
// this route never calls createServerDraft directly anymore
// (I-PROPOSED-0976-SINGLE-DRAFT-PROMOTION-OWNER).
import {
  promoteLegacyDraftOnce,
  PromotionSourceMissingError,
} from "../../../src/utils/draftPromotion";
import { useAuth } from "../../../src/context/AuthContext";
import { fetchServerDraftCover } from "../../../src/services/eventDrafts";
import { isBusinessAuthNotReadyError } from "../../../src/utils/authReadiness";
// ORCH-0893 [Eager server-draft on creator entry — replace with client-id + lazy autosave]:
// the migration from a client `d_<ts36>` id to a server-issued id is now
// triggered by the first dirty autosave, not on route mount. Pure helper.
import { isDraftDirty } from "../../../src/utils/draftDirtyCheck";
import { brandPaymentOnboardingRoute } from "../../../src/utils/paidPublishGuards";
import {
  buildBankSetupReturnPath,
  withBankSetupReturn,
} from "../../../src/utils/bankSetupReturn";
import { formatEventLiveToast } from "../../../src/utils/eventPublishCopy";
import { parseNewTicketPreset } from "../../../src/utils/ticketLinkEligibility";
import {
  SECTIONS,
  type SectionKey,
} from "../../../src/components/event/editPublishedSections";
import { markJustPublished } from "../../../src/utils/justPublishedSignal";
import { isSetupReturn, setupReturnWith, withReturnTo } from "../../../src/utils/brandEditReturn";

const isLocalOnlyDraft = (draft: DraftEvent): boolean =>
  draft.id.startsWith("d_") || draft.serverSlug === null;

const safeEventsExitRoute = (): "/home#hub-events" | "/(tabs)/hub/events" =>
  Platform.OS === "web" ? "/home#hub-events" : "/(tabs)/hub/events";

const MISSING_DRAFT_TIMEOUT_MS = 6000;

// issue #3827 — the published-event editor with its buyer count. The count is
// read HERE, by the route, and handed down as a prop: it is only wanted when a
// published event is on screen, and the editor itself stays free of the read.
// `null` (loading, failed, or the server function not applied yet) keeps the
// edit reason mandatory.
//
// A buyer can arrive after that read. The server then refuses a save with no
// reason, the editor reports it through `onReasonRefused`, and the count is
// invalidated here (by its key factory) so the fresh answer makes the reason
// mandatory in the Review changes sheet the editor keeps open.
function EditPublishedEventWithBuyerCount(
  routeProps: Omit<
    EditPublishedScreenProps,
    "buyerCount" | "rsvpMode" | "onReasonRefused"
  >,
): React.ReactElement {
  const queryClient = useQueryClient();
  const serverEventId = routeProps.liveEvent.serverEventId;
  const onReasonRefused = React.useCallback((): void => {
    if (serverEventId === null) return;
    void queryClient.invalidateQueries({
      queryKey: eventBuyerCountKeys.detail(serverEventId),
    });
  }, [queryClient, serverEventId]);
  const props = { ...routeProps, onReasonRefused };
  const buyerCount = useEventBuyerCount(props.liveEvent.serverEventId);
  return <EditPublishedScreen {...props} buyerCount={buyerCount} />;
}

// issue #3827 — the same editor, told what the server will do about buyers.
// The status is read HERE, beside the buyer count, for the same reason: the
// editor stays free of the read. `null` (loading, failed, or the server
// function not applied yet) reads as "buyer emails are not switched on", so
// not knowing can never promise an email. The toast after a save comes from
// the `buyer_notice` that save answered with, never from this read.
const savedToastForBuyers = (buyerNotice: unknown): string | null =>
  buyerNoticeSavedToast(buyerNotice, "buyers");

function EditPublishedEventWithBuyerNotice(
  routeProps: Omit<
    EditPublishedScreenProps,
    | "buyerCount"
    | "rsvpMode"
    | "onReasonRefused"
    | "buyerNoticeStatus"
    | "savedToastFor"
    | "lastBuyerNotice"
  >,
): React.ReactElement {
  const buyerNoticeStatus = useEventBuyerNoticeStatus(
    routeProps.liveEvent.serverEventId,
  );
  return (
    <EditPublishedEventWithBuyerCount
      {...routeProps}
      buyerNoticeStatus={buyerNoticeStatus}
      savedToastFor={savedToastForBuyers}
      lastBuyerNotice={lastNoticeLine(buyerNoticeStatus)}
    />
  );
}

// #4928 S2 — Checkout reminders (`?mode=edit-published&section=checkout-reminders`): its own
// on-demand chunk, self-contained so this route only decides when to show it.
const LazyCheckoutRemindersSettings = React.lazy(() =>
  import("../../../src/components/checkoutReminders/CheckoutRemindersSettings").then((m) => ({
    default: m.CheckoutRemindersSettings,
  })),
);

// #2830 — the way back to Website setup: one on-demand chunk, nothing hoisted.
const LazyCreatorReturnBar = React.lazy(() =>
  import("../../../src/components/sites/setup/CreatorReturnBar"),
);

export default function EventEditRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{
    id: string | string[];
    step?: string | string[];
    mode?: string | string[];
    returnTo?: string | string[];
    section?: string | string[];
    newTicket?: string | string[];
  }>();
  const idParam = Array.isArray(params.id) ? params.id[0] : params.id;
  const stepParam = Array.isArray(params.step) ? params.step[0] : params.step;
  const modeParam = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  // #2830 — Website setup's way back. Anything else behaves as if absent.
  const rawReturnTo = Array.isArray(params.returnTo) ? params.returnTo[0] : params.returnTo;
  const setupReturn = isSetupReturn(rawReturnTo) ? (rawReturnTo as string) : null;
  // Cycle 9b-2: when ?mode=edit-published, render the focused
  // EditPublishedScreen instead of the create wizard. The id refers to
  // a LIVE event, not a draft.
  const isEditPublished = modeParam === "edit-published";
  // #4420 — start the editor's chunk while the live event is still loading.
  useEffect(() => {
    if (isEditPublished) void loadEditPublishedScreen().catch(() => undefined);
  }, [isEditPublished]);
  // issue #3827 — the private-link sheet's "Add a hidden paid ticket" / "Add a
  // free guest-list ticket" open this editor on Tickets with the new-ticket
  // sheet in that preset. Unknown values are ignored.
  const sectionParam = Array.isArray(params.section) ? params.section[0] : params.section;
  const editPublishedInitialSection: SectionKey | null =
    SECTIONS.find((sec) => sec.key === sectionParam)?.key ?? null;
  const newTicketPresetParam = parseNewTicketPreset(params.newTicket);
  const isLegacyLocalDraftId =
    typeof idParam === "string" && idParam.startsWith("d_");
  const { isAuthReady, user } = useAuth();

  // ORCH-1355 (symptom 1) — route-state activeDraftId. On the d_*→server draft
  // promotion (first dirty edit) we set this to the server id so the wizard
  // resolves the SERVER draft immediately, DECOUPLED from the URL [id], and we
  // reconcile the URL in place via router.setParams (NOT router.replace). A
  // screen-replacing router.replace to the new [id] remounts the wizard and
  // drops the keyboard mid-type — the exact symptom-1 bug (create-flow-wide;
  // byte-identical to the RSVP route). See I-PROPOSED-1355-DRAFT-PROMOTION-NO-
  // REMOUNT. Resets to null on unmount, so deep-link cold-open is unaffected.
  const [promotedServerId, setPromotedServerId] = React.useState<string | null>(
    null,
  );
  const effectiveDraftId = promotedServerId ?? idParam;

  // Issue #976 [event-name-focus] — unmount + focus guards for the promotion
  // resolve handlers. `router.setParams` is imperative-global: fired while a
  // pushed screen (e.g. Preview) is focused it would inject {id, step} into
  // THAT screen's params; fired after unmount it targets an arbitrary screen.
  // Both are now impossible: the resolve handler no-ops after unmount
  // (mountedRef) and defers the URL reconcile (pendingUrlReconcileRef) until
  // this route regains focus.
  const mountedRef = React.useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);
  const pendingUrlReconcileRef = React.useRef<{
    id: string;
    step: string;
  } | null>(null);
  const navigationRef = useNavigation();
  useFocusEffect(
    React.useCallback(() => {
      const pending = pendingUrlReconcileRef.current;
      if (pending !== null) {
        pendingUrlReconcileRef.current = null;
        router.setParams(pending);
      }
    }, [router]),
  );

  const initialStep = useMemo<number | undefined>(() => {
    if (stepParam === undefined || stepParam.length === 0) return undefined;
    const n = parseInt(stepParam, 10);
    return Number.isFinite(n) ? n : undefined;
  }, [stepParam]);

  // Edit-published path: resolve LiveEvent.
  const liveEvent = useLiveEventStore((s) => {
    if (!isEditPublished) return null;
    if (typeof idParam !== "string" || idParam.length === 0) return null;
    return s.events.find((e) => e.id === idParam) ?? null;
  });
  // Create/draft path: resolve DraftEvent. ORCH-1355 — resolve against the
  // route-state activeDraftId (effectiveDraftId), which points at the server id
  // the instant the draft is promoted, so the wizard never depends on the URL
  // [id] catching up (no null-draft flash, no remount) during promotion.
  const draft = useDraftById(
    !isEditPublished && typeof effectiveDraftId === "string"
      ? effectiveDraftId
      : null,
  );
  const serverDraftQuery = useServerDraftById(
    !isEditPublished && typeof idParam === "string" && !isLegacyLocalDraftId
      ? idParam
      : null,
  );
  const serverDraftSettled =
    isAuthReady &&
    !isLegacyLocalDraftId &&
    !serverDraftQuery.isLoading &&
    !serverDraftQuery.isFetching &&
    !serverDraftQuery.isError;
  const staleServerDraft =
    !isEditPublished &&
    draft !== null &&
    !draft.id.startsWith("d_") &&
    serverDraftSettled &&
    serverDraftQuery.data === null;
  const businessEventQuery = useBusinessEventById(
    typeof idParam === "string" && (isEditPublished || staleServerDraft)
      ? idParam
      : null,
  );
  const serverLiveEvent = businessEventQuery.data?.event ?? null;
  const resolvedLiveEvent = serverLiveEvent ?? liveEvent;
  // Issue #3645 — the brand's currency as this device holds it. A FALLBACK
  // only: every draft save reads the brand's current currency from the server
  // in the same query as the draft row, and uses this value only if that read
  // carried no brand. Filled in below, once the brand is resolved.
  const brandCurrencyRef = React.useRef<string | null>(null);
  const autosave = useServerDraftAutosave({ brandCurrencyRef });
  const discardServerDraft = useDiscardServerDraft();
  const publishServerDraft = usePublishBusinessEventDraft();
  // issue #3237 — the id the publish RPC actually wrote, read by handleExit so
  // the host lands on that event's manage screen.
  const publishedEventIdRef = React.useRef<string | null>(null);
  const deleteDraft = useDraftEventStore((s) => s.deleteDraft);
  const migratingLegacyIdRef = React.useRef<string | null>(null);
  // #1022 A/F-7 — set when an autosave is requested while a d_* promotion
  // is in flight; flushed once the server id resolves.
  const pendingPostPromotionSaveRef = React.useRef<boolean>(false);
  // issue #3040 — the in-flight d_*→server promotion started by the autosave
  // promotion handler below, so the Cover step can await the SAME one.
  //
  // DO NOT name that handler in any comment ABOVE its definition. ORCH-0893's
  // adversarial branch-ORDER contract locates it with a bare
  // `source.indexOf("handleAutosave" + "Draft")` over the WHOLE file and slices
  // from the first hit. A mention up here wins that search, drags the slice ~350
  // lines earlier, and swallows an unrelated `if (!isAuthReady)` — so the
  // contract compares landmarks that are not in the handler at all and reports a
  // reordering that never happened. The five real branch-order invariants are
  // untouched; only the anchor moves.
  const promotionPromiseRef = React.useRef<Promise<DraftEvent> | null>(null);
  // Read through a CALL, never the ref directly: assigning `null` immediately
  // before invoking that handler narrows `promotionPromiseRef.current` to
  // `null`, and control-flow analysis cannot see the synchronous reassignment
  // that happens inside it. Reading the property directly therefore types the
  // result `never` after the null-check.
  const takePromotionPromise = React.useCallback(
    (): Promise<DraftEvent> | null => promotionPromiseRef.current,
    [],
  );
  const staleRecoveryDraftIdRef = React.useRef<string | null>(null);
  // Issue #976 (D-1, ported from the RSVP route + re-keyed) — retain the last
  // resolved draft so a d_*→server swap does NOT flash the `draft===null`
  // Spinner (which unmounts the wizard — the keyboard-drop remount). The event
  // route lacked this guard entirely: when the legacy migration loop swapped
  // the store entry from behind the wizard, `useDraftById(d_*)` went null and
  // the wizard subtree unmounted instantly (proven live on the Samsung).
  // #4764 — up while a discard is in flight: the wizard (and its closing
  // Discard dialog) stays mounted against the last draft until its own exit.
  const discardLatch = useDiscardLatch();
  const lastResolvedDraftRef = React.useRef<DraftEvent | null>(null);
  if (!isEditPublished && draft !== null) {
    lastResolvedDraftRef.current = draft;
    // The migration has landed once a real (non-d_*) server draft resolves —
    // clear the in-flight marker so the Spinner suppression below stops.
    if (
      !draft.id.startsWith("d_") &&
      migratingLegacyIdRef.current !== null &&
      migratingLegacyIdRef.current.startsWith("d_")
    ) {
      migratingLegacyIdRef.current = null;
    }
  }
  // Issue #976 (D-1) — true while this route's own d_*→server promotion is
  // mid-flight. Used to hold the wizard mounted instead of bouncing to the
  // draft-null Spinner.
  const migrationInFlight = migratingLegacyIdRef.current !== null;
  const brands = useBrandList();
  const brand = useMemo(() => {
    if (isEditPublished) {
      if (businessEventQuery.data?.brand !== undefined) {
        return businessEventQuery.data.brand;
      }
      if (resolvedLiveEvent === null) return null;
      return brands.find((b) => b.id === resolvedLiveEvent.brandId) ?? null;
    }
    // Issue #976 (D-1) — fall back to the retained draft during the migration
    // swap so the brand stays resolved (brandId is identical across the swap)
    // and the wizard doesn't lose its brand mid-migration.
    const draftForBrand = draft ?? lastResolvedDraftRef.current;
    if (draftForBrand === null) return null;
    return brands.find((b) => b.id === draftForBrand.brandId) ?? null;
  }, [
    isEditPublished,
    businessEventQuery.data?.brand,
    resolvedLiveEvent,
    draft,
    brands,
  ]);

  // Issue #3645 — drafts only: a published event keeps the currency it sold in.
  brandCurrencyRef.current = isEditPublished
    ? null
    : brand?.defaultCurrency ?? null;

  const [toast, setToast] = React.useState<{
    visible: boolean;
    message: string;
  }>({ visible: false, message: "" });
  const [missingDraftTimedOut, setMissingDraftTimedOut] = React.useState(false);

  useEffect(() => {
    if (isEditPublished || draft !== null) {
      setMissingDraftTimedOut(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setMissingDraftTimedOut(true);
      console.warn("[event/edit] missing-draft-timeout", { idParam });
    }, MISSING_DRAFT_TIMEOUT_MS);
    return (): void => clearTimeout(timer);
  }, [draft, idParam, isEditPublished]);

  useEffect(() => {
    // ORCH-0893: the previous eager `d_<ts36>` → server-draft migration on
    // mount has moved into the autosave wrapper below (gated on
    // `isDraftDirty`). Untouched client-only drafts no longer insert a
    // ghost row on mount.
    // #4764 — a discard in flight owns the exit (the wizard's own onExit,
    // after the dialog dismisses); no missing-draft redirect underneath it.
    if (discardLatch.leavingRef.current) return undefined;
    if (typeof idParam !== "string" || idParam.length === 0) {
      router.replace(safeEventsExitRoute() as never);
      return;
    }
    if (isEditPublished) {
      if (
        liveEvent !== null &&
        liveEvent.id.startsWith("le_") &&
        liveEvent.serverEventId !== null
      ) {
        router.replace(
          `/event/${liveEvent.serverEventId}/edit?mode=edit-published` as never,
        );
        return undefined;
      }
      if (resolvedLiveEvent === null && !businessEventQuery.isLoading) {
        // Published event not found — bounce to events tab.
        const t = setTimeout(() => {
          router.replace(safeEventsExitRoute() as never);
        }, 0);
        return (): void => clearTimeout(t);
      }
      return undefined;
    }
    if (staleServerDraft) {
      if (businessEventQuery.isLoading || businessEventQuery.isFetching) {
        return undefined;
      }
      if (staleRecoveryDraftIdRef.current === draft.id) {
        return undefined;
      }
      staleRecoveryDraftIdRef.current = draft.id;
      const recoveryRoute =
        businessEventQuery.data?.event !== undefined
          ? `/event/${draft.id}/edit?mode=edit-published`
          : safeEventsExitRoute();
      deleteDraft(draft.id);
      queryClient.removeQueries({ queryKey: eventDraftKeys.detail(draft.id) });
      queryClient.setQueryData<DraftEvent[]>(
        eventDraftKeys.list(draft.brandId),
        (prev) => (prev ?? []).filter((d) => d.id !== draft.id),
      );
      queryClient.invalidateQueries({
        queryKey: eventDraftKeys.list(draft.brandId),
      });
      setToast({
        visible: true,
        message: "This draft is no longer editable.",
      });
      router.replace(recoveryRoute as never);
      return undefined;
    }
    if (staleRecoveryDraftIdRef.current === idParam) {
      return undefined;
    }
    if (!isAuthReady) {
      return undefined;
    }
    if (
      draft === null &&
      !serverDraftQuery.isLoading &&
      !serverDraftQuery.isFetching
    ) {
      // ORCH-0893 cycle 2 safety belt — before bouncing home for a
      // missing d_<ts36> id, check if any cached brand-drafts list
      // contains a server draft whose `legacyLocalDraftId === idParam`.
      // This catches the case where some other migration path (the
      // legacy loop in useServerDraftEvents.ts:86-142, or a parallel
      // tab) swapped d_* → server uuid out from under us. Without this
      // safety belt, the user sees "wizard shows up then immediately
      // closes" instead of landing on their server-backed draft.
      if (isLegacyLocalDraftId && typeof idParam === "string") {
        const allDraftLists = queryClient.getQueriesData<DraftEvent[]>({
          queryKey: eventDraftKeys.lists(),
        });
        for (const [, drafts] of allDraftLists) {
          if (!Array.isArray(drafts)) continue;
          const swapped = drafts.find(
            (d) =>
              (d as DraftEvent & { legacyLocalDraftId?: string })
                .legacyLocalDraftId === idParam,
          );
          if (swapped !== undefined) {
            // Issue #976 [event-name-focus] — adopt the ORCH-1355 no-remount
            // mechanism instead of a screen-replacing router.replace to the
            // swapped id (the replace remounted the wizard and dropped the
            // keyboard mid-type when the legacy loop swapped the draft from
            // behind this route). Upsert the swapped draft into the store so
            // useDraftById(swapped.id) resolves even when no list hook
            // upserted it this session, resolve the wizard via route state,
            // and reconcile the URL in place (focus-gated).
            useDraftEventStore.getState().upsertServerDraft(swapped);
            setPromotedServerId(swapped.id);
            if (navigationRef.isFocused()) {
              router.setParams({
                id: swapped.id,
                step: String(initialStep ?? 0),
              });
            } else {
              pendingUrlReconcileRef.current = {
                id: swapped.id,
                step: String(initialStep ?? 0),
              };
            }
            return undefined;
          }
        }
      }
      // Draft not found — use the same static-safe recovery surface as the
      // timed-out branch on web, rather than routing phone browsers into the
      // full tabs Home route.
      const t = setTimeout(() => {
        if (Platform.OS === "web") {
          setMissingDraftTimedOut(true);
          return;
        }
        router.replace(safeEventsExitRoute() as never);
      }, 0);
      return (): void => clearTimeout(t);
    }
    return undefined;
  }, [
    idParam,
    isEditPublished,
    isLegacyLocalDraftId,
    isAuthReady,
    initialStep,
    draft,
    liveEvent,
    resolvedLiveEvent,
    businessEventQuery.isLoading,
    businessEventQuery.isFetching,
    businessEventQuery.data?.event,
    router,
    navigationRef,
    deleteDraft,
    queryClient,
    serverDraftQuery.isFetching,
    serverDraftQuery.isError,
    serverDraftQuery.isLoading,
    serverDraftQuery.data,
    staleServerDraft,
  ]);

  // Issue #976 (D-1, re-keyed on the swap) — the draft used for rendering.
  // `migrationInFlight` covers this route's OWN promotion; the
  // `|| isLegacyLocalDraftId` term is the re-key: it holds the wizard mounted
  // across an EXTERNAL d_*→server swap (one this route's ref knows nothing
  // about — e.g. the legacy migration loop). It cannot wedge: it only engages
  // while the URL id is still d_* AND a draft was previously resolved this
  // session; the safety belt above or the bounce path always terminates that
  // state.
  const renderDraft: DraftEvent | null = heldDuringDiscard(
    draft,
    lastResolvedDraftRef.current,
    migrationInFlight || isLegacyLocalDraftId || discardLatch.leaving,
  );

  const recentEvent = isEditPublished ? resolvedLiveEvent : renderDraft;
  useSuccessfulBusinessRecentOpen({
    brandId: brand?.id ?? recentEvent?.brandId ?? null,
    entityType: "event",
    entityId: isEditPublished
      ? (resolvedLiveEvent?.serverEventId ??
        (typeof idParam === "string" ? idParam : null))
      : (renderDraft?.id ?? null),
    ready:
      recentEvent !== null && (isEditPublished || renderDraft?.isRsvp !== true),
    title: recentEvent?.name,
    coverUrl: recentEvent?.coverMediaUrl,
    coverPosterUrl: recentEvent?.coverMediaPosterUrl,
    coverType: recentEvent?.coverMediaType,
    status: isEditPublished ? resolvedLiveEvent?.status : "draft",
  });

  const isCreateMode = useMemo<boolean>(() => {
    if (renderDraft === null) return false;
    // First-time edit: lastStepReached is 0 AND name is empty AND no fields filled.
    return renderDraft.lastStepReached === 0 && renderDraft.name.length === 0;
  }, [renderDraft]);

  // ORCH-1150 — inverse wrong-wizard guard (SPEC §4.6). Mirrors the RSVP route's
  // guard (app/rsvp/[id]/edit.tsx): an /event/[id]/edit URL pointed at an RSVP
  // draft (isRsvp=true) redirects to the RSVP wizard. Belt-and-suspenders for a
  // stale/hand-typed URL or a routing miss — the route IS the discriminator.
  useEffect(() => {
    if (isEditPublished || draft === null) return;
    if (draft.isRsvp === true) {
      const rsvpRoute = `/rsvp/${draft.id}/edit?step=${initialStep ?? 0}`;
      router.replace(
        (setupReturn ? withReturnTo(rsvpRoute, setupReturn) : rsvpRoute) as never,
      );
    }
  }, [draft, isEditPublished, initialStep, router, setupReturn]);

  // issue #3827 — the same guard for a PUBLISHED RSVP: this route's published
  // editor is the ticketed one (it shows Tickets and refuses an RSVP with
  // "Add at least one ticket type."), so an RSVP goes to the RSVP editor,
  // keeping the way back to Website setup.
  const rsvpEditRoute =
    isEditPublished && resolvedLiveEvent?.event_type === "rsvp" && typeof idParam === "string"
      ? `/rsvp/${idParam}/edit?mode=edit-published`
      : null;
  useEffect(() => {
    if (rsvpEditRoute === null) return;
    router.replace(
      (setupReturn ? withReturnTo(rsvpEditRoute, setupReturn) : rsvpEditRoute) as never,
    );
  }, [rsvpEditRoute, router, setupReturn]);

  const handleExit = React.useCallback(
    (
      mode: WizardExitMode,
      ctx?: {
        name?: string;
        slug?: { brandSlug: string; eventSlug: string; occurrenceCount?: number };
      },
    ): void => {
      if (mode === "published") {
        const name = ctx?.name ?? "Event";
        // issue #3313 — say how many dates the server actually created.
        setToast({
          visible: true,
          message: formatEventLiveToast(name, ctx?.slug?.occurrenceCount),
        });
        // issue #3237 — land on the event's manage screen, which confirms the
        // publish and offers Share + the public page. The buyer's page (the
        // old destination) has no way back for the host. Falls back to the
        // Events tab when the published id is unknown.
        const publishedEventId = publishedEventIdRef.current;
        publishedEventIdRef.current = null;
        if (publishedEventId !== null && publishedEventId.length > 0) {
          markJustPublished(publishedEventId);
          // #2830 — back to the same setup step, whatever way the creator ended.
          if (setupReturn) {
            router.replace(setupReturnWith(setupReturn, "event", publishedEventId) as never);
            return;
          }
          router.replace(`/event/${encodeURIComponent(publishedEventId)}` as never);
        } else {
          router.replace((setupReturn ?? safeEventsExitRoute()) as never);
        }
      } else {
        // Discarded / abandoned (chrome X close) — route to Events tab
        // so the founder lands where they can see drafts + start a new
        // event easily, per founder UX directive.
        if (mode === "discarded") {
          setToast({ visible: true, message: "Draft discarded." });
        }
        if (setupReturn) {
          router.replace(
            (mode === "discarded" ? setupReturn : setupReturnWith(setupReturn, "event", effectiveDraftId)) as never,
          );
          return;
        }
        router.replace(safeEventsExitRoute() as never);
      }
    },
    [effectiveDraftId, router, setupReturn],
  );

  const handleOpenPreview = React.useCallback((): void => {
    if (draft === null) return;
    router.push(`/event/${draft.id}/preview` as never);
  }, [draft, router]);

  // #3645 — bank setup returns the host to this event, on the step they left.
  // "Connect bank" only exists on the final (Preview) step, which is also the
  // furthest step the draft has reached, so the draft's own record of that is
  // the step to come back to.
  const handleOpenPaymentOnboarding = React.useCallback((): void => {
    if (draft === null) return;
    router.push(
      withBankSetupReturn(
        brandPaymentOnboardingRoute(draft.brandId),
        buildBankSetupReturnPath({
          kind: "event",
          id: draft.id,
          step: draft.lastStepReached ?? initialStep ?? null,
        }),
      ) as never,
    );
  }, [draft, initialStep, router]);

  const handleDiscardDraft = React.useCallback(
    async (draftToDiscard: DraftEvent): Promise<void> =>
      withDiscardLatch(discardLatch, async (): Promise<void> => {
      if (isLocalOnlyDraft(draftToDiscard)) {
        if (user !== null) {
          discardBusinessRecentDraft({
            userId: user.id,
            brandId: draftToDiscard.brandId,
            entityType: "event",
            localId: draftToDiscard.id,
          });
        }
        deleteDraft(draftToDiscard.id);
        return;
      }
      await discardServerDraft.discardDraft(draftToDiscard);
      }),
    [deleteDraft, discardLatch, discardServerDraft, user],
  );

  // ORCH-0893 [Eager server-draft on creator entry — replace with client-id + lazy autosave]:
  // route-owned autosave wrapper. Three branches:
  //   (a) `d_<ts36>` id + dirty → promote through the issue #976 single-flight
  //       registry (`promoteLegacyDraftOnce` — it alone calls
  //       `createServerDraft`, performs the live-merge store swap, and writes
  //       the React-Query caches), then reconcile the route in place.
  //   (b) `d_<ts36>` id + NOT dirty → no save. Prevents ghost-draft row
  //       accumulation when the user backs out before typing.
  //   (c) server id → existing `autosave.saveDraft` path.
  //
  // `migratingLegacyIdRef` keeps this route's promotion state for the D-1
  // retained-draft guard; the registry dedupes concurrent promotions globally
  // (per d_* id across ALL surfaces — loop, routes, previews).
  //
  const handleAutosaveDraft = React.useCallback(
    (incoming: DraftEvent): void => {
      if (!incoming.id.startsWith("d_")) {
        autosave.saveDraft(incoming);
        return;
      }
      if (!isDraftDirty(incoming)) return;
      if (migratingLegacyIdRef.current === incoming.id) {
        // #1022 A/F-7 — an edit made INSIDE the promotion window used to be
        // dropped on the floor with no retry: the guard returned early and
        // nothing ever re-drove the save. Record that a save is owed so the
        // promotion's resolve handler can flush it against the server id.
        pendingPostPromotionSaveRef.current = true;
        return;
      }
      if (!isAuthReady) return;
      migratingLegacyIdRef.current = incoming.id;
      // issue #3040 — hold the single-flight promise so the Cover step's
      // `handleRequireServerDraft` can join THIS promotion instead of starting
      // a second one of its own.
      const promotion = promoteLegacyDraftOnce({
        queryClient,
        brandId: incoming.brandId,
        draftId: incoming.id,
      });
      promotionPromiseRef.current = promotion;
      void promotion
        .then((merged) => {
          if (user !== null) {
            promoteBusinessRecentDraft({
              userId: user.id,
              brandId: incoming.brandId,
              entityType: "event",
              localId: incoming.id,
              serverId: merged.id,
            });
          }
          // Issue #976 — resolve handlers are unmount- and focus-guarded: a
          // rapid wizard exit or a pushed Preview screen can never receive a
          // stray setParams.
          if (!mountedRef.current) return;
          // ORCH-1355 (symptom 1) — resolve the wizard against the server id via
          // route state, then reconcile the URL IN PLACE with setParams. A
          // router.replace here would change the [id] segment → expo-router
          // replaces the screen → the name TextInput remounts → the keyboard
          // drops mid-type. setParams updates the focused route's params without
          // a screen replace, so the input keeps focus AND the URL/route params
          // land on the server id immediately (resume/kill lands on the real id).
          //
          // issue #3040 — this reconcile is deliberately INLINE here rather than
          // extracted into a helper. I-PROPOSED-1355-DRAFT-PROMOTION-NO-REMOUNT
          // is enforced by scanning THIS callback for `setPromotedServerId(` and
          // `router.setParams(`, and that structural pin is the point: behind an
          // indirection, a future edit could swap in a screen-replacing
          // navigation and the gate would never see it. There is still exactly
          // ONE promotion site — `handleRequireServerDraft` below drives this
          // handler rather than promoting on its own.
          setPromotedServerId(merged.id);
          // #1022 A/F-7 — flush the edit that landed during promotion, now
          // that a server row exists. Read the draft FRESH from the store so
          // the flush carries every field written while we were in flight.
          if (pendingPostPromotionSaveRef.current) {
            pendingPostPromotionSaveRef.current = false;
            const freshDraft =
              useDraftEventStore.getState().getDraft(merged.id) ?? merged;
            autosave.saveDraft(freshDraft);
          }
          if (navigationRef.isFocused()) {
            router.setParams({
              id: merged.id,
              step: String(initialStep ?? 0),
            });
          } else {
            pendingUrlReconcileRef.current = {
              id: merged.id,
              step: String(initialStep ?? 0),
            };
          }
        })
        .catch((error) => {
          migratingLegacyIdRef.current = null;
          if (isBusinessAuthNotReadyError(error)) {
            // Will retry on next dirty save once auth lands.
            return;
          }
          if (error instanceof PromotionSourceMissingError) {
            // The d_* draft left the store (already swapped or discarded) —
            // quiet no-op; the safety belt / bounce path owns recovery.
            return;
          }
          setToast({
            visible: true,
            message:
              "Couldn't save this draft. Tap Save again or check your connection.",
          });
        });
    },
    [
      autosave,
      isAuthReady,
      initialStep,
      navigationRef,
      queryClient,
      router,
      user,
    ],
  );

  // Issue #3645 — when the draft opens still carrying a currency the SERVER no
  // longer holds for it, or the server already cleared its prices, it is moved
  // here and the host is told once why the price fields are empty. The hook
  // asks the server; it never trusts the brand list cached on this device.
  const showPricesClearedNotice = React.useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);
  useDraftFollowsBrandCurrency({
    draft: isEditPublished ? null : draft,
    onSave: handleAutosaveDraft,
    onNotice: showPricesClearedNotice,
  });

  // issue #3040 — the Cover step's server-row precondition.
  //
  // The cover-video pipeline binds to a SERVER `events` row: a `d_*` id is a
  // hard 400 `event_id_invalid_uuid` at `event-cover-video-upload-intent` and
  // creates ZERO job rows. Reaching the Cover step is the exact moment that row
  // stops being optional, so the step asks for it here and RENDERS the outcome
  // — it never assumes the debounced autosave already landed (that save
  // silently no-ops when auth is not ready, when an insert fails, or when the
  // resolve handler unmounts).
  //
  // It does NOT promote on its own. It DRIVES `handleAutosaveDraft` — the one
  // site that performs the ORCH-1355 in-place reconcile — and then joins the
  // very same single-flight promise that handler started (`promoteLegacyDraftOnce`
  // returns the identical promise to concurrent callers, per id) to learn the
  // resulting uuid. One promotion, one reconcile, two triggers.
  //
  // Resolves with the server uuid. REJECTS with a real error the step turns
  // into a visible, retryable message. It never resolves a `d_*` id, so the
  // picker can never open against an id the server will refuse.
  const handleRequireServerDraft = React.useCallback(
    async (): Promise<string> => {
      const current = useDraftEventStore.getState().getDraft(
        effectiveDraftId as string,
      ) ?? lastResolvedDraftRef.current;
      if (current === null) {
        throw new Error("This event is still loading. Try again in a moment.");
      }
      if (!current.id.startsWith("d_")) return current.id;
      if (!isAuthReady) {
        throw new Error("Finishing sign-in. Try again in a moment.");
      }
      promotionPromiseRef.current = null;
      handleAutosaveDraft(current);
      const promotion = takePromotionPromise();
      if (promotion === null) {
        // The handler declined to promote (not dirty, or a promotion for this
        // id is already in flight from an earlier keystroke and this call
        // arrived inside that window). Join the registry directly — it is
        // single-flight per id, so this can never mint a second row, and the
        // in-flight promotion still owns the reconcile.
        const merged = await promoteLegacyDraftOnce({
          queryClient,
          brandId: current.brandId,
          draftId: current.id,
        });
        return merged.id;
      }
      const merged = await promotion;
      return merged.id;
    },
    [
      effectiveDraftId,
      handleAutosaveDraft,
      isAuthReady,
      queryClient,
      takePromotionPromise,
    ],
  );

  // Cycle 9b-2 edit-published branch — render the focused edit screen
  // when ?mode=edit-published. Loading shell while liveEvent resolves.
  if (isEditPublished) {
    if (resolvedLiveEvent === null || rsvpEditRoute !== null) {
      return (
        <View
          style={[
            styles.host,
            { paddingTop: insets.top, backgroundColor: color.canvas },
          ]}
        >
          <View style={styles.center}>
            <Spinner size={36} />
            <Text style={styles.label}>Loading…</Text>
          </View>
        </View>
      );
    }
    if (sectionParam === "checkout-reminders" && resolvedLiveEvent.serverEventId !== null) {
      return (
        <View style={[styles.host, { paddingTop: insets.top }]}>
          <React.Suspense fallback={null}>
            <LazyCheckoutRemindersSettings
              mode="event"
              brandId={resolvedLiveEvent.brandId}
              eventId={resolvedLiveEvent.serverEventId}
              brandName={brand?.displayName ?? "your brand"}
              onBack={() =>
                router.canGoBack()
                  ? router.back()
                  : router.replace(`/event/${idParam}/edit?mode=edit-published` as never)
              }
            />
          </React.Suspense>
        </View>
      );
    }
    return (
      <EditPublishedEventWithBuyerNotice
        liveEvent={resolvedLiveEvent}
        initialSection={editPublishedInitialSection}
        newTicketPreset={newTicketPresetParam}
        disableLocalSaveReason={
          liveEvent === null
            ? "Server-loaded events are readable here. Full published-event editing needs the server edit mutation before saves are enabled."
            : undefined
        }
      />
    );
  }

  if (draft === null && missingDraftTimedOut && !discardLatch.leaving) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ScrollView
          style={styles.recoveryCard}
          contentContainerStyle={styles.recoveryCardContent}
        >
          <Text style={styles.recoveryTitle}>
            We could not load this draft.
          </Text>
          <Text style={styles.recoveryBody}>
            Refresh, return to Home, or use desktop/the app if this phone
            browser cannot restore the draft.
          </Text>
          <Button
            label="Back to Home"
            onPress={() => router.replace(safeEventsExitRoute() as never)}
            fullWidth
            size="md"
            shape="square"
          />
        </ScrollView>
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
        />
      </View>
    );
  }

  // Issue #976 (D-1) — suppress the draft-null Spinner while a retained draft
  // can keep the wizard mounted across a d_*→server swap (this route's own
  // promotion OR an external swap while the URL id is still d_*). Pre-#976 the
  // event route unmounted the wizard into this Spinner the instant the legacy
  // loop swapped the store entry — the keyboard-drop remount.
  if (draft === null && renderDraft === null) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.center}>
          <Spinner size={36} />
          <Text style={styles.label}>Loading…</Text>
        </View>
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
        />
      </View>
    );
  }

  if (staleServerDraft) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.center}>
          <Spinner size={36} />
          <Text style={styles.label}>Recovering event…</Text>
        </View>
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
        />
      </View>
    );
  }

  // Issue #976 (D-1) — render against `renderDraft` (the live draft, or the
  // retained draft during the migration swap). This is non-null here: the
  // draft-null Spinner branch above only falls through when renderDraft is
  // non-null. The guard satisfies the type system (mirror of the RSVP route).
  if (renderDraft === null) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.center}>
          <Spinner size={36} />
          <Text style={styles.label}>Loading…</Text>
        </View>
      </View>
    );
  }

  return (
    <>
      {setupReturn ? (
        <React.Suspense fallback={null}>
          <LazyCreatorReturnBar onBack={() => router.replace(setupReturnWith(setupReturn, "event", effectiveDraftId) as never)} />
        </React.Suspense>
      ) : null}
      <EventCreatorWizard
        draft={renderDraft}
        brand={brand}
        initialStep={initialStep}
        isCreateMode={isCreateMode}
        onExit={handleExit}
        onOpenPreview={handleOpenPreview}
        onOpenPaymentOnboarding={handleOpenPaymentOnboarding}
        onAutosaveDraft={handleAutosaveDraft}
        // A cover video that finishes after its sheet closed lands on the draft.
        fetchServerCover={fetchServerDraftCover}
        onRequireServerDraft={handleRequireServerDraft}
        onDiscardServerDraft={handleDiscardDraft}
        onPublishDraft={async (draftToPublish, invites) => {
          const published = await publishServerDraft.publishDraft(draftToPublish, invites);
          publishedEventIdRef.current =
            published.event.serverEventId ?? published.event.id;
          return {
            brandSlug: published.brand.slug,
            eventSlug: published.event.eventSlug,
            occurrenceCount: published.occurrenceCount,
          };
        }}
        serverSaveState={{
          isSaving:
            autosave.isSaving ||
            discardServerDraft.isPending ||
            publishServerDraft.isPending,
          hasError: autosave.hasError || serverDraftQuery.isError,
          lastSavedAt: autosave.lastSavedAt,
        }}
      />
      {/* Issue #3645 — the route's own notices (prices cleared because the
          brand's currency changed) need a Toast beside the wizard. */}
      <Toast
        visible={toast.visible}
        kind="info"
        message={toast.message}
        onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
      />
    </>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
  },
  label: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  // #2211 — the missing-draft RECOVERY branch — centred, and the only branch of this route that offers a way out.
  recoveryCard: {
    flex: 1,
    // #2211 — clip a mis-measurement here rather than letting it grow the column.
    overflow: "hidden",
  },
  recoveryCardContent: {
    // #2211 — EXPLICIT flexGrow (RN defaults content containers to 0).
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: space[7],
    gap: space[4],
  },
  recoveryTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  recoveryBody: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
  },
});
