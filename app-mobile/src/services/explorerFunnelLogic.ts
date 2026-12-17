/**
 * #4912 — pure helpers for the Explorer ad funnel in PostHog (install source,
 * city, link city). No React Native, no SDK, no storage: every
 * decision here is unit-tested directly, and `explorerFunnelAnalytics.ts`
 * wires them to PostHog and AsyncStorage.
 */
import { sanitizeCitySlug } from './oneLinkResolver'

/** A string property PostHog stores. Junk types and empty strings drop out. */
const MAX_PROP_LENGTH = 200

function shortString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  return trimmed.slice(0, MAX_PROP_LENGTH)
}

export type PersonPropertyUpdate = {
  /** Overwrites. */
  set: Record<string, string>
  /** Kept if already present. */
  setOnce: Record<string, string>
}

/**
 * The install facts PostHog keeps on the person, read from AppsFlyer's install
 * conversion payload. Only these keys, never the rest of the payload (click
 * ids, ad ids, device fields).
 *
 * Mirrors the server rule in record_install_attribution (#4226): the first
 * paid source wins, and an organic first answer can still be upgraded. So a
 * paid answer overwrites `install_af_status` and sets `install_source` /
 * `install_campaign` once; an organic answer only sets `install_af_status`
 * once. `install_source` is empty for an organic install: break down by
 * `install_af_status` to split organic from paid.
 *
 * Paid and organic are read exactly as deriveSignupSource reads them
 * (peopleJourneyService.ts): `af_status` `non-organic` / `organic`, any case.
 * Any other status, or none, sets nothing.
 */
export function installAttributionUpdate(
  payload: Record<string, unknown> | null | undefined,
): PersonPropertyUpdate | null {
  if (!payload || typeof payload !== 'object') return null
  const afStatus = shortString(payload.af_status)
  const status = afStatus?.toLowerCase() ?? ''
  const mediaSource = shortString(payload.media_source)
  const campaign = shortString(payload.campaign)
  const installTime = shortString(payload.install_time)
  const withTime = (props: Record<string, string>): Record<string, string> =>
    installTime === null ? props : { ...props, install_time: installTime }
  if (status === 'non-organic') {
    // A paid answer with no media source sets only the status: the source,
    // campaign and time are set once together by the answer that names the
    // source (as record_install_attribution replaces them together).
    if (mediaSource === null) return { set: { install_af_status: 'Non-organic' }, setOnce: {} }
    const once: Record<string, string> = { install_source: mediaSource }
    if (campaign !== null) once.install_campaign = campaign
    return { set: { install_af_status: 'Non-organic' }, setOnce: withTime(once) }
  }
  if (status === 'organic') {
    return { set: {}, setOnce: withTime({ install_af_status: 'Organic' }) }
  }
  return null
}

/** `New York City` -> `new-york-city`; `Washington, D.C.` -> `washington-d-c`. */
export function citySlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** The live city whose name's slug is this slug, or null. */
export function matchLinkCity<T extends { name: string }>(slug: string, cities: readonly T[]): T | null {
  // Names are unique only per country (seeding_cities UNIQUE (name, country)):
  // a slug two live cities share presets neither.
  const matches = cities.filter((city) => typeof city?.name === 'string' && citySlug(city.name) === slug)
  return matches.length === 1 ? matches[0] : null
}

/**
 * The AsyncStorage key holding the city an ad link carried until onboarding
 * presets it. The `mingla_` prefix makes a real sign-out remove it; the
 * signed-out cold start keeps it (authCleanup.ts), because AppsFlyer delivers a
 * deferred link only on the first launch.
 */
export const LINK_CITY_KEY = 'mingla_link_city'

/** A held link city expires after this long without being used. */
export const LINK_CITY_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type HeldLinkCity = { slug: string; at: number }

/** Parses the stored link city; null if it is malformed or expired. */
export function readHeldLinkCity(raw: string | null, now: number): HeldLinkCity | null {
  if (raw === null) return null
  try {
    const parsed = JSON.parse(raw) as { slug?: unknown; at?: unknown }
    const slug = sanitizeCitySlug(parsed?.slug)
    const at = typeof parsed?.at === 'number' && Number.isFinite(parsed.at) ? parsed.at : null
    if (slug === null || at === null) return null
    if (now - at > LINK_CITY_TTL_MS || at - now > 60 * 60 * 1000) return null
    return { slug, at }
  } catch {
    return null
  }
}

/**
 * #4912 — the `activated` event's own id for a person: the same id every
 * time, so a second send of one person's activation is one event in PostHog.
 * A UUID (v5-shaped) made from four 32-bit FNV-1a hashes of the user id.
 */
export function activationEventUuid(userId: string): string {
  const words: string[] = []
  for (let seed = 0; seed < 4; seed += 1) {
    let h = (0x811c9dc5 ^ (seed * 0x9e3779b1)) >>> 0
    const text = `mingla-activated:${seed}:${userId}`
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    words.push(h.toString(16).padStart(8, '0'))
  }
  const hex = words.join('')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-')
}
