/**
 * #4912 — presetting onboarding's city from an ad link's city.
 *
 * Pure and import-free (OnboardingFlow injects the storage, network, write and
 * state effects), so the rules are tested without React:
 * - try only for a signed-in person still before the location step (step 3),
 *   with no location yet, once per mount, and never over a ticket's city
 *   (finish_setup's deferred seed wins);
 * - a link city that is not one live city changes nothing;
 * - nothing is written once the person has reached the location step, and the
 *   location step is hidden only if they are still before it when the write
 *   lands (otherwise the step they are on stays as it is);
 * - a failed write leaves the location step in place;
 * - a sign-out or account switch while it runs stops it: nothing is written
 *   or applied for a person who is no longer here.
 */

export type LinkCitySeedGate = {
  userId: string | null | undefined
  attempted: boolean
  inFlight: boolean
  step: number
  hasCoordinates: boolean
  ticketSeedWins: boolean
}

/** The onboarding step that asks for the person's location. */
export const LOCATION_STEP = 3

export function shouldTryLinkCitySeed(gate: LinkCitySeedGate): boolean {
  return (
    typeof gate.userId === 'string' &&
    gate.userId.length > 0 &&
    !gate.attempted &&
    !gate.inFlight &&
    gate.step < LOCATION_STEP &&
    !gate.hasCoordinates &&
    !gate.ticketSeedWins
  )
}

export type LinkCitySeedDeps<City> = {
  /** The held link city's slug, or null when none is held. */
  readHeldSlug: () => Promise<string | null>
  /** Called once a held city was found: the seed is not tried again. */
  markAttempted: () => void
  /** The one live city the slug names, or null. */
  fetchCity: (slug: string) => Promise<City | null>
  /** The step the person is on now. */
  currentStep: () => number
  /** Write the city as the person's location; throws on failure. */
  writeCity: (city: City) => Promise<void>
  /** After a good write: local state, locale and analytics. */
  applyCity: (city: City) => void
  /** Hide the location step. */
  latch: () => void
  /** Still the same signed-in person (and analytics session) as at the start. */
  stillOwner: () => boolean
  log: (message: string, extra?: Record<string, unknown>) => void
}

export type LinkCitySeedOutcome =
  | 'none_held'
  | 'no_city'
  | 'too_late'
  | 'write_failed'
  | 'seeded'
  | 'seeded_not_latched'
  | 'owner_changed'

export async function runLinkCitySeed<City>(deps: LinkCitySeedDeps<City>): Promise<LinkCitySeedOutcome> {
  const slug = await deps.readHeldSlug()
  if (slug === null) return 'none_held'
  deps.markAttempted()
  const city = await deps.fetchCity(slug)
  if (city === null) {
    deps.log('link city not live or ambiguous; keeping location step', { slug })
    return 'no_city'
  }
  if (deps.currentStep() >= LOCATION_STEP) return 'too_late'
  if (!deps.stillOwner()) return 'owner_changed'
  try {
    await deps.writeCity(city)
  } catch (error) {
    deps.log('link city seed failed; keeping location step', {
      error: error instanceof Error ? error.message : String(error),
    })
    return 'write_failed'
  }
  if (!deps.stillOwner()) return 'owner_changed'
  deps.applyCity(city)
  if (deps.currentStep() >= LOCATION_STEP) return 'seeded_not_latched'
  deps.latch()
  return 'seeded'
}

// ── Locale ─────────────────────────────────────────────────────────────────

export type LinkCityLocale = { currency: string; measurement_system: 'metric' | 'imperial' }

/**
 * The currency and units a link city's country gives, or null when the
 * country is unknown (the phone country's locale then stays). Takes the
 * result of detectLocaleFromCountryName.
 */
export function linkCityLocale(detected: {
  currency: string
  measurementSystemDb: 'metric' | 'imperial'
  countryCode: string | null
}): LinkCityLocale | null {
  if (detected.countryCode === null) return null
  return { currency: detected.currency, measurement_system: detected.measurementSystemDb }
}

/**
 * The details step's locale: the link city's when one was seeded (the
 * location step, which would otherwise set it after the details step, is
 * skipped), else the chosen country's.
 */
export function identityLocale(link: LinkCityLocale | null, fromCountry: LinkCityLocale): LinkCityLocale {
  return link ?? fromCountry
}

// ── Kept with the saved onboarding data ───────────────────────────────────

export type SavedLinkCitySeed = {
  userId: string
  city: string
  locale: LinkCityLocale | null
  latched: boolean
}

/**
 * The link-city seed read back from saved onboarding data, or null. Saved
 * onboarding data is not tied to a person and may be stale (another account,
 * a restored backup), so it counts only for the same person, while the
 * onboarding data still holds that city; anything malformed counts as none
 * (it never hides the location step).
 */
export function restoredLinkCitySeed(
  value: unknown,
  current: { userId: string | null | undefined; cityName: string | null | undefined },
): SavedLinkCitySeed | null {
  if (value === null || typeof value !== 'object') return null
  const seed = value as Record<string, unknown>
  if (typeof seed.userId !== 'string' || seed.userId.length === 0 || seed.userId !== current.userId) return null
  if (typeof seed.city !== 'string' || seed.city.trim().length === 0 || seed.city !== current.cityName) return null
  if (typeof seed.latched !== 'boolean') return null
  let locale: LinkCityLocale | null = null
  if (seed.locale !== null && seed.locale !== undefined) {
    const l = seed.locale as Record<string, unknown>
    if (
      typeof l !== 'object' ||
      typeof l.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(l.currency) ||
      (l.measurement_system !== 'metric' && l.measurement_system !== 'imperial')
    ) return null
    locale = { currency: l.currency, measurement_system: l.measurement_system }
  }
  return { userId: seed.userId, city: seed.city, locale, latched: seed.latched }
}

// ── A ticket's city ────────────────────────────────────────────────────────

/**
 * After a ticket seed: its venue point -> the live city it is in, noted as
 * `onboarding_city_set` (source ticket) for the person the seed is for. A
 * sign-out or switch before or during the lookup sends nothing; a venue in
 * no live city sends no `city` (a null would override the super property).
 */
export async function noteTicketCity(deps: {
  lookup: () => Promise<string | null>
  stillOwner: () => boolean
  capture: (properties: Record<string, string>) => void
}): Promise<void> {
  if (!deps.stillOwner()) return
  const city = await deps.lookup()
  if (!deps.stillOwner()) return
  deps.capture({ ...(city !== null ? { city } : {}), city_source: 'ticket' })
}

// ── Still the same person ─────────────────────────────────────────────────

/**
 * Taken when work for `userId` starts (before any await): later, whether the
 * same person is still signed in, in the same analytics session (no sign-out
 * or switch since, even back to the same account).
 */
export function sessionOwnerCheck(
  userId: string,
  now: { userId: () => string | null | undefined; generation: () => number },
): () => boolean {
  const generation = now.generation()
  return () => now.userId() === userId && now.generation() === generation
}
