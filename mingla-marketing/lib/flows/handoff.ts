// #4847 S3 — a flow's hand-off into Mingla Host (or the Explorer, or a link). Pure.
// Phone: the OneLink from the existing seam (lib/app-handoff.ts) with the landing campaign as
// af_sub1 to af_sub3, plus the hand-off token as deep_link_sub1 (survives the install).
// Computer, Host: host web at /setup/<token> with utm, the click id under its own name and mc_click.
// No token (a test run, or the server issued none): the same hand-off without it. Never a dead end.

import { resolveCtaDestinations } from '@/lib/cta-destination'
import { siteAttribution } from '@/lib/links-src'
import { withLandingCampaignHref } from '@/lib/app-handoff'
import type { LandingCampaign } from '@/lib/landing-campaign'
import type { Platform } from '@/lib/device-platform'
import type { HandoffTarget } from './model'

export interface FlowHandoff { href: string; newTab: boolean }

function withToken(href: string, token: string | null, param: string): string {
  if (!token) return href
  try {
    const u = new URL(href)
    if (!u.searchParams.has(param)) u.searchParams.set(param, token)
    return u.toString()
  } catch {
    return href
  }
}

export function flowHandoff(
  target: HandoffTarget,
  opts: { platform: Platform; campaign: LandingCampaign; token: string | null; link?: string | null },
): FlowHandoff | null {
  const phone = opts.platform === 'ios' || opts.platform === 'android'
  if (target === 'link') {
    return opts.link && /^https:\/\/[^\s]{3,}$/.test(opts.link) ? { href: opts.link, newTab: true } : null
  }
  if (target === 'explorer_app') {
    const d = resolveCtaDestinations('explorer', siteAttribution('explorer_nav'))
    return { href: withLandingCampaignHref(phone ? d.phoneHref : d.computerHref, opts.campaign), newTab: false }
  }
  const d = resolveCtaDestinations('host', siteAttribution('business_hero'))
  if (target === 'host_app' && phone) {
    return { href: withToken(withLandingCampaignHref(d.phoneHref, opts.campaign), opts.token, 'deep_link_sub1'), newTab: false }
  }
  // host_web, and host_app on a computer: host web.
  let base = d.computerHref.replace(/\/+$/, '')
  if (opts.token) base = `${base}/setup/${opts.token}`
  return { href: withLandingCampaignHref(base, opts.campaign), newTab: false }
}
