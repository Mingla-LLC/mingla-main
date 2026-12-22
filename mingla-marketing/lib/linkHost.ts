// #4972 S3 — the promo link host. Campaign emails can point their tracked links at
// r.campaigns.usemingla.com/m/<id> (the marketing-send `link_host` setting), so promo
// links never share the apex web name that ticket emails link to. That name serves
// ONLY tracked links: /m/<id> passes through to the existing next.config rewrite
// (marketing-track-click), robots are told to stay out, and anything else goes to
// the same path on usemingla.com with a permanent redirect, so the whole marketing
// site is never served (or indexed) under the link host.
//
// Pure (no Next imports) so it runs under node --experimental-strip-types in tests.

export const LINK_HOST = 'r.campaigns.usemingla.com'
const APEX_ORIGIN = 'https://usemingla.com'
const TRACKED_LINK = /^\/m\/[^/]+$/

export const LINK_HOST_ROBOTS = 'User-agent: *\nDisallow: /\n'

export type LinkHostDecision =
  | { kind: 'not-link-host' }
  | { kind: 'pass' }
  | { kind: 'robots' }
  | { kind: 'redirect'; location: string }

/** `hostname` is already normalized (lower case, no port), as hostnameFromHeader returns it. */
export function linkHostDecision(
  hostname: string | null,
  pathname: string,
  search: string,
): LinkHostDecision {
  if (hostname !== LINK_HOST) return { kind: 'not-link-host' }
  if (TRACKED_LINK.test(pathname)) return { kind: 'pass' }
  if (pathname === '/robots.txt') return { kind: 'robots' }
  return { kind: 'redirect', location: `${APEX_ORIGIN}${pathname}${search}` }
}
