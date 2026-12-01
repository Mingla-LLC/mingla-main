// #4238 wave 2 — which business the "You're booked" nudge speaks to. Pure and
// tiny: the booked page's client switch imports only this (the copy itself is
// server-rendered from lib/forms/booked-nudge-copy.ts).

export type BusinessType = 'events' | 'restaurants' | 'hotels' | 'generic'
export const BUSINESS_TYPES: readonly BusinessType[] = ['events', 'restaurants', 'hotels', 'generic']

/** A handoff or booking-default ICP: events, restaurants and hotels have their own copy; the rest is generic. */
export function typeFromIcp(icp: unknown): BusinessType | null {
  if (typeof icp !== 'string' || !icp.trim()) return null
  const v = icp.trim().toLowerCase()
  return v === 'events' || v === 'restaurants' || v === 'hotels' ? v : 'generic'
}

/** The ad's utm_content prefix: evt_ → events, fd_ → restaurants, htl_ → hotels. */
export function typeFromUtmContent(content: unknown): BusinessType | null {
  if (typeof content !== 'string') return null
  const v = content.trim().toLowerCase()
  if (v.startsWith('evt_')) return 'events'
  if (v.startsWith('fd_')) return 'restaurants'
  if (v.startsWith('htl_')) return 'hotels'
  return null
}

/** First that answers: the handoff's icp, the form's booking default icp, the utm_content prefix, else generic. */
export function resolveBusinessType(input: { handoffIcp?: unknown; defaultIcp?: unknown; utmContent?: unknown }): BusinessType {
  return typeFromIcp(input.handoffIcp) ?? typeFromIcp(input.defaultIcp) ?? typeFromUtmContent(input.utmContent) ?? 'generic'
}
