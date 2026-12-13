import React, { useEffect, useLayoutEffect, useRef } from 'react';
import type { ShareEntityKind } from '@mingla/sharing';
import { useUnifiedShare } from './share/UnifiedShareProvider';
import { curatedCompositionIdentity, savedSourceIdentity } from '../services/contentShareIdentity';
import type { ContentShareIdentity, ShareMessageContext } from '../services/contentShareAdapter';

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  experienceData: any;
  dateTimePreferences: any;
  userPreferences?: any;
  accountPreferences?: any;
}

export type ContentShareCardRequest = {
  kind: ShareEntityKind;
  identity: ContentShareIdentity;
  messageContext: ShareMessageContext;
};

/**
 * #4832 C1 — the planning preference the deck's Share tap sends, from the
 * person's preferences. Mirrors `handleShareCard` in `AppHandlers.tsx` so a
 * pre-warm builds the same request key as the tap.
 */
export function shareDateTimePreferences(userPreferences: { timeOfDay?: string; dayOfWeek?: string; planningTimeframe?: string } | null | undefined): {
  timeOfDay: string; dayOfWeek: string; planningTimeframe: string;
} {
  return userPreferences
    ? {
        timeOfDay: userPreferences.timeOfDay || 'Afternoon',
        dayOfWeek: userPreferences.dayOfWeek || 'Weekend',
        planningTimeframe: userPreferences.planningTimeframe || 'This month',
      }
    : { timeOfDay: 'Afternoon', dayOfWeek: 'Weekend', planningTimeframe: 'This month' };
}

/**
 * #4832 C1 — THE card → share request mapping. The tap (below) and the deck
 * pre-warm both call it, so their single-flight / cache keys cannot drift.
 */
// Legacy card shapes from every Explorer surface arrive untyped (as `experienceData: any` did).
export function contentShareRequestForCard(experienceData: any, planningPreference: ShareMessageContext['planningPreference']): ContentShareCardRequest {
  const curated = curatedCompositionIdentity(experienceData);
  const explicitKind = experienceData.entityType;
  const kind: ShareEntityKind =
    explicitKind === 'brand' || explicitKind === 'event' || explicitKind === 'rsvp_event' ||
    explicitKind === 'trip' || explicitKind === 'experience' || explicitKind === 'venue'
      ? explicitKind
      : curated !== null || experienceData.cardType === 'curated' || Array.isArray(experienceData.stops)
        ? 'curated'
        : 'place';
  // #4832 — scope and record id together or not at all (a friend's save has no record id).
  const savedSource: { sourceScope?: 'solo' | 'collaboration'; sourceRecordId?: string } = savedSourceIdentity(experienceData);
  const identity: ContentShareIdentity = kind === 'curated'
    ? (savedSource.sourceRecordId
        ? savedSource
        : (curated ?? { stopPlaceIds: [] }))
    : kind === 'place'
      ? {
          ...savedSource,
          placePoolId: experienceData.placePoolId ?? experienceData.place_pool_id,
          googlePlaceId: experienceData.placeId ?? experienceData.googlePlaceId ?? experienceData.google_place_id,
          savedCardId: experienceData.savedCardId ?? experienceData.saved_card_id,
        }
      : kind === 'venue'
        ? { brandSlug: experienceData.brandSlug, venueSlug: experienceData.venueSlug }
        : kind === 'brand'
          ? { brandSlug: experienceData.brandSlug }
          : {
              brandSlug: experienceData.brandSlug,
              eventSlug: experienceData.eventSlug ?? experienceData.tripSlug ?? experienceData.experienceSlug,
            };
  return { kind, identity, messageContext: { planningPreference } };
}

/**
 * Compatibility bridge for Explorer/curated call sites that historically
 * mounted a separate provider-button modal. The one app-wide provider now owns
 * every share surface, so this component only translates the legacy card shape
 * into the canonical kind + identity and opens that provider synchronously.
 */
export default function ShareModal({
  isOpen, onClose, experienceData, dateTimePreferences,
}: ShareModalProps): null {
  const { openContentShare } = useUnifiedShare();
  const openedGeneration = useRef<string | null>(null);

  // #4832 R-3: a layout effect, so the deck's Share tap reaches openContentShare
  // (and the share sheet covers the deck) before the first frame is painted.
  // #4832 R-4 (I-4832-SHARE-OPEN-IDEMPOTENT): onClose runs after EVERY attempt,
  // whatever openContentShare answered, so Share can never stay dead.
  useLayoutEffect(() => {
    if (!isOpen || !experienceData) return;
    const { kind, identity, messageContext } = contentShareRequestForCard(experienceData, dateTimePreferences);
    const generation = JSON.stringify([kind, identity, dateTimePreferences]);
    if (openedGeneration.current !== generation) {
      openedGeneration.current = generation;
      const title = typeof experienceData.title === 'string' && experienceData.title.trim() ? experienceData.title.trim() : undefined;
      const result = openContentShare({ kind, identity, messageContext, title });
      if (result !== 'opened') console.info('[content-share] share tap not opened', { result });
    }
    onClose();
  }, [dateTimePreferences, experienceData, isOpen, onClose, openContentShare]);

  useEffect(() => { if (!isOpen) openedGeneration.current = null; }, [isOpen]);
  return null;
}
