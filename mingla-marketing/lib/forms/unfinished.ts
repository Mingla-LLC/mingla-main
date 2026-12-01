// #4238 — "Save unfinished answers": the page side. A form whose published
// definition has capture.unfinished on saves its answers to forms-submit
// (action "save") when a field loses focus or 1.5 s after typing stops, never
// more than once per 1.5 s. The save is the form's own first-party data with
// an on-form notice, so it does not wait for the analytics or ads choice; it
// never fires a pixel or an ad event, never blocks the form and never shows an
// error. The session key is the submit's idempotency key, so the eventual
// submit finishes the same session.

import { isAnalyticsPrivatePathname } from '@/lib/analytics-private-routes'

export const SAVE_DEBOUNCE_MS = 1500
export const SAVE_NOTICE = 'We save your answers as you type so we can help if you get stuck.'
export const CONTACT_TYPES = ['name', 'email', 'phone'] as const

interface CaptureForm {
  capture?: { unfinished?: boolean }
  preview?: boolean
}

/** On only for a published form with the switch on (never a preview or a test render). */
export function unfinishedOn(form: CaptureForm): boolean {
  return form.capture?.unfinished === true && form.preview !== true
}

/**
 * A page whose URL carries a private token never saves: the same rules as
 * isPixelPrivatePage in lib/marketing-pixels.ts (#4273 paths, a tool's emailed
 * report page, any `t` token in the query).
 */
export function isPrivateFormPage(pathname: string, search: string): boolean {
  if (isAnalyticsPrivatePathname(pathname)) return true
  if (/^\/tools\/[^/]+\/report\/?$/.test(pathname)) return true
  return new URLSearchParams(search).has('t')
}

/** Only the answers to fields the form defines; consent is never saved before Send. */
export function unfinishedAnswers(
  fields: ReadonlyArray<{ key: string; type: string }>,
  answers: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    if (f.type === 'consent') continue
    if (Object.prototype.hasOwnProperty.call(answers, f.key)) out[f.key] = answers[f.key]
  }
  return out
}

/** The save body (the ad context and UTM are the submit's own; the server keeps no IP). */
export function saveBody(input: {
  formId: string
  sessionKey: string
  answers: Record<string, unknown>
  lastField: string | null
  placement: string
  honeypot: string
  utm: Record<string, string>
  ad: unknown
  pageUrl?: string
  timeZone?: string
}): Record<string, unknown> {
  return {
    action: 'save',
    form_id: input.formId,
    session_key: input.sessionKey,
    answers: input.answers,
    last_field: input.lastField ?? undefined,
    placement: input.placement,
    page_url: input.pageUrl,
    utm: input.utm,
    ad: input.ad ?? undefined,
    time_zone: input.timeZone,
    hp: input.honeypot,
  }
}

export interface UnfinishedSaver {
  /** A value changed: save 1.5 s after typing stops. */
  schedule(): void
  /** A field lost focus: save now (or as soon as the 1.5 s spacing allows). */
  flush(): void
  /** The form was sent: drop anything pending. */
  cancel(): void
}

/** The debounce and the spacing, with injectable clocks for tests. */
export function createUnfinishedSaver(opts: {
  send: () => void
  delayMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}): UnfinishedSaver {
  const delay = opts.delayMs ?? SAVE_DEBOUNCE_MS
  const now = opts.now ?? (() => Date.now())
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))
  let timer: unknown = null
  let dirty = false
  let lastSent = Number.NEGATIVE_INFINITY
  const stop = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }
  const fire = () => {
    stop()
    if (!dirty) return
    const wait = lastSent + delay - now()
    if (wait > 0) {
      timer = setTimer(fire, wait)
      return
    }
    dirty = false
    lastSent = now()
    try {
      opts.send()
    } catch {
      // A save never breaks the form.
    }
  }
  return {
    schedule() {
      dirty = true
      stop()
      timer = setTimer(fire, delay)
    },
    flush: fire,
    cancel() {
      dirty = false
      stop()
    },
  }
}
