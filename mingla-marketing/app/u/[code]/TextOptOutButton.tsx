'use client'

import { useState } from 'react'

type Status = 'idle' | 'submitting' | 'done' | 'invalid' | 'error'

const FUNCTIONS_URL = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL ?? ''
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''

// #4959 — one button. Only a person's click opts out; opening the page never
// does (link scanners and previews open links). The POST goes to the public
// self-serve-unsubscribe edge function with the text's code; it opts that
// number out of Mingla's marketing texts.
export function TextOptOutButton({ code }: { code: string | null }) {
  const [status, setStatus] = useState<Status>(code === null ? 'invalid' : 'idle')

  async function optOut() {
    if (code === null || status === 'submitting') return
    if (!FUNCTIONS_URL || !ANON_KEY) {
      setStatus('error')
      return
    }
    setStatus('submitting')
    try {
      const response = await fetch(`${FUNCTIONS_URL.replace(/\/$/, '')}/self-serve-unsubscribe`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ANON_KEY}`,
          apikey: ANON_KEY,
        },
        body: JSON.stringify({ text_code: code }),
        cache: 'no-store',
      })
      const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      if (response.ok && body?.ok === true) {
        setStatus('done')
        return
      }
      setStatus(response.status === 400 ? 'invalid' : 'error')
    } catch {
      setStatus('error')
    }
  }

  if (status === 'done') {
    return (
      <div role="status" aria-live="polite" className="rounded-2xl border border-warm/30 bg-warm/10 p-5 text-white/85">
        <p className="font-display text-xl text-white">You’re opted out.</p>
        <p className="mt-2 text-sm leading-7 text-white/76 sm:text-base">
          Mingla won’t send you marketing texts anymore. Texts about tickets and RSVPs you make still reach you.
        </p>
        <p className="mt-3 text-sm leading-7 text-white/60">
          Opted out by mistake? Email{' '}
          <a href="mailto:support@usemingla.com" className="font-semibold text-warm underline-offset-4 hover:underline focus-ring">
            support@usemingla.com
          </a>
          .
        </p>
      </div>
    )
  }

  if (status === 'invalid') {
    return (
      <div role="alert" className="rounded-2xl border border-white/14 bg-black/30 p-5 text-white/80">
        <p className="font-display text-xl text-white">This link isn’t valid.</p>
        <p className="mt-2 text-sm leading-7 text-white/70">
          You can still opt out on the{' '}
          <a href="/unsubscribe" className="font-semibold text-warm underline-offset-4 hover:underline focus-ring">
            opt-out page
          </a>{' '}
          by entering your number, or email support@usemingla.com.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <p className="text-sm leading-7 text-white/72 sm:text-base">
        You’ll stop getting marketing texts from Mingla. Texts about tickets and RSVPs you make still reach you.
      </p>
      <button
        type="button"
        onClick={optOut}
        disabled={status === 'submitting'}
        className="inline-flex min-h-12 items-center justify-center whitespace-nowrap rounded-full bg-warm px-6 text-base font-semibold text-black transition hover:brightness-110 disabled:opacity-60 focus-ring"
      >
        {status === 'submitting' ? 'Stopping…' : 'Stop Mingla texts'}
      </button>
      {status === 'error' ? (
        <p role="alert" className="text-sm text-red-300">
          Something went wrong on our end. Try again, or email support@usemingla.com and we’ll stop the texts manually.
        </p>
      ) : null}
    </div>
  )
}
