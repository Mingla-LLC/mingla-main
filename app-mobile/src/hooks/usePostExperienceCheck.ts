import { useEffect, useRef, useState, useCallback } from 'react';
import { AppState, AppStateStatus } from 'react-native';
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
const INTERVAL_CHECK_MS = 60_000;

// ── Hook ────────────────────────────────────────────────────────────────────

export function usePostExperienceCheck() {
  const { user } = useAppStore();

  const [pendingReview, setPendingReview] = useState<PendingExperienceReview | null>(null);
  const [showReviewModal, setShowReviewModal] = useState(false);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isCheckingRef = useRef(false);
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
  const checkForPendingReviews = useCallback(async () => {
    if (!user?.id) return;
    if (isCheckingRef.current) return;

    isCheckingRef.current = true;

    try {
      const now = new Date().toISOString();

      const { data: entries, error } = await supabase
        .from('calendar_entries')
        .select('id, card_id, card_data, scheduled_at, status, feedback_status')
        .eq('user_id', user.id)
        .in('status', ['pending', 'confirmed'])
        .lt('scheduled_at', now)
        .is('feedback_status', null)
        .is('archived_at', null)
        .order('scheduled_at', { ascending: true })
        .limit(1);

      if (error) {
        console.error('[usePostExperienceCheck] Query error:', error.message);
        return;
      }

      if (!entries || entries.length === 0) {
        setPendingReview(null);
        return;
      }

      // #4931 — a visit a notification asked about is already on screen.
      if (requestedRef.current) return;

      setPendingReview(reviewFor(entries[0]));

      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }

      timerRef.current = setTimeout(() => {
        setShowReviewModal(true);
      }, MODAL_DELAY_MS);

    } catch (err) {
      console.error('[usePostExperienceCheck] Error checking pending reviews:', err);
    } finally {
      isCheckingRef.current = false;
    }
  }, [user?.id]);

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

  // ── Periodic check every 60 seconds ─────────────────────────────────────
  useEffect(() => {
    if (!user?.id) return;

    intervalRef.current = setInterval(() => {
      if (!pendingReview && !showReviewModal) {
        checkForPendingReviews();
      }
    }, INTERVAL_CHECK_MS);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [user?.id, pendingReview, showReviewModal, checkForPendingReviews]);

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
  }, []);

  /**
   * #1687 rework (P2-2) — RE-ARM the scheduled prompt instead of presenting it
   * in the same commit that closed a voluntary one.
   *
   * The poll re-runs on every foreground and every 60s, and arms the prompt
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
