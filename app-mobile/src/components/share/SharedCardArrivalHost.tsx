import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import ExpandedCardModal from '../ExpandedCardModal';
import { useSharedCardArrivalStore, type SharedCardArrival } from '../../store/sharedCardArrivalStore';
import {
  NATIVE_SURFACE_TIMEOUT_MS, hasSurfaceEntry, isRequestPendingForOther, isSlotHeldByOther, surfacePhaseOf, useNativeSurfaceStore,
} from '../../store/nativeSurfaceStore';
import { nativeContentCardSnapshotService } from '../../services/nativeContentCardSnapshotService';
import { cardPayloadToExpandedCardData } from '../../services/cardPayloadAdapter';
import { savedCardsService } from '../../services/savedCardsService';
import { openExpandedCardContentShare } from '../../services/contentShareController';
import { mixpanelService } from '../../services/mixpanelService';
import { logAppsFlyerEvent } from '../../services/appsFlyerService';
import { useSavedCards } from '../../hooks/useSavedCards';
import { toastManager } from '../ui/Toast';
import { colors } from '../../constants/designSystem';
import type { ExpandedCardData, SharedFrom } from '../../types/expandedCardTypes';

/**
 * #4814 — a shared place or curated plan opens as the card, on top of the
 * person's own deck. The /s/<code> route hands the arrival over through
 * sharedCardArrivalStore; this host reads the stored card by share code and
 * shows the existing expanded card with a "From <name>" row. It never touches
 * the deck: closing the sheet just clears the arrival.
 *
 * #4832 R-6 — a managed surface. It is mounted once (stable, never `return
 * null` around the card, I-4832-NO-UNMOUNT-WHILE-PRESENTED) and moves through
 * idle → resolving → waiting → presenting → shown → closing → idle:
 *  - waiting: the card is resolved; it presents only when no other native
 *    window holds the slot and no other surface is about to present (Seth's
 *    picks 1–3: an open card or share sheet closes on the incoming link; any
 *    other sheet is never interrupted, the card waits for it);
 *  - presenting: not natively shown within NATIVE_SURFACE_TIMEOUT_MS → the
 *    card is hidden and "Couldn't open the card" offers Try again (no
 *    re-fetch) or Cancel; no invisible window, no silent failure;
 *  - closing: visible=false uncovers the deck in that commit; the arrival is
 *    cleared only once the window has natively gone;
 *  - a newer link replaces the shown card (Seth's pick 5: the newest wins).
 */

/** #4832 — the arrival card's id in nativeSurfaceStore. */
export const ARRIVAL_SURFACE_ID = 'expanded:arrival';

/**
 * #4832 rework 4 (P2, I-4832-NO-UNMOUNT-WHILE-PRESENTED) — what the shell tells
 * the arrival host. The host used to live INSIDE AppContent, but AppContent is
 * remounted as a whole when the session owner changes
 * (`<SessionManagementProvider key={sessionOwnerId}>`) and replaced by its
 * loading screen while auth loads. On a cold-start link the tester's log shows
 * the card presented, then `af_login`, then "Render: AuthLoading screen" and
 * "[native-surface] unmounted while presented expanded:arrival": the presented
 * window was torn down with the shell. The host now mounts ONCE above that
 * keyed subtree (SharedCardArrivalRoot) and the shell only publishes here.
 */
export type SharedCardArrivalShell = {
  ready: boolean;
  userId: string | undefined;
  accountPreferences?: { currency: string; measurementSystem: 'Metric' | 'Imperial' };
  showDeck: () => void;
};
const noop = (): void => undefined;
export const useSharedCardArrivalShellStore = create<{ shell: SharedCardArrivalShell; owner: number | null }>(() => ({
  shell: { ready: false, userId: undefined, showDeck: noop },
  owner: null,
}));

let nextShellOwner = 0;

/**
 * Called by the shell (AppContent) on every render; withdrawn (ready=false) when
 * it unmounts. #4832 rework 6: two shells can be mounted for a moment (two
 * index screens on a cold-start link); the last one to publish owns the shell,
 * and only the owner's unmount withdraws it.
 */
export function usePublishSharedCardArrivalShell(shell: SharedCardArrivalShell): void {
  const { ready, userId, accountPreferences, showDeck } = shell;
  const showDeckRef = useRef(showDeck);
  showDeckRef.current = showDeck;
  const ownerRef = useRef<number | null>(null);
  if (ownerRef.current === null) {
    nextShellOwner += 1;
    ownerRef.current = nextShellOwner;
  }
  useEffect(() => {
    useSharedCardArrivalShellStore.setState({
      shell: { ready, userId, accountPreferences, showDeck: () => showDeckRef.current() },
      owner: ownerRef.current,
    });
  }, [accountPreferences, ready, userId]);
  useEffect(() => () => {
    const { shell: current, owner } = useSharedCardArrivalShellStore.getState();
    if (owner !== ownerRef.current) return;
    useSharedCardArrivalShellStore.setState({ shell: { ...current, ready: false, showDeck: noop }, owner: null });
  }, []);
}

/**
 * #4832 rework 6: exactly one arrival host may act. It is mounted once in
 * app/_layout.tsx; a second mount (a regression) stays inert instead of
 * presenting the same card under the same surface id.
 */
let arrivalRootOwner: object | null = null;

/** Test seam: forget the arrival root owner. */
export function resetSharedCardArrivalRootForTests(): void {
  arrivalRootOwner = null;
}

/** The one stable arrival mount, above the session-keyed shell (see above). */
export function SharedCardArrivalRoot(): React.ReactElement | null {
  const shell = useSharedCardArrivalShellStore((s) => s.shell);
  const tokenRef = useRef<object>({});
  const [isPrimary, setIsPrimary] = useState(false);
  useLayoutEffect(() => {
    const token = tokenRef.current;
    if (arrivalRootOwner === null) {
      arrivalRootOwner = token;
      setIsPrimary(true);
    } else if (arrivalRootOwner !== token) {
      console.warn('[SharedCardArrival] a second arrival root is mounted; it stays inert');
    }
    return () => {
      if (arrivalRootOwner === token) arrivalRootOwner = null;
    };
  }, []);
  if (!isPrimary) return null;
  return (
    <SharedCardArrivalHost
      ready={shell.ready}
      userId={shell.userId}
      accountPreferences={shell.accountPreferences}
      onShowDeck={shell.showDeck}
    />
  );
}

export const SHARED_CARD_LOAD_TIMEOUT_MS = 10_000;
/** The arrival toast waits for the sheet's own window to be up. */
export const SHARED_CARD_TOAST_DELAY_MS = 400;

export const SHARED_CARD_COPY = {
  loadingA11y: 'Opening shared card',
  goneTitle: 'This card is no longer on Mingla',
  goneBody: 'Ask the sender to share it again.',
  errorTitle: "Couldn't open the card",
  errorBody: 'Check your connection, then try again.',
  retry: 'Try again',
  cancel: 'Cancel',
  ok: 'OK',
} as const;

export function sharedCardArrivalToast(firstName: string | null): string {
  return firstName ? `Here is the card ${firstName} sent you` : 'Here is the card you were sent';
}

type Loaded = { card: ExpandedCardData; sharedFrom: SharedFrom | null; arrival: SharedCardArrival };

type Props = {
  /** The person is in the app proper (signed in, onboarded). Until then nothing resolves; the link stays pending. */
  ready: boolean;
  userId: string | undefined;
  accountPreferences?: { currency: string; measurementSystem: 'Metric' | 'Imperial' };
  /** Shows the person's own deck underneath the card. */
  onShowDeck: () => void;
};

const capture = (event: 'share_native_opened' | 'share_failure', properties: Record<string, string | number | boolean>): void => {
  mixpanelService.track(event, properties);
  logAppsFlyerEvent(event, properties);
};

type Phase = 'idle' | 'resolving' | 'failed' | 'waiting' | 'presenting' | 'shown' | 'closing';

export default function SharedCardArrivalHost({ ready, userId, accountPreferences, onShowDeck }: Props): React.ReactElement {
  const { t } = useTranslation(['chat']);
  const pending = useSharedCardArrivalStore((s) => s.pending);
  const clear = useSharedCardArrivalStore((s) => s.clear);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [attempt, setAttempt] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNow, setSavedNow] = useState(false);
  const savedCardsQuery = useSavedCards(userId);
  const onShowDeckRef = useRef(onShowDeck);
  onShowDeckRef.current = onShowDeck;
  /** The arrival being resolved or shown; a different `pending` is a newer link. */
  const arrivalRef = useRef<SharedCardArrival | null>(null);
  /** Bumped to abandon an in-flight read. */
  const readTokenRef = useRef(0);
  const entryExists = useNativeSurfaceStore((s) => hasSurfaceEntry(s, ARRIVAL_SURFACE_ID));
  const entryShown = useNativeSurfaceStore((s) => surfacePhaseOf(s, ARRIVAL_SURFACE_ID) === 'shown');
  const slotFree = useNativeSurfaceStore((s) =>
    !isSlotHeldByOther(s, ARRIVAL_SURFACE_ID) && !isRequestPendingForOther(s, ARRIVAL_SURFACE_ID));

  const reset = useCallback((): void => {
    readTokenRef.current += 1;
    arrivalRef.current = null;
    setLoaded(null);
    setSavedNow(false);
    setPhase('idle');
  }, []);

  // A newer link (or a cleared one) replaces whatever this host is doing; the
  // newest wins (Seth's pick 5). A card on screen closes first.
  useEffect(() => {
    if (arrivalRef.current === null || pending === arrivalRef.current) return;
    if (phase === 'presenting' || phase === 'shown') setPhase('closing');
    else if (phase === 'resolving' || phase === 'waiting' || phase === 'failed') reset();
  }, [pending, phase, reset]);

  // closing → idle once the window has natively gone. The arrival is cleared
  // only if it is still the one that was on screen.
  useEffect(() => {
    if (phase !== 'closing' || entryExists) return;
    if (arrivalRef.current !== null && pending === arrivalRef.current) clear();
    reset();
  }, [clear, entryExists, pending, phase, reset]);

  // idle → resolving: read the stored card by share code (only in the app proper).
  useEffect(() => {
    if (!ready || pending === null || phase !== 'idle') return;
    const arrival = pending;
    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    arrivalRef.current = arrival;
    setLoaded(null);
    setSavedNow(false);
    setPhase('resolving');
    onShowDeckRef.current();
    const current = (): boolean => readTokenRef.current === token;

    const fail = (): void => {
      if (!current()) return;
      readTokenRef.current += 1;
      setPhase('failed');
      capture('share_failure', { failure_type: 'resolver', reason: 'native_card_unavailable', recipient_app: 'consumer', recipient_surface: 'deck_card' });
      Alert.alert(SHARED_CARD_COPY.errorTitle, SHARED_CARD_COPY.errorBody, [
        { text: SHARED_CARD_COPY.cancel, style: 'cancel', onPress: () => { clear(); reset(); } },
        { text: SHARED_CARD_COPY.retry, onPress: () => { reset(); setAttempt((value) => value + 1); } },
      ]);
    };
    const timer = setTimeout(fail, SHARED_CARD_LOAD_TIMEOUT_MS);

    nativeContentCardSnapshotService.resolveByShareCode(arrival.code).then((result) => {
      clearTimeout(timer);
      if (!current()) return;
      if (result === null) {
        readTokenRef.current += 1;
        setPhase('failed');
        capture('share_failure', { failure_type: 'resolver', reason: 'gone', recipient_app: 'consumer', recipient_surface: 'deck_card' });
        Alert.alert(SHARED_CARD_COPY.goneTitle, SHARED_CARD_COPY.goneBody, [
          { text: SHARED_CARD_COPY.ok, onPress: () => { clear(); reset(); } },
        ]);
        return;
      }
      // Seth, 8 Dec 2026: the person who shared the link sees no "From" row.
      const sharedFrom = result.viewerIsSharer ? null : arrival.sharedBy;
      setLoaded({ card: cardPayloadToExpandedCardData(result.card), sharedFrom, arrival });
      setPhase('waiting');
      capture('share_native_opened', { kind: result.kind, version: result.version, short_code: arrival.code, recipient_app: 'consumer', recipient_surface: 'deck_card', outcome: 'resolved' });
    }).catch((error: unknown) => {
      clearTimeout(timer);
      console.warn('[SharedCardArrival] could not resolve the shared card', error);
      fail();
    });
  }, [ready, pending, phase, attempt, clear, reset]);

  // A card is shown for one person. If the session owner changes (sign-out or
  // another account) while it is up, it closes properly (visible=false, native
  // dismiss) instead of outliving its session. A shell that only reloads keeps it.
  const shownForUserRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (phase === 'presenting' && shownForUserRef.current === undefined) shownForUserRef.current = userId;
    if (phase === 'idle') shownForUserRef.current = undefined;
    if ((phase === 'presenting' || phase === 'shown') && shownForUserRef.current !== undefined && userId !== shownForUserRef.current) {
      setPhase('closing');
    }
  }, [phase, userId]);

  // waiting → presenting once the slot is free and the shell is ready (no timer:
  // it waits on surfaces the person controls).
  useEffect(() => {
    if (phase !== 'waiting' || !slotFree || !ready) return;
    onShowDeckRef.current();
    setPhase('presenting');
  }, [phase, ready, slotFree]);

  useEffect(() => {
    if (phase === 'presenting' && entryShown) setPhase('shown');
  }, [entryShown, phase]);

  // presenting: iOS may refuse the window (card on card). Never leave it invisible.
  useEffect(() => {
    if (phase !== 'presenting') return undefined;
    const timer = setTimeout(() => {
      if (surfacePhaseOf(useNativeSurfaceStore.getState(), ARRIVAL_SURFACE_ID) === 'shown') return;
      console.warn('[SharedCardArrival] the card did not present');
      capture('share_failure', { failure_type: 'presentation', reason: 'not_presented', recipient_app: 'consumer', recipient_surface: 'deck_card' });
      setPhase('failed');
      Alert.alert(SHARED_CARD_COPY.errorTitle, SHARED_CARD_COPY.errorBody, [
        { text: SHARED_CARD_COPY.cancel, style: 'cancel', onPress: () => setPhase('closing') },
        { text: SHARED_CARD_COPY.retry, onPress: () => setPhase('waiting') },
      ]);
    }, NATIVE_SURFACE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  // The arrival toast, once, after the sheet's window is up.
  useEffect(() => {
    if (phase !== 'shown' || loaded === null || loaded.arrival.arrival !== 'resume') return undefined;
    const timer = setTimeout(() => {
      toastManager.info(sharedCardArrivalToast(loaded.sharedFrom?.firstName ?? null));
    }, SHARED_CARD_TOAST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loaded, phase]);

  const isSaved = savedNow || (loaded !== null && (savedCardsQuery.data ?? []).some((c) => c.id === loaded.card.id));

  const handleSave = useCallback(async (cardData: ExpandedCardData): Promise<void> => {
    if (isSaving || isSaved) return;
    if (!userId) {
      toastManager.error(t('chat:cardSaveFailedToast'));
      return;
    }
    setIsSaving(true);
    try {
      await savedCardsService.saveCard(userId, cardData, 'solo');
      setSavedNow(true);
      toastManager.success(t('chat:cardSavedToast'));
    } catch (error) {
      console.error('[SharedCardArrival] saveCard failed', error);
      toastManager.error(t('chat:cardSaveFailedToast'));
    } finally {
      setIsSaving(false);
    }
  }, [isSaving, isSaved, userId, t]);

  const handleClose = useCallback((): void => {
    setPhase((current) => (current === 'presenting' || current === 'shown' ? 'closing' : current));
  }, []);

  const visible = phase === 'presenting' || phase === 'shown';
  const target = useMemo(() => (loaded ? { kind: 'nightOut' as const, data: loaded.card } : null), [loaded]);

  return (
    <>
      {phase === 'resolving' ? (
        <View style={styles.loadingOverlay} pointerEvents="none" testID="shared-card-loading">
          <ActivityIndicator size="large" color={colors.primary[500]} accessibilityLabel={SHARED_CARD_COPY.loadingA11y} />
        </View>
      ) : null}
      <ExpandedCardModal
        surfaceId={ARRIVAL_SURFACE_ID}
        visible={visible}
        target={target}
        onClose={handleClose}
        onSave={handleSave}
        onShare={(card) => { openExpandedCardContentShare(card, 'explorer_expanded'); }}
        shareProducerSurface="explorer_expanded"
        isSaved={isSaved}
        currentMode="solo"
        accountPreferences={accountPreferences}
        sharedFrom={loaded?.sharedFrom ?? null}
        sharedArrival
      />
    </>
  );
}

const styles = StyleSheet.create({
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1000,
  },
});
