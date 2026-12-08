import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import ExpandedCardModal from '../ExpandedCardModal';
import { useSharedCardArrivalStore, type SharedCardArrival } from '../../store/sharedCardArrivalStore';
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
 */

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
  userId: string | undefined;
  accountPreferences?: { currency: string; measurementSystem: 'Metric' | 'Imperial' };
  /** Shows the person's own deck underneath the card. */
  onShowDeck: () => void;
};

const capture = (event: 'share_native_opened' | 'share_failure', properties: Record<string, string | number | boolean>): void => {
  mixpanelService.track(event, properties);
  logAppsFlyerEvent(event, properties);
};

export default function SharedCardArrivalHost({ userId, accountPreferences, onShowDeck }: Props): React.ReactElement | null {
  const { t } = useTranslation(['chat']);
  const pending = useSharedCardArrivalStore((s) => s.pending);
  const clear = useSharedCardArrivalStore((s) => s.clear);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [savedNow, setSavedNow] = useState(false);
  const savedCardsQuery = useSavedCards(userId);
  const onShowDeckRef = useRef(onShowDeck);
  onShowDeckRef.current = onShowDeck;

  useEffect(() => {
    if (pending === null) {
      setLoaded(null);
      setLoading(false);
      setSavedNow(false);
      return;
    }
    let settled = false;
    let cancelled = false;
    const arrival = pending;
    setLoaded(null);
    setSavedNow(false);
    setLoading(true);
    onShowDeckRef.current();

    const fail = (): void => {
      if (settled || cancelled) return;
      settled = true;
      setLoading(false);
      capture('share_failure', { failure_type: 'resolver', reason: 'native_card_unavailable', recipient_app: 'consumer', recipient_surface: 'deck_card' });
      Alert.alert(SHARED_CARD_COPY.errorTitle, SHARED_CARD_COPY.errorBody, [
        { text: SHARED_CARD_COPY.cancel, style: 'cancel', onPress: () => clear() },
        { text: SHARED_CARD_COPY.retry, onPress: () => setAttempt((value) => value + 1) },
      ]);
    };
    const timer = setTimeout(fail, SHARED_CARD_LOAD_TIMEOUT_MS);

    nativeContentCardSnapshotService.resolveByShareCode(arrival.code).then((result) => {
      if (settled || cancelled) return;
      settled = true;
      clearTimeout(timer);
      setLoading(false);
      if (result === null) {
        capture('share_failure', { failure_type: 'resolver', reason: 'gone', recipient_app: 'consumer', recipient_surface: 'deck_card' });
        Alert.alert(SHARED_CARD_COPY.goneTitle, SHARED_CARD_COPY.goneBody, [
          { text: SHARED_CARD_COPY.ok, onPress: () => clear() },
        ]);
        return;
      }
      // Seth, 8 Dec 2026: the person who shared the link sees no "From" row.
      const sharedFrom = result.viewerIsSharer ? null : arrival.sharedBy;
      setLoaded({ card: cardPayloadToExpandedCardData(result.card), sharedFrom, arrival });
      capture('share_native_opened', { kind: result.kind, version: result.version, short_code: arrival.code, recipient_app: 'consumer', recipient_surface: 'deck_card', outcome: 'resolved' });
    }).catch((error: unknown) => {
      clearTimeout(timer);
      console.warn('[SharedCardArrival] could not resolve the shared card', error);
      fail();
    });

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pending, attempt, clear]);

  // The arrival toast, once, after the sheet's window is up.
  useEffect(() => {
    if (loaded === null || loaded.arrival.arrival !== 'resume') return;
    const timer = setTimeout(() => {
      toastManager.info(sharedCardArrivalToast(loaded.sharedFrom?.firstName ?? null));
    }, SHARED_CARD_TOAST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loaded]);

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

  if (pending === null) return null;
  if (loading) {
    return (
      <View style={styles.loadingOverlay} pointerEvents="none" testID="shared-card-loading">
        <ActivityIndicator size="large" color={colors.primary[500]} accessibilityLabel={SHARED_CARD_COPY.loadingA11y} />
      </View>
    );
  }
  if (loaded === null) return null;
  return (
    <ExpandedCardModal
      visible
      target={{ kind: 'nightOut', data: loaded.card }}
      onClose={() => clear()}
      onSave={handleSave}
      onShare={(card) => openExpandedCardContentShare(card, 'explorer_expanded')}
      shareProducerSurface="explorer_expanded"
      isSaved={isSaved}
      currentMode="solo"
      accountPreferences={accountPreferences}
      sharedFrom={loaded.sharedFrom}
      sharedArrival
    />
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
