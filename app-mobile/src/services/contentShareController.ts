import type { ShareEntityKind } from '@mingla/sharing';
import { curatedCompositionIdentity } from './contentShareIdentity';
import type { ContentShareIdentity, ShareMessageContext } from './contentShareAdapter';
import type { ExpandedCardData } from '../types/expandedCardTypes';

export type ContentShareProducerSurface =
  | 'explorer_expanded'
  | 'calendar_expanded'
  | 'saved_expanded'
  | 'session_expanded'
  | 'chat_expanded'
  | 'collab_locked_expanded'
  | 'collab_saved_expanded'
  | 'discover_expanded'
  | 'friend_profile_expanded'
  | 'direct';

export type OpenContentShareInput = {
  kind: ShareEntityKind;
  identity: ContentShareIdentity;
  messageContext?: ShareMessageContext;
  producerSurface?: ContentShareProducerSurface;
  /** #4832 — the opener's own title, shown while preparing or after a failure. Never part of the request key. */
  title?: string;
};

let handler: ((input: OpenContentShareInput) => void) | null = null;

const sheetClosedListeners = new Set<() => void>();

/** #4832 — the share sheet's native window has gone; surfaces behind it may reset touch state. */
export function subscribeContentShareSheetClosed(listener: () => void): () => void {
  sheetClosedListeners.add(listener);
  return () => { sheetClosedListeners.delete(listener); };
}

export function notifyContentShareSheetClosed(): void {
  for (const listener of Array.from(sheetClosedListeners)) {
    try { listener(); } catch (error: unknown) {
      console.info('[content-share] sheet-closed listener failed', { reason: error instanceof Error ? error.name : 'unknown' });
    }
  }
}

export function registerContentShareHandler(next: ((input: OpenContentShareInput) => void) | null): void {
  handler = next;
}

export function openUnifiedContentShare(input: OpenContentShareInput): void {
  if (!handler) throw new Error('unified_share_provider_unavailable');
  handler(input);
}

export type ExpandedSharePreferences = {
  timeOfDay?: string; dayOfWeek?: string; planningTimeframe?: string;
} | null | undefined;

/**
 * #4832 — THE card an expanded-card Share sends, captured at press admission:
 * the card plus its frozen message context (the person's planning preference).
 * `ExpandedCardModal` calls it on tap and the deck calls it on expand to
 * pre-warm, so both build byte-identical share requests.
 */
export function captureExpandedShareCard(cardToCapture: ExpandedCardData, userPreferences: ExpandedSharePreferences): ExpandedCardData {
  const planningPreference = cardToCapture.shareMessageContext?.planningPreference ?? {
    timeOfDay: userPreferences?.timeOfDay ?? 'Afternoon',
    dayOfWeek: userPreferences?.dayOfWeek ?? 'Weekend',
    planningTimeframe: userPreferences?.planningTimeframe ?? 'This month',
  };
  const shareMessageContext = Object.freeze({
    ...cardToCapture.shareMessageContext,
    planningPreference: typeof planningPreference === 'string'
      ? planningPreference
      : Object.freeze({ ...planningPreference }),
  });
  return Object.freeze({
    ...cardToCapture,
    shareMessageContext,
  });
}

/**
 * #4832 — the kind, identity and message context an expanded card shares
 * with. Display facts never become identity: curated cards use their ordered
 * place composition (or their persisted source record), and single-place cards
 * use only stored identifiers.
 */
export function expandedCardContentShareRequest(card: ExpandedCardData): Required<Pick<OpenContentShareInput, 'kind' | 'identity'>> & Pick<OpenContentShareInput, 'messageContext'> {
  const curated = curatedCompositionIdentity(card);
  if (card.cardType === 'curated' || curated !== null) {
    const identity: ContentShareIdentity = card.sourceRecordId
      ? { sourceScope: card.sourceScope, sourceRecordId: card.sourceRecordId }
      : curated ?? { stopPlaceIds: [] };
    if (!identity.sourceRecordId && (identity.stopPlaceIds?.length ?? 0) === 0) {
      throw new Error('expanded_share_identity_unavailable');
    }
    return { kind: 'curated', identity, messageContext: card.shareMessageContext };
  }

  const identity: ContentShareIdentity = {
    sourceScope: card.sourceScope,
    sourceRecordId: card.sourceRecordId,
    placePoolId: card.placePoolId,
    googlePlaceId: card.googlePlaceId,
    savedCardId: card.savedCardId,
  };
  if (!identity.sourceRecordId && !identity.placePoolId && !identity.googlePlaceId && !identity.savedCardId) {
    throw new Error('expanded_share_identity_unavailable');
  }
  return { kind: 'place', identity, messageContext: card.shareMessageContext };
}

/**
 * Canonical expanded-card adapter for the nine #1880 render sites.
 *
 * The exact card captured at press admission is passed here only after the
 * expanded RN modal has acknowledged native dismissal.
 */
export function openExpandedCardContentShare(
  card: ExpandedCardData,
  producerSurface: Exclude<ContentShareProducerSurface, 'direct'>,
): void {
  openUnifiedContentShare({
    ...expandedCardContentShareRequest(card), producerSurface,
    title: typeof card.title === 'string' && card.title.trim() ? card.title.trim() : undefined,
  });
}
