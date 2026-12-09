'use client'

import { useState } from 'react'

type Status = 'idle' | 'submitting' | 'brand' | 'all' | 'invalid' | 'error'
type Scope = 'brand' | 'global'

const SUPPORT = (
  <a
    href="mailto:support@usemingla.com"
    className="font-semibold text-warm underline-offset-4 hover:underline focus-ring"
  >
    support@usemingla.com
  </a>
)

// #4809 — only a person's click opts out; opening the page never does. The
// POST goes to /unsubscribe/<token>, which mingla-marketing proxies to the
// marketing-unsubscribe edge function; it answers JSON. The second button
// ("all brands") POSTs the same token with scope global.
export function EmailOptOutButton({ token }: { token: string | null }) {
  const [status, setStatus] = useState<Status>(token === null ? 'invalid' : 'idle')
  const [brandName, setBrandName] = useState<string | null>(null)

  async function optOut(scope: Scope) {
    if (token === null || status === 'submitting') return
    const before = status
    setStatus('submitting')
    try {
      const response = await fetch(`/unsubscribe/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope }),
        cache: 'no-store',
      })
      const body = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string; scope?: string; brandName?: string | null }
        | null
      if (response.ok && body?.ok === true) {
        if (scope === 'global' || body.scope === 'global') {
          setStatus('all')
        } else {
          setBrandName(typeof body.brandName === 'string' ? body.brandName : null)
          setStatus('brand')
        }
        return
      }
      const invalid = body?.error === 'link_invalid' || response.status === 400
      setStatus(invalid ? 'invalid' : before === 'brand' ? 'brand' : 'error')
    } catch {
      setStatus(before === 'brand' ? 'brand' : 'error')
    }
  }

  if (status === 'all') {
    return (
      <div role="status" aria-live="polite" className="rounded-2xl border border-warm/30 bg-warm/10 p-5 text-white/85">
        <p className="font-display text-xl text-white">You’re off every list.</p>
        <p className="mt-2 text-sm leading-7 text-white/76 sm:text-base">
          You won’t get marketing emails from any host on Mingla. Emails about tickets and RSVPs you make still reach you.
        </p>
        <p className="mt-3 text-sm leading-7 text-white/60">Unsubscribed by mistake? Email {SUPPORT}.</p>
      </div>
    )
  }

  if (status === 'brand') {
    return (
      <div className="space-y-6">
        <div role="status" aria-live="polite" className="rounded-2xl border border-warm/30 bg-warm/10 p-5 text-white/85">
          <p className="font-display text-xl text-white">You’re unsubscribed.</p>
          <p className="mt-2 text-sm leading-7 text-white/76 sm:text-base">
            You won’t get marketing emails from {brandName ?? 'this host'} anymore. Emails about tickets and RSVPs you make still reach you.
          </p>
        </div>
        <div className="space-y-3">
          <p className="text-sm leading-7 text-white/72 sm:text-base">Want to stop emails from every Mingla host?</p>
          <button
            type="button"
            onClick={() => optOut('global')}
            className="inline-flex min-h-12 items-center justify-center whitespace-nowrap rounded-full border border-white/20 bg-white/8 px-6 text-base font-semibold text-white transition hover:bg-white/12 focus-ring"
          >
            Unsubscribe from all brands
          </button>
        </div>
      </div>
    )
  }

  if (status === 'invalid') {
    return (
      <div role="alert" className="rounded-2xl border border-white/14 bg-black/30 p-5 text-white/80">
        <p className="font-display text-xl text-white">This link isn’t valid.</p>
        <p className="mt-2 text-sm leading-7 text-white/70">
          It may be old or cut short. Email {SUPPORT} from the address you want removed and we’ll do it for you.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <p className="text-sm leading-7 text-white/72 sm:text-base">
        You’ll stop getting marketing emails from this host. Emails about tickets and RSVPs you make still reach you.
      </p>
      <button
        type="button"
        onClick={() => optOut('brand')}
        disabled={status === 'submitting'}
        className="inline-flex min-h-12 items-center justify-center whitespace-nowrap rounded-full bg-warm px-6 text-base font-semibold text-black transition hover:brightness-110 disabled:opacity-60 focus-ring"
      >
        {status === 'submitting' ? 'Unsubscribing…' : 'Unsubscribe'}
      </button>
      {status === 'error' ? (
        <p role="alert" className="text-sm text-red-300">
          Something went wrong on our end. Try again, or email support@usemingla.com and we’ll remove you by hand.
        </p>
      ) : null}
    </div>
  )
}
