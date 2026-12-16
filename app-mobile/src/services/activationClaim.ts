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

/** Who acted, and in which analytics session (taken when they acted). */
export type ActivationSession = { userId: string; generation: number }

type Funnel = {
  claimActivation: (kind: ActivationKind, context: ActivationContext, session?: ActivationSession) => void
  activationSession: (userId: string) => ActivationSession
}

function funnel(): Funnel {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./explorerFunnelAnalytics') as Funnel
}

/**
 * Take this before awaiting the server when the claim depends on its answer:
 * a sign-out or switch during the wait then claims nothing for the next
 * person. Null if it cannot be taken (the claim then checks at call time).
 */
export function activationSessionNow(userId: string): ActivationSession | null {
  try {
    return funnel().activationSession(userId)
  } catch {
    return null
  }
}

export function claimActivationSafely(
  kind: ActivationKind,
  context: ActivationContext = {},
  session: ActivationSession | null = null,
): void {
  try {
    if (session === null) funnel().claimActivation(kind, context)
    else funnel().claimActivation(kind, context, session)
  } catch {
    // Analytics never changes what the person just did.
  }
}
