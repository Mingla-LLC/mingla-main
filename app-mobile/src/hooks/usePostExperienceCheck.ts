import { useEffect, useRef, useState, useCallback } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useAppStore } from '../store/appStore';
import { supabase } from '../services/supabase';

// ── Types ───────────────────────────────────────────────────────────────────

/**
 * A place the user can rate.
 *
 * #1687 — `calendarEntryId`, `scheduledAt` and `cardData` are OPTIONAL. They are
 * always set on the scheduled path below, which is the only producer of this
 * shape from `calendar_entries`. They are absent on the voluntary "Been here"
 * path, which is anchored to the PLACE (`place_pool_id` / `google_place_id` /
 * `card_id`) and has no calendar entry at all — `place_reviews.calendar_entry_id`
 * has always been nullable, and the only genuinely calendar-dependent code in the
 * modal is the reschedule handler, which that path never reaches.
 */
export interface PendingExperienceReview {
  calendarEntryId?: string;
  cardId: string;
  placeName: string;
  placeAddress?: string;
  placeCategory?: string;
  placeImage?: string;
  placePoolId?: string;
  googlePlaceId?: string;
  scheduledAt?: string;
  cardData?: any;
}

// ── Constants ───────────────────────────────────────────────────────────────

const MODAL_DELAY_MS = 3_000;
/**
 * MINGLA-INVARIANT: I-4943-EXPLORER-VISIT-PROMPT-ON-TIME | issue #4943 |
 * The prompt keeps its clock without polling: one read returns the earliest
 * unreviewed visit; if it is still ahead, a timer waits for that moment. The read
 * runs again on resume and when the calendar changes.
 * Gate: src/hooks/__tests__/issue_4943_b11_visit_timer.implementor.render.test.tsx
 */
/** After a dismissal that left the visit unreviewed, look once more after this long. */
const DISMISS_RECHECK_MS = 60_000;
/** A failed read is tried again after 1 min, then 2, 4 ... up to this long. */
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 15 * 60_000;
/** Phone timers overflow past ~24.8 days; a farther visit re-reads once a day. */
const MAX_TIMER_MS = 24 * 60 * 60_000;
/** One calendar edit can refresh the calendar more than once. */
const CALENDAR_SETTLE_MS = 1_000;

// ── Hook ────────────────────────────────────────────────────────────────────

export function usePostExperienceCheck() {
  const { user } = useAppStore();
  const queryClient = useQueryClient();

  const [pendingReview, setPendingReview] = useState<PendingExperienceReview | null>(null);
  const [showReviewModal, setShowReviewModal] = useState(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The next look at the calendar: the coming visit's moment, or a retry. */
  const nextCheckRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryDelayRef = useRef(RETRY_FIRST_MS);
  const isCheckingRef = useRef(false);
  /** A change arrived while a read was in flight: read once more after it. */
  const checkAgainRef = useRef(false);
  /** #4931 — set while a notification's visit holds the prompt. */
  const requestedRef = useRef(false);
  const hasCheckedRef = useRef(false);
  /**
   * #1687 rework (P2-2) — read by `deferScheduledPrompt`, which must not be
   * re-created every time `pendingReview` changes: it is passed to the modal's
   * `onCancel`/`onComplete`, and a callback identity that churns re-renders the
   * single mount for a signal it does not use.
   */
  const pendingReviewRef = useRef<PendingExperienceReview | null>(null);
  useEffect(() => {
    pendingReviewRef.current = pendingReview;
  }, [pendingReview]);

  /** The scheduled prompt's shape for one calendar entry. */
  const reviewFor = (entry: { id: string; card_id: string | null; card_data: any; scheduled_at: string }): PendingExperienceReview => {
    const cardData = entry.card_data || {};
    return {
      calendarEntryId: entry.id,
      cardId: entry.card_id || '',
      placeName: cardData.title || cardData.experience_title || 'your experience',
      placeAddress: cardData.address || undefined,
      placeCategory: cardData.category || undefined,
      placeImage: cardData.image || (Array.isArray(cardData.images) ? cardData.images[0] : undefined),
      placePoolId: cardData.place_pool_id || undefined,
      googlePlaceId: cardData.placeId || cardData.id || cardData.googlePlaceId || undefined,
      scheduledAt: entry.scheduled_at,
      cardData,
    };
  };

  // ── Core check function ─────────────────────────────────────────────────
  const checkRef = useRef<() => void>(() => {});
  const scheduleNextCheck = useCallback((delayMs: number) => {
    if (nextCheckRef.current) clearTimeout(nextCheckRef.current);
    nextCheckRef.current = setTimeout(() => {
      nextCheckRef.current = null;
      checkRef.current();
    }, Math.min(Math.max(delayMs, 0), MAX_TIMER_MS));
  }, []);
  const cancelNextCheck = useCallback(() => {
    if (nextCheckRef.current) clearTimeout(nextCheckRef.current);
    nextCheckRef.current = null;
  }, []);

  const userId = user?.id;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;

  const checkForPendingReviews = useCallback(async () => {
    if (!userId) return;
    if (isCheckingRef.current) {
      checkAgainRef.current = true;
      return;
    }

    isCheckingRef.current = true;
    cancelNextCheck();

    try {
      // The earliest visit still waiting for a review, past or to come.
      const { data: entries, error } = await supabase
        .from('calendar_entries')
        .select('id, card_id, card_data, scheduled_at, status, feedback_status')
        .eq('user_id', userId)
        .in('status', ['pending', 'confirmed'])
        .not('scheduled_at', 'is', null)
        .is('feedback_status', null)
        .is('archived_at', null)
        .order('scheduled_at', { ascending: true })
        .limit(1);

      if (userIdRef.current !== userId) return;

      if (error) throw new Error(error.message);
      retryDelayRef.current = RETRY_FIRST_MS;

      const entry = entries?.[0];
      const waitMs = entry ? Date.parse(entry.scheduled_at) - Date.now() : 0;

      if (!entry || waitMs > 0) {
        // #4931 — a visit a notification asked about stays on screen.
        if (!requestedRef.current) setPendingReview(null);
        if (entry) scheduleNextCheck(waitMs);
        return;
      }

      // #4931 — a visit a notification asked about is already on screen.
      if (requestedRef.current) return;

      setPendingReview(reviewFor(entry));

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      timerRef.current = setTimeout(() => {
        setShowReviewModal(true);
      }, MODAL_DELAY_MS);

    } catch (err) {
      console.error('[usePostExperienceCheck] Error checking pending reviews:', err);
      scheduleNextCheck(retryDelayRef.current);
      retryDelayRef.current = Math.min(retryDelayRef.current * 2, RETRY_MAX_MS);
    } finally {
      isCheckingRef.current = false;
      if (checkAgainRef.current) {
        checkAgainRef.current = false;
        checkRef.current();
      }
    }
  }, [userId, cancelNextCheck, scheduleNextCheck]);
  checkRef.current = () => { void checkForPendingReviews(); };

  // ── Check on mount (login) — once ───────────────────────────────────────
  useEffect(() => {
    if (user?.id && !hasCheckedRef.current) {
      hasCheckedRef.current = true;
      checkForPendingReviews();
    }
  }, [user?.id, checkForPendingReviews]);

  // ── Check when app comes to foreground ──────────────────────────────────
  useEffect(() => {
    const handleAppStateChange = (next: AppStateStatus) => {
      if (next === 'active' && user?.id) {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        checkForPendingReviews();
      }
    };

    const subscription = AppState.addEventListener('change', handleAppStateChange);

    return () => {
      subscription.remove();
    };
  }, [user?.id, checkForPendingReviews]);

  // ── Check when the calendar changes ─────────────────────────────────────
  // The social live channel and every calendar edit refresh ["calendarEntries"].
  useEffect(() => {
    if (!userId) return;
    let settle: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      if (event.query.queryKey[0] !== 'calendarEntries') return;
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => {
        settle = null;
        // A prompt that is up is re-read when it closes.
        if (!pendingReviewRef.current) checkRef.current();
      }, CALENDAR_SETTLE_MS);
    });
    return () => {
      if (settle) clearTimeout(settle);
      unsubscribe();
    };
  }, [userId, queryClient]);

  // The waiting timer belongs to one person.
  useEffect(() => cancelNextCheck, [userId, cancelNextCheck]);

  // ── Cleanup timer on unmount ────────────────────────────────────────────
  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  // ── Dismiss ─────────────────────────────────────────────────────────────
  const dismissReview = useCallback(() => {
    requestedRef.current = false;
    setShowReviewModal(false);
    setPendingReview(null);

    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    scheduleNextCheck(DISMISS_RECHECK_MS);
  }, [scheduleNextCheck]);

  /**
   * #1687 rework (P2-2) — RE-ARM the scheduled prompt instead of presenting it
   * in the same commit that closed a voluntary one.
   *
   * The check runs on every foreground and when a visit falls due, and arms the prompt
   * `MODAL_DELAY_MS` later. A voluntary "Been here" tap inside that window
   * correctly outranks it and holds the modal — but the timer keeps running, so
   * `showReviewModal` is already true by the time the user presses ✕, and the
   * SAME modal instance switched straight to the LOCKED scheduled prompt. The
   * user pressed a close button and got something they could not dismiss.
   *
   * The precedence is right and is untouched. Only the hand-off changes: the
   * scheduled prompt goes back to its arming state and presents on its own delay,
   * exactly as it would have if the tap had never happened.
   */
  const deferScheduledPrompt = useCallback(() => {
    setShowReviewModal(false);

    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!pendingReviewRef.current) return;

    timerRef.current = setTimeout(() => {
      setShowReviewModal(true);
    }, MODAL_DELAY_MS);
  }, []);

  // ── Recheck (called after a review is submitted) ────────────────────────
  const recheckPending = useCallback(async () => {
    requestedRef.current = false;
    setPendingReview(null);
    setShowReviewModal(false);
    hasCheckedRef.current = false;

    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    // Small delay to let the DB update propagate
    await new Promise((resolve) => setTimeout(resolve, 500));

    await checkForPendingReviews();
  }, [checkForPendingReviews]);

  // ── #4931: the visit a notification is about ────────────────────────────
  const requestVisitReview = useCallback(async (
    visit: { experienceId: string; calendarEntryId?: string },
  ): Promise<'shown' | 'reviewed' | 'missing' | 'error'> => {
    if (!user?.id) return 'error';
    // The push names the visit by its calendar entry, or by the card visited.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const byEntry = visit.calendarEntryId ?? (uuid.test(visit.experienceId) ? visit.experienceId : null);
    const columns = 'id, card_id, card_data, scheduled_at, status, feedback_status';
    const read = async (column: 'id' | 'card_id', value: string) => {
      const { data, error } = await supabase
        .from('calendar_entries')
        .select(columns)
        .eq('user_id', user.id)
        .eq(column, value)
        .is('archived_at', null)
        .order('scheduled_at', { ascending: false })
        .limit(1);
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    };
    try {
      const entry = (byEntry ? await read('id', byEntry) : null)
        ?? (await read('card_id', visit.experienceId));
      if (!entry) return 'missing';
      if (entry.feedback_status !== null) return 'reviewed';
      requestedRef.current = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setPendingReview(reviewFor(entry));
      setShowReviewModal(true);
      return 'shown';
    } catch (err) {
      console.warn('[usePostExperienceCheck] could not open that visit:', err);
      return 'error';
    }
  }, [user?.id]);

  // ── Return ──────────────────────────────────────────────────────────────
  return {
    pendingReview,
    showReviewModal,
    dismissReview,
    deferScheduledPrompt,
    recheckPending,
    requestVisitReview,
  };
}
