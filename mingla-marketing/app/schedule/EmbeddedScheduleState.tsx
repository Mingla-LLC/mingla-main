'use client'

import type { ReactNode } from 'react'
// #4238: the host demo's confirmation carries the Mingla Host nudge (same component as /apply/<slug>/booked).
import { BookedNudge, HOST_GET_URL } from '@/components/forms/booked-nudge'
import { ComputerQr } from '@/components/forms/booked-nudge-client'
import { resolveBusinessType } from '@/lib/forms/business-type'
import { sessionUtm } from '@/lib/forms/utm'

export interface EmbeddedSummaryData {
  name: string
  email: string
  phone: string
  business: string
  choice?: string | null
  canEdit: boolean
  /** #4847 S3: a flow's booking reads "Booking for <name>" with Change. */
  bookingFor?: boolean
  onEdit?: () => void
}

export type EmbeddedScheduleStateProps =
  | { kind: 'loading' }
  | { kind: 'summary'; summary: EmbeddedSummaryData }
  | { kind: 'intro'; editing: boolean; firstName: string; durationMinutes: number; headingId: string; headingRef: React.RefObject<HTMLHeadingElement | null>; audience?: 'host' | 'creator' | 'local' }
  | { kind: 'security'; name: string; email: string; phone: string; onEmail: (value: string) => void; onPhone: (value: string) => void }
  | { kind: 'unavailable'; firstName: string; phone: string; summary: EmbeddedSummaryData; onRetry: () => void }
  | { kind: 'confirming'; title: string; summary: EmbeddedSummaryData }
  | { kind: 'done'; icon: ReactNode; firstName: string; when: string; durationMinutes: number; email: string; phone: string; guestLine?: string | null; headingRef: React.RefObject<HTMLHeadingElement | null>; audience?: 'host' | 'creator' | 'local'; formIcp?: string; handoffIcp?: string }

function Summary({ summary }: { summary: EmbeddedSummaryData }) {
  if (summary.bookingFor) {
    return (
      <div className="embedded-summary embedded-booking-for" data-booking-for="">
        <p>Booking for <b>{summary.name}</b></p>
        <p className="muted">{summary.business}</p>
        <p className="muted">{summary.email}</p>
        <p className="muted fl-nowrap">{summary.phone}</p>
        {summary.canEdit ? <button className="fk-link" type="button" onClick={summary.onEdit}>Change</button> : null}
        {summary.choice ? <p className="embedded-choice">{summary.choice}</p> : null}
      </div>
    )
  }
  return (
    <div className="embedded-summary">
      <dl>
        <div><dt>Name</dt><dd>{summary.name}</dd></div>
        <div><dt>Email</dt><dd>{summary.email}</dd></div>
        <div><dt>Phone</dt><dd>{summary.phone}</dd></div>
        <div><dt>Business</dt><dd>{summary.business}</dd></div>
      </dl>
      {summary.canEdit ? <button className="fk-link" type="button" onClick={summary.onEdit}>Edit details</button> : <span className="fk-link" aria-hidden="true">Edit details</span>}
      {summary.choice ? <p className="embedded-choice">{summary.choice}</p> : null}
    </div>
  )
}

export function EmbeddedScheduleState(props: EmbeddedScheduleStateProps) {
  if (props.kind === 'loading') {
    return (
      <div className="sched-state sched-loading embedded-loading" role="status">
        <span className="spin" aria-hidden="true" />
        <h2 className="h3">Saving your answers…</h2>
        <p className="muted">Your times are loading here. Nothing else to fill in.</p>
      </div>
    )
  }
  if (props.kind === 'summary') return <Summary summary={props.summary} />
  if (props.kind === 'intro') {
    return (
      <div className="embedded-intro">
        <h2 className="h3" id={props.headingId} ref={props.headingRef} tabIndex={-1}>{props.editing ? 'Your details' : `Pick a time, ${props.firstName}.`}</h2>
        <p className="muted">{props.editing ? 'Change anything before you book.' : introLine(props.durationMinutes, props.audience)}</p>
      </div>
    )
  }
  if (props.kind === 'security') {
    return (
      <form className="embedded-security" data-schedule-security-check="" onSubmit={(event) => event.preventDefault()}>
        <strong>{props.name}</strong>
        <label htmlFor="embedded-security-email">Email</label>
        <input id="embedded-security-email" data-field="email" type="email" inputMode="email" autoComplete="email" value={props.email} onChange={(event) => props.onEmail(event.target.value)} />
        <label htmlFor="embedded-security-phone">Phone, with country code</label>
        <input id="embedded-security-phone" data-field="phone" type="tel" inputMode="tel" autoComplete="tel" value={props.phone} onChange={(event) => props.onPhone(event.target.value)} />
      </form>
    )
  }
  if (props.kind === 'unavailable') {
    return (
      <div className="sched-state embedded-problem" data-schedule-unavailable="">
        <h2 className="h3">Thanks, {props.firstName}. We&apos;ve got your details.</h2>
        <p className="muted">Our booking calendar isn&apos;t loading right now.</p>
        <p className="muted">Kunle will call {props.phone} within one working day to find a time that suits you. You don&apos;t need to fill anything in again.</p>
        <Summary summary={props.summary} />
        <button className="btn ink" type="button" onClick={props.onRetry}>Try loading times again</button>
      </div>
    )
  }
  if (props.kind === 'confirming') {
    return (
      <div className="sched-state embedded-confirming" role="status">
        <span className="spin" aria-hidden="true" />
        <h2 className="h3">{props.title}</h2>
        <p className="muted">Adding it to the calendar. Keep this page open.</p>
        <Summary summary={props.summary} />
        <button className="btn ink" type="button" disabled>Booking…</button>
      </div>
    )
  }
  return (
    <div className="done embedded-done" data-schedule-done="">
      <div className="tick" aria-hidden="true">{props.icon}</div>
      <h2 className="h3" ref={props.headingRef} tabIndex={-1}>You’re booked, {props.firstName}.</h2>
      <p className="booked-when">{props.when} · {props.durationMinutes} minutes on Google Meet.</p>
      <p className="muted">We sent the invite to <b>{props.email}</b>.{props.guestLine ? ` ${props.guestLine}` : ''} Kunle will call <b>{props.phone}</b> before the {props.audience === 'creator' || props.audience === 'local' ? 'call' : 'demo'} to confirm. Reminders arrive a day, two hours and 15 minutes before.</p>
      <p className="muted">Need another time? Use the link in your invite.</p>
      {props.audience === undefined || props.audience === 'host' ? (
        <BookedNudge light type={embeddedBusinessType(props.formIcp, props.handoffIcp)} qr={<ComputerQr value={HOST_GET_URL} />} />
      ) : null}
    </div>
  )
}

/** #4847 final gate 3 P1-F4-2: what the call is, in the audience's own words (a Host books a demo; Creators and Locals talk to their team). */
export function introLine(minutes: number, audience?: 'host' | 'creator' | 'local'): string {
  if (audience === 'creator') return `A ${minutes}-minute video call with the Mingla Creators team. You'll get a calendar invite.`
  if (audience === 'local') return `A ${minutes}-minute video call with the Mingla Locals team. You'll get a calendar invite.`
  return `A ${minutes}-minute video demo with Mingla. You'll get a calendar invite.`
}

/** The form's ICP first, then the booking handoff's, then the ad's utm_content prefix, else generic. */
function embeddedBusinessType(formIcp?: string, handoffIcp?: string) {
  let utmContent: string | undefined
  try { utmContent = sessionUtm().content } catch { utmContent = undefined }
  return resolveBusinessType({ handoffIcp: formIcp || handoffIcp, utmContent })
}
