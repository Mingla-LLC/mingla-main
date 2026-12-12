export type CuratedCompositionIdentity = { stopPlaceIds: string[] };
export type SharePreviewTerminalState = 'loading' | 'covered' | 'coverless' | 'error';

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/**
 * Every Consumer curated surface converges on the same ordered composition.
 * Display facts are deliberately excluded; the server rehydrates them from
 * place_pool when the share is served.
 */
export function curatedCompositionIdentity(value: unknown): CuratedCompositionIdentity | null {
  const card = record(value);
  if (!card || !Array.isArray(card.stops)) return null;

  const stopPlaceIds: string[] = [];
  for (const rawStop of card.stops) {
    const stop = record(rawStop);
    if (!stop || typeof stop.placeId !== 'string') return null;
    const placeId = stop.placeId.trim();
    if (!placeId) return null;
    stopPlaceIds.push(placeId);
  }
  return { stopPlaceIds };
}

export function sharePreviewTerminalState(
  sharedCard: { s4Url?: unknown } | null,
  shareState: string,
): SharePreviewTerminalState {
  if (sharedCard) {
    return typeof sharedCard.s4Url === 'string' && sharedCard.s4Url.length > 0
      ? 'covered'
      : 'coverless';
  }
  return shareState === 'error' ? 'error' : 'loading';
}

export type SavedSourceIdentity =
  | { sourceScope: 'solo' | 'collaboration'; sourceRecordId: string }
  | Record<string, never>;

/**
 * #4832 — the saved-record half of a share identity, ONE owner for every share
 * surface. A source scope means nothing without the record it scopes: the server
 * checks a solo record against the viewer's own saves and a collaboration record
 * against session membership, and refuses a scope with no record. A friend's save
 * (raw card_data) carries `source` but no record id, so it gets neither and
 * shares by its place identity like a deck card. Both, or nothing.
 */
export function savedSourceIdentity(value: unknown): SavedSourceIdentity {
  const card = record(value);
  if (!card) return {};
  const scope = card.sourceScope;
  const recordId = typeof card.sourceRecordId === 'string' ? card.sourceRecordId.trim() : '';
  if ((scope !== 'solo' && scope !== 'collaboration') || !recordId) return {};
  return { sourceScope: scope, sourceRecordId: recordId };
}

/**
 * #4832 — what the chat's saved-card picker shares. A plan with its saved
 * record shares the record; without one it shares its ordered stops (as
 * ShareModal does); a place shares its saved record (if any) plus its place ids.
 */
export function chatPickerShareRequest(value: unknown): {
  kind: 'curated' | 'place';
  identity: { sourceScope?: 'solo' | 'collaboration'; sourceRecordId?: string; stopPlaceIds?: string[]; placePoolId?: string; googlePlaceId?: string };
} {
  const card = record(value) ?? {};
  const saved: { sourceScope?: 'solo' | 'collaboration'; sourceRecordId?: string } = savedSourceIdentity(card);
  const curated = card.cardType === 'curated' || (Array.isArray(card.stops) && card.stops.length > 0);
  if (curated) {
    return { kind: 'curated', identity: saved.sourceRecordId ? saved : (curatedCompositionIdentity(card) ?? {}) };
  }
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
  return {
    kind: 'place',
    identity: {
      ...saved,
      placePoolId: text(card.placePoolId) ?? text(card.place_pool_id),
      googlePlaceId: text(card.placeId) ?? text(card.googlePlaceId) ?? text(card.google_place_id) ?? text(card.id),
    },
  };
}
