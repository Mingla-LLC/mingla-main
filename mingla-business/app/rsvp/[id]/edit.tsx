/**
 * ORCH-1150 — /rsvp/[id]/edit — RSVP wizard resume + edit-published entry.
 *
 * Clone of /event/[id]/edit. Resolves the draft via useDraftById; mounts
 * RsvpCreatorWizard at the requested step. Publish routes through the RSVP
 * publish RPC (NEVER the event publish RPC). A wrong-wizard guard redirects a
 * ticketed (isRsvp=false) draft to /event/[id]/edit (SPEC §4.6).
 *
 * The ?mode=edit-published path mounts the RSVP-aware EditPublishedScreen
 * (rsvpMode), which drops the Tickets section + refund gate (SPEC §12).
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
import { Button } from "../../../src/components/ui/Button";
import {
  RsvpCreatorWizard,
  type WizardExitMode,
} from "../../../src/components/rsvp/RsvpCreatorWizard";
// #4420 — the published editor is on-intent; its own chunk, not __common.
import {
  EditPublishedScreen,
  loadEditPublishedScreen,
} from "../../../src/components/event/LazyEditPublishedScreen";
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
import { useBusinessEventById } from "../../../src/hooks/useBusinessEvents";
import { heldDuringDiscard, useDiscardLatch, withDiscardLatch } from "../../../src/hooks/useDiscardLatch";
import { usePublishRsvpDraft } from "../../../src/hooks/useRsvpEvents";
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
// issue #3827 — whether going guests are emailed about a live edit, and the words.
import { useEventBuyerNoticeStatus } from "../../../src/hooks/useEventBuyerNoticeStatus";
import {
  lastNoticeLine,
  rsvpSavedToast,
} from "../../../src/utils/buyerNoticeCopy";
import { fetchServerDraftCover } from "../../../src/services/eventDrafts";
import { isBusinessAuthNotReadyError } from "../../../src/utils/authReadiness";
// ORCH-0893 [Eager server-draft on creator entry — replace with client-id + lazy autosave]:
// the migration from a client `d_<ts36>` id to a server-issued id is now
// triggered by the first dirty autosave, not on route mount. Pure helper.
import { isDraftDirty } from "../../../src/utils/draftDirtyCheck";
// Unlisted RSVP invite link — a private RSVP lands on its dashboard, not on a
// public page nobody can open without an invite.
import { markJustPublished } from "../../../src/utils/justPublishedSignal";
import { isSetupReturn, setupReturnWith, withReturnTo } from "../../../src/utils/brandEditReturn";
import {
  RSVP_CHIP_IN_SAVE_REFUSED_COPY,
  isRsvpChipInBankRefusal,
  rsvpDraftSaveFailureCopy,
} from "../../../src/utils/rsvpChipInBankRefusal";
import {
  buildBankSetupReturnPath,
  withBankSetupReturn,
} from "../../../src/utils/bankSetupReturn";

const isLocalOnlyDraft = (draft: DraftEvent): boolean =>
  draft.id.startsWith("d_") || draft.serverSlug === null;

const safeEventsExitRoute = (): "/home#hub-events" | "/(tabs)/hub/events" =>
  Platform.OS === "web" ? "/home#hub-events" : "/(tabs)/hub/events";

const MISSING_DRAFT_TIMEOUT_MS = 6000;

// issue #3827 — the toast after a live RSVP save, from the save's own answer.
const savedToastForGuests = (notice: unknown): string | null =>
  rsvpSavedToast(notice);

// #2830 — the way back to Website setup: one on-demand chunk, nothing hoisted.
const LazyCreatorReturnBar = React.lazy(() =>
  import("../../../src/components/sites/setup/CreatorReturnBar"),
);

export default function RsvpEditRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{
    id: string | string[];
    step?: string | string[];
    mode?: string | string[];
    returnTo?: string | string[];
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
  const isLegacyLocalDraftId =
    typeof idParam === "string" && idParam.startsWith("d_");
  const { isAuthReady, user } = useAuth();

  // ORCH-1355 (symptom 1) — route-state activeDraftId. On the d_*→server draft
  // promotion (first dirty edit) we set this to the server id so the wizard
  // resolves the SERVER draft immediately, DECOUPLED from the URL [id], and we
  // reconcile the URL in place via router.setParams (NOT router.replace). A
  // screen-replacing router.replace to the new [id] remounts the wizard and
  // drops the keyboard mid-type — the exact symptom-1 bug
  // (I-PROPOSED-1355-DRAFT-PROMOTION-NO-REMOUNT). Resets to null on unmount, so
  // a fresh draft session / deep-link cold-open is unaffected.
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
  // ORCH-1172 R4 — has the server-event fetch genuinely SETTLED for this edit
  // session? React-Query reports a DISABLED query (enabled = isAuthReady &&
  // eventId) as isLoading=false, so gate on isAuthReady too. Settled means: auth
  // is ready, and the query is neither in its initial load nor refetching.
  const serverEventSettled =
    isAuthReady &&
    !businessEventQuery.isLoading &&
    !businessEventQuery.isFetching;
  // ORCH-1172 R4 — the live event the editor SEEDS from. For the edit-published
  // path the seed MUST come from the FRESH server event, never the stale zustand
  // mirror: the editor seeds its local editState ONCE on mount, so a stale
  // zustand `liveEvent` (e.g. discoverable=false from a pre-edit snapshot) would
  // be baked into editState and then diff-clobber the true server value on save.
  // Therefore for edit-published: prefer `serverLiveEvent`; fall back to the
  // zustand `liveEvent` ONLY once the server fetch has SETTLED and genuinely
  // returned null (event not found / offline). While the fetch is still in
  // flight the route renders the Loading shell below instead of mounting the
  // editor with the stale fallback. The non-edit-published (draft) path is
  // untouched. The route-level safe-exit guard keeps using `resolvedLiveEvent`.
  const editorLiveEvent = isEditPublished
    ? serverLiveEvent ?? (serverEventSettled ? liveEvent : null)
    : null;
  // issue #3827 — read beside the event the editor is seeded from; disabled
  // (and null) until a published RSVP with a server id is on screen.
  const guestNoticeStatus = useEventBuyerNoticeStatus(
    isEditPublished ? (editorLiveEvent?.serverEventId ?? null) : null,
  );
  const resolvedLiveEvent = serverLiveEvent ?? liveEvent;
  // Issue #3645 — the brand's currency as this device holds it. A FALLBACK
  // only: every draft save reads the brand's current currency from the server
  // in the same query as the draft row, and uses this value only if that read
  // carried no brand. Filled in below, once the brand is resolved.
  const brandCurrencyRef = React.useRef<string | null>(null);
  const autosave = useServerDraftAutosave({ brandCurrencyRef });
  const discardServerDraft = useDiscardServerDraft();
  const publishServerDraft = usePublishRsvpDraft();
  // What the publish RPC actually wrote, read by handleExit to pick the landing.
  const publishedLandingRef = React.useRef<{
    visibility: DraftEvent["visibility"] | null;
    eventId: string | null;
  } | null>(null);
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
  // ORCH-1150 (D-1) — retain the last resolved draft so the d_*→server migration
  // swap does NOT flash the `draft===null` Spinner (which remounts the wizard,
  // perceived as a "refresh" while typing the name). During an in-flight
  // migration the resolved `draft` momentarily goes null between
  // replaceDraft(d_*→server) + router.replace(newId) and useDraftById(newId)
  // resolving. We keep rendering the wizard against this retained draft until
  // the new id resolves. RSVP-route-only — the event route is byte-identical.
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
  // ORCH-1150 (D-1) — true while the d_*→server promotion is mid-flight. Used to
  // hold the wizard mounted instead of bouncing to the draft-null Spinner.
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
    // ORCH-1150 (D-1) — fall back to the retained draft during the migration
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
  // #3645 — a save the server REFUSED because chip-ins are on and the brand
  // cannot collect says exactly that, once per failure. (A server that has the
  // #3645 migration never refuses this save; this is for one that does not.)
  const autosaveLastError = autosave.lastError ?? null;
  const reportedAutosaveErrorRef = React.useRef<unknown>(null);
  React.useEffect(() => {
    if (autosaveLastError === null) {
      reportedAutosaveErrorRef.current = null;
      return;
    }
    if (reportedAutosaveErrorRef.current === autosaveLastError) return;
    if (!isRsvpChipInBankRefusal(autosaveLastError)) return;
    reportedAutosaveErrorRef.current = autosaveLastError;
    setToast({ visible: true, message: RSVP_CHIP_IN_SAVE_REFUSED_COPY });
  }, [autosaveLastError]);

  useEffect(() => {
    if (isEditPublished || draft !== null) {
      setMissingDraftTimedOut(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setMissingDraftTimedOut(true);
      console.warn("[rsvp/edit] missing-draft-timeout", { idParam });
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
          `/rsvp/${liveEvent.serverEventId}/edit?mode=edit-published` as never,
        );
        return undefined;
      }
      // ORCH-1150 (D-9) — gate the safe-exit so it fires ONLY when the live-
      // event lookup is genuinely exhausted: auth is ready AND the fetch has
      // settled (not loading, not fetching) AND the event is still null. The
      // bare `!isLoading` guard (mirrored from the ticketed event-edit) fired
      // during the `isAuthReady` flicker — React-Query reports a DISABLED query
      // (enabled = isAuthReady && eventId) as isLoading=false, so a fresh push
      // with an empty useLiveEventStore bounced a published RSVP before the
      // fetch ever ran. Adding isAuthReady + !isFetching makes the exit
      // strictly more conservative than today; it can never bounce earlier.
      // RSVP-route-only — the ticketed app/event/[id]/edit.tsx is NOT touched.
      if (
        isAuthReady &&
        resolvedLiveEvent === null &&
        !businessEventQuery.isLoading &&
        !businessEventQuery.isFetching
      ) {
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
          ? `/rsvp/${draft.id}/edit?mode=edit-published`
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

  // ORCH-1150 (D-1) — the draft used for rendering. During the d_*→server
  // migration `draft` briefly resolves to null (the store entry is swapped from
  // the d_* id to the server id and the URL changes); rather than flash the
  // Spinner and remount the wizard, fall back to the last resolved draft so the
  // wizard stays mounted across the swap. Cover/name/all fields carry across
  // because replaceDraft preserves them (the registry's live-merge lands them
  // on the server draft).
  // Issue #976 — re-keyed: `migrationInFlight` only covers this route's OWN
  // promotion; the `|| isLegacyLocalDraftId` term holds the wizard mounted
  // across an EXTERNAL d_*→server swap too (e.g. the legacy migration loop —
  // the route's ref knows nothing about it). It cannot wedge: it only engages
  // while the URL id is still d_* AND a draft was previously resolved this
  // session; the safety belt or the bounce path always terminates that state.
  const renderDraft: DraftEvent | null = heldDuringDiscard(
    draft,
    lastResolvedDraftRef.current,
    migrationInFlight || isLegacyLocalDraftId || discardLatch.leaving,
  );

  const recentRsvp = isEditPublished ? resolvedLiveEvent : renderDraft;
  useSuccessfulBusinessRecentOpen({
    brandId: brand?.id ?? recentRsvp?.brandId ?? null,
    entityType: "rsvp",
    entityId: isEditPublished
      ? (resolvedLiveEvent?.serverEventId ??
        (typeof idParam === "string" ? idParam : null))
      : (renderDraft?.id ?? null),
    ready:
      recentRsvp !== null && (isEditPublished || renderDraft?.isRsvp === true),
    title: recentRsvp?.name,
    coverUrl: recentRsvp?.coverMediaUrl,
    coverPosterUrl: recentRsvp?.coverMediaPosterUrl,
    coverType: recentRsvp?.coverMediaType,
    status: isEditPublished ? resolvedLiveEvent?.status : "draft",
  });

  const isCreateMode = useMemo<boolean>(() => {
    if (renderDraft === null) return false;
    // First-time edit: lastStepReached is 0 AND name is empty AND no fields filled.
    return renderDraft.lastStepReached === 0 && renderDraft.name.length === 0;
  }, [renderDraft]);

  // ORCH-1150 — wrong-wizard guard (SPEC §4.6): an /rsvp/[id]/edit URL pointed
  // at a TICKETED draft (isRsvp=false) redirects to the event wizard, and
  // vice-versa (the event edit route does the inverse). The route IS the
  // discriminator; this is the safety belt for a hand-typed/stale URL.
  useEffect(() => {
    if (isEditPublished || draft === null) return;
    if (draft.isRsvp === false) {
      router.replace(
        `/event/${draft.id}/edit?step=${initialStep ?? 0}` as never,
      );
    }
  }, [draft, isEditPublished, initialStep, router]);

  const handleExit = React.useCallback(
    (
      mode: WizardExitMode,
      ctx?: {
        name?: string;
        slug?: { brandSlug: string; eventSlug: string };
      },
    ): void => {
      if (mode === "published") {
        const name = ctx?.name ?? "Your RSVP";
        setToast({ visible: true, message: `${name} is live.` });
        // issue #3237 — every visibility lands on the RSVP's manage screen,
        // which confirms the publish and offers Share + the public page (a
        // private RSVP already landed here). The buyer's page, the old
        // destination for public and unlisted, has no way back for the host.
        // Falls back to the Events tab when the published id is unknown.
        const landing = publishedLandingRef.current;
        publishedLandingRef.current = null;
        const publishedEventId = landing?.eventId ?? null;
        if (publishedEventId !== null && publishedEventId.length > 0) {
          markJustPublished(publishedEventId);
          // #2830 — an event can turn RSVP mid-way; the way back holds.
          if (setupReturn) {
            router.replace(setupReturnWith(setupReturn, "event", publishedEventId) as never);
            return;
          }
          router.replace(`/rsvp/${encodeURIComponent(publishedEventId)}` as never);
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
    router.push(`/rsvp/${draft.id}/preview` as never);
  }, [draft, router]);

  // #3645 — bank setup returns the host to this RSVP, on the step they left.
  const handleOpenStripe = React.useCallback(
    (step?: number): void => {
      if (draft === null) return;
      router.push(
        withBankSetupReturn(
          `/brand/${draft.brandId}/payments/onboard`,
          buildBankSetupReturnPath({
            kind: "rsvp",
            id: draft.id,
            step: step ?? draft.lastStepReached ?? initialStep ?? null,
          }),
        ) as never,
      );
    },
    [draft, initialStep, router],
  );

  const handleDiscardDraft = React.useCallback(
    async (draftToDiscard: DraftEvent): Promise<void> =>
      withDiscardLatch(discardLatch, async (): Promise<void> => {
      if (isLocalOnlyDraft(draftToDiscard)) {
        if (user !== null) {
          discardBusinessRecentDraft({
            userId: user.id,
            brandId: draftToDiscard.brandId,
            entityType: "rsvp",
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
  //       the React-Query caches; the RSVP fields survive by construction —
  //       the live draft wins every user field by spread, no enumerated list),
  //       then reconcile the route in place.
  //   (b) `d_<ts36>` id + NOT dirty → no save. Prevents ghost-draft row
  //       accumulation when the user backs out before typing.
  //   (c) server id → existing `autosave.saveDraft` path.
  //
  // `migratingLegacyIdRef` keeps this route's promotion state for the D-1
  // retained-draft guard; the registry dedupes concurrent promotions globally
  // (per d_* id across ALL surfaces — loop, routes, previews).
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
              entityType: "rsvp",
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
            message: rsvpDraftSaveFailureCopy(error),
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

  // issue #3040 — the Cover step's server-row precondition (mirror of the event
  // route; the RSVP wizard renders the same `CreatorStep4Cover`).
  //
  // It does NOT promote on its own. It DRIVES `handleAutosaveDraft` — the one
  // site that performs the ORCH-1355 in-place reconcile — and then joins the
  // very same single-flight promise that handler started to learn the resulting
  // uuid. One promotion, one reconcile, two triggers.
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

  // #3645 — an AWAITED save for the wizard's "Publish without chip-ins for
  // now": publish reads the stored draft, so the wizard must know the save
  // landed. Resolves with the draft as the server stored it; rejects otherwise.
  // A draft with no server row yet is given one first (the single promotion
  // path), then saved.
  const handleSaveDraftNow = React.useCallback(
    async (draftToSave: DraftEvent): Promise<DraftEvent> => {
      if (!isLocalOnlyDraft(draftToSave)) {
        return autosave.saveDraftAsync(draftToSave);
      }
      const serverId = await handleRequireServerDraft();
      const promoted = useDraftEventStore.getState().getDraft(serverId);
      if (promoted === null || promoted === undefined) {
        throw new Error("rsvp_draft_not_saved");
      }
      return autosave.saveDraftAsync({
        ...promoted,
        rsvpContributionEnabled: draftToSave.rsvpContributionEnabled,
      });
    },
    [autosave, handleRequireServerDraft],
  );

  // Cycle 9b-2 edit-published branch — render the focused edit screen
  // when ?mode=edit-published. Loading shell while liveEvent resolves.
  // ORCH-1172 R4 — mount the editor against `editorLiveEvent` (seed-from-fresh-
  // server-event), NOT `resolvedLiveEvent`. `editorLiveEvent` is null while the
  // server fetch is still in flight EVEN IF a stale zustand `liveEvent` exists,
  // so the Loading shell holds until the fresh row arrives and the editor never
  // mounts seeded with the stale mirror. Once settled it falls back to the
  // zustand mirror only when the server genuinely returned null (the safe-exit
  // effect then bounces to the events list).
  if (isEditPublished) {
    if (editorLiveEvent === null) {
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
      <EditPublishedScreen
        liveEvent={editorLiveEvent}
        // issue #3827 — what the server will do about telling going guests.
        // Unknown (null) reads as "not switched on".
        buyerNoticeStatus={guestNoticeStatus}
        savedToastFor={savedToastForGuests}
        lastBuyerNotice={lastNoticeLine(guestNoticeStatus, "guests")}
        // ORCH-1150 — RSVP edit-published: drop the Tickets section + the
        // sold-ticket refund gate; show the "N guests are going" notice (§12).
        rsvpMode
        // ORCH-1172 R4 — the disable gate keys off whether there is a LOCAL
        // (zustand) mirror to write through. The editor now seeds from the
        // server event, but the local-save gate is still correctly governed by
        // the presence of a zustand `liveEvent` (server-only RSVPs route through
        // biz_update_live_rsvp regardless — see EditPublishedScreen rsvpMode).
        disableLocalSaveReason={
          liveEvent === null
            ? "Server-loaded RSVPs are readable here. Full published editing needs the server edit mutation before saves are enabled."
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

  // ORCH-1150 (D-1) — suppress the draft-null Spinner DURING an in-flight
  // d_*→server migration when we still have the retained draft to render. This
  // is the visible "refresh"/remount Seth hit when typing the name: the swap
  // briefly nulled `draft`, flashed this Spinner, and remounted the wizard.
  // Keep the wizard mounted against `renderDraft` until the new id resolves.
  // Issue #976 — condition simplified to the re-keyed renderDraft (covers
  // external swaps while the URL id is still d_*, not just this route's own
  // promotion).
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

  // ORCH-1150 (D-1) — render against `renderDraft` (the live draft, or the
  // retained draft during the migration swap). This is non-null here: the
  // draft-null Spinner branch only falls through when migrationInFlight &&
  // renderDraft !== null. The guard satisfies the type system.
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
      <RsvpCreatorWizard
        draft={renderDraft}
        brand={brand}
        initialStep={initialStep}
        isCreateMode={isCreateMode}
        onExit={handleExit}
        onOpenPreview={handleOpenPreview}
        onOpenStripeOnboard={handleOpenStripe}
        onAutosaveDraft={handleAutosaveDraft}
        // A cover video that finishes after its sheet closed lands on the draft.
        fetchServerCover={fetchServerDraftCover}
        onRequireServerDraft={handleRequireServerDraft}
        onDiscardServerDraft={handleDiscardDraft}
        onSaveDraftNow={handleSaveDraftNow}
        onPublishDraft={async (draftToPublish, invites) => {
          const published = await publishServerDraft.mutateAsync({
            draft: draftToPublish,
            invites,
          });
          publishedLandingRef.current = {
            visibility: published.event.visibility ?? null,
            eventId: published.event.serverEventId ?? published.event.id,
          };
          return {
            brandSlug: published.brand.slug,
            eventSlug: published.event.eventSlug,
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
