'use client'
// #4452 §2.8 — the booked page shows the time when it came from an in-form booking in this tab.
// #4238 wave 2 — the Mingla Host nudge: the business-type switch and the device-aware button.
import { useEffect, useRef, useState } from 'react'
import { bookingHandoff, bookedLine } from '@/lib/forms/booking'
import { formEvent } from '@/components/forms/form-events'
import { sessionUtm } from '@/lib/forms/utm'
import { resolveBusinessType } from '@/lib/forms/business-type'
import { DeviceLink } from '@/components/cutout/device-link'
import { siteAttribution } from '@/lib/links-src'

export function BookedLine() {
  const [line] = useState(() => {
    const h = bookingHandoff()
    if (!h?.booked) return null
    try { return bookedLine(h.booked, Intl.DateTimeFormat().resolvedOptions().timeZone) } catch { return bookedLine(h.booked) }
  })
  useEffect(() => { formEvent('success_viewed', null, { screen: 'booked', virtual_path: window.location.pathname }) }, [])
  return <p>{line ? `${line}. ` : ''}The invite with the video link is on its way to your inbox.</p>
}

/**
 * Every business type's words are in the server HTML (generic shows first);
 * after mount this sets data-booked-type on the nudge, and CSS shows that
 * type's words. The card's size does not depend on React, so nothing jumps
 * on hydration.
 */
export function BookedTypeSwitch({ defaultIcp }: { defaultIcp?: string | null }) {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let utmContent: string | undefined
    try { utmContent = sessionUtm().content } catch { utmContent = undefined }
    const type = resolveBusinessType({ handoffIcp: bookingHandoff()?.icp, defaultIcp, utmContent })
    ref.current?.closest('[data-booked-type]')?.setAttribute('data-booked-type', type)
  }, [defaultIcp])
  return <span ref={ref} hidden />
}

/** The one primary button: Mingla Host (App Store / Google Play OneLink) on a phone, host.usemingla.com on a computer. */
// The words match BUTTON_IOS / BUTTON_ANDROID / BUTTON_COMPUTER (lib/forms/booked-nudge-copy.ts);
// they are literal here so the #4339 CTA table can read them. CSS keyed on
// <html data-platform> shows one, from first paint.
export function HostAppButton() {
  return (
    <DeviceLink
      surface="host"
      attribution={siteAttribution('business_booked')}
      className="fk-send bk-cta"
      onActivate={(platform) => formEvent('next_step', null, { choice: platform === 'ios' || platform === 'android' ? 'get_host_app' : 'host_web' })}
    >
      <span data-cta-mark="ios">Get Mingla Host on the App Store</span>
      <span data-cta-mark="android">Get Mingla Host on Google Play</span>
      <span data-cta-mark="other">Start on the web with Ari</span>
    </DeviceLink>
  )
}
