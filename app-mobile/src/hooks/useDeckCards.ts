/**
 * useDeckCards — Single React Query hook for the solo swipeable deck.
 *
 * Replaces 7+ independent hooks (5 curated + 1 nature + 1 regular) with
 * ONE query key, ONE loading state, and smooth transitions via placeholderData.
 *
 * Card conversion now happens inside deckService.fetchDeck() — this hook
 * receives ready-to-use Recommendation[] directly.
 */
import { useMemo } from 'react';
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  deckService,
  type DeckParams,
  type DeckResponse,
  type DeckServerPath,
} from '../services/deckService';
import type { Recommendation } from '../types/recommendation';
import { normalizeDateTime } from '../utils/cardConverters';
import {
  buildDeckSnapshotRecord,
  DECK_LAST_SNAPSHOT_KEY,
  dropEndedDeckCards,
  fetchDeckKeepingSnapshot,
  isRestoredDeckSnapshot,
} from '../utils/deckSnapshot';

/**
 * #4969 — persisted / cached deck data (React Query persister, placeholder
 * data, a restored snapshot) is read through the same ended verdict the
 * server applies, so a deck page cached yesterday never serves a card that has
 * ended since (I-4969-ONE-ENDED-RULE). Same object back when nothing ended.
 */
function selectCurrentDeck(data: DeckResponse): DeckResponse {
  const cards = dropEndedDeckCards(data.cards, Date.now());
  return cards === data.cards ? data : { ...data, cards, total: cards.length };
}

// Stable empty arrays to prevent new references on every render
const EMPTY_CARDS: Recommendation[] = [];
const EMPTY_PILLS: string[] = [];

/**
 * Builds the exact React Query key for a deck-cards query. Exported so that
 * onboarding prefetch can pre-seed the cache with the identical key shape.
 * Any divergence between this function and the hook's queryKey means a silent
 * cache miss — never construct the key independently. ORCH-0386.
 *
 * ORCH-0490 Phase 2.3: `mode` + optional `sessionId` are the first two
 * positional discriminants of the new key shape when provided:
 *   `['deck-cards', mode, sessionId ?? null, roundedLat, roundedLng, ...]`
 *
 * When `mode` is omitted (flag-off path / legacy callers), the pre-2.3 key
 * shape is used:
 *   `['deck-cards', roundedLat, roundedLng, ...]`
 *
 * This dual shape is intentional for the flag-gated rollout. The persister
 * gate at `app/index.tsx:2978` checks `firstKey === 'deck-cards'` which
 * matches both shapes. Orphan entries under the old shape evict via
 * `gcTime: 24h` once the flag flips to unconditional true; the pre-2.3 key
 * construction will be removed in the cleanup commit.
 */
export interface DeckQueryKeyParams {
  /** ORCH-0490 Phase 2.3: context discriminant. Optional for backward compat
   *  with flag-off callers. When present, drives the new key shape. */
  mode?: 'solo' | 'collab';
  /** ORCH-0490 Phase 2.3: required when mode === 'collab'. Ignored otherwise. */
  sessionId?: string;
  /** ORCH-0909: required when mode === 'collab'. Server-authoritative cursor
   *  before the next swipe. Drives one-card positional fetches. */
  currentPosition?: number;
  lat: number;
  lng: number;
  categories: string[];
  intents: string[];
  travelMode: string;
  travelConstraintType: string;
  travelConstraintValue: number;
  datetimePref?: string;
  dateOption?: string;
  batchSeed: number;
  excludeCardIds?: string[];
  displayCurrency?: string;
  fxSnapshotId?: string;
  priceFilterMinMinor?: number;
  priceFilterMaxMinor?: number;
  priceFilterCurrency?: string;
}

export function buildDeckQueryKey(params: DeckQueryKeyParams): readonly unknown[] {
  // ORCH-0909: collab key shape is tiny — only (sessionId, currentPosition).
  // No location, categories, travelMode, etc. — those are all derived from
  // session state on the server. Each cursor advance fetches exactly one
  // positional shared-deck card.
  if (params.mode === 'collab') {
    return [
      'deck-cards',
      'collab',
      params.sessionId ?? null,
      params.currentPosition ?? 0,
    ] as const;
  }

  // Solo + legacy path: location/category/travel-mode/etc. enter the key as
  // before. Server still computes the deck per these params, no determinism
  // contract applies here.
  const roundedLat = Math.round(params.lat * 1000) / 1000;
  const roundedLng = Math.round(params.lng * 1000) / 1000;
  const nd = params.datetimePref
    ? normalizeDateTime(params.datetimePref)
    : undefined;

  const tail = [
    roundedLat,
    roundedLng,
    [...params.categories].sort().join(','),
    [...params.intents].sort().join(','),
    params.travelMode,
    params.travelConstraintType,
    params.travelConstraintValue,
    nd ?? null,
    params.dateOption ?? 'today',
    params.batchSeed,
    [...(params.excludeCardIds ?? [])].sort().join(','),
    params.displayCurrency ?? null,
    params.fxSnapshotId ?? null,
    params.priceFilterMinMinor ?? null,
    params.priceFilterMaxMinor ?? null,
    params.priceFilterCurrency ?? null,
  ];

  // ORCH-0490 Phase 2.3: new key shape when mode='solo' explicitly.
  if (params.mode === 'solo') {
    return ['deck-cards', 'solo', null, ...tail] as const;
  }

  // Pre-2.3 legacy key shape — preserved for flag-off callers.
  return ['deck-cards', ...tail] as const;
}

// #4265: cold-start snapshot rules live in a pure module (Deno-testable).
export {
  DECK_LAST_SNAPSHOT_KEY,
  deckSwipeStateStorageKeys,
  dismissedCardsStorageKey,
  dropEndedDeckCards,
  isRestoredDeckSnapshot,
  mergeFreshDeckBehindSnapshot,
  restoreDeckSnapshotController,
  restoreDeckSnapshotOnce,
  DECK_SNAPSHOT_RESTORE_GATE_MS,
  settleWithin,
} from '../utils/deckSnapshot';

export interface SoloDeckQueryPlanInput {
  mode?: 'solo';
  location: { lat: number; lng: number };
  categories: string[];
  intents: string[];
  travelMode: string;
  travelConstraintType: 'time';
  travelConstraintValue: number;
  datetimePref?: string;
  dateOption?: string;
  batchSeed: number;
  excludeCardIds?: string[];
  displayCurrency?: string;
  fxSnapshotId?: string;
  priceFilterMinMinor?: number;
  priceFilterMaxMinor?: number;
  priceFilterCurrency?: string;
  limit?: number;
}

export interface SoloDeckQueryPlan {
  queryKey: readonly unknown[];
  request: DeckParams;
}

export function buildSoloDeckQueryPlan(
  input: SoloDeckQueryPlanInput,
): SoloDeckQueryPlan {
  const request: DeckParams = {
    mode: input.mode,
    location: input.location,
    categories: input.categories,
    intents: input.intents,
    travelMode: input.travelMode,
    travelConstraintType: input.travelConstraintType,
    travelConstraintValue: input.travelConstraintValue,
    datetimePref: input.datetimePref,
    dateOption: input.dateOption,
    batchSeed: input.batchSeed,
    excludeCardIds: input.excludeCardIds,
    displayCurrency: input.displayCurrency,
    fxSnapshotId: input.fxSnapshotId,
    priceFilterMinMinor: input.priceFilterMinMinor,
    priceFilterMaxMinor: input.priceFilterMaxMinor,
    priceFilterCurrency: input.priceFilterCurrency,
    limit: input.limit,
  };
  return {
    queryKey: buildDeckQueryKey({
      mode: input.mode,
      lat: input.location.lat,
      lng: input.location.lng,
      categories: input.categories,
      intents: input.intents,
      travelMode: input.travelMode,
      travelConstraintType: input.travelConstraintType,
      travelConstraintValue: input.travelConstraintValue,
      datetimePref: input.datetimePref,
      dateOption: input.dateOption,
      batchSeed: input.batchSeed,
      excludeCardIds: input.excludeCardIds,
      displayCurrency: input.displayCurrency,
      fxSnapshotId: input.fxSnapshotId,
      priceFilterMinMinor: input.priceFilterMinMinor,
      priceFilterMaxMinor: input.priceFilterMaxMinor,
      priceFilterCurrency: input.priceFilterCurrency,
    }),
    request,
  };
}

export async function prefetchDeckPageController(
  input: SoloDeckQueryPlanInput,
  dependencies: {
    queryClient: QueryClient;
    fetchDeck: (request: DeckParams) => Promise<DeckResponse>;
  },
): Promise<SoloDeckQueryPlan> {
  const plan = buildSoloDeckQueryPlan(input);
  await dependencies.queryClient.prefetchQuery({
    queryKey: plan.queryKey,
    queryFn: () => dependencies.fetchDeck(plan.request),
    staleTime: 5 * 60 * 1000,
  });
  return plan;
}

interface DeckStorage {
  setItem(key: string, value: string): Promise<void>;
}

export async function persistFirstDeckPageController(
  input: SoloDeckQueryPlanInput & { response: DeckResponse; userId: string | null; now: number },
  dependencies: {
    queryClient: QueryClient;
    storage: DeckStorage;
  },
): Promise<readonly unknown[]> {
  const plan = buildSoloDeckQueryPlan(input);
  // A restored snapshot is not a fresh first page — re-saving it would keep an
  // old deck alive forever. Wait for the fetched deck.
  if (isRestoredDeckSnapshot(input.response)) return plan.queryKey;
  dependencies.queryClient.setQueryData(plan.queryKey, input.response);
  if (!input.userId || input.response.cards.length === 0) return plan.queryKey;
  const record = buildDeckSnapshotRecord({
    userId: input.userId,
    now: input.now,
    queryKey: plan.queryKey,
    location: input.location,
    fxSnapshotId: input.fxSnapshotId ?? null,
    response: input.response,
  });
  await dependencies.storage.setItem(DECK_LAST_SNAPSHOT_KEY, JSON.stringify(record));
  return plan.queryKey;
}

export interface UseDeckCardsParams {
  location: { lat: number; lng: number } | null;
  categories: string[];
  intents?: string[];
  travelMode: string;
  travelConstraintType: 'time';
  travelConstraintValue: number;
  datetimePref?: string;
  dateOption?: string;
  batchSeed: number;
  enabled: boolean;
  excludeCardIds?: string[];
  displayCurrency?: string;
  fxSnapshotId?: string;
  priceFilterMinMinor?: number;
  priceFilterMaxMinor?: number;
  priceFilterCurrency?: string;
  /** Persisted query key from last session — enables instant cache read on cold start
   *  before location resolves. Only set after proximity check confirms same location.
   *  ORCH-0391. */
  lastKnownQueryKey?: readonly unknown[] | null;
  /** ORCH-0446: Array of date windows for AND intersection (collab only). */
  dateWindows?: string[];
  /** ORCH-0446: Session ID for analytics tracking (collab only). Also serves as
   *  the key discriminant when `mode === 'collab'` under Phase 2.3 flag-on. */
  sessionId?: string;
  /** ORCH-0490 Phase 2.3: context discriminant. When provided, drives the new
   *  key shape (`['deck-cards', mode, sessionId ?? null, ...]`). Absent for
   *  flag-off callers — key shape reverts to pre-2.3 legacy. */
  mode?: 'solo' | 'collab';
  /** ORCH-0909: required when mode === 'collab'. Current positional cursor. */
  currentPosition?: number;
}

export function resolveDeckQueryKey(
  params: UseDeckCardsParams,
): readonly unknown[] {
  if (params.mode === 'collab') {
    return buildDeckQueryKey({
      mode: 'collab',
      sessionId: params.sessionId,
      currentPosition: params.currentPosition ?? 0,
      lat: 0,
      lng: 0,
      categories: [],
      intents: [],
      travelMode: '',
      travelConstraintType: '',
      travelConstraintValue: 0,
      batchSeed: 0,
    });
  }
  if (params.location) {
    return buildSoloDeckQueryPlan({
      mode: params.mode,
      location: params.location,
      categories: params.categories,
      intents: params.intents ?? [],
      travelMode: params.travelMode,
      travelConstraintType: params.travelConstraintType,
      travelConstraintValue: params.travelConstraintValue,
      datetimePref: params.datetimePref,
      dateOption: params.dateOption,
      batchSeed: params.batchSeed,
      excludeCardIds: params.excludeCardIds,
      displayCurrency: params.displayCurrency,
      fxSnapshotId: params.fxSnapshotId,
      priceFilterMinMinor: params.priceFilterMinMinor,
      priceFilterMaxMinor: params.priceFilterMaxMinor,
      priceFilterCurrency: params.priceFilterCurrency,
    }).queryKey;
  }
  return params.lastKnownQueryKey ?? ['deck-cards', null];
}

export interface UseDeckCardsResult {
  cards: Recommendation[];
  deckMode: DeckResponse['deckMode'];
  activePills: string[];
  isLoading: boolean;
  isFetching: boolean;
  /** ORCH-0451: true when displayed data comes from placeholderData (previous query key),
   *  false when it's genuine cached data or fresh fetch results. Consumers must NOT
   *  treat placeholder data as trustworthy — it may be from a different preference set. */
  isPlaceholderData: boolean;
  isFullBatchLoaded: boolean;
  hasMore: boolean;
  fxSnapshotId: string | null;
  response?: DeckResponse;
  error: Error | null;
  refetch: () => void;
  /** ORCH-0474: Which server code path produced this result. Consumers branch
   *  UI on this value (AUTH_REQUIRED banner, PIPELINE_ERROR toast, EMPTY, etc.)
   *  rather than inferring state from (cards.length, hasMore). Derived from
   *  query.data?.serverPath on success, or from the tagged DeckFetchError
   *  on failure. Undefined when the query has no result yet (still loading,
   *  or disabled). */
  serverPath?: DeckServerPath;
  /** ORCH-0677 RC-2: when curated-only deck returns 0 cards, this carries
   *  the server's verdict (`pool_empty | no_viable_anchor | pipeline_error`)
   *  so RecommendationsContext routes to EMPTY UI state instead of stuck
   *  INITIAL_LOADING. `undefined` for non-empty/mixed/category-only decks. */
  curatedEmptyReason?: import('../types/curatedExperience').CuratedEmptyReason;
  collabDeadEndPayload?: import('../services/deckService').CollabDeadEndPayload;
}

export function useDeckCards(params: UseDeckCardsParams): UseDeckCardsResult {
  const { location, enabled, ...restParams } = params;
  const queryClient = useQueryClient();

  // ORCH-0902 CR-1: collab mode does NOT require location (server reads
  // everything from session state). Solo mode still requires location.
  const isCollab = params.mode === 'collab';
  const isEnabled =
    enabled &&
    (isCollab ? !!params.sessionId : location !== null);

  // Build query key. For collab the key is tiny — (sessionId, currentPosition).
  // For solo + legacy the key includes location/category/travel/etc. as before.
  // On cold start before location resolves, use lastKnownQueryKey (from persisted
  // session state, proximity-checked) to read hydrated cache instantly. ORCH-0391.
  const queryKey = resolveDeckQueryKey(params);

  const query = useQuery<DeckResponse>({
    queryKey,
    queryFn: () => {
      // Use the same queryKey for onPartialReady progressive cache merges
      const qk = queryKey;
      // #4265: fetchDeckKeepingSnapshot reads the cache at each arrival, so a
      // cold-start snapshot seeded even while this fetch is in flight stays on
      // screen: partials and the final deck merge BEHIND it without the cards
      // the user already swiped/dismissed, and the card on screen never jumps.
      return fetchDeckKeepingSnapshot<Recommendation, DeckResponse>(
        queryClient,
        qk,
        (onPartial) => deckService.fetchDeck(
          {
            ...restParams,
            location: location!,
            limit: 10000, // Phase 5: return all matching cards, no artificial cap
          },
          // ORCH-0490 Phase 2.2: onPartialReady fires up to TWICE per fetchDeck
          // — once when singles settles (if ok, non-empty), once when curated
          // settles. Order is race-determined. Each arrival MERGES into the
          // cache via mergeCardsByIdPreservingOrder (not replace) so existing
          // card positions are preserved through the second arrival.
          // The final fetchDeck promise resolution produces the authoritative
          // interleaved return value — React Query writes that on success,
          // overwriting the merged intermediate state.
          (cards, meta) => {
            if (cards.length === 0) return;
            const added = onPartial(cards);
            if (__DEV__) {
              console.log(`[useDeckCards] partial delivery: +${added} cards from ${meta.source}`);
            }
          },
        ),
        (prev, mergedCards) => ({
          cards: mergedCards,
          deckMode: prev?.deckMode ?? 'mixed',
          activePills: prev?.activePills ?? [],
          total: mergedCards.length,
          hasMore: prev?.hasMore ?? true,
          fxSnapshotId: prev?.fxSnapshotId ?? null,
          // ORCH-0474 + ORCH-0486: serverPath from prev is preserved — the
          // final fetchDeck return replaces this with the authoritative
          // discriminant. During partial delivery we default to 'pipeline'
          // since partial success implies the pipeline responded with data.
          serverPath: prev?.serverPath ?? 'pipeline',
          collabDeadEndPayload: prev?.collabDeadEndPayload,
        }),
      );
    },
    // staleTime: Infinity is SAFE ONLY because empty deck-cards responses are
    // blocked from AsyncStorage persistence in app/index.tsx:shouldDehydrateQuery
    // (ORCH-0469). The ORCH-0474 extension covers ALL three non-populated paths
    // (pool-empty, auth-required, pipeline-error) — each returns cards:[] and
    // each is already excluded by the existing length-check guard. Do not pair
    // Infinity + persistence + response-can-be-empty without that guard — it
    // produces permanent warm-session poisoning.
    // Deck only refreshes on explicit preference change (query key changes).
    // Never auto-refetch — deck is an active swipe session, not a feed.
    // #4265: a cold-start snapshot (restoreDeckSnapshotController) is shown
    // instantly but is stale, so a fresh deck loads behind it once the live
    // params match its key; the merged result is Infinity-fresh again.
    staleTime: (q) => (isRestoredDeckSnapshot(q.state.data) ? 0 : Infinity),
    gcTime: 24 * 60 * 60 * 1000,   // 24 hours — matches AsyncStorage maxAge so persisted data stays usable
    enabled: isEnabled,
    retry: 1,
    placeholderData: (previousData) => previousData,
    select: selectCurrentDeck,
  });

  const cards = query.data?.cards ?? EMPTY_CARDS;
  const activePills = query.data?.activePills ?? EMPTY_PILLS;
  const hasData = query.data !== undefined;

  // ORCH-0474: serverPath comes from query.data on success, or from the
  // tagged DeckFetchError on failure. DeckFetchError.serverPath is 'auth-required'
  // or 'pipeline-error'; normal error (e.g. React Query retry envelope) falls
  // through as undefined.
  const resolvedServerPath: DeckServerPath | undefined =
    query.data?.serverPath ??
    (query.error as (Error & { serverPath?: DeckServerPath }) | null)?.serverPath;

  return useMemo(() => ({
    cards,
    deckMode: query.data?.deckMode ?? 'curated',
    activePills,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isPlaceholderData: query.isPlaceholderData,
    isFullBatchLoaded: !query.isLoading && !query.isFetching && hasData,
    hasMore: query.data?.hasMore ?? true,
    fxSnapshotId: query.data?.fxSnapshotId ?? null,
    response: query.data,
    error: query.error as Error | null,
    refetch: query.refetch,
    serverPath: resolvedServerPath,
    // ORCH-0677 RC-2: surface curated-only-empty verdict so consumers
    // (RecommendationsContext) can route to EMPTY UI state instead of
    // staying on INITIAL_LOADING. `undefined` for non-empty/mixed decks.
    curatedEmptyReason: query.data?.curatedEmptyReason,
    collabDeadEndPayload: query.data?.collabDeadEndPayload,
  }), [cards, activePills, query.data, query.isLoading, query.isFetching, query.isPlaceholderData, hasData, query.error, query.refetch, resolvedServerPath]);
}
