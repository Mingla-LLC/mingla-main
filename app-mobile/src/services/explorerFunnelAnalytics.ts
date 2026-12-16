/**
 * #4912 — the Explorer ad funnel: install source on the PostHog person, the
 * city an ad link carried, and the once-per-person `activated` event.
 *
 * Every PostHog write respects the Account "share usage data" switch
 * (appStore.analyticsOptOut, read through analyticsOptOut.ts). The link city
 * is kept even when analytics is off: presetting the person's city is part of
 * onboarding, not tracking.
 *
 * Never throws.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase } from './supabase'
import { postHogService } from './postHogService'
import { useAppStore } from '../store/appStore'
import { explorerAnalyticsOptedOut } from './analyticsOptOut'
import { checkLaunchCity } from '../hooks/useLaunchCityGate'
import {
  LINK_CITY_KEY,
  activationEventUuid,
  citySlug,
  installAttributionUpdate,
  matchLinkCity,
  readHeldLinkCity,
  type HeldLinkCity,
} from './explorerFunnelLogic'

// ── Install source ─────────────────────────────────────────────────────────

/** AppsFlyer's install conversion payload -> the PostHog person. */
export function noteInstallConversion(payload: Record<string, unknown> | null | undefined): void {
  try {
    if (explorerAnalyticsOptedOut()) return
    const update = installAttributionUpdate(payload)
    if (update === null) return
    postHogService.setPersonProperties(update.set, update.setOnce)
  } catch {
    // Analytics never breaks the app.
  }
}

// ── Link city ──────────────────────────────────────────────────────────────

export { LINK_CITY_KEY }

/**
 * Keep a city link's slug (the latest link wins). Only a deferred link (the
 * one that brought the install) is noted on the person as install_link_city:
 * a link an existing explorer opens later is not where they came from.
 */
export async function holdLinkCity(slug: string, fromInstall: boolean): Promise<void> {
  try {
    const held: HeldLinkCity = { slug, at: Date.now() }
    await AsyncStorage.setItem(LINK_CITY_KEY, JSON.stringify(held))
  } catch (e) {
    console.warn('[funnel] could not keep the link city:', e)
  }
  try {
    if (fromInstall && !explorerAnalyticsOptedOut()) {
      postHogService.setPersonProperties({}, { install_link_city: slug })
    }
  } catch {
    // Analytics never breaks the app.
  }
}

/** The held link city, or null (none, malformed or older than 7 days). */
export async function readLinkCity(): Promise<HeldLinkCity | null> {
  try {
    const raw = await AsyncStorage.getItem(LINK_CITY_KEY)
    const held = readHeldLinkCity(raw, Date.now())
    if (raw !== null && held === null) await AsyncStorage.removeItem(LINK_CITY_KEY)
    return held
  } catch {
    return null
  }
}

export async function clearLinkCity(): Promise<void> {
  try {
    await AsyncStorage.removeItem(LINK_CITY_KEY)
  } catch {
    // A stale key expires after 7 days anyway.
  }
}

export type LiveCity = {
  id: string
  name: string
  country: string | null
  center_lat: number
  center_lng: number
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export type LinkCityMiss = 'read_failed' | 'no_match' | 'ambiguous' | 'bad_coordinates'

/** A city link that presets nothing is reported, so a broken ad link shows. */
function noteLinkCityMiss(slug: string, reason: LinkCityMiss): void {
  try {
    if (explorerAnalyticsOptedOut()) return
    postHogService.capture('link_city_unmatched', { link_slug: slug, reason })
  } catch {
    // Analytics never breaks the app.
  }
}

/**
 * The live city a link's slug names: one live city whose name has that slug,
 * with usable coordinates. Null when none or more than one match, or the read
 * fails; each miss sends `link_city_unmatched` with the slug and the reason.
 */
export async function fetchLinkCity(
  slug: string,
  stillOwner: () => boolean = () => true,
): Promise<LiveCity | null> {
  let miss: LinkCityMiss = 'read_failed'
  try {
    const { data, error } = await supabase
      .from('seeding_cities')
      .select('id, name, country, center_lat, center_lng')
      .eq('is_live_for_consumers', true)
    if (!error && Array.isArray(data)) {
      const cities = data as LiveCity[]
      const city = matchLinkCity(slug, cities)
      if (city === null) {
        const named = cities.filter((c) => typeof c?.name === 'string' && citySlug(c.name) === slug)
        miss = named.length > 1 ? 'ambiguous' : 'no_match'
      } else {
        const { center_lat: lat, center_lng: lng } = city
        if (isFiniteNumber(lat) && isFiniteNumber(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
          return city
        }
        miss = 'bad_coordinates'
      }
    }
  } catch {
    miss = 'read_failed'
  }
  // Not for someone who signed in while the lookup ran.
  if (stillOwner()) noteLinkCityMiss(slug, miss)
  return null
}

// ── City ───────────────────────────────────────────────────────────────────

let lastPoint: { lat: number; lng: number; city: string | null } | null = null
type PointKey = { lat: number; lng: number }
const pointsInFlight = new Map<string, { key: PointKey; generation: number; answer: Promise<string | null> }>()
// The newest point asked about wins: an older answer arriving late is not registered.
let newestPoint: PointKey | null = null

/** About a kilometre: GPS drift inside it needs no second city check. */
const roundPoint = (value: number): number => Math.round(value * 100) / 100

/**
 * A point (the person's resolved location, a ticket's venue) -> the live city
 * it falls in, registered as the person's PostHog city. Only a live city's
 * name is ever sent: never the typed place or address. Resolves to that name,
 * or null when the point is in no live city or the check fails (the city is
 * left as it was). The same point (to about a kilometre) is checked once:
 * every screen that reads the location calls this. An answer is registered
 * only if its point is still the newest asked and no sign-out came between.
 */
export async function noteCityFromPoint(lat: unknown, lng: unknown): Promise<string | null> {
  try {
    if (!isFiniteNumber(lat) || !isFiniteNumber(lng)) return null
    // Nothing to note for a person with analytics off.
    if (explorerAnalyticsOptedOut()) return null
    const id = `${roundPoint(lat)},${roundPoint(lng)}`
    if (lastPoint !== null && `${lastPoint.lat},${lastPoint.lng}` === id) {
      newestPoint = lastPoint
      // Registered again (a no-op unless a sign-out in between forgot it).
      if (lastPoint.city !== null) postHogService.registerCity(lastPoint.city)
      return lastPoint.city
    }
    const joined = pointsInFlight.get(id)
    if (joined !== undefined) {
      newestPoint = joined.key
      const asking = postHogService.sessionGeneration()
      const city = await joined.answer
      // The lookup was started by an earlier session (a sign-out came between)
      // and so registered nothing: register it for this one.
      if (
        city !== null &&
        newestPoint?.lat === joined.key.lat &&
        newestPoint?.lng === joined.key.lng &&
        postHogService.sessionGeneration() === asking &&
        asking !== joined.generation
      ) postHogService.registerCity(city)
      return city
    }
    const key: PointKey = { lat: roundPoint(lat), lng: roundPoint(lng) }
    newestPoint = key
    const generation = postHogService.sessionGeneration()
    const answer = (async () => {
      const result = await checkLaunchCity(lat, lng)
      if (result.status === 'check_failed') return null
      const city = result.status === 'in_city' ? result.matchedCity.name : null
      const entry = { ...key, city }
      lastPoint = entry
      if (newestPoint === key) {
        newestPoint = entry
        if (city !== null && postHogService.sessionGeneration() === generation) postHogService.registerCity(city)
      }
      return city
    })()
    pointsInFlight.set(id, { key, generation, answer })
    try {
      return await answer
    } finally {
      pointsInFlight.delete(id)
    }
  } catch {
    return null
  }
}

// ── Activation ─────────────────────────────────────────────────────────────

import type { ActivationContext, ActivationKind, ActivationSession } from './activationClaim'
export type { ActivationContext, ActivationKind }

// A person the server has answered for this session needs no second call.
const settledUsers = new Set<string>()
const claimsInFlight = new Set<string>()

/**
 * After a save or commitment: ask the server to claim the person's activation
 * (claim_explorer_activation, once per person, within 7 days of install) and
 * capture `activated` only when the claim is new. One call per person per
 * session at most; an error (offline, the function not deployed yet) leaves
 * the next action to try again.
 */
/**
 * The person who acted (given, or whoever is signed in) and the analytics
 * session, taken when they act. Null when nobody is signed in.
 */
export function activationSession(userId?: string | null): ActivationSession | null {
  const id = userId ?? useAppStore.getState().user?.id ?? null
  if (typeof id !== 'string' || id.length === 0) return null
  return { userId: id, generation: postHogService.sessionGeneration() }
}

export function claimActivation(
  kind: ActivationKind,
  context: ActivationContext = {},
  session?: ActivationSession,
): void {
  if (explorerAnalyticsOptedOut()) return
  // The person who acted: a sign-out or account switch before the server
  // answers means the answer is no longer this phone's person's to send.
  // A caller that awaited its own server call first passes the session it
  // took when the person acted.
  const generation = session?.generation ?? postHogService.sessionGeneration()
  void (async () => {
    let userId: string | null = null
    try {
      // The signed-in person (local session read; the server uses auth.uid()).
      const { data: auth } = await supabase.auth.getSession()
      // A sign-out or switch while the session was read: the action was the
      // previous person's, so it must not use up whoever is signed in now.
      if (postHogService.sessionGeneration() !== generation) return
      userId = auth?.session?.user?.id ?? null
      if (session !== undefined && userId !== session.userId) {
        userId = null
        return
      }
      if (!userId || settledUsers.has(userId) || claimsInFlight.has(userId)) {
        userId = null
        return
      }
      // The claim is made as the person validated here: their own token, not
      // whatever session the client resolves when the request goes out.
      const token = auth?.session?.access_token
      if (typeof token !== 'string' || token.length === 0) {
        userId = null
        return
      }
      claimsInFlight.add(userId)
      const { data, error } = await supabase
        .rpc('claim_explorer_activation', { p_kind: kind })
        .setHeader('Authorization', `Bearer ${token}`)
      if (error) return
      settledUsers.add(userId)
      const result = (data ?? null) as { claimed?: unknown; days_since_install?: unknown } | null
      if (result?.claimed !== true) return
      // Still the same person on this phone (no sign-out or switch since the
      // action). If not, nothing is sent: the server keeps the claim.
      if (postHogService.sessionGeneration() !== generation) return
      const { data: now } = await supabase.auth.getSession()
      // Again after this read: a sign-out clears analytics before Supabase
      // signs out, so the read can still name the person who just left.
      if (postHogService.sessionGeneration() !== generation) return
      if (now?.session?.user?.id !== userId) return
      const days = typeof result.days_since_install === 'number' ? result.days_since_install : null
      const claimedAt = new Date()
      // Sent once (the server claims once), only as this person, held until
      // PostHog starts and identifies them if need be, with the person's own
      // event id and the claim's time. The person properties ride inside it.
      postHogService.captureWhenReady('activated', {
        activation_kind: kind,
        days_since_install: days,
        event_id: context.event_id ?? undefined,
        card_id: context.card_id ?? undefined,
        brand_id: context.brand_id ?? undefined,
        venue_id: context.venue_id ?? undefined,
      }, {
        uuid: activationEventUuid(userId),
        timestamp: claimedAt,
        distinctId: userId,
        setOnce: { activated_at: claimedAt.toISOString(), activation_kind: kind },
      })
    } catch {
      // Analytics never breaks the app.
    } finally {
      if (userId !== null) claimsInFlight.delete(userId)
    }
  })()
}

/** Test seam: forget this session's answers. */
export function resetActivationSessionForTests(): void {
  settledUsers.clear()
  claimsInFlight.clear()
  lastPoint = null
  pointsInFlight.clear()
  newestPoint = null
}
