// #4452 §2.8 — the booked page of a form page (a real address, noindex).
// #4238 wave 2 — after "You're booked." it nudges the host into Mingla Host:
// a card with an Ari chat preview, one device-aware button (App Store /
// Google Play through the Host OneLink, or host.usemingla.com on a computer),
// a QR to /host/get on a computer, the support line, what the call covers and
// "I'll do it later". Every business type's words are server-rendered; the
// client switch only picks which shows, and device words are picked by CSS
// from <html data-platform> (set before paint), so nothing shifts on hydration.
import type { Metadata } from 'next'
import { notFound, permanentRedirect } from 'next/navigation'
import { resolveApplySlug } from '../resolve'
import Link from 'next/link'
import { SitePage } from '@/components/site/site-page'
import { AppQr } from '@/components/site/app-qr'
import '@/components/forms/forms.css'
import { BUSINESS_TYPES } from '@/lib/forms/business-type'
import {
  ARI_CONFIRM_LINE, ARI_HEADER, BOOKED_EYEBROW, BOOKED_NUDGE, BUTTON_ANDROID, BUTTON_COMPUTER, BUTTON_IOS, LATER,
  ON_THE_CALL, QR_CAPTION, SUPPORT_BODY, SUPPORT_TITLE,
} from '@/lib/forms/booked-nudge-copy'
import { BookedLine, BookedTypeSwitch, HostAppButton } from './booked-client'

// #4452 follow-up (B14): the root template adds " — Mingla" once.
export const metadata: Metadata = { title: "You're booked", robots: { index: false, follow: false } }

const HOST_GET_URL = 'https://usemingla.com/host/get'

// #4452 follow-up (B13): an unknown slug is the 404 page, like /apply/<slug>;
// an old slug moves to the current one's booked page.
export default async function ApplyBookedPage({ params }: { params: Promise<{ slug: string }> }) {
  const slug = (await params).slug
  const r = await resolveApplySlug(slug)
  if (!r) notFound()
  if ('redirect' in r) permanentRedirect(`/apply/${r.redirect}/booked`)
  // Booking defaults are private form settings and normally absent from the public form.
  const defaultIcp = (r.form.after_submit as { booking_defaults?: { icp?: string } } | undefined)?.booking_defaults?.icp ?? null
  return (
    <SitePage surface="explorer">
      <section className="ap-sec" style={{ background: '#15171c', color: '#fff' }}>
        <div className="wrap bk-grid" data-booked-type="generic" data-booked-nudge="">
          <div className="ap-done fk-success bk-head">
            <h1>You&rsquo;re <em>booked.</em></h1>
            <BookedLine />
          </div>
          <div className="bk-side">
            <div className="bk-card" data-booked-card="">
              <p className="bk-eyebrow">{BOOKED_EYEBROW}</p>
              {BUSINESS_TYPES.map((t) => {
                const c = BOOKED_NUDGE[t]
                return (
                  <div key={t} data-bt={t} className="bk-variant">
                    <h2 className="bk-title">
                      <span data-cta-when="phone">{c.headline}</span>
                      <span data-cta-when="computer">{c.desktopHeadline}</span>
                    </h2>
                    <p className="bk-sub">{c.sub}</p>
                    <div className="bk-chat" aria-label="An example chat with Ari">
                      <p className="bk-chat-head"><span className="bk-ari-dot" aria-hidden="true">A</span>{ARI_HEADER}</p>
                      <p className="bk-bubble bk-user">{c.prompt}</p>
                      <div className="bk-bubble bk-ari">
                        <p>{c.reply}</p>
                        <p className="bk-pills" aria-hidden="true"><span className="bk-pill bk-pill-on">Confirm</span><span className="bk-pill">Edit</span></p>
                      </div>
                      <p className="bk-note">{ARI_CONFIRM_LINE}</p>
                    </div>
                  </div>
                )
              })}
              <HostAppButton>
                <span data-cta-mark="ios">{BUTTON_IOS}</span>
                <span data-cta-mark="android">{BUTTON_ANDROID}</span>
                <span data-cta-mark="other">{BUTTON_COMPUTER}</span>
              </HostAppButton>
              <div className="bk-qr" data-cta-when="computer" data-booked-qr="">
                <AppQr value={HOST_GET_URL} title="Mingla Host app" size={96} />
                <span>{QR_CAPTION}</span>
              </div>
              <div className="bk-help">
                <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
                <p><strong>{SUPPORT_TITLE}</strong> {SUPPORT_BODY}</p>
              </div>
            </div>
            <div className="bk-call">
              <p className="bk-call-title">{ON_THE_CALL}</p>
              {BUSINESS_TYPES.map((t) => (
                <ul key={t} data-bt={t} className="bk-bullets">
                  {BOOKED_NUDGE[t].bullets.map((b) => <li key={b}>{b}</li>)}
                </ul>
              ))}
            </div>
            <Link className="bk-later" href="/">{LATER}</Link>
          </div>
          <BookedTypeSwitch defaultIcp={defaultIcp} />
        </div>
      </section>
    </SitePage>
  )
}
