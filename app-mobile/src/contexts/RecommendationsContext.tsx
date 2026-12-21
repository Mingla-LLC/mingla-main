import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
} from "react";
import AsyncStorage from '@react-native-async-storage/async-storage';
// ORCH-0640 ch09: experiencesService DELETED; UserPreferences canonical home.
import type { UserPreferences } from "../types/preferences";
import { useSessionManagement } from "./SessionManagementContext";
import { useBoardSession } from "../hooks/useBoardSession";
import { supabase } from "../services/supabase";
import { useCardsCache } from "./CardsCacheContext";
import { useUserLocation } from "../hooks/useUserLocation";
import { useUserPreferences } from "../hooks/useUserPreferences";
import {
  nextOfferingEndDelayMs,
  type OfferingCurrencyFacts,
} from "@mingla/offering-rendering/offeringCurrency";
import {
  dismissedCardsStorageKey,
  dropEndedDeckCards,
  isRestoredDeckSnapshot,
  DECK_SNAPSHOT_RESTORE_GATE_MS,
  persistFirstDeckPageController,
  prefetchDeckPageController,
  restoreDeckSnapshotOnce,
  settleWithin,
  useDeckCards,
} from "../hooks/useDeckCards";
import { deckService } from "../services/deckService";
import type { CollabDeadEndPayload } from "../services/deckService";
import { computePrefsHash, normalizeDateTime } from "../utils/cardConverters";
import { useQueryClient } from "@tanstack/react-query";
import { useAppStore } from "../store/appStore";
import { resetDeckSessionHistory } from '../store/deckSessionHistoryStore';
import { Recommendation } from "../types/recommendation";
import { normalizeCategoryArray } from '../utils/categoryUtils';
// ORCH-0490 Phase 2.3: per-context deck state registry + feature flag.
import { FEATURE_FLAG_PER_CONTEXT_DECK_STATE } from "../config/featureFlags";
import {
  DeckStateRegistry,
  type DeckContext,
  deckContextKey,
} from "./deckStateRegistry";
// ORCH-0446: useSessionDeck and sessionDeckService deleted. Collab uses useDeckCards (same as solo).

// Re-export so all existing consumer imports keep working
export type { Recommendation };

// ── Deck UI State Machine ────────────────────────────────────────────────────
// Replaces ad-hoc boolean composition with a single discriminated union.
// Each state maps to exactly one render branch in SwipeableCards.
export type DeckUIState =
  | { type: 'INITIAL_LOADING' }
  | { type: 'LOADED'; cards: Recommendation[] }
  | { type: 'MODE_TRANSITIONING' }
  | { type: 'EXHAUSTED' }
  | { type: 'EMPTY' }
  | { type: 'ERROR'; message: string }
  | { type: 'WAITING_FOR_PARTICIPANTS' }
  // ORCH-0507.c (2026-04-20): removed dead 'WAITING_FOR_PREFERENCES' union
  // variant + matching SwipeableCards render branch. Was declared + rendered
  // but never returned by any selector. If a future flow legitimately needs
  // "participant prefs loading but participants accepted" as a distinct UI
  // state, re-introduce here with a concrete trigger and render branch.
  | { type: 'EMPTY_POOL' }
  // ORCH-0474: Two new variants for edge-function failures that were previously
  // misclassified as EMPTY. AUTH_REQUIRED fires when the JWT sub is unreadable
  // (platform misconfiguration or token refresh race); PIPELINE_ERROR fires when
  // the server pipeline throws an exception (transient runtime failure). See
  // SPEC_ORCH-0474 §10. Render: retry banner for auth, toast overlay on LOADED
  // or full-screen retry for pipeline error.
  | { type: 'AUTH_REQUIRED' }
  | { type: 'PIPELINE_ERROR'; message: string };

// Stable empty arrays — prevent new references on every render that trigger
// useEffect dependency changes and cause infinite render loops.
const EMPTY_CARDS: Recommendation[] = [];
const EMPTY_PILLS: string[] = [];
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const getDefaultPreferences = (): UserPreferences => ({
  mode: "explore",
  people_count: 1,
  categories: ["nature", "drinks_and_music", "icebreakers"],
  travel_mode: "walking",
  travel_constraint_type: "time",
  travel_constraint_value: 30,
  datetime_pref: null,
  use_gps_location: true,
  intent_toggle: true,
  category_toggle: true,
  selected_dates: null,
});

interface RecommendationsContextType {
  recommendations: Recommendation[];
  loading: boolean;
  isFetching: boolean;
  error: string | null;
  userLocation: { lat: number; lng: number } | null;
  isModeTransitioning: boolean;
  isWaitingForSessionResolution: boolean;
  isRefreshingAfterPrefChange: boolean;
  hasCompletedInitialFetch: boolean;
  refreshRecommendations: (refreshKey?: number | string) => void;
  clearRecommendations: () => void;
  applyCuratedEdit: (cardId: string, edited: Partial<Recommendation>) => void;
  updateCardStrollData: (
    cardId: string,
    strollData: Recommendation["strollData"]
  ) => void;
  handleDeckCardProgress: (currentIndex: number, total: number) => void;
  hasMoreCards: boolean;
  dismissedCards: Recommendation[];
  addDismissedCard: (card: Recommendation) => void;
  clearDismissedCards: () => void;
  removeDismissedCard: (card: Recommendation) => void;
  addCardToFront: (card: Recommendation) => void;
  isExhausted: boolean;
  deckUIState: DeckUIState;
  /** Aggregated travel mode from collaboration session (majority vote). null in solo mode. */
  collabTravelMode: string | null;
  /** ORCH-0474: true when the last deck fetch failed with pipeline-error AND
   *  stale accumulated cards are still being shown. SwipeableCards overlays a
   *  dismissible retry toast in this state. Self-clears when serverPath becomes
   *  'pipeline' again on the next successful fetch. */
  showPipelineErrorToast: boolean;
  /** ORCH-0474: Which `discover-cards` path produced the last observed result.
   *  Exposed for analytics dimension (Mixpanel server_path) and for UI state
   *  machine routing inside SwipeableCards. Undefined when the hook hasn't
   *  resolved yet (loading, disabled, or pre-first-fetch). */
  serverPath?: import('../services/deckService').DeckServerPath;
  collabDeckDeadEndReason?: string;
  /** ORCH-1113 [curated-experience-empty-deck-regression]: the curated-only
   *  empty verdict for BOTH solo and collab, surfaced so SwipeableCards can
   *  branch the empty-state copy (e.g. 'all_closed_at_time' → "Everything's
   *  closed right now"). Undefined when the deck is non-empty or not curated. */
  curatedEmptyReason?: import('../services/deckService').CuratedEmptyReason;
  collabDeadEndPayload?: CollabDeadEndPayload;
  /** ORCH-0490 Phase 2.3: expansion signal. True when the current deck swap
   *  is a same-context pref expansion (not a mode/session switch). Drives
   *  SwipeableCards' decision to preserve swipe state vs reset on deck
   *  replacement. Undefined when flag is off or when no transition is live.
   *  Phase 2.3 default behavior: false on context change, false on non-
   *  superset deck arrival; strict-superset transitions are EXPANSION
   *  regardless of this flag. Phase 2.6 will set true for collab realtime
   *  pref propagation to realize I-COLLAB-LIVE-POSITION-STABLE fully. */
  isDeckExpandingWithinContext?: boolean;
  /** ORCH-0490 Phase 2.3 rework (AH-138): stable reference to the per-context
   *  DeckState registry. SwipeableCards uses this to save/restore
   *  `removedCards` + `currentCardIndex` across mode toggles — closes
   *  SC-2.3-01 which failed user device retest because the DeckState type
   *  had those fields but nothing wrote or read them. Null when flag-off —
   *  consumers must guard. */
  deckStateRegistry?: DeckStateRegistry | null;
  /** ORCH-0490 Phase 2.3 rework (AH-138): the active DeckContext tuple.
   *  SwipeableCards reads this to key its registry lookups on context
   *  change. Undefined under flag-off. */
  activeDeckContext?: DeckContext;
  onOpenPreferences?: () => void;
  onOpenSessionHistory?: () => void;
}

const RecommendationsContext = createContext<
  RecommendationsContextType | undefined
>(undefined);

interface RecommendationsProviderProps {
  children: React.ReactNode;
  currentMode?: string;
  refreshKey?: number | string;
  /** Pre-resolved session UUID from AsyncStorage — enables instant session resolution
   *  without waiting for the full loadUserSessions() network round-trip. */
  persistedSessionId?: string | null;
  /** ORCH-0444 INV-DEL-1: Called when the current collab session is detected as
   *  deleted/removed while the user is on the deck. Triggers solo mode switch. */
  onSessionLost?: () => void;
}

export const RecommendationsProvider: React.FC<
  RecommendationsProviderProps
> = ({
  children,
  currentMode: propCurrentMode = "solo",
  refreshKey: propRefreshKey,
  persistedSessionId: propPersistedSessionId = null,
  onSessionLost,
}) => {
  const [rawRecommendations, setRecommendations] = useState<Recommendation[]>([]);
  // #4969 — render boundary for the ended verdict (I-4969-ONE-ENDED-RULE).
  // Every card the deck accumulated (fresh, partial, restored, or kept on a
  // pipeline-error) passes the shared predicate before anything reads it, and
  // the clock ticks at the next card's END so a card that ends while on
  // screen leaves at its end. If the top card goes, the next card shows with
  // the normal transition; if none remain, the usual empty/error state shows.
  const [deckClockMs, setDeckClockMs] = useState(() => Date.now());
  const recommendations = useMemo(
    () => dropEndedDeckCards(rawRecommendations, Math.max(deckClockMs, Date.now())),
    [rawRecommendations, deckClockMs],
  );
  useEffect(() => {
    const delay = nextOfferingEndDelayMs(
      recommendations as unknown as OfferingCurrencyFacts[],
      Date.now(),
    );
    if (delay === null) return;
    const timer = setTimeout(() => setDeckClockMs(Date.now()), delay + 50);
    return () => clearTimeout(timer);
  }, [recommendations]);
  const [batchSeed, setBatchSeed] = useState(0);
  const [pinnedFxSnapshotId, setPinnedFxSnapshotId] = useState<string | undefined>();
  const [isModeTransitioning, setIsModeTransitioning] = useState(false);
  const [hasCompletedFetchForCurrentMode, setHasCompletedFetchForCurrentMode] =
    useState(false);
  const [isRefreshingAfterPrefChange, setIsRefreshingAfterPrefChange] = useState(false);
  const [hasMoreCards, setHasMoreCards] = useState(true);
  const [dismissedCards, setDismissedCards] = useState<Recommendation[]>([]);
  const [isExhausted, setIsExhausted] = useState(false);

  const prefetchFiredRef = useRef(false);
  // Session-scoped dedup: tracks all card IDs served in the current session.
  // Cleared on preference change and mode switch. Catches the prefetch race
  // condition where page 2 starts before page 1's impressions are committed.
  const sessionServedIdsRef = useRef<Set<string>>(new Set());
  const consecutiveSkipCountRef = useRef(0);
  // Note: `hasStartedRef` removed in ORCH-0490 Phase 2.1 along with the 20s
  // first-mount safety timer (see ORCH-0494 + I-DECK-EMPTY-IS-SERVER-VERDICT).
  // Accumulated cards from all pages (flat array, not per-batch)
  const accumulatedCardsRef = useRef<Recommendation[]>([]);
  // Guard: prevents stale batchSeed from firing a query during pref-change reset.
  // Set to false when reset starts, true after batchSeed has been confirmed 0.
  const [batchSeedReady, setBatchSeedReady] = useState(true);
  const currentMode = propCurrentMode;
  const refreshKey = propRefreshKey;
  const previousRefreshKeyRef = useRef(propRefreshKey);
  const currentCacheKeyRef = useRef<string | null>(null);
  const queryClient = useQueryClient();

  // ── ORCH-0490 Phase 2.3: Per-context deck state registry ──────────────
  // Holds one DeckState per (mode, sessionId) tuple. Mode/session toggle
  // swaps the active-context pointer instead of wiping state. Flag-gated;
  // when off, the legacy single-state path continues unchanged. See
  // `contexts/deckStateRegistry.ts` for the invariant contract.
  const registryRef = useRef<DeckStateRegistry | null>(null);
  if (registryRef.current === null) {
    registryRef.current = new DeckStateRegistry();
  }
  const registry = registryRef.current;

  // Expansion signal — true when the current deck change is a same-context
  // pref expansion (not a mode/session switch). Phase 2.3 sets to false on
  // context change and on non-superset deck arrival; SwipeableCards'
  // strict-superset check handles the EXPANSION case without needing this
  // flag. Phase 2.6 will wire this to true on collab realtime pref
  // propagation. Under flag-off this value is never read by consumers.
  const [isDeckExpandingWithinContext, setIsDeckExpandingWithinContext] =
    useState<boolean>(false);

  // ORCH-0490 Phase 2.3: declared here (hoisted from sync effect) so the
  // context-change detector below can reset it when the active context
  // changes. Previously lived inline beside the sync effect.
  const previousDeckIdsRef = useRef<string>('');

  // ── ORCH-0391 / #4265: Persisted deck key for instant cold-start render ─
  // Set by the cold-start snapshot restore (below, once the signed-in user is
  // known) and by the first-success persist. While location is still
  // resolving, useDeckCards reads the cache under this exact key, so the last
  // deck renders without waiting for GPS, preferences or the network.
  const [lastDeckKey, setLastDeckKey] = useState<readonly unknown[] | null>(null);
  const deckSnapshotRestoreStartedRef = useRef(false);
  // #4265: cards the user swiped or dismissed before this cold start (read
  // with the snapshot). Kept out of the solo deck for the whole session even
  // if the fresh deck arrives under a different key and SwipeableCards resets
  // its own swiped set. Fixed at restore time (never grows mid-session, so it
  // cannot break the superset check); cleared on preference change.
  const [coldStartExcludedIds, setColdStartExcludedIds] =
    useState<ReadonlySet<string> | null>(null);

  // Narrow selectors keep unrelated global-store writes out of this large provider.
  const user = useAppStore((state) => state.user);
  // Missing viewer preference is intentionally undefined. The server then
  // returns exact source money; this path must never silently choose USD.
  const explicitViewerCurrency = useAppStore((state) => {
    const currency = state.profile?.currency?.trim().toUpperCase();
    return currency && /^[A-Z]{3}$/.test(currency) ? currency : undefined;
  });

  // #4265: cold start — seed the last deck the user saw (same user, same
  // ~110 m location bucket, < 24 h old, minus every swiped/dismissed card)
  // into the cache under its production key. Solo only; reads AsyncStorage
  // only, never the network. Once per launch (shared across provider mounts).
  // The solo deck query waits for it — at most DECK_SNAPSHOT_RESTORE_GATE_MS —
  // so the snapshot is in the cache before the first fetch; if the gate times
  // out, fetchDeckKeepingSnapshot still merges the fresh deck behind it.
  const [deckSnapshotGateSettled, setDeckSnapshotGateSettled] = useState(false);
  useEffect(() => {
    if (currentMode !== "solo" || !user?.id) return;
    if (deckSnapshotRestoreStartedRef.current) return;
    deckSnapshotRestoreStartedRef.current = true;
    const startedAt = Date.now();
    const { promise, first } = restoreDeckSnapshotOnce(
      { userId: user.id, mode: "solo", refreshKey, now: startedAt },
      { queryClient, storage: AsyncStorage },
    );
    void promise.then((restored) => {
      if (restored.queryKey) {
        // The snapshot's key pinned this FX snapshot; restoring the pin keeps
        // the live key identical so the cache hit holds once params resolve.
        if (restored.fxSnapshotId) setPinnedFxSnapshotId(restored.fxSnapshotId);
        if (restored.excludedCardIds.length > 0) {
          setColdStartExcludedIds(new Set(restored.excludedCardIds));
        }
        setLastDeckKey(restored.queryKey);
      }
      if (__DEV__ && first) {
        console.log('[Deck] Cold-start snapshot', {
          restoredCards: restored.cardCount,
          skipped: restored.skipped,
          ms: Date.now() - startedAt,
        });
      }
    }).catch((error: unknown) => {
      console.warn(
        '[Deck] Cold-start snapshot restore failed',
        error instanceof Error ? error.message : String(error),
      );
    });
    void settleWithin(promise, DECK_SNAPSHOT_RESTORE_GATE_MS).then((outcome) => {
      if (__DEV__ && outcome === 'timeout') {
        console.warn('[Deck] Cold-start snapshot restore slower than the gate; deck fetch released');
      }
      setDeckSnapshotGateSettled(true);
    });
  }, [currentMode, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closed only while a solo, signed-in restore is pending (≤ 300 ms).
  const deckSnapshotGateOpen =
    currentMode !== "solo" || !user?.id || deckSnapshotGateSettled;

  // ── ORCH-0490 Phase 2.3: Logout / user-swap registry clear ──────────
  // Constitutional #6: logout must clear all private state. The registry
  // holds per-context DeckState in memory for the signed-in user; on user
  // change (logout → null, or rare user swap) we wipe all entries. Flag-
  // gated — under flag-off the registry is not populated and this is a
  // cheap no-op.
  const prevUserIdRef = useRef<string | null>(user?.id ?? null);
  useEffect(() => {
    if (!FEATURE_FLAG_PER_CONTEXT_DECK_STATE) return;
    const currentUserId = user?.id ?? null;
    if (prevUserIdRef.current !== currentUserId) {
      registry.clearAll();
      prevUserIdRef.current = currentUserId;
    }
  }, [user?.id, registry]);

  // Persist exhaustion state so "That's a Wrap" survives app restart.
  // Scoped per user+mode. Resets on preference change (refreshKey change).
  const exhaustionKey = `deck_exhausted_${user?.id}_${currentMode}`;
  // ORCH-0443: Guard prevents the AsyncStorage read from overriding a mode-change reset.
  // Set to true during mode transition, cleared after the read effect runs.
  const suppressExhaustionReadRef = useRef(false);
  useEffect(() => {
    if (suppressExhaustionReadRef.current) {
      suppressExhaustionReadRef.current = false;
      return;
    }
    AsyncStorage.getItem(exhaustionKey).then(val => {
      if (val === 'true') setIsExhausted(true);
    }).catch(() => {});
  }, [exhaustionKey]);
  useEffect(() => {
    AsyncStorage.setItem(exhaustionKey, isExhausted ? 'true' : 'false').catch(() => {});
  }, [isExhausted, exhaustionKey]);

  const cardsCache = useCardsCache();
  const {
    currentSession,
    isInSolo,
    availableSessions,
    loading: sessionsLoading,
  } = useSessionManagement();

  // Saved/scheduled cards are NOT excluded from the deck. They reappear
  // on preference refresh with "Saved" / "Scheduled" labels. Immediate
  // removal on save/schedule is handled by removedCards in SwipeableCards.

  // HF-003 fix: Load dismissed cards from AsyncStorage on mount / mode change.
  // Key is mode-specific so solo and collab dismissed cards don't cross-contaminate.
  useEffect(() => {
    if (!user?.id) return;
    const key = dismissedCardsStorageKey(user.id, currentMode);
    AsyncStorage.getItem(key).then(stored => {
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setDismissedCards(parsed);
          }
        } catch {}
      }
    }).catch(() => {});
  }, [user?.id, currentMode]);

  // ── Session Resolution ──────────────────────────────────────────────────
  // Priority: explicit/persisted UUID > mode-as-UUID > matching live/current
  // session > name lookup. Sheet-scoped collab providers pass the visible
  // session id as both persistedSessionId and currentMode; that explicit
  // owner must not be overridden by the ambient global currentSession, which
  // can still point at another chat while multiple collab surfaces exist.
  // The persisted UUID enables instant resolution on app reopen without waiting
  // for the full loadUserSessions() network round-trip (8 sequential queries).
  const resolvedSessionId = React.useMemo(() => {
    if (currentMode === "solo") return null;
    // Use the UUID persisted alongside the mode name in AsyncStorage, or
    // supplied directly by CollabDeckSheet's session-scoped provider.
    if (propPersistedSessionId && UUID_REGEX.test(propPersistedSessionId)) {
      return propPersistedSessionId;
    }
    if (UUID_REGEX.test(currentMode)) return currentMode;
    if (
      currentSession?.id &&
      (currentSession.id === currentMode || currentSession.name === currentMode)
    ) {
      return currentSession.id;
    }
    const session = availableSessions.find(
      (s) => s.id === currentMode || s.name === currentMode
    );
    return session?.id || null;
  }, [currentMode, currentSession, propPersistedSessionId, availableSessions]);

  const [hasTimedOutWaitingForSession, setHasTimedOutWaitingForSession] =
    useState(false);

  useEffect(() => {
    if (currentMode !== "solo" && !resolvedSessionId && sessionsLoading) {
      const timer = setTimeout(() => {
        console.warn(
          "Timed out waiting for session resolution for:",
          currentMode
        );
        setHasTimedOutWaitingForSession(true);
      }, 5000);
      return () => clearTimeout(timer);
    } else {
      setHasTimedOutWaitingForSession(false);
    }
  }, [currentMode, resolvedSessionId, sessionsLoading]);

  const isWaitingForSessionResolution =
    currentMode !== "solo" &&
    !resolvedSessionId &&
    sessionsLoading &&
    !hasTimedOutWaitingForSession;

  // ── Collaboration mode flag ──
  const isCollaborationMode: boolean = Boolean(
    currentMode !== "solo" && resolvedSessionId
  );
  const isSoloMode = currentMode === "solo";

  // ── ORCH-0490 Phase 2.3: Current DeckContext ─────────────────────────
  // Derived from mode + resolvedSessionId. Drives registry lookups, query
  // key mode discriminant, and the context-change detection effect below.
  // Collab with no resolved session (still loading) falls back to solo —
  // the useDeckCards hooks gate on `enabled` to avoid fetching in that
  // transitional state.
  const currentContext: DeckContext = useMemo(() => {
    if (currentMode === "solo" || !resolvedSessionId) {
      return { kind: "solo" };
    }
    return { kind: "collab", sessionId: resolvedSessionId };
  }, [currentMode, resolvedSessionId]);
  const currentContextKey = deckContextKey(currentContext);

  // ── ORCH-0490 Phase 2.3: Context-change detector ─────────────────────
  // Swaps the registry's active-context pointer AND saves-then-restores
  // accumulated state across contexts. Flow on toggle:
  //   1. Capture current ref state into the OLD context's DeckState record.
  //   2. Flip the registry's active-context pointer.
  //   3. Read the NEW context's DeckState and restore refs + recommendations.
  //      If the new context has never been visited, the factory returns a
  //      fresh empty DeckState → refs reset + setRecommendations([]) → the
  //      new context's useDeckCards hook fetches.
  //   4. Clear expansion signal — context actually changed, not a same-
  //      context pref expansion. SwipeableCards may reset (or restore from
  //      its own per-mode AsyncStorage under the existing pattern).
  //
  // Flag-off: effect is a full no-op; legacy mode-transition handler wipes
  //   state as before.
  const prevContextKeyRef = useRef<string>(currentContextKey);
  const prevContextRef = useRef<DeckContext>(currentContext);
  useEffect(() => {
    if (!FEATURE_FLAG_PER_CONTEXT_DECK_STATE) return;
    if (prevContextKeyRef.current !== currentContextKey) {
      // 1. Save current ref state into OLD context.
      const oldCtx = prevContextRef.current;
      const oldState = registry.get(oldCtx);
      oldState.accumulatedCards = accumulatedCardsRef.current;
      oldState.servedIds = new Set(sessionServedIdsRef.current);
      oldState.batchSeed = batchSeed;
      oldState.isExhausted = isExhausted;

      // 2. Swap active context.
      registry.setActiveContext(currentContext);

      // 3. Restore new context from registry (lazy-creates empty if first visit).
      const newState = registry.get(currentContext);
      accumulatedCardsRef.current = newState.accumulatedCards;
      sessionServedIdsRef.current = new Set(newState.servedIds);
      // Reset previousDeckIdsRef so the sync effect re-processes deckCards
      // for the new context rather than skipping because the string matches.
      previousDeckIdsRef.current = '';
      setRecommendations(newState.accumulatedCards);

      // 4. Expansion signal off — genuine context change.
      setIsDeckExpandingWithinContext(false);

      prevContextKeyRef.current = currentContextKey;
      prevContextRef.current = currentContext;
    }
  }, [currentContextKey, currentContext, registry, batchSeed, isExhausted]);

  // ORCH-0443: Use isCollaborationMode instead of isInSolo from useSessionManagement.
  // isInSolo is never set to false because switchToCollaborative is not called
  // from the pill-bar select handler. isCollaborationMode derives from currentMode
  // which IS set correctly.
  const isBoardSession = isCollaborationMode;

  const boardSessionResult = useBoardSession(
    isBoardSession ? resolvedSessionId ?? undefined : undefined
  );
  const boardPreferences = boardSessionResult?.preferences || null;

  // Read all participants' prefs from board session
  const allParticipantPrefs = boardSessionResult?.allParticipantPreferences ?? null;

  // ── Location & Preferences ──────────────────────────────────────────────
  const {
    data: userLocationData,
    isLoading: isLoadingLocation,
    error: locationError,
  } = useUserLocation(user?.id, currentMode);

  const userLocation: { lat: number; lng: number } | null = useMemo(
    () => userLocationData
      ? { lat: userLocationData.lat, lng: userLocationData.lng }
      : null,
    [userLocationData?.lat, userLocationData?.lng]
  );

  const { data: userPrefs, isLoading: isLoadingPreferences } =
    useUserPreferences(user?.id);

  // ── Stabilize deck params — only compute once preferences are known or timed out
  const stableDeckParams = useMemo(() => {
    // ORCH-0699: Toggle gate. ORCH-0434 added intent_toggle/category_toggle
    // columns + persisted them on save, but never plumbed them through to the
    // deck consumer — so flipping a toggle was decorative for weeks (the bool
    // was written to DB and React Query cache but no read-site honored it).
    // The gate MUST live at this layer because the query key downstream is
    // built from these arrays (useDeckCards.buildDeckQueryKey hashes raw
    // categories + intents) — empty effective arrays change the key value
    // and trigger React Query refetch automatically. No manual invalidation.
    // DO NOT remove without first plumbing toggle bools through useDeckCards
    // interface + buildDeckQueryKey + deckService wire payload. See
    // INVESTIGATION_ORCH-0699 + SPEC_ORCH-0699 for full chain.
    //
    // Defensive normalization: converts any display names to slugs, drops invalids.
    // Prevents corrupted DB data from reaching the deck. See ORCH-0346.
    const rawCats = userPrefs?.categories ?? [];
    const cats = rawCats.length > 0 ? normalizeCategoryArray(rawCats) : [];
    const ints = userPrefs?.intents ?? [];

    // ORCH-0699: defensive `?? true` because `userPrefs` itself can be undefined
    // during initial load; toggle columns are NOT NULL DEFAULT true at the schema
    // level so they're always present once userPrefs is defined.
    const intentToggle = userPrefs?.intent_toggle ?? true;
    const categoryToggle = userPrefs?.category_toggle ?? true;

    const effectiveCats = categoryToggle ? cats : [];
    const effectiveInts = intentToggle ? ints : [];

    // Still loading and nothing to show yet — wait for preferences to settle.
    // ORCH-0699: use effective arrays so a user with toggle-off + populated pills
    // still passes the guard (cache is hydrated, just gated).
    if (effectiveCats.length === 0 && effectiveInts.length === 0 && isLoadingPreferences) return null;

    // Determine categories: respect the user's explicit selection.
    // Default categories ONLY apply when preferences genuinely have no signal at all
    // (no categories AND no intents) — i.e. a brand-new user or a network failure.
    // When the user has intents but zero categories, that's an intentional choice
    // ("show me only curated experiences") — empty categories must stay empty.
    // ORCH-0699 OQ-1(a): hasAnySignal computed from EFFECTIVE arrays so the
    // both-toggles-off corrupted-cold-start path falls back to defaults instead
    // of producing a blank deck (in-sheet validation at PreferencesSheet.tsx:695
    // prevents this state via the UI; this is defense-in-depth for cache hydration).
    const hasAnySignal = effectiveCats.length > 0 || effectiveInts.length > 0;
    return {
      categories: effectiveCats.length > 0
        ? effectiveCats
        : hasAnySignal
          ? []                                      // user chose intents only — respect that
          : ["nature", "drinks_and_music", "icebreakers"],     // true empty state — sensible default
      intents: effectiveInts,
    };
  }, [
    // Use JSON.stringify to prevent array-reference changes from causing recomputation
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(userPrefs?.categories ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(userPrefs?.intents ?? []),
    userPrefs?.intent_toggle,
    userPrefs?.category_toggle,
    isLoadingPreferences,
  ]);

  // ── ORCH-0909: collab positional cursor ────────────────────────────────
  // Server state is authoritative. Each accepted participant has a
  // session_participants.current_position cursor; every swipe asks the edge
  // function for the next card at current_position + 1.
  const [currentPosition, setCurrentPosition] = useState(0);
  const currentSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isCollaborationMode) return;
    const sessionRow = boardSessionResult?.session;
    if (!sessionRow || !resolvedSessionId || !user?.id) return;
    if (sessionRow.id !== resolvedSessionId) {
      if (__DEV__) {
        console.warn('[RecommendationsContext] Ignoring foreign board session row for collab cursor', {
          resolvedSessionId,
          rowSessionId: sessionRow.id,
        });
      }
      return;
    }
    const participants = Array.isArray(sessionRow.participants) ? sessionRow.participants : [];
    const me = participants.find((p: any) => p.user_id === user.id);
    const serverPosition = Number(me?.current_position ?? 0);

    if (currentSessionRef.current !== resolvedSessionId) {
      currentSessionRef.current = resolvedSessionId;
      accumulatedCardsRef.current = [];
      sessionServedIdsRef.current = new Set();
      setRecommendations([]);
      setIsExhausted(false);
    }

    setCurrentPosition(serverPosition);
  }, [isCollaborationMode, boardSessionResult?.session, boardSessionResult?.session?.participants, resolvedSessionId, user?.id]);

  // ── ORCH-0909: collab deck params (server-aggregated) ─────────────────
  // Client-side aggregation remains retired. The collab fetch sends ONLY
  // { session_id, current_position } to discover-cards; SQL aggregation
  // happens server-side in pg_aggregate_collab_prefs.
  const collabDeckParams = useMemo(() => {
    const sessionRow = boardSessionResult?.session;
    if (!isCollaborationMode || !sessionRow || !resolvedSessionId) return null;
    if (sessionRow.id !== resolvedSessionId) {
      if (__DEV__) {
        console.warn('[RecommendationsContext] Ignoring foreign board session row for collab deck params', {
          resolvedSessionId,
          rowSessionId: sessionRow.id,
        });
      }
      return null;
    }
    return {
      sessionId: resolvedSessionId,
      currentPosition,
      deckParamsHash: sessionRow.deck_params_hash ?? null,
    };
  }, [isCollaborationMode, boardSessionResult?.session, resolvedSessionId, currentPosition]);

  // ── Solo Deck Hook (existing useDeckCards, only for solo mode) ────────
  // ORCH-0902 CR-7: collab no longer reads collabDeckParams.location (the
  // shape changed to {sessionId, currentPosition, deckParamsHash}). For collab,
  // server reads location from session state via pg_aggregate_collab_prefs;
  // the activeDeckLocation here only matters for the (dead) legacyDeck path
  // and as a not-null gate signal for solo. Falling back to userLocation
  // keeps the gate semantics intact.
  const activeDeckParams = isSoloMode ? stableDeckParams : collabDeckParams;
  const activeDeckLocation = userLocation;

  // ── Guard: defer deck query until params are stable for 1 tick ──────
  // During mode transitions, activeDeckParams can flicker null → value → same value
  // across successive renders. Each flicker creates a different React Query key,
  // causing duplicate fetchDeck calls. This ref ensures useDeckCards only enables
  // AFTER the params have been non-null for at least one render cycle.
  const deckParamsStableRef = useRef(false);
  const prevDeckParamsRef = useRef<string | null>(null);

  // ORCH-0902 CR-7: activeDeckParams now has two shapes:
  //   solo  → { categories, intents, ... } from stableDeckParams
  //   collab → { sessionId, currentPosition, deckParamsHash } from new memo
  // Stability key partitions accordingly — solo uses categories/intents,
  // collab uses (sessionId, currentPosition) as the fingerprint.
  const currentParamsKey = activeDeckParams
    ? isSoloMode
      ? JSON.stringify([
          (activeDeckParams as { categories?: string[] }).categories ?? [],
          (activeDeckParams as { intents?: string[] }).intents ?? [],
        ])
      : JSON.stringify([
          (activeDeckParams as { sessionId?: string }).sessionId,
          (activeDeckParams as { currentPosition?: number }).currentPosition,
        ])
    : null;

  useEffect(() => {
    if (currentParamsKey !== null && currentParamsKey === prevDeckParamsRef.current) {
      // Params settled — same value two renders in a row
      deckParamsStableRef.current = true;
    } else {
      // Params changed or still null — not yet stable
      deckParamsStableRef.current = false;
    }
    prevDeckParamsRef.current = currentParamsKey;
  });

  const isDeckParamsStable = deckParamsStableRef.current || (
    // First load fast path: if params are available and we're not mid-transition, allow immediately
    activeDeckParams !== null && !isModeTransitioning
  );

  // ── Mode-aware preference resolution ────────────────────────────────
  // In solo mode: read from userPrefs (current user's DB preferences).
  // ORCH-0902 CR-7: in collab mode, none of these flow to the server anymore
  // (discover-cards reads everything from session state via
  // pg_aggregate_collab_prefs). The values below only feed the (dead) legacy
  // hook and the flag-on solo hook for cache-warming. We default to user
  // prefs in collab mode so the solo cache stays consistent with the user's
  // own choices when they toggle back to solo.

  const effectiveTravelMode = userPrefs?.travel_mode ?? 'walking';

  const effectiveTravelConstraintValue = userPrefs?.travel_constraint_value ?? 30;

  const effectiveDatetimePref = userPrefs?.datetime_pref ?? undefined;

  const effectiveDateOption = userPrefs?.date_option ?? 'today';

  // ── ORCH-0490 Phase 2.3: Parallel deck hooks (flag-on) + legacy hook (flag-off) ──
  //
  // Three hook calls total. Exactly one pair is actively fetching at any time:
  //   - Flag-on + solo mode  → flag-solo active, flag-collab disabled, legacy disabled
  //   - Flag-on + collab     → flag-solo may be cached-alive (registry.has), flag-collab active, legacy disabled
  //   - Flag-off             → legacy active, flag-solo + flag-collab both disabled
  //
  // React Query does not fetch disabled queries; the disabled hook calls are
  // effectively free. The flag-on solo hook is kept `enabled` when the user
  // is in a collab session but has ever visited solo — so the cached solo
  // entry survives toggle-back at zero latency. (`registry.has` check.)
  //
  // Spec §3 Phase 2.3 items 3 + 5. Kill switch: flip FEATURE_FLAG_PER_CONTEXT_DECK_STATE
  // to false → legacy path runs verbatim pre-2.3.

  // Legacy hook — flag-off path. Preserves pre-2.3 unified solo+collab behavior.
  // [TRANSITIONAL] deletable on flag exit condition per featureFlags.ts.
  // ORCH-0902 CR-7: under FEATURE_FLAG_PER_CONTEXT_DECK_STATE=true (current
  // production), this hook never runs. The collab-only fields below are
  // stubbed to safe defaults — they would only matter if the flag flipped
  // false for emergency rollback, in which case the legacy aggregation path
  // is broken anyway (aggregateCollabPrefs now throws). See deprecation stub
  // at app-mobile/src/utils/sessionPrefsUtils.ts.
  const legacyDeck = useDeckCards({
    location: activeDeckLocation,
    categories: isSoloMode ? (stableDeckParams?.categories ?? []) : [],
    intents: isSoloMode ? (stableDeckParams?.intents ?? []) : [],
    travelMode: effectiveTravelMode,
    travelConstraintType: 'time' as const,
    travelConstraintValue: effectiveTravelConstraintValue,
    datetimePref: effectiveDatetimePref,
    dateOption: effectiveDateOption,
    batchSeed,
    enabled: !FEATURE_FLAG_PER_CONTEXT_DECK_STATE &&
      isSoloMode &&  // ORCH-0902 CR-7: legacy path is solo-only now
      !!activeDeckLocation &&
      activeDeckParams !== null &&
      isDeckParamsStable &&
      !isWaitingForSessionResolution &&
      batchSeedReady &&
      deckSnapshotGateOpen,
    excludeCardIds: [],
    lastKnownQueryKey: lastDeckKey,
    displayCurrency: explicitViewerCurrency,
    fxSnapshotId: pinnedFxSnapshotId,
    // No `mode` field — legacy key shape.
  });

  // Flag-on SOLO hook. Always enabled when solo is active OR when the
  // registry has a solo entry (means user previously visited solo and we
  // want the cache warm for instant toggle-back).
  const flagSoloDeck = useDeckCards({
    mode: 'solo',
    // #4265: until preferences resolve the live key cannot be built, so keep
    // the key on the persisted cold-start key (lastKnownQueryKey) instead of
    // an interim location-only key that can never hold data.
    location: isSoloMode && stableDeckParams !== null ? userLocation : null,
    categories: isSoloMode ? (stableDeckParams?.categories ?? []) : [],
    intents: isSoloMode ? (stableDeckParams?.intents ?? []) : [],
    travelMode: userPrefs?.travel_mode ?? 'walking',
    travelConstraintType: 'time' as const,
    travelConstraintValue: userPrefs?.travel_constraint_value ?? 30,
    datetimePref: userPrefs?.datetime_pref ?? undefined,
    dateOption: userPrefs?.date_option ?? 'today',
    batchSeed,
    enabled: FEATURE_FLAG_PER_CONTEXT_DECK_STATE &&
      isSoloMode &&
      !!userLocation &&
      stableDeckParams !== null &&
      isDeckParamsStable &&
      batchSeedReady &&
      deckSnapshotGateOpen, // #4265: the local snapshot restore goes first (≤ 300 ms)
    excludeCardIds: [],
    lastKnownQueryKey: isSoloMode ? lastDeckKey : null,
    displayCurrency: explicitViewerCurrency,
    fxSnapshotId: pinnedFxSnapshotId,
  });

  // ORCH-0909: flag-on COLLAB hook — slim positional contract.
  // Sends ONLY { mode, sessionId, currentPosition } to useDeckCards. All other
  // params (location/categories/intents/travelMode/etc.) were retired by
  // CR-7 — the server reads them from session state via the new SQL
  // aggregation function. The query key partitions per (sessionId,
  // currentPosition) so each swipe pulls the next shared position.
  const flagCollabDeck = useDeckCards({
    mode: 'collab',
    sessionId: collabDeckParams?.sessionId,
    currentPosition: collabDeckParams?.currentPosition ?? 0,
    // The fields below are required by the legacy UseDeckCardsParams shape
    // but ignored by the collab branch in buildDeckQueryKey + the collab
    // branch in deckService.fetchDeck. Safe defaults.
    location: null,
    categories: [],
    intents: [],
    travelMode: 'walking',
    travelConstraintType: 'time' as const,
    travelConstraintValue: 30,
    dateOption: 'today',
    batchSeed,
    enabled: FEATURE_FLAG_PER_CONTEXT_DECK_STATE &&
      isCollaborationMode &&
      !!collabDeckParams &&
      !isWaitingForSessionResolution &&
      isDeckParamsStable &&
      batchSeedReady,
    excludeCardIds: [],
  });

  // Active-deck selection: one flag branch, one mode branch within the flag-on.
  const activeDeck = FEATURE_FLAG_PER_CONTEXT_DECK_STATE
    ? (isSoloMode ? flagSoloDeck : flagCollabDeck)
    : legacyDeck;

  // Alias to the existing identifier names so downstream consumers (effects,
  // memos, context value) don't need to change. Phase 2.3's scope is
  // architectural plumbing — renaming would multiply the diff with no user
  // benefit. Cleanup commit post-flag-exit will collapse these.
  const soloDeckCards = activeDeck.cards;
  const soloDeckMode = activeDeck.deckMode;
  const soloActivePills = activeDeck.activePills;
  const isSoloDeckLoading = activeDeck.isLoading;
  const isSoloDeckFetching = activeDeck.isFetching;
  const isSoloDeckPlaceholder = activeDeck.isPlaceholderData;
  const isSoloDeckBatchLoaded = activeDeck.isFullBatchLoaded;
  const soloDeckHasMore = activeDeck.hasMore;
  const soloDeckError = activeDeck.error;
  const soloServerPath = activeDeck.serverPath;
  const collabDeadEndPayload = activeDeck.collabDeadEndPayload;
  // ORCH-0677 RC-2: when curated-only deck returns 0 cards, this carries the
  // server's verdict so the EMPTY branch can fire instead of stuck-loading.
  // Applies to both solo and collab — both flow through useDeckCards.
  const soloCuratedEmptyReason = activeDeck.curatedEmptyReason;

  // Page one chooses the snapshot. Every later page, cache key, and prefetch
  // echoes that immutable ID so membership and displayed conversion cannot
  // drift if rates rotate mid-session.
  useEffect(() => {
    if (
      isSoloMode &&
      activeDeck.fxSnapshotId &&
      activeDeck.fxSnapshotId !== pinnedFxSnapshotId
    ) {
      setPinnedFxSnapshotId(activeDeck.fxSnapshotId);
    }
  }, [activeDeck.fxSnapshotId, isSoloMode, pinnedFxSnapshotId]);

  // ── ORCH-0391: Persist deck key + location on first successful solo load ──
  // Enables instant cold-start render on next app open (if location matches).
  // #4265: a deck seeded from the cold-start snapshot is not a fresh first
  // page; persist only once the fetched (merged) deck has arrived.
  const isActiveDeckRestored = isRestoredDeckSnapshot(activeDeck.response);
  const deckPersistFiredRef = useRef(false);
  useEffect(() => {
    if (
      soloDeckCards.length > 0 &&
      activeDeckLocation &&
      activeDeckParams &&
      activeDeck.response &&
      !isActiveDeckRestored &&
      !isSoloDeckPlaceholder &&
      isSoloMode &&
      !deckPersistFiredRef.current
    ) {
      deckPersistFiredRef.current = true;
      const soloParams = stableDeckParams;
      void persistFirstDeckPageController({
        ...(FEATURE_FLAG_PER_CONTEXT_DECK_STATE
          ? { mode: 'solo' as const }
          : {}),
        location: activeDeckLocation,
        categories: soloParams?.categories ?? [],
        intents: soloParams?.intents ?? [],
        travelMode: effectiveTravelMode,
        travelConstraintType: 'time',
        travelConstraintValue: effectiveTravelConstraintValue,
        datetimePref: effectiveDatetimePref,
        dateOption: effectiveDateOption,
        batchSeed,
        excludeCardIds: [],
        displayCurrency: explicitViewerCurrency,
        fxSnapshotId: activeDeck.fxSnapshotId ?? pinnedFxSnapshotId,
        response: activeDeck.response,
        userId: user?.id ?? null,
        now: Date.now(),
      }, {
        queryClient,
        storage: AsyncStorage,
      }).then((persistedKey) => {
        setLastDeckKey(persistedKey);
        if (__DEV__) {
          console.log('[Deck] Persisted deck key + location for cold-start cache');
        }
      }).catch((error: unknown) => {
        console.warn(
          '[Deck] Failed to persist first deck page',
          error instanceof Error ? error.message : String(error),
        );
      });
    }
  }, [soloDeckCards.length, activeDeckLocation?.lat, activeDeckLocation?.lng, isSoloMode, isActiveDeckRestored, isSoloDeckPlaceholder]); // eslint-disable-line react-hooks/exhaustive-deps

  // ORCH-0446: useSessionDeck DELETED. Collab deck now uses useDeckCards (above)
  // with aggregated params from collabDeckParams. Same code path as solo.
  // No server middleman. No session_decks cache. No generate-session-deck edge function.

  // ── ORCH-0446: Unified deck output — both modes use useDeckCards ─────
  // No branching needed. Solo and collab use the same hook with different params.
  // #4265: same swiped/dismissed exclusion the cold-start snapshot applied
  // (Constitution 13) — filtered at serving, the cache key stays the server's.
  const deckCards = useMemo(
    () =>
      isSoloMode && coldStartExcludedIds && coldStartExcludedIds.size > 0
        ? soloDeckCards.filter((card) => !coldStartExcludedIds.has(card.id))
        : soloDeckCards,
    [isSoloMode, coldStartExcludedIds, soloDeckCards],
  );
  const deckMode = soloDeckMode;
  const activePills = soloActivePills;
  const isDeckLoading = isSoloDeckLoading;
  const isDeckFetching = isSoloDeckFetching;
  // ORCH-0446: Both solo and collab use useDeckCards now. No branching needed.
  const isDeckBatchLoaded = isSoloDeckBatchLoaded;
  const deckHasMore = soloDeckHasMore;
  // ORCH-0451: true when deckCards comes from placeholderData (stale, from a previous
  // query key). Must not be synced to recommendations — would show the user old cards.
  const isDeckPlaceholder = isSoloDeckPlaceholder;

  // batchSeed race guard: re-enable queries once batchSeed has settled to 0
  useEffect(() => {
    if (!batchSeedReady && batchSeed === 0) {
      setBatchSeedReady(true);
    }
  }, [batchSeed, batchSeedReady]);

  // Safety timeout: if batchSeedReady stays false for 3s, force it true.
  // Prevents permanent deck freeze if the reset effect doesn't fire.
  //
  // ORCH-0490 Phase 2.1 audit (OBS-0A-1): this timer does NOT contribute to the
  // ORCH-0494 false-EMPTY race. It unblocks `useDeckCards`'s `enabled` gate —
  // it does NOT set `hasCompletedFetchForCurrentMode` and does NOT set
  // `recommendations=[]`. When it fires, the deck query starts fetching; EMPTY
  // renders only if the server genuinely returns zero cards (real server
  // verdict). Safe to keep as a freeze prevention guard. Kept.
  useEffect(() => {
    if (batchSeedReady) return;
    const timer = setTimeout(() => {
      console.warn('[RecommendationsContext] batchSeedReady safety timeout — forcing true after 3s');
      setBatchSeedReady(true);
    }, 3000);
    return () => clearTimeout(timer);
  }, [batchSeedReady]);

  // ── Dismissed card callbacks ─────────────────────────────────────────────
  const addDismissedCard = useCallback((card: Recommendation) => {
    setDismissedCards(prev => {
      const updated = [...prev, card];
      // HF-003 fix: persist to AsyncStorage (mode-specific key)
      if (user?.id) {
        AsyncStorage.setItem(
          dismissedCardsStorageKey(user.id, currentMode),
          JSON.stringify(updated)
        ).catch(() => {});
      }
      return updated;
    });
  }, [user?.id, currentMode]);

  const clearDismissedCards = useCallback(() => {
    setDismissedCards([]);
  }, []);

  const removeDismissedCard = useCallback((card: Recommendation) => {
    setDismissedCards((prev) => prev.filter((c) => c.id !== card.id));
  }, []);

  const addCardToFront = useCallback((card: Recommendation) => {
    setRecommendations((prev) => [card, ...prev.filter((c) => c.id !== card.id)]);
  }, []);

  // ── Sync hasMore and exhaustion from deck hook ──────────────────────────
  useEffect(() => {
    setHasMoreCards(deckHasMore);
    // ORCH-0469 / ORCH-0472: "Exhausted" requires the user to have actually been
    // served cards in this pref session. An empty first page (batchSeed === 0 with
    // no accumulated cards) is EMPTY, not EXHAUSTED. Without this gate, any
    // category that returns zero server results on entry is mislabelled as
    // "You've seen everything available" — a lie.
    const userHasBeenServedCards = batchSeed > 0 || accumulatedCardsRef.current.length > 0;
    const hasExplicitCollabDeadEnd =
      !isCollaborationMode || soloCuratedEmptyReason !== undefined || soloServerPath === 'pool-empty';
    if (
      userHasBeenServedCards &&
      deckCards.length === 0 &&
      !deckHasMore &&
      isDeckBatchLoaded &&
      !isDeckFetching &&
      !isModeTransitioning &&
      !isRefreshingAfterPrefChange &&  // ORCH-0451: guard now effective — flag no longer prematurely cleared
      hasExplicitCollabDeadEnd
    ) {
      setIsExhausted(true);
    }
  }, [deckHasMore, deckCards.length, isDeckBatchLoaded, isDeckFetching, isModeTransitioning, isRefreshingAfterPrefChange, batchSeed, isCollaborationMode, soloCuratedEmptyReason, soloServerPath]);

  // Reset prefetchFiredRef when batchSeed changes
  useEffect(() => {
    prefetchFiredRef.current = false;
  }, [batchSeed]);

  // ── Refresh Key Handler ─────────────────────────────────────────────────
  // When preferences change (refreshKey increments), reset state.
  // The query key change from updated categories/intents handles refetching automatically.
  // ORCH-0431 + ORCH-0451: This reset set MUST mirror the mode transition handler (~line 838).
  // Both represent "old deck invalid, new fetch needed." VERIFIED PARITY:
  // - setBatchSeed(0)             ✓ both
  // - setIsExhausted(false)       ✓ both
  // - setHasCompletedFetch(false) ✓ both
  // - setRecommendations(EMPTY)   ✓ pref-change only (mode transition relies on sync)
  // - previousDeckIdsRef = ''     ✓ both (ORCH-0451 fix)
  // - accumulatedCardsRef = []    ✓ both
  // - sessionServedIdsRef.clear() ✓ both
  // - AsyncStorage exhaustion rm  ✓ both
  // If you add a reset to one, ADD IT TO THE OTHER.
  useEffect(() => {
    if (previousRefreshKeyRef.current !== undefined && previousRefreshKeyRef.current !== refreshKey) {
      // Reset page to 0 — the query key change from new params will
      // naturally trigger a refetch. No need to manually invalidate.
      setBatchSeedReady(false); // Block queries until batchSeed is confirmed 0
      setBatchSeed(0);
      setPinnedFxSnapshotId(undefined);
      setColdStartExcludedIds(null);
      deckPersistFiredRef.current = false;
      setIsExhausted(false);
      setHasCompletedFetchForCurrentMode(false);
      setRecommendations(EMPTY_CARDS);
      setHasMoreCards(true);
      setIsRefreshingAfterPrefChange(isCollaborationMode ? false : true);
      setDismissedCards([]);
      accumulatedCardsRef.current = [];
      // HF-003 fix: clear dismissed cards from AsyncStorage on preference change
      if (user?.id) {
        AsyncStorage.removeItem(dismissedCardsStorageKey(user.id, currentMode)).catch(() => {});
        // ORCH-0451: Clear persisted exhaustion state on preference change.
        // Without this, a cold-start AsyncStorage read of deck_exhausted_* can
        // re-set isExhausted=true AFTER the refresh handler cleared it, causing
        // "You've seen everything" to flash for preferences the user just set.
        AsyncStorage.removeItem(`deck_exhausted_${user.id}_${currentMode}`).catch(() => {});
      }
      sessionServedIdsRef.current.clear();
      consecutiveSkipCountRef.current = 0;
      // ORCH-0451: Reset dedup guard so stale placeholder cards from the old query
      // key don't pass the "new data" check. Mirrors mode transition handler.
      previousDeckIdsRef.current = '';
      // DO NOT call queryClient.invalidateQueries — the query key change
      // from updated categories/intents handles refetching automatically

      // ORCH-0446B: In collab mode, re-read session from DB so this instance's
      // allParticipantPreferences updates with the new prefs. Without this,
      // collabDeckParams stays stale (PreferencesSheet uses a separate useBoardSession).
      if (isCollaborationMode && resolvedSessionId) {
        boardSessionResult.loadSession(resolvedSessionId);
      }
    }
    previousRefreshKeyRef.current = refreshKey;
  }, [refreshKey, user?.id]);

  // ── Clear isRefreshingAfterPrefChange once NEW deck data arrives ─────────
  // ORCH-0444: The old check (isDeckBatchLoaded && !isDeckFetching) could be
  // satisfied by stale React Query cache state before the new fetch completed.
  // This caused premature completion → EXHAUSTED flash → "You've seen everything"
  // while new cards were still loading. Now we wait until cards actually arrive
  // OR batchSeedReady confirms the new query cycle has fully settled.
  useEffect(() => {
    if (!isRefreshingAfterPrefChange) return;
    // ORCH-0451: Don't clear the flag while data is still placeholder.
    // Real data hasn't arrived yet — the skeleton must keep showing.
    if (isDeckPlaceholder) return;
    // New cards have arrived (from real fetch, not placeholder) — safe to clear
    if (recommendations.length > 0) {
      setIsRefreshingAfterPrefChange(false);
      return;
    }
    // No cards, but new fetch cycle has genuinely completed (not stale cache)
    // batchSeedReady gates the new query; once it + isDeckBatchLoaded are both true
    // AND isDeckFetching is false, the new fetch is truly done with 0 results.
    if (batchSeedReady && isDeckBatchLoaded && !isDeckFetching) {
      setIsRefreshingAfterPrefChange(false);
    }
  }, [isRefreshingAfterPrefChange, recommendations.length, batchSeedReady, isDeckBatchLoaded, isDeckFetching, isDeckPlaceholder]);

  // Pref refresh safety timeout REMOVED — state machine handles this:
  // pref change → INITIAL_LOADING → query resolves → LOADED/EMPTY.
  // The settle effect above (isDeckBatchLoaded && !isDeckFetching) clears the flag.

  // ORCH-0490 Phase 2.1 + ORCH-0494: The 20-second first-mount safety timer was
  // REMOVED here. It force-set `hasCompletedFetchForCurrentMode=true` before real
  // cards arrived, producing false EMPTY renders during in-flight preference-change
  // fetches. EMPTY is now server-verdict-only per I-DECK-EMPTY-IS-SERVER-VERDICT —
  // the EMPTY branch in deckUIState requires either (a) serverPath==='pool-empty'
  // or (b) the final paginated batch resolved with zero cards. No timer shortcut.
  // Edge case the old timer protected (GPS never resolves, no device location) is
  // now handled gracefully: deck stays in INITIAL_LOADING indefinitely and the
  // user sees the location permission prompt / location resolution UX flow.

  // (Batch history and navigation removed — cards accumulate in flat array)

  // ── Pre-fetch next page when 8 or fewer cards remain ─────────────────
  // ORCH-0902 CR-1: collab v2 returns the FULL deck atomically (no
  // pagination), so this prefetch path is SOLO-only now. Collab early-returns.
  const handleDeckCardProgress = useCallback((currentIndex: number, total: number) => {
    if (!activeDeckParams) return;
    if (isCollaborationMode) {
      // ORCH-0909: collab fetches one positional card per swipe. Advancing
      // the local cursor changes the React Query key and pulls the next
      // shared position; the edge function also persists this cursor.
      setCurrentPosition((prev) => prev + 1);
      return;
    }
    if (!activeDeckLocation) return;
    const remainingCards = total - currentIndex - 1;

    // When 8 or fewer cards remain, prefetch next page (once per page)
    if (remainingCards <= 8 && !prefetchFiredRef.current && hasMoreCards) {
      prefetchFiredRef.current = true;
      const nextSeed = batchSeed + 1;

      // Auto-increment page counter — the prefetched data will be picked up
      // by the deck cards sync effect and appended to recommendations.
      setBatchSeed(nextSeed);

      // ORCH-0902 CR-7: solo-only prefetch. Read solo params directly from
      // stableDeckParams (the typed source) rather than the union-typed
      // activeDeckParams to satisfy TypeScript.
      const soloParams = stableDeckParams;
      const prefetchCategories = soloParams?.categories ?? [];
      const prefetchIntents = soloParams?.intents ?? [];
      const prefetchTravelMode = userPrefs?.travel_mode ?? 'walking';
      const prefetchConstraintType = 'time' as const;
      const prefetchConstraintValue = userPrefs?.travel_constraint_value ?? 30;
      const prefetchDateOption = userPrefs?.date_option ?? 'today';
      const rawDatetimePref = userPrefs?.datetime_pref;
      // Normalize to ISO string to match useDeckCards query key format
      const prefetchDatetimePref = rawDatetimePref
        ? normalizeDateTime(rawDatetimePref)
        : undefined;

      void prefetchDeckPageController({
        ...(FEATURE_FLAG_PER_CONTEXT_DECK_STATE
          ? { mode: 'solo' as const }
          : {}),
        location: activeDeckLocation,
        categories: prefetchCategories,
        intents: prefetchIntents,
        travelMode: prefetchTravelMode,
        travelConstraintType: prefetchConstraintType,
        travelConstraintValue: prefetchConstraintValue,
        datetimePref: prefetchDatetimePref,
        dateOption: prefetchDateOption,
        batchSeed: nextSeed,
        excludeCardIds: [],
        displayCurrency: explicitViewerCurrency,
        fxSnapshotId: activeDeck.fxSnapshotId ?? pinnedFxSnapshotId,
        limit: 10000,
      }, {
        queryClient,
        fetchDeck: (request) => deckService.fetchDeck(request),
      }).catch((error: unknown) => {
        console.warn(
          '[Deck] Next-page prefetch failed',
          error instanceof Error ? error.message : String(error),
        );
      });
    }
  }, [batchSeed, hasMoreCards, activeDeckLocation, activeDeckParams, isSoloMode, isCollaborationMode, resolvedSessionId, userPrefs, queryClient, explicitViewerCurrency, pinnedFxSnapshotId]);

  // ── Sync deck cards to recommendations state (unified for solo + collab) ──
  // Infinite deck: APPEND new page results to accumulated cards instead of replacing.
  // ORCH-0490 Phase 2.3: previousDeckIdsRef hoisted to top-of-provider so the
  // context-change detector can reset it on context swap.

  useEffect(() => {
    if (isSoloMode || isCollaborationMode) {
      // ORCH-0451: Do NOT sync placeholder (stale) data into recommendations.
      // During a preference change, placeholderData provides old cards from the
      // previous query key. Writing them to recommendations would show the user
      // stale cards and suppress the skeleton. Only sync REAL data.
      if (isDeckPlaceholder) return;

      if (deckCards.length > 0) {
        // [ORCH-0503] Order-preserving canonical key. Same-IDs-different-order
        // must register as a change so the partial→final transition (Phase 2.2
        // progressive delivery) hits the expansion branch and
        // setRecommendations(deckCards) adopts the authoritative interleaved
        // order from fetchDeck's queryFn return. Identical-reference re-writes
        // from React Query still produce the same string (array is traversed
        // in order; IDs are the same; string matches), preserving idempotency
        // for cache refreshes that carry no new information.
        //
        // [ORCH-0503] DO NOT re-introduce .sort() on this key. The sort masks
        // partial→final reorder arrivals (same IDs, different order) as "no
        // change" and prevents setRecommendations from adopting fetchDeck's
        // authoritative interleaved order. Fix verified by T-REM-09 + T-REM-10.
        const deckIdsKey = `${batchSeed}:${deckCards.map(c => c.id).join(',')}`;
        if (previousDeckIdsRef.current !== deckIdsKey) {
          previousDeckIdsRef.current = deckIdsKey;
          // Deduplicate against already-served cards in this session
          const dedupedCards = deckCards.filter(c => !sessionServedIdsRef.current.has(c.id));
          for (const c of dedupedCards) sessionServedIdsRef.current.add(c.id);
          if (dedupedCards.length === 0 && batchSeed > 0 && deckHasMore && isDeckBatchLoaded) {
            // All cards on this page are duplicates, fetch succeeded, server says more exist.
            const consecutiveSkips = consecutiveSkipCountRef.current + 1;
            consecutiveSkipCountRef.current = consecutiveSkips;
            if (consecutiveSkips >= 3) {
              // Circuit breaker: 3 consecutive all-duplicate pages means something is wrong
              console.warn('[deck] Circuit breaker: 3 consecutive duplicate pages, declaring exhausted');
              setIsExhausted(true);
              setHasMoreCards(false);
            } else {
              // Skip to next page. (If deckHasMore is false or fetch errored, stop.)
              setBatchSeed(prev => prev + 1);
              prefetchFiredRef.current = false;
            }
            // Don't overwrite accumulatedCardsRef — keep existing cards visible
          } else if (batchSeed === 0) {
            // First page behavior differs by flag:
            //
            // Flag-on (CF-2.3-8): strict-superset check. If prev was empty OR
            //   new deckCards is a strict superset of accumulated, APPEND via
            //   merge-preserving order — keeps user's position + removedCards
            //   intact across progressive-delivery partial→final transitions
            //   (ORCH-0498) AND across any same-context pref-change expansion
            //   where new cards are a superset of old. If NOT a superset, this
            //   is a fresh-context seed — REPLACE the accumulated cards and
            //   signal `isDeckExpandingWithinContext=false` so SwipeableCards
            //   resets (user conceptually wants a fresh deck).
            //
            // Flag-off: pre-2.3 unconditional replace. [TRANSITIONAL].
            consecutiveSkipCountRef.current = 0;

            if (FEATURE_FLAG_PER_CONTEXT_DECK_STATE) {
              const prev = accumulatedCardsRef.current;
              const newIdSet = new Set(deckCards.map(c => c.id));

              let isStrictSuperset = newIdSet.size >= prev.length;
              if (isStrictSuperset) {
                for (const card of prev) {
                  if (!newIdSet.has(card.id)) {
                    isStrictSuperset = false;
                    break;
                  }
                }
              }

              if (prev.length === 0 || isStrictSuperset) {
                // ORCH-0503 v3 — I-PROGRESSIVE-DELIVERY-INTERLEAVE-AUTHORITATIVE.
                //
                // When React Query's cache holds a non-placeholder `deckCards`
                // whose ID set is a strict superset of our accumulator,
                // `deckCards` is the authoritative view — adopt it verbatim.
                // DO NOT reintroduce a prev-preserving merge fallback here
                // (e.g., `[...prev, ...toAppend]`).
                //
                // Why this matters: React Query + React 18 collapse partial-2
                // setQueryData + queryFn-resolve into a SINGLE observer
                // notification when both happen in the same microtask. The
                // sync effect then sees only two fires (not three): Fire 1
                // with partial-1, Fire 2 with the final interleaved result.
                // Any branch that tries to distinguish "partial still growing"
                // from "final arrived" by cardinality will mis-classify Fire 2
                // as growing and destroy fetchDeck's 1:1 interleave. See:
                //   - outputs/INVESTIGATION_ORCH-0503_GROWING_BRANCH_INTERLEAVE_LOSS.md
                //   - outputs/IMPLEMENTATION_ORCH-0503_MIXED_DECK_FINAL_INTERLEAVE_REPORT.md §4
                //     (AH-139's 3-fire trace that turned out to be 2 fires on device)
                //
                // ORCH-0498 mid-swipe stability is preserved: `removedCards`
                // is an ID-keyed Set (SwipeableCards filters via
                // `removedCards.has(id)`, not position), so any card the user
                // rejected stays filtered even if deckCards reorders.
                // `currentCardIndex` indexes into `availableRecommendations`
                // (post-filter), so a full-array reorder that preserves the
                // filtered set keeps the user pointed at the same card.
                const merged = deckCards;

                if (__DEV__) {
                  // I-PROGRESSIVE-DELIVERY-INTERLEAVE-AUTHORITATIVE runtime
                  // guard. If a future edit reintroduces a prev-preserving
                  // merge, the first few IDs of `merged` will diverge from
                  // `deckCards` on the partial→final transition. Fires loudly
                  // in dev; no-op in prod.
                  if (prev.length > 0 && merged.length >= 4 && deckCards.length >= 4) {
                    for (let i = 0; i < 4; i++) {
                      if (merged[i].id !== deckCards[i].id) {
                        console.error(
                          '[ORCH-0503] Invariant I-PROGRESSIVE-DELIVERY-INTERLEAVE-AUTHORITATIVE violated: ' +
                          'strict-superset transition did not adopt deckCards verbatim',
                          {
                            prevLen: prev.length,
                            newLen: deckCards.length,
                            mergedHead: merged.slice(0, 4).map(c => c.id),
                            deckCardsHead: deckCards.slice(0, 4).map(c => c.id),
                          }
                        );
                        break;
                      }
                    }
                  }
                }

                accumulatedCardsRef.current = merged;
                sessionServedIdsRef.current = new Set(merged.map(c => c.id));
                setRecommendations(merged);
              } else {
                // Fresh-context seed: non-superset means the user's prior cards
                // are NOT all still in the deck. Replace and signal RESET.
                sessionServedIdsRef.current = new Set(deckCards.map(c => c.id));
                accumulatedCardsRef.current = deckCards;
                setRecommendations(deckCards);
                setIsDeckExpandingWithinContext(false);
              }

              // Mirror into registry for context-switch restoration.
              const regState = registry.get(currentContext);
              regState.accumulatedCards = accumulatedCardsRef.current;
              regState.servedIds = new Set(sessionServedIdsRef.current);
              regState.batchSeed = batchSeed;
              regState.isExhausted = isExhausted;
            } else {
              // Legacy (flag-off): unconditional replace on first page.
              // onPartialReady (ORCH-0490 Phase 2.2) may have already added
              // partial IDs to sessionServedIdsRef, which would strip singles
              // from the final interleaved result. Clearing ensures the full
              // interleaved deck is what the user sees. See ORCH-0345.
              sessionServedIdsRef.current = new Set(deckCards.map(c => c.id));
              accumulatedCardsRef.current = deckCards;
              setRecommendations(deckCards);
            }
          } else {
            // Subsequent pages: append new unique cards
            consecutiveSkipCountRef.current = 0;
            accumulatedCardsRef.current = [...accumulatedCardsRef.current, ...dedupedCards];
            setRecommendations(accumulatedCardsRef.current);

            // Flag-on: mirror into registry after append too.
            if (FEATURE_FLAG_PER_CONTEXT_DECK_STATE) {
              const regState = registry.get(currentContext);
              regState.accumulatedCards = accumulatedCardsRef.current;
              regState.servedIds = new Set(sessionServedIdsRef.current);
              regState.batchSeed = batchSeed;
              regState.isExhausted = isExhausted;
            }
          }
        }

        // If we were exhausted but new cards arrived, un-exhaust
        if (isDeckBatchLoaded && isExhausted && deckCards.length > 0) {
          setIsExhausted(false);
        }
      } else if (deckCards.length === 0 && isDeckBatchLoaded && !isDeckFetching && !isModeTransitioning) {
        // Genuinely empty — no cards available for current page.
        // ORCH-0909: collab positional dead-ends are server verdicts for the
        // next position. Clear the prior one-card recommendation so the deck
        // can render the smart empty state instead of local exhaustion.
        if (isCollaborationMode && (soloServerPath === 'pool-empty' || soloCuratedEmptyReason !== undefined)) {
          accumulatedCardsRef.current = [];
          sessionServedIdsRef.current = new Set();
          setRecommendations(prev => prev.length === 0 ? prev : EMPTY_CARDS);
        } else if (accumulatedCardsRef.current.length === 0) {
          setRecommendations(prev => prev.length === 0 ? prev : EMPTY_CARDS);
        }
      }
    }
  }, [deckCards, isDeckBatchLoaded, isDeckFetching, isExhausted, isSoloMode, isCollaborationMode, batchSeed, isModeTransitioning, deckHasMore, isDeckPlaceholder, currentContextKey, registry, currentContext, soloServerPath, soloCuratedEmptyReason]);

  // ── Mode Transition Handling ────────────────────────────────────────────
  const previousModeRef = useRef<string | undefined>(undefined);
  const completionTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const prevMode = previousModeRef.current;
    const modeChanged =
      prevMode !== undefined &&
      prevMode !== currentMode;

    // [ORCH-0505 C-1] hasCompletedFetchForCurrentMode reset must fire outside
    // the FEATURE_FLAG_PER_CONTEXT_DECK_STATE gate. Do NOT move this inside
    // the legacy modeChanged block. Pre-2.3: this was set inside that block
    // below. Phase 2.3's CF-2.3-4 gated the block, silently stopping the
    // reset under flag-on and leaving the flag stuck from the prior mode —
    // which caused the WAITING_FOR_PARTICIPANTS selector branch to misfire
    // on collab entry. Lifted here so it fires regardless of flag state. The
    // legacy modeChanged block below keeps its existing wipe semantics
    // (accumulatedCardsRef, sessionServedIdsRef, etc.) for flag-off rollback
    // parity. Verified by T-REM-03 + T-REM-04.
    if (modeChanged) {
      setHasCompletedFetchForCurrentMode(false);
    }

    // ORCH-0490 Phase 2.3 (CF-2.3-4 + CF-2.3-10): under flag-on, mode change
    // does NOT wipe state. The context-change detector effect swaps the
    // registry's active context pointer; previous context's DeckState is
    // preserved. No setBatchSeed(0), no accumulatedCardsRef clear, no
    // sessionServedIdsRef clear, no invalidateQueries. The previous mode's
    // React Query cache stays alive under its own (mode, sessionId) key and
    // is instantly available on toggle-back. Flag-off preserves the legacy
    // wipe. [TRANSITIONAL] — legacy branch removed at flag exit condition.
    if (modeChanged && !FEATURE_FLAG_PER_CONTEXT_DECK_STATE) {
      if (completionTimeoutRef.current) {
        clearTimeout(completionTimeoutRef.current);
        completionTimeoutRef.current = null;
      }

      // ── Full state reset on mode change ────────────────────────────────
      // ORCH-0446/0636: the prior cache-first check against the retired
      // server-side collab deck cache was removed. useDeckCards' initialData
      // + RQ persistence now handle the cache for BOTH solo and collab modes —
      // returning cached data instantly when the deck-cards key matches.
      // Every mode change starts with a clean slate; the transition spinner
      // is short-lived when the cache is warm.
      setIsModeTransitioning(true);
      setHasCompletedFetchForCurrentMode(false);
      previousDeckIdsRef.current = '';
      setBatchSeed(0);
      setPinnedFxSnapshotId(undefined);
      setColdStartExcludedIds(null);
      deckPersistFiredRef.current = false;
      prefetchFiredRef.current = false;
      setIsExhausted(false);
      // ORCH-0443: Suppress the next AsyncStorage read so it can't override this reset.
      // Also clear the persisted value for belt-and-suspenders safety.
      suppressExhaustionReadRef.current = true;
      AsyncStorage.removeItem(`deck_exhausted_${user?.id}_${currentMode}`).catch(() => {});
      // ORCH-0444: Mark session-deck cache as stale but don't trigger immediate re-fetch.
      // Using invalidateQueries instead of removeQueries prevents the dual-fetch race (RC-4):
      // removeQueries caused React Query to re-mount and auto-fetch (call #1) while
      // collabDeckParams changing enabled → true triggered call #2. invalidateQueries
      // marks stale and waits for the enabled gate (which includes !!activeDeckLocation).
      // ORCH-0446: session-deck queries no longer exist. Deck uses deck-cards key.
      queryClient.invalidateQueries({ queryKey: ['deck-cards'] });
      setHasMoreCards(true);
      setDismissedCards([]);
      accumulatedCardsRef.current = [];
      sessionServedIdsRef.current.clear();
      consecutiveSkipCountRef.current = 0;

      // Clear deck session state — each mode starts fresh
      const { resetDeckHistory } = useAppStore.getState();
      resetDeckSessionHistory();
      resetDeckHistory('');

      // No need to wipe persisted dismissed cards — the storage key is
      // mode-specific (`dismissed_cards_${userId}_${mode}`), so each mode's
      // dismissed cards persist independently and don't cross-contaminate.

      // Safety timer: force completion if fetch hangs beyond 5s. Cleared by
      // the ORCH-0446B effect below once collab params resolve, OR by the
      // solo fetch completion path.
      completionTimeoutRef.current = setTimeout(() => {
        console.warn("Recommendations fetch timeout - forcing completion");
        setHasCompletedFetchForCurrentMode(true);
        setIsModeTransitioning(false);
      }, 5000);
    }

    previousModeRef.current = currentMode;

    return () => {
      if (completionTimeoutRef.current) {
        clearTimeout(completionTimeoutRef.current);
      }
    };
  }, [currentMode, queryClient]);

  // ── ORCH-0446B: Clear mode transition once collab params resolve ───────
  // isModeTransitioning blocks isDeckParamsStable's fast path, preventing
  // the collab deck from fetching. The 5s timeout is too slow — clear as
  // soon as collabDeckParams is available (loadSession completed).
  // Guard: boardSessionResult.loading must be false — prevents firing on STALE
  // prefs from a previous session before loadSession has read the current one.
  useEffect(() => {
    if (isCollaborationMode && collabDeckParams && isModeTransitioning && !boardSessionResult.loading) {
      setIsModeTransitioning(false);
      setHasCompletedFetchForCurrentMode(false); // Let it complete naturally
      if (completionTimeoutRef.current) {
        clearTimeout(completionTimeoutRef.current);
        completionTimeoutRef.current = null;
      }
    }
  }, [isCollaborationMode, collabDeckParams, isModeTransitioning]);

  // ── ORCH-0444 INV-DEL-1: Session health monitor ──────────────────────────
  // Detects when the current collab session is deleted by another participant.
  // The session_pills Realtime channel fires loadUserSessions() on participant
  // deletion, which updates availableSessions. This effect detects when the
  // current session disappears and forces a switch to solo.
  //
  // CRITICAL: We must NOT fire during the initial mode transition. When a user
  // taps a session pill, currentMode changes instantly (synchronous) but
  // availableSessions hasn't refreshed yet — the session may not be in the list
  // until loadUserSessions() completes. Without this guard, the monitor
  // ── ORCH-0446 R3.8 + ORCH-0943 Fix A: Update GPS on each collab session entry
  // ONLY when this participant is in GPS mode. Custom-location mode owns its
  // custom_lat/custom_lng via Apply, so device GPS must not silently overwrite it.
  useEffect(() => {
    if (!isCollaborationMode || !resolvedSessionId || !userLocation || !user?.id) return;

    const participantUseGps = boardSessionResult.preferences?.use_gps_location;
    if (participantUseGps !== true) return;

    // Atomic GPS update via RPC — valid only when GPS mode is authoritative.
    void Promise.resolve(supabase.rpc('upsert_participant_prefs', {
      p_session_id: resolvedSessionId,
      p_user_id: user.id,
      p_prefs: {
        custom_lat: userLocation.lat,
        custom_lng: userLocation.lng,
      },
    })).catch(() => { /* Non-blocking GPS update */ });
  }, [
    isCollaborationMode,
    resolvedSessionId,
    userLocation?.lat,
    userLocation?.lng,
    user?.id,
    boardSessionResult.preferences?.use_gps_location,
  ]);

  // immediately kicks back to solo, creating an enter→exit→enter loop.
  //
  // The sessionSeenInListRef tracks whether we've EVER seen the current session
  // in availableSessions. We only trigger the "session lost" path after the
  // session was previously present and then disappeared — a true deletion.
  const sessionSeenInListRef = useRef(false);

  // Reset the "seen" flag when the target session changes
  useEffect(() => {
    sessionSeenInListRef.current = false;
  }, [resolvedSessionId]);

  useEffect(() => {
    console.log('[HEALTH_MONITOR] check:', { isCollaborationMode, resolvedSessionId: resolvedSessionId?.slice(0, 8), sessionsLoading, sessionCount: availableSessions.length, seenRef: sessionSeenInListRef.current });
    if (!isCollaborationMode || !resolvedSessionId) return;
    if (sessionsLoading) { console.log('[HEALTH_MONITOR] skipping — sessions loading'); return; }

    const currentSessionExists = availableSessions.some(
      (s) => s.id === resolvedSessionId,
    );

    console.log('[HEALTH_MONITOR] sessionExists:', currentSessionExists, 'seenBefore:', sessionSeenInListRef.current, 'sessionIds:', availableSessions.map(s => s.id.slice(0, 8)));

    if (currentSessionExists) {
      sessionSeenInListRef.current = true;
    } else if (sessionSeenInListRef.current) {
      console.log('[HEALTH_MONITOR] Session GONE — calling onSessionLost');
      onSessionLost?.();
    } else {
      console.log('[HEALTH_MONITOR] Session not in list but never seen — waiting');
    }
  }, [isCollaborationMode, resolvedSessionId, availableSessions, sessionsLoading, onSessionLost]);

  // ── Loading & Fetching States ───────────────────────────────────────────
  const loading = isLoadingLocation || isLoadingPreferences || isDeckLoading;

  // isFetching covers ALL data pipelines — not just recommendations
  const isFetching = isDeckFetching || isRefreshingAfterPrefChange;

  // ── Mark Fetch Complete ─────────────────────────────────────────────────
  useEffect(() => {
    const queryEnabled = Boolean(userLocation && !isWaitingForSessionResolution);

    // NOTE: Previously had early cleanup here that cleared completionTimeoutRef
    // when hasCompletedFetchForCurrentMode was true. Removed because it raced
    // with the mode transition effect: both effects run in the same render,
    // the mode transition effect sets the timeout (ref = immediate), but state
    // updates (setHasCompletedFetchForCurrentMode(false)) are queued — so this
    // effect still saw the OLD state (true) and killed the freshly-set timeout.
    // The timeout is already cleared inside the shouldMarkComplete block below,
    // which is the only correct place to clear it.

    if (isModeTransitioning || !hasCompletedFetchForCurrentMode) {
      const queryFinished = isDeckBatchLoaded;
      const hasQueryResult = deckCards.length > 0 || isDeckBatchLoaded;
      const hasRecommendationsInState = recommendations.length > 0;

      const rawShouldMarkComplete =
        (queryEnabled && queryFinished && hasQueryResult) ||
        (hasRecommendationsInState && !isModeTransitioning && !loading) ||
        (locationError && queryFinished) ||
        // Settled state: initial loading flags are false regardless of data/null.
        // This fires when location resolves to null (no error, no data) — without it
        // the spinner runs forever in that case.
        // Guard: skip during mode transitions — location & preferences are already
        // loaded from the previous mode, so this would fire before the new mode's
        // deck query has started, dropping the loading screen prematurely and
        // flashing an empty state before cards arrive.
        // NOTE: isDeckFetching intentionally excluded — it stays true during
        // background refetches and would prevent completion after the initial load.
        // ORCH-0431: isRefreshingAfterPrefChange guard mirrors isModeTransitioning —
        // without it, placeholderData keeps isDeckLoading false after a pref change,
        // causing premature completion before new cards arrive.
        (!isLoadingLocation && !isLoadingPreferences && !isDeckLoading && !isModeTransitioning && !isRefreshingAfterPrefChange);

      // [ORCH-0507.a] Collab gate — do NOT mark complete until all collab-side
      // data is ready. Without this, the composite above can evaluate true
      // while useBoardSession is still loading participants or
      // collabDeckParams is still null (board session loaded but aggregation
      // pending). That race lets the WAITING_FOR_PARTICIPANTS selector
      // branch fire before any real "is the session short-handed?" answer is
      // available. Establishes I-COLLAB-COMPLETION-GATES-ON-PARTICIPANT-LOAD.
      const collabDataReady = !isCollaborationMode || (
        !boardSessionResult.loading &&
        allParticipantPrefs !== null &&
        collabDeckParams !== null
      );

      const shouldMarkComplete = rawShouldMarkComplete && collabDataReady;

      if (shouldMarkComplete) {
        setHasCompletedFetchForCurrentMode(true);
        if (isModeTransitioning) {
          setIsModeTransitioning(false);
        }
        if (completionTimeoutRef.current) {
          clearTimeout(completionTimeoutRef.current);
          completionTimeoutRef.current = null;
        }
      }
    }
  }, [
    isModeTransitioning,
    hasCompletedFetchForCurrentMode,
    isDeckBatchLoaded,
    isDeckLoading,
    isDeckFetching,
    deckCards.length,
    recommendations.length,
    userLocation,
    isWaitingForSessionResolution,
    currentMode,
    loading,
    locationError,
    isLoadingLocation,
    isLoadingPreferences,
    isRefreshingAfterPrefChange,
    // [ORCH-0507.a] Dependencies for the collabDataReady gate added so the
    // effect re-evaluates when collab-side data resolves. Without these, the
    // effect would stay at its pre-load closure and never transition the
    // completion flag once participant + params data actually lands.
    isCollaborationMode,
    boardSessionResult.loading,
    allParticipantPrefs,
    collabDeckParams,
  ]);

  // ── Update Card Stroll Data ─────────────────────────────────────────────
  /**
   * Issue #1707 — a stop the user REPLACED survives closing the sheet.
   *
   * Seth: "When i choose replace a stop, it works, but it does not persist. It
   * goes back to the same thing when i close it."
   *
   * `ExpandedCardModal` held the edited plan in `curatedLocalCard`, a piece of
   * component state with four readers, all inside that one file. Nothing wrote it
   * anywhere, so unmounting the sheet threw the edit away and reopening the card
   * re-read the ORIGINAL from the deck.
   *
   * This is the write-back. It patches the card in the live deck AND in the
   * cache the deck restores from — both, because patching only the state means
   * the edit survives closing the sheet and dies on the next cold launch, which
   * is a subtler version of the same bug. `updateCardStrollData` above already
   * established that pairing; this reuses its shape deliberately.
   *
   * ONLY the fields a replacement actually changes are merged, so a stale editor
   * cannot revert unrelated fields the deck has refreshed underneath it.
   */
  const applyCuratedEdit = useCallback(
    (cardId: string, edited: Partial<Recommendation>) => {
      const patch = (card: Recommendation): Recommendation =>
        card.id === cardId ? ({ ...card, ...edited } as Recommendation) : card;

      setRecommendations((prev) => prev.map(patch));

      if (currentCacheKeyRef.current) {
        const cachedEntry = cardsCache.getCachedCards(currentCacheKeyRef.current);
        if (cachedEntry) {
          cardsCache.setCachedCards(
            currentCacheKeyRef.current,
            cachedEntry.cards.map(patch),
            cachedEntry.currentCardIndex,
            cachedEntry.removedCardIds,
            cachedEntry.mode,
            cachedEntry.location,
          );
        }
      }
    },
    [],
  );

  const updateCardStrollData = useCallback(
    (cardId: string, strollData: Recommendation["strollData"]) => {
      setRecommendations((prev) =>
        prev.map((card) =>
          card.id === cardId ? { ...card, strollData } : card
        )
      );

      if (currentCacheKeyRef.current) {
        const cachedEntry = cardsCache.getCachedCards(currentCacheKeyRef.current);
        if (cachedEntry) {
          const updatedCards = cachedEntry.cards.map((card) =>
            card.id === cardId ? { ...card, strollData } : card
          );
          cardsCache.setCachedCards(
            currentCacheKeyRef.current,
            updatedCards,
            cachedEntry.currentCardIndex,
            cachedEntry.removedCardIds,
            cachedEntry.mode,
            cachedEntry.location
          );
        }
      }
    },
    [cardsCache]
  );

  // ── Error Computation ───────────────────────────────────────────────────
  // Solo mode: detect when deck has genuinely loaded 0 cards (not just loading)
  const hasExplicitEmptyVerdict =
    !isCollaborationMode || soloServerPath === 'pool-empty' || soloCuratedEmptyReason !== undefined;
  const deckEmpty = (isSoloMode || isCollaborationMode) && isDeckBatchLoaded && deckCards.length === 0
    && !isDeckFetching && !isDeckLoading && hasExplicitEmptyVerdict;

  const error = deckEmpty
    ? "no_matches"
    : locationError
      ? "Failed to load location"
      : null;

  // Once the initial fetch completed for the current mode, background refetches
  // (location re-resolution, coordinate drift) must NOT re-show the loader.
  // hasCompletedFetchForCurrentMode is the sole authority — it is reset only on
  // explicit mode transitions (line 688), not on background query key changes.
  const hasCompletedInitialFetch =
    !isModeTransitioning &&
    !isWaitingForSessionResolution &&
    hasCompletedFetchForCurrentMode;

  const refreshRecommendations = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["deck-cards"] });
    queryClient.invalidateQueries({ queryKey: ["session-deck"] });
    queryClient.invalidateQueries({ queryKey: ["userLocation"] });
    queryClient.invalidateQueries({ queryKey: ["userPreferences"] });
  }, [queryClient]);

  const clearRecommendations = useCallback(() => {
    setRecommendations(EMPTY_CARDS);
    queryClient.removeQueries({ queryKey: ["deck-cards"] });
    queryClient.removeQueries({ queryKey: ["session-deck"] });
    // ORCH-0490 Phase 2.3: clearRecommendations() is called from logout /
    // full-clear paths. Wipe the per-context registry so private deck state
    // from the previous user doesn't leak into the next session.
    // Constitutional #6. Flag-gated (no-op when flag off — registry unused).
    if (FEATURE_FLAG_PER_CONTEXT_DECK_STATE) {
      registry.clearAll();
    }
  }, [queryClient, registry]);

  // ── Collab params change detector ─────────────────────────────────────
  const prevCollabParamsRef = useRef<string | null>(null);
  const prevCollabModeRef = useRef(false);
  useEffect(() => {
    if (!isCollaborationMode || !collabDeckParams) {
      prevCollabModeRef.current = false;
      return;
    }
    const paramsKey = JSON.stringify(collabDeckParams);

    // ORCH-0437: When entering collab mode (solo→collab transition), always
    // invalidate session-deck to clear any cached errors from prior attempts
    // where the other participant hadn't set preferences yet.
    if (!prevCollabModeRef.current) {
      // Initial collab entry — mode transition effect already invalidated deck-cards.
      // Don't double-invalidate here (causes duplicate fetch). Just mark collab active.
      prevCollabModeRef.current = true;
    } else if (prevCollabParamsRef.current !== null && prevCollabParamsRef.current !== paramsKey) {
      // ORCH-0923: collab params changed (preference update on this client OR
      // realtime-propagated change from another participant). Invalidate the
      // deck-cards query so React Query refetches at the current position.
      //
      // Why this must fire under FEATURE_FLAG_PER_CONTEXT_DECK_STATE=true: the
      // flag-on collab query key from buildDeckQueryKey is
      // ['deck-cards', 'collab', sessionId, currentPosition] — it does NOT
      // include deck_params_hash. The prior Phase 2.3 comment claimed
      // "new aggregated params produce a different query key, which naturally
      // causes a cache miss" — that is false for collab. Without an explicit
      // invalidate, a cached dead-end response (e.g. intersection_empty) at
      // the current position stays painted forever; once a participant moves
      // back into overlap the server-side state heals but the client never
      // refetches because nothing in the key changed.
      //
      // Safety: only fires when JSON.stringify(collabDeckParams) actually
      // differs (so non-pref session row updates like last_activity_at are
      // ignored — they don't change deck_params_hash). The DB trigger only
      // bumps deck_params_hash when the aggregated-prefs hash genuinely
      // differs. Frozen cards at lower positions still serve their original
      // deck_version from session_deck_cards (V_n contract preserved). The
      // setBatchSeed(0) reset is collab-irrelevant (batchSeed is unused in
      // the collab branch of buildDeckQueryKey) and is dropped.
      console.log('[ORCH-0923-DIAG] collab params changed, invalidating deck-cards', {
        prev: prevCollabParamsRef.current,
        next: paramsKey,
        sessionId: collabDeckParams.sessionId,
      });
      queryClient.invalidateQueries({
        queryKey: ['deck-cards', 'collab', collabDeckParams.sessionId],
      });
    }
    prevCollabParamsRef.current = paramsKey;
  }, [isCollaborationMode, collabDeckParams, queryClient]);

  // ── Computed UI State Machine ────────────────────────────────────────────
  // Single source of truth for what the UI should render. Derived from existing
  // booleans — additive and non-breaking. SwipeableCards switches on this.
  const deckUIState: DeckUIState = useMemo(() => {
    // ERROR takes highest priority
    if (locationError) {
      return { type: 'ERROR', message: 'Failed to load location' };
    }

    // ORCH-0474: AUTH_REQUIRED routes BEFORE the generic ERROR catch. The
    // DeckFetchError is tagged via serverPath by deckService → useDeckCards;
    // we surface the sign-in retry banner here instead of a generic
    // "something went wrong." Only fires after first fetch completed — avoids
    // flickering the banner during the initial warm-up window.
    if (soloServerPath === 'auth-required' && hasCompletedFetchForCurrentMode) {
      return { type: 'AUTH_REQUIRED' };
    }

    // ORCH-0474: PIPELINE_ERROR routes BEFORE the generic ERROR catch.
    // Two sub-cases:
    //   - Stale cards present: render LOADED (cards stay visible), toast
    //     overlays via showPipelineErrorToast (read by SwipeableCards).
    //   - No stale cards: full-screen PIPELINE_ERROR with retry.
    if (soloServerPath === 'pipeline-error' && hasCompletedFetchForCurrentMode) {
      if (recommendations.length > 0) {
        return { type: 'LOADED', cards: recommendations };
      }
      return { type: 'PIPELINE_ERROR', message: 'We had trouble loading the deck.' };
    }

    // DECK FETCH ERROR — only when no cards exist (don't overwrite visible cards
    // with an error for a background refetch failure). ORCH-0474-tagged errors
    // already routed above; this is the fallback for untagged errors.
    if (soloDeckError && recommendations.length === 0 && hasCompletedFetchForCurrentMode) {
      return { type: 'ERROR', message: 'Something went wrong loading experiences' };
    }

    // ORCH-0446: Collab now uses useDeckCards (same as solo). Errors are unified.
    // The soloDeckError check above covers both modes.

    // ORCH-0446: Collab-specific waiting state — ≥2 participants required.
    //
    // [ORCH-0507.b] WAITING_FOR_PARTICIPANTS must distinguish "participant
    // data is still loading" (allParticipantPrefs === null) from "participant
    // data loaded and genuinely < 2 accepted" (length check). Without the
    // null check, the branch misfires during the useBoardSession load window
    // as a lying state (surface Constitutional #3 violation). Load-in-
    // progress falls through to INITIAL_LOADING below via the existing
    // `!hasCompletedFetchForCurrentMode && recommendations.length === 0`
    // branch. Establishes I-WAITING-STATE-LOADING-AWARE.
    //
    // Belt-and-suspenders with Layer 3 (Mark-Fetch-Complete collab gate):
    // Layer 3 prevents hasCompletedFetchForCurrentMode from flipping true
    // during the load window; this null-check defends against any residual
    // race that Layer 3's gate might miss.
    if (
      isCollaborationMode &&
      hasCompletedFetchForCurrentMode &&
      recommendations.length === 0 &&
      allParticipantPrefs !== null  // [ORCH-0507.b] only decide once data is loaded
    ) {
      const acceptedCount = allParticipantPrefs.length;
      if (acceptedCount < 2) {
        return { type: 'WAITING_FOR_PARTICIPANTS' };
      }
    }

    // MODE_TRANSITIONING
    if (isModeTransitioning || isWaitingForSessionResolution) {
      return { type: 'MODE_TRANSITIONING' };
    }

    // INITIAL_LOADING (first load or pref change — no cards yet)
    if (!hasCompletedFetchForCurrentMode && recommendations.length === 0) {
      return { type: 'INITIAL_LOADING' };
    }

    // EXHAUSTED — user has been served AND swiped through all accumulated cards.
    // The exhaustion effect at line 576 enforces "has been served" via a
    // batchSeed > 0 || accumulatedCardsRef.current.length > 0 gate. Empty first page
    // (server returned zero for this filter) resolves to EMPTY below, not here.
    if (isExhausted && recommendations.length === 0) {
      return { type: 'EXHAUSTED' };
    }

    // EMPTY (server returned 0 cards for location/prefs).
    //
    // ORCH-0490 Phase 2.1 + I-DECK-EMPTY-IS-SERVER-VERDICT: EMPTY is server-verdict
    // only. Three acceptable conditions:
    //   (a) soloServerPath === 'pool-empty' — server explicitly reported empty pool
    //       (genuine seeding gap, or auth-ok-but-empty result for these filters).
    //   (b) isDeckBatchLoaded && !deckHasMore — the final paginated batch resolved
    //       with no more pages, and recommendations is empty (filter killed all
    //       cards the pipeline returned).
    //   (c) ORCH-0677 RC-2: soloCuratedEmptyReason is set — curated-only deck
    //       returned 0 cards with an explicit empty verdict. Without this gate,
    //       curated-only empty results fall through to the INITIAL_LOADING
    //       fallback at line 1684, leaving the user on "Curating your lineup"
    //       indefinitely. Do not remove the curatedEmptyReason check — it is
    //       the only signal that surfaces curated-only empty results.
    // `hasCompletedFetchForCurrentMode` is intentionally NOT in this condition —
    // it was the hook the old 20s safety timer used to force false EMPTY. With
    // the timer removed, we require a REAL server signal here.
    if (
      recommendations.length === 0 &&
      !isModeTransitioning &&
      (soloServerPath === 'pool-empty' ||
        (!isCollaborationMode && isDeckBatchLoaded && !deckHasMore) ||
        soloCuratedEmptyReason !== undefined)
    ) {
      return { type: 'EMPTY' };
    }

    // LOADED (default: cards are available)
    if (recommendations.length > 0) {
      return { type: 'LOADED', cards: recommendations };
    }

    // Fallback: genuinely still loading (between batch seed change and query key
    // update, or first load before any data arrives). This ONLY fires when
    // hasCompletedFetchForCurrentMode is false AND recommendations are empty —
    // once the fetch cycle completes, the EMPTY branch above catches it.
    return { type: 'INITIAL_LOADING' };
  }, [
    locationError, soloDeckError, isModeTransitioning, isWaitingForSessionResolution,
    hasCompletedFetchForCurrentMode, recommendations, isCollaborationMode,
    // [ORCH-0507.b] Full reference needed so `allParticipantPrefs !== null`
    // transitions (null → loaded) re-evaluate the selector. `?.length` alone
    // would not change when transitioning from null to an empty-but-loaded
    // array (both read 0 / undefined); the null-check requires the reference.
    allParticipantPrefs, isExhausted,
    soloServerPath, // ORCH-0474: drives AUTH_REQUIRED + PIPELINE_ERROR routing
    isDeckBatchLoaded, deckHasMore, // ORCH-0490 Phase 2.1: drive server-verdict EMPTY branch
    soloCuratedEmptyReason, // ORCH-0677 RC-2: drive curated-only EMPTY routing
    // NOTE: `loading` intentionally removed — the EMPTY check no longer depends on it.
    // Keeping it here caused unnecessary recomputation on every background refetch.
  ]);

  // __DEV__ assertion: log deckUIState transitions for debugging
  if (__DEV__) {
    const stateMachineShowsLoader =
      deckUIState.type === 'INITIAL_LOADING' || deckUIState.type === 'MODE_TRANSITIONING';

    // Warn if we're stuck in a loading state with the completion flag already set —
    // this would indicate a regression in the state machine logic.
    if (stateMachineShowsLoader && hasCompletedFetchForCurrentMode && !isModeTransitioning && !isWaitingForSessionResolution) {
      console.warn(
        `[RecommendationsContext] Unexpected loader after completion: ` +
        `deckUIState=${deckUIState.type}, loading=${loading}, recs=${recommendations.length}`
      );
    }
  }

  // ── ORCH-0474: Pipeline-error toast overlay signal ──────────────────────
  // Fires when the last deck fetch returned path:'pipeline-error' AND stale
  // accumulated cards are still being shown. SwipeableCards consumes this in
  // its LOADED branch to overlay a retry toast. Self-clears when serverPath
  // becomes 'pipeline' again on the next successful fetch.
  const showPipelineErrorToast =
    soloServerPath === 'pipeline-error' &&
    recommendations.length > 0 &&
    hasCompletedFetchForCurrentMode;

  // ── Context Value ───────────────────────────────────────────────────────
  const value = useMemo<RecommendationsContextType>(() => ({
    recommendations,
    loading,
    isFetching,
    error,
    userLocation,
    isModeTransitioning,
    isWaitingForSessionResolution,
    isRefreshingAfterPrefChange,
    hasCompletedInitialFetch,
    refreshRecommendations,
    clearRecommendations,
    applyCuratedEdit,
    updateCardStrollData,
    handleDeckCardProgress,
    hasMoreCards,
    dismissedCards,
    addDismissedCard,
    clearDismissedCards,
    removeDismissedCard,
    addCardToFront,
    isExhausted,
    deckUIState,
    // ORCH-0902 CR-7: "collab travel mode" is no longer a session-level
    // aggregated concept (each participant has their own personal reachable
    // circle now). Card distance/travel-time fields are computed server-side
    // from the closest-circle to each card. Consumers (SwipeableCards,
    // ExpandedCardModal) already fall back to the current user's own
    // travel mode when this is null — that fallback is now the source of
    // truth for display.
    collabTravelMode: null,
    // ORCH-0474
    showPipelineErrorToast,
    serverPath: soloServerPath,
    collabDeckDeadEndReason: isCollaborationMode
      ? soloCuratedEmptyReason
      : undefined,
    // ORCH-1113: surface the curated empty verdict for BOTH solo and collab so
    // SwipeableCards can branch the empty-state copy on 'all_closed_at_time'.
    // (collabDeckDeadEndReason above remains collab-only for the existing
    // notify-group dead-end UX; this field is purely the copy-branch signal.)
    curatedEmptyReason: soloCuratedEmptyReason,
    collabDeadEndPayload: isCollaborationMode
      ? collabDeadEndPayload
      : undefined,
    // ORCH-0490 Phase 2.3: expansion signal consumed by SwipeableCards.
    // Undefined under flag-off (Phase 2.3 feature flag off) — consumers
    // must handle undefined as "no signal, use legacy heuristic."
    isDeckExpandingWithinContext: FEATURE_FLAG_PER_CONTEXT_DECK_STATE
      ? isDeckExpandingWithinContext
      : undefined,
    // ORCH-0490 Phase 2.3 rework (AH-138): expose registry + active context
    // so SwipeableCards can save/restore its swipe state (removedCards +
    // currentCardIndex) per context. The registry ref is stable across
    // renders (useRef); currentContext is useMemo-stable unless mode/session
    // actually change. Under flag-off, both undefined/null — SwipeableCards
    // falls through to its legacy AsyncStorage-backed restoration.
    deckStateRegistry: FEATURE_FLAG_PER_CONTEXT_DECK_STATE ? registry : null,
    activeDeckContext: FEATURE_FLAG_PER_CONTEXT_DECK_STATE
      ? currentContext
      : undefined,
  }), [
    addCardToFront,
    addDismissedCard,
    clearDismissedCards,
    clearRecommendations,
    collabDeadEndPayload,
    currentContext,
    deckUIState,
    dismissedCards,
    error,
    handleDeckCardProgress,
    hasCompletedInitialFetch,
    hasMoreCards,
    isCollaborationMode,
    isDeckExpandingWithinContext,
    isExhausted,
    isFetching,
    isModeTransitioning,
    isRefreshingAfterPrefChange,
    isWaitingForSessionResolution,
    loading,
    recommendations,
    refreshRecommendations,
    registry,
    removeDismissedCard,
    showPipelineErrorToast,
    soloCuratedEmptyReason,
    soloServerPath,
    updateCardStrollData,
    userLocation,
  ]);

  return (
    <RecommendationsContext.Provider value={value}>
      {children}
    </RecommendationsContext.Provider>
  );
};

export const useRecommendations = (): RecommendationsContextType => {
  const context = useContext(RecommendationsContext);
  if (context === undefined) {
    throw new Error(
      "useRecommendations must be used within a RecommendationsProvider"
    );
  }
  return context;
};

/**
 * Issue #1540 P1-1 — NON-THROWING accessor for components that are legitimately
 * mountable BOTH inside and outside the deck.
 *
 * `RecommendationsProvider` (and `CardsCacheProvider`, which it consumes
 * internally) are mounted in exactly two places: `app/index.tsx` (the deck tab)
 * and `CollabDeckSheet`. They are deliberately SCOPED, not global — the provider
 * runs deck fetching, collab-session resolution and realtime subscriptions, so
 * hoisting it to `app/_layout.tsx` would start that machinery on every route in
 * the app, including the anon-tolerant `/exp/`, `/t/` and `/e/` detail routes.
 *
 * But `ExpandedCardModal` is reachable from those very routes:
 * `ViewFriendProfileScreen` (→ `PersonHolidayView` → the paired liked-cards
 * sheet) renders under `ConsumerExperienceDetailScreen` / `ConsumerTripDetailScreen`
 * / `ConsumerEventDetailScreen`, none of which has a provider above it and none of
 * which has an ErrorBoundary. Calling the throwing `useRecommendations()` there
 * red-screens the app.
 *
 * This hook returns `null` in that case, so the caller can degrade explicitly.
 * That is NOT an error being swallowed — it is an OPTIONAL integration declared
 * at the type level: off the deck there is no deck state to read or write, and
 * `null` is the correct answer rather than a missing one.
 *
 * Deck-only consumers (e.g. `SwipeableCards`) must keep using the THROWING
 * `useRecommendations()` above — for them a missing provider really is a bug and
 * the loud failure is the guard.
 */
export const useRecommendationsOptional = (): RecommendationsContextType | null =>
  useContext(RecommendationsContext) ?? null;
