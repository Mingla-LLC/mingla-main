// #4452 §2.8 — the booked page of a form page (a real address, noindex).
// #4238 — after "You're booked." it nudges the host into Mingla Host
// (components/forms/booked-nudge.tsx). The form's ICP (site_public_form
// after_submit.icp) picks the business type on the server, so the right words
// are in the first HTML; only a form without one falls back on the client
// (the in-tab handoff's ICP, then the ad's utm_content prefix).
import type { Metadata } from 'next'
import { notFound, permanentRedirect, redirect } from 'next/navigation'
import { resolveApplySlug } from '../resolve'
import { SitePage } from '@/components/site/site-page'
import { AppQr } from '@/components/site/app-qr'
import '@/components/forms/forms.css'
import { typeFromIcp } from '@/lib/forms/business-type'
import { BookedNudge, HOST_GET_URL, QrBlock } from '@/components/forms/booked-nudge'
import { BookedLine } from './booked-client'

// #4452 follow-up (B14): the root template adds " — Mingla" once.
export const metadata: Metadata = { title: "You're booked", robots: { index: false, follow: false } }

// #4452 follow-up (B13): an unknown slug is the 404 page, like /apply/<slug>;
// an old slug moves to the current one's booked page.
export default async function ApplyBookedPage({ params }: { params: Promise<{ slug: string }> }) {
  const slug = (await params).slug
  const r = await resolveApplySlug(slug)
  if (!r) notFound()
  if ('redirect' in r) permanentRedirect(`/apply/${r.redirect}/booked`)
  // #4847 final test P0-2: a flow's key whose flow is not served opens its coded home page.
  if ('page' in r) redirect(r.page)
  const type = typeFromIcp(r.form.after_submit?.icp)
  return (
    <SitePage surface="explorer">
      <section className="ap-sec" style={{ background: '#15171c', color: '#fff' }}>
        <div className="wrap ap-booked bk-grid">
          <div className="ap-done fk-success bk-head">
            <h1>You&rsquo;re <em>booked.</em></h1>
            <BookedLine />
          </div>
          <BookedNudge type={type} qr={<QrBlock><AppQr value={HOST_GET_URL} title="Mingla Host app" size={96} /></QrBlock>} />
        </div>
      </section>
    </SitePage>
  )
}
