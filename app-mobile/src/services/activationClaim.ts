/**
 * #4912 — the call sites' entry to the once-per-person activation claim
 * (explorerFunnelAnalytics.claimActivation). It loads the analytics module
 * lazily, the same fixed-path rail nativeCheckoutRecovery uses for PostHog,
 * so saving a card or finishing a payment never pulls the analytics SDK into
 * its eager module graph. Never throws.
 */
export type ActivationKind = 'save' | 'rsvp' | 'ticket' | 'reservation'

export type ActivationContext = {
  event_id?: string | null
  card_id?: string | null
  brand_id?: string | null
  venue_id?: string | null
}

export function claimActivationSafely(kind: ActivationKind, context: ActivationContext = {}): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const funnel = require('./explorerFunnelAnalytics') as {
      claimActivation: (kind: ActivationKind, context: ActivationContext) => void
    }
    funnel.claimActivation(kind, context)
  } catch {
    // Analytics never changes what the person just did.
  }
}
