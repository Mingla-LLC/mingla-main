import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState as RNAppState, type AppStateStatus } from "react-native";
import {
  User,
  Preferences,
  CollaborationSession,
  CollaborationInvite,
} from "../types";
import type { Recommendation } from "../types/recommendation";
import { logger } from "../utils/logger";
import { registerExplorerAnalyticsOptOutReader } from "../services/analyticsOptOut";
import {
  hydrateDeckSessionHistory,
  resetAndFlushDeckSessionHistory,
} from './deckSessionHistoryStore';

const DECK_SCHEMA_VERSION = 4;

// ─── ORCH-0675 Wave 1 — Debounced AsyncStorage wrapper ──────────────────────
// I-ZUSTAND-PERSIST-DEBOUNCED — Coalesces rapid Zustand persist writes (e.g.
// during heavy swipe sessions) into a single trailing batch every 250ms. Cuts
// AsyncStorage write rate by ~80% in swipe-heavy paths; SQLite-backed Android
// is the primary beneficiary (20-200ms per raw setItem on mid-tier).
//
// SAFETY: an AppState 'background'/'inactive' listener forces a flush so
// pending writes survive process kill. Without this guarantee, app-killed
// mid debounce-window would lose the most recent state. CI gate enforces.
//
// CORRECTNESS: getItem checks pendingWrites first to avoid read-write race
// during Zustand hydration (could otherwise read stale persisted value while
// fresher write is queued).
const FLUSH_MS = 250;
const pendingWrites = new Map<string, string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const flushPendingWrites = async (): Promise<void> => {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingWrites.size === 0) return;
  const entries: [string, string][] = Array.from(pendingWrites.entries());
  pendingWrites.clear();
  try {
    await AsyncStorage.multiSet(entries);
  } catch (err) {
    console.error("[Zustand persist] Failed to flush pending writes:", err);
    // Re-queue on failure — best-effort. Constitution #3: surface, don't swallow.
    for (const [k, v] of entries) {
      if (!pendingWrites.has(k)) pendingWrites.set(k, v);
    }
  }
};

const debouncedAsyncStorage = {
  getItem: async (key: string): Promise<string | null> => {
    // Read pending in-flight value first to avoid race during hydration.
    if (pendingWrites.has(key)) return pendingWrites.get(key) ?? null;
    return AsyncStorage.getItem(key);
  },
  setItem: async (key: string, value: string): Promise<void> => {
    pendingWrites.set(key, value);
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      void flushPendingWrites();
    }, FLUSH_MS);
  },
  removeItem: async (key: string): Promise<void> => {
    // Remove is user-explicit (logout, schema bump) — never debounced.
    pendingWrites.delete(key);
    await AsyncStorage.removeItem(key);
  },
};

// Module-scoped AppState listener — flushes on background/inactive to survive
// process kill. Subscription lives for app lifetime; no cleanup needed.
// (Imported as RNAppState to avoid collision with the local AppState interface
// defined below, which describes the Zustand store shape.)
RNAppState.addEventListener("change", (state: AppStateStatus) => {
  if (state === "background" || state === "inactive") {
    void flushPendingWrites();
  }
});

// --- Dev activity logger middleware (zero-cost in production) ---
// Uses `any` for the middleware wrapper types because Zustand's internal
// StateCreator type includes middleware mutator arrays that are impossible
// to type correctly from outside. This is dev-only infrastructure — the
// runtime behavior is fully type-safe (it just wraps `set` calls).
const devLoggerMiddleware = <T extends object>(
  config: (set: any, get: any, api: any) => T
) => (set: any, get: any, api: any): T => {
  const loggedSet = (partial: any, replace?: boolean) => {
    if (!__DEV__) {
      set(partial, replace);
      return;
    }
    const prev = get();
    set(partial, replace);
    const next = get();
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(next)) {
      if (typeof next[key] === "function") continue; // skip action methods
      if (prev[key] !== next[key]) {
        changed[key] = {
          from: summarize(prev[key]),
          to: summarize(next[key]),
        };
      }
    }
    if (Object.keys(changed).length > 0) {
      const actionName =
        typeof partial === "function"
          ? "(updater)"
          : Object.keys(partial as object).join(", ");
      logger.store(`set(${actionName})`, { changed });
    }
  };
  return config(loggedSet, get, api);
};

/** Summarize a value for log output — avoid dumping huge arrays/objects. */
function summarize(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === "string")
    return val.length > 80 ? val.slice(0, 80) + "\u2026" : val;
  if (typeof val === "number" || typeof val === "boolean") return val;
  if (Array.isArray(val)) return `Array(${val.length})`;
  if (typeof val === "object") {
    const keys = Object.keys(val);
    return `{${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", \u2026" : ""}}`;
  }
  return String(val);
}

/** @deprecated Removed in v4 — kept only for migration safety. */
export interface DeckBatch {
  batchSeed: number;
  cards: Recommendation[];
  activePills: string[];
  prefsHash: string;
  timestamp: number;
}

interface AppState {
  // Hydration flag — true after Zustand finishes restoring from AsyncStorage
  _hasHydrated: boolean;

  // Auth state
  user: User | null;
  isAuthenticated: boolean;

  // User data
  profile: User | null;

  // Session state
  currentSession: CollaborationSession | null;
  availableSessions: CollaborationSession[];
  pendingInvites: CollaborationInvite[];
  isInSolo: boolean;

  // Recommendations state
  currentCardIndex: number;

  // Deck state metadata. Full swipe history lives in deckSessionHistoryStore
  // so an append cannot serialize/fan out through this global persisted store.
  deckPrefsHash: string;
  deckSchemaVersion: number;

  // [ORCH-0504] Deck preferences refresh counter — incremented each time the
  // user saves preferences. Used as part of the AsyncStorage key schema in
  // SwipeableCards (mingla_card_state_{mode}_{refreshKey}_*). MUST be
  // persisted so cross-session lookups find their keys; previously lived as
  // local useState in AppStateManager → reset on cold launch → AsyncStorage
  // orphans and the deck came back from card 1 after any prior pref save.
  // Phase 2.5 is expected to migrate full swipe state into a Zustand-persisted
  // registry; until then this counter is the persistence unit that keeps
  // swipe state keys stable across cold launches.
  preferencesRefreshKey: number;

  // UI overlay state (not persisted)
  showAccountSettings: boolean;

  // META-ORCH-1187 [Growth Analytics Hub] — in-app analytics opt-out (§4.F(b)).
  // true = the user opted OUT of product analytics. Default false (opted in,
  // anonymous, no IDFA) — consistent with the Mixpanel/AppsFlyer posture; the
  // Settings "Analytics" toggle lets the user opt OUT. Persisted (a privacy
  // choice is a device preference, NOT cleared on logout). postHogService reads
  // it: opt-out → posthog.optOut(); opt-in → posthog.optIn().
  analyticsOptOut: boolean;

  // ─── ORCH-0679 Wave 2.8 Path B — Tab state registry (NOT persisted) ────────
  // Session-scoped storage to preserve scroll position, filter state, and
  // active panel/sub-tab across tab unmount/remount. Path B switched the tab
  // rendering pattern from "all 6 always mounted" to "only active tab mounted"
  // — this registry is what makes that switch UX-equivalent (or better) than
  // the old all-mounted approach.
  // Spec §3-§4 (SPEC_ORCH-0679_WAVE2_8_PATH_B_TAB_MOUNT_UNMOUNT.md).
  tabScroll: {
    discover_main: number;
    discover_stays: number;
    connections_friends: number;
    connections_add: number;
    connections_blocked: number;
    saved: number;
    likes_saved: number;
    likes_calendar: number;
    profile: number;
  };
  // Discover filter state — null = use component defaults on first mount.
  // Type kept loose (any) here to avoid circular import; DiscoverScreen owns the shape.
  // ORCH-0809 M2: replaced `price` with `segment` (price filter deleted from Discover).
  // `segment` is a DiscoverSegmentSlug ("music" | "sports" in M1). Loose strings here
  // to avoid circular import — typed narrowing happens at the DiscoverScreen consumer.
  discoverFilters: { date: string; segment: string; genre: string } | null;
  // Issue #1423 — session-only Stay discovery state. It is deliberately absent
  // from partialize, like every other tab registry value.
  discoverStayFilters: {
    destinationQuery: string | null;
    checkIn: string | null;
    checkOut: string | null;
    adults: number;
    children: number;
    rooms: number;
    propertyKinds: string[];
    amenities: string[];
    confirmationMode: 'request' | 'instant' | null;
  } | null;
  // Saved filters
  savedFilters: {
    searchQuery: string;
    selectedCategory: string | null;
    matchScoreFilter: number | null;
    dateRangeFilter: 'all' | '7' | '30';
    sortOption: 'newest' | 'oldest' | 'matchHigh' | 'matchLow';
  } | null;
  // Active panel/sub-tab state
  connectionsActivePanel: 'friends' | 'add' | 'blocked' | null;
  connectionsFriendsModalTab: 'friend-list' | 'requests' | 'add' | null;
  likesActiveTab: 'saved' | 'calendar';
  // ORCH-1016 / #1423 — Discover capsule selection across tab unmount.
  discoverActiveTab: 'events' | 'trips' | 'stays';
  // #4073 — one-page Discover UI state. Server state remains in React Query.
  // These fields are intentionally absent from partialize (session-only).
  discoverSelectedKind: import('../types/discoverFeed').DiscoverKind | null;
  discoverFiltersByKind: Partial<Record<
    import('../types/discoverFeed').DiscoverKind,
    import('../types/discoverFeed').DiscoverFiltersV2
  >>;
  discoverPendingWatchCity: string | null;
  /**
   * #4969 (D3) — a one-shot "open Discover on this kind with these filters"
   * request (e.g. Find similar from an ended experience). DiscoverScreen applies
   * it once and clears it. Session-only, like the other Discover fields.
   */
  discoverPendingFilters: import('../types/discoverFeed').DiscoverFiltersV2 | null;

  // Actions
  setAuth: (user: User | null) => void;
  setProfile: (profile: User | null) => void;
  // Session actions
  setCurrentSession: (session: CollaborationSession | null) => void;
  setAvailableSessions: (sessions: CollaborationSession[]) => void;
  setPendingInvites: (invites: CollaborationInvite[]) => void;
  setIsInSolo: (isInSolo: boolean) => void;

  // Recommendations actions
  setCurrentCardIndex: (index: number) => void;
  setShowAccountSettings: (show: boolean) => void;
  // META-ORCH-1187 — toggle the analytics opt-out (Settings "Analytics" row).
  setAnalyticsOptOut: (optOut: boolean) => void;

  // Deck session actions
  resetDeckHistory: (newPrefsHash: string) => void;

  // [ORCH-0504] Mutator for preferencesRefreshKey. Accepts either a new value
  // or an updater function (to support `setPreferencesRefreshKey((k) => k + 1)`
  // idiom used at AppStateManager + app/index.tsx pref-save call sites).
  setPreferencesRefreshKey: (updater: number | ((prev: number) => number)) => void;

  // ─── ORCH-0679 Wave 2.8 Path B — Tab registry setters ──────────────────────
  setTabScroll: (key: keyof AppState['tabScroll'], y: number) => void;
  setDiscoverFilters: (filters: AppState['discoverFilters']) => void;
  setDiscoverStayFilters: (filters: AppState['discoverStayFilters']) => void;
  setSavedFilters: (filters: AppState['savedFilters']) => void;
  setConnectionsActivePanel: (panel: AppState['connectionsActivePanel']) => void;
  setConnectionsFriendsModalTab: (tab: AppState['connectionsFriendsModalTab']) => void;
  setLikesActiveTab: (tab: 'saved' | 'calendar') => void;
  setDiscoverActiveTab: (tab: 'events' | 'trips' | 'stays') => void;
  setDiscoverSelectedKind: (kind: import('../types/discoverFeed').DiscoverKind | null) => void;
  setDiscoverFiltersByKind: (filters: AppState['discoverFiltersByKind']) => void;
  setDiscoverPendingWatchCity: (cityKey: string | null) => void;
  setDiscoverPendingFilters: (filters: import('../types/discoverFeed').DiscoverFiltersV2 | null) => void;

  // Utilities
  clearUserData: () => void;
}

export const useAppStore = create<AppState>()(
  persist(
    devLoggerMiddleware<AppState>((set, get, _api) => ({
      // Initial state
      // RELIABILITY: _hasHydrated is NOT persisted — starts false every cold start.
      // Set to true by onRehydrateStorage. index.tsx gates on this to ensure the
      // profile gate sees hydrated profile (not default null). Without this, Android
      // shows permanent "Getting things ready" when profile fetch fails with expired token.
      _hasHydrated: false,
      user: null,
      isAuthenticated: false,
      profile: null,
      currentSession: null,
      availableSessions: [],
      pendingInvites: [],
      isInSolo: true,
      currentCardIndex: 0,
      deckPrefsHash: '',
      deckSchemaVersion: DECK_SCHEMA_VERSION,
      preferencesRefreshKey: 0, // [ORCH-0504] persisted refresh counter
      showAccountSettings: false,
      // META-ORCH-1187 — default opted IN (anonymous product analytics).
      analyticsOptOut: false,

      // ─── ORCH-0679 Wave 2.8 Path B — Tab registry initial state ──────────
      tabScroll: {
        discover_main: 0,
        discover_stays: 0,
        connections_friends: 0,
        connections_add: 0,
        connections_blocked: 0,
        saved: 0,
        likes_saved: 0,
        likes_calendar: 0,
        profile: 0,
      },
      discoverFilters: null,
      discoverStayFilters: null,
      savedFilters: null,
      connectionsActivePanel: null,
      connectionsFriendsModalTab: null,
      likesActiveTab: 'saved',
      discoverActiveTab: 'events',
      discoverSelectedKind: null,
      discoverFiltersByKind: {},
      discoverPendingWatchCity: null,
      discoverPendingFilters: null,

      // Auth actions
      setAuth: (user) => {
        set({
          user,
          isAuthenticated: !!user,
        });

        if (!user) {
          get().clearUserData();
        }
      },

      // User data actions
      //
      // ORCH-1148 [consumer phone blocker] — the store `user` is seeded from the
      // Supabase AUTH user (`session.user`, via setAuth), which does NOT carry
      // `profiles.phone`. Phone lives only on the separately-loaded `profiles`
      // row. Consumers that read `user.phone` (e.g. VenueReserveSheet's
      // `needsPhone`/`composedPhoneE164`) therefore saw an empty phone for a
      // signed-in user WITH a profile phone → forced phone prompt that, if left
      // blank, hit the server `buyer_phone_required` 400. Fix: whenever a profile
      // is loaded, mirror its `phone` (when present) onto the store `user` so
      // every `user.phone` reader gets the real value. Single chokepoint —
      // covers useAuthSimple, AppStateManager, OnboardingFlow, AccountSettings,
      // and authService profile loads alike. Null/absent profile clears nothing
      // on `user` (logout goes through clearUserData).
      setProfile: (profile) =>
        set((state: AppState) => {
          const nextProfilePhone =
            typeof profile?.phone === "string" && profile.phone.trim().length > 0
              ? profile.phone
              : null;
          const nextUser =
            state.user && nextProfilePhone && state.user.phone !== nextProfilePhone
              ? { ...state.user, phone: nextProfilePhone }
              : state.user;
          return { profile, user: nextUser };
        }),

      // Session actions
      setCurrentSession: (currentSession) => set({ currentSession }),
      setAvailableSessions: (availableSessions) => set({ availableSessions }),
      setPendingInvites: (pendingInvites) => set({ pendingInvites }),
      setIsInSolo: (isInSolo) => set({ isInSolo }),

      // Recommendations actions
      setCurrentCardIndex: (currentCardIndex) => set({ currentCardIndex }),
      setShowAccountSettings: (showAccountSettings) =>
        set({ showAccountSettings }),
      // META-ORCH-1187 — persist the analytics opt-out choice.
      setAnalyticsOptOut: (analyticsOptOut) => set({ analyticsOptOut }),

      // [ORCH-0504] Updater supports both raw number and (prev) => next forms.
      // Mirrors React's useState setter shape so call sites using
      // `setPreferencesRefreshKey((k: number) => k + 1)` continue to work
      // unchanged after lifting from AppStateManager useState into Zustand.
      setPreferencesRefreshKey: (updater) =>
        set((state: AppState) => ({
          preferencesRefreshKey:
            typeof updater === 'function'
              ? updater(state.preferencesRefreshKey)
              : updater,
        })),

      // ─── ORCH-0679 Wave 2.8 Path B — Tab registry setters ────────────────
      setTabScroll: (key, y) =>
        set((state: AppState) => {
          const nextY = Math.round(y);
          if (Math.abs((state.tabScroll[key] ?? 0) - nextY) < 2) {
            return state;
          }
          return {
            tabScroll: { ...state.tabScroll, [key]: nextY },
          };
        }),
      setDiscoverFilters: (discoverFilters) => set({ discoverFilters }),
      setDiscoverStayFilters: (discoverStayFilters) => set({ discoverStayFilters }),
      setSavedFilters: (savedFilters) => set({ savedFilters }),
      setConnectionsActivePanel: (connectionsActivePanel) => set({ connectionsActivePanel }),
      setConnectionsFriendsModalTab: (connectionsFriendsModalTab) => set({ connectionsFriendsModalTab }),
      setLikesActiveTab: (likesActiveTab) => set({ likesActiveTab }),
      setDiscoverActiveTab: (discoverActiveTab) => set({ discoverActiveTab }),
      setDiscoverSelectedKind: (discoverSelectedKind) => set({ discoverSelectedKind }),
      setDiscoverFiltersByKind: (discoverFiltersByKind) => set({ discoverFiltersByKind }),
      setDiscoverPendingWatchCity: (discoverPendingWatchCity) => set({ discoverPendingWatchCity }),
      setDiscoverPendingFilters: (discoverPendingFilters) => set({ discoverPendingFilters }),

      // Deck metadata action. History reset is explicitly paired by callers
      // with the dedicated deckSessionHistoryStore.
      resetDeckHistory: (newPrefsHash) => set({
        deckPrefsHash: newPrefsHash,
      }),

      // Utilities
      clearUserData: () => {
        // Logout clears the dedicated full-card history and forces its newest
        // generation durable without re-entering the global persisted blob.
        void resetAndFlushDeckSessionHistory();
        set({
          user: null,
          isAuthenticated: false,
          profile: null,
          currentSession: null,
          availableSessions: [],
          pendingInvites: [],
          isInSolo: true,
          currentCardIndex: 0,
          deckPrefsHash: '',
          deckSchemaVersion: DECK_SCHEMA_VERSION,
          // [ORCH-0504] Constitutional #6: logout clears everything. The next
          // user starts at refreshKey=0, producing fresh AsyncStorage keys.
          preferencesRefreshKey: 0,
          // ORCH-0679 Wave 2.8: clear tab registry on logout (Constitution #6)
          tabScroll: {
            discover_main: 0,
            discover_stays: 0,
            connections_friends: 0,
            connections_add: 0,
            connections_blocked: 0,
            saved: 0,
            likes_saved: 0,
            likes_calendar: 0,
            profile: 0,
          },
          discoverFilters: null,
          discoverStayFilters: null,
          savedFilters: null,
          connectionsActivePanel: null,
          connectionsFriendsModalTab: null,
          likesActiveTab: 'saved',
          discoverActiveTab: 'events',
          discoverSelectedKind: null,
          discoverFiltersByKind: {},
          discoverPendingWatchCity: null,
      discoverPendingFilters: null,
        });
      },
    })),  // end of state definition + devLoggerMiddleware
    {
      name: "mingla-mobile-storage",
      // ORCH-0675 Wave 1 — debouncedAsyncStorage wrapper required.
      // (I-ZUSTAND-PERSIST-DEBOUNCED) AppState background flush above
      // prevents data loss on app kill. Do NOT revert to raw AsyncStorage.
      storage: createJSONStorage(() => debouncedAsyncStorage),
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        profile: state.profile,
        // currentSession, isInSolo, availableSessions, pendingInvites are intentionally
        // NOT persisted. They are refreshed from the database on every app open via
        // loadActiveSession(). Persisting them would risk showing stale session state.
        currentCardIndex: state.currentCardIndex,
        // Deck metadata only. Full history has an isolated generation-stamped key.
        deckPrefsHash: state.deckPrefsHash,
        deckSchemaVersion: state.deckSchemaVersion,
        // [ORCH-0504] I-REFRESHKEY-PERSISTED — the AsyncStorage swipe-state key
        // schema `mingla_card_state_${mode}_${refreshKey}_*` depends on this
        // value being stable across cold launches. Pre-fix: local useState in
        // AppStateManager → reset to 0 on cold launch → orphan AsyncStorage
        // keys → deck reset to card 1.
        preferencesRefreshKey: state.preferencesRefreshKey,
        // META-ORCH-1187 — persist the analytics opt-out (privacy preference).
        analyticsOptOut: state.analyticsOptOut,
      }),
      onRehydrateStorage: () => (state) => {
        // Migration safety: clear old deck-batch fields when schema changes.
        if (state && state.deckSchemaVersion !== DECK_SCHEMA_VERSION) {
          (state as any).deckBatches = undefined;
          (state as any).currentDeckBatchIndex = undefined;
          state.deckSchemaVersion = DECK_SCHEMA_VERSION;
        }
        // Dedicated history hydration copies a valid legacy array first. The
        // global in-memory shape must never regain that hot-path field.
        if (state) {
          delete (state as Partial<AppState> & { sessionSwipedCards?: unknown })
            .sessionSwipedCards;
        }
        // [ORCH-0504] Backward-compat guard — pre-fix storage did not persist
        // `preferencesRefreshKey`; hydrated state from those users will have
        // `undefined` here. Default to 0 (same as fresh cold launch). Next
        // pref save writes a correctly-keyed AsyncStorage entry and
        // subsequent cold launches restore from it. No DECK_SCHEMA_VERSION
        // bump needed — the failure mode of pre-fix hydration is graceful
        // (missing field → 0 default), not corrupting.
        if (state && typeof state.preferencesRefreshKey !== 'number') {
          state.preferencesRefreshKey = 0;
        }
        // Hold the existing app hydration gate until exact deck history has
        // either restored/migrated or safely surfaced its non-PII failure.
        void hydrateDeckSessionHistory().finally(() => {
          useAppStore.setState({ _hasHydrated: true });
        });
      },
    }
  )
);

// #4238 P1-4: the checkout and RevenueCat paths read the "share usage data"
// switch through services/analyticsOptOut.ts without loading this store.
registerExplorerAnalyticsOptOutReader(
  () => useAppStore.getState().analyticsOptOut === true,
);
