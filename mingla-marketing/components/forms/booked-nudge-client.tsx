'use client'
// #4238 — the interactive pieces of the booked nudge (components/forms/booked-nudge.tsx):
// the device-aware Mingla Host button, the client business-type fallback and
// the computer-only QR.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { formEvent } from '@/components/forms/form-events'
import { DeviceLink } from '@/components/cutout/device-link'
import { siteAttribution } from '@/lib/links-src'
import { bookingHandoff } from '@/lib/forms/booking'
import { sessionUtm } from '@/lib/forms/utm'
import { resolveBusinessType } from '@/lib/forms/business-type'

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
      <span data-cta-mark="other">Start with Ari on Mingla Host web</span>
    </DeviceLink>
  )
}

/**
 * Only when the form has no ICP: every type's words are in the HTML (generic
 * first) and this picks one from the in-tab handoff's ICP, then the ad's
 * utm_content prefix.
 */
export function BookedTypeSwitch() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let utmContent: string | undefined
    try { utmContent = sessionUtm().content } catch { utmContent = undefined }
    const type = resolveBusinessType({ handoffIcp: bookingHandoff()?.icp, utmContent })
    ref.current?.closest('[data-booked-type]')?.setAttribute('data-booked-type', type)
  }, [])
  return <span ref={ref} hidden />
}

const AppQr = lazy(() => import('@/components/site/app-qr').then((m) => ({ default: m.AppQr })))

/** The QR to /host/get, loaded only on a computer (inside the embedded scheduler). */
export function ComputerQr({ value }: { value: string }) {
  const [computer, setComputer] = useState(false)
  useEffect(() => {
    try { setComputer((document.documentElement.getAttribute('data-platform') ?? 'other') === 'other') } catch { setComputer(false) }
  }, [])
  if (!computer) return null
  return (
    <Suspense fallback={null}>
      <div className="bk-qr" data-booked-qr="">
        <AppQr value={value} title="Mingla Host app" size={96} />
        <span>Or scan to get the app</span>
      </div>
    </Suspense>
  )
}
