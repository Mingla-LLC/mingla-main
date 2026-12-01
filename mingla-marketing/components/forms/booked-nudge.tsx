// #4238 — the "You're booked" nudge into Mingla Host, shared by the /apply/<slug>/booked
// page (server-rendered) and the in-form embedded scheduler's confirmation
// (#4640, client). No hooks here: the interactive parts live in
// booked-nudge-client.tsx.
//
// `type` known (the form's ICP, or resolved on the client): only that type's
// words render. `type` null (a /booked page whose form has no ICP): every
// type's words render with generic shown first, and BookedTypeSwitch picks one.
// Device words are chosen by CSS from <html data-platform> (set before paint).
import type { ReactNode } from 'react'
import Link from 'next/link'
import { BUSINESS_TYPES, type BusinessType } from '@/lib/forms/business-type'
import {
  ARI_CONFIRM_LINE, ARI_HEADER, BOOKED_EYEBROW, BOOKED_NUDGE, LATER, ON_THE_CALL, QR_CAPTION, SUPPORT_BODY, SUPPORT_TITLE,
} from '@/lib/forms/booked-nudge-copy'
import { BookedTypeSwitch, HostAppButton } from './booked-nudge-client'

export const HOST_GET_URL = 'https://usemingla.com/host/get'

/** The computer-only QR block: a QR (server-drawn, or loaded on a computer) and its caption. */
export function QrBlock({ children }: { children: ReactNode }) {
  return (
    <div className="bk-qr" data-booked-qr="">
      {children}
      <span>{QR_CAPTION}</span>
    </div>
  )
}

export function BookedNudge({ type, qr, light = false }: { type: BusinessType | null; qr?: ReactNode; light?: boolean }) {
  const types = type ? [type] : BUSINESS_TYPES
  return (
    <div className={`bk-side${light ? ' bk-light' : ''}`} data-booked-type={type ?? 'generic'} data-booked-nudge="">
      <div className="bk-card" data-booked-card="">
        <p className="bk-eyebrow">{BOOKED_EYEBROW}</p>
        {types.map((t) => {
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
        <HostAppButton />
        {qr ? <div className="bk-qr-slot" data-cta-when="computer">{qr}</div> : null}
        <div className="bk-help">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
          <p><strong>{SUPPORT_TITLE}</strong> {SUPPORT_BODY}</p>
        </div>
      </div>
      <div className="bk-call">
        <p className="bk-call-title">{ON_THE_CALL}</p>
        {types.map((t) => (
          <ul key={t} data-bt={t} className="bk-bullets">
            {BOOKED_NUDGE[t].bullets.map((b) => <li key={b}>{b}</li>)}
          </ul>
        ))}
      </div>
      <Link className="bk-later" href="/">{LATER}</Link>
      {type ? null : <BookedTypeSwitch />}
    </div>
  )
}
