// #4847 S3 — the browser half: the POST to forms-submit, the facts a step carries (utm, ad
// context, zone) and the masked prefill lookup. Everything pure lives in client.ts.
import { marketingAdContext } from '@/lib/marketing-ad-context'
import { sessionUtm } from '@/lib/forms/utm'
import { flowBody, flowOutcomeFor, type FlowBodyInput, type FlowOutcome } from './client'
import { cleanToken, prefillCardOf, type PrefillCard } from './prefill'

const FUNCTIONS_URL = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL ?? 'https://gqnoajqerqhnvulmnyvv.functions.supabase.co'
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ''
const HEADERS = { 'Content-Type': 'application/json', ...(ANON_KEY ? { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } : {}) }

export function browserFacts(): FlowBodyInput['facts'] {
  let timeZone: string | undefined
  try { timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { timeZone = undefined }
  return {
    pageUrl: typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : undefined,
    referrer: typeof document !== 'undefined' && document.referrer ? document.referrer : undefined,
    utm: sessionUtm(),
    timeZone,
    ad: marketingAdContext() as unknown as Record<string, unknown> | null,
    now: Date.now(),
  }
}

export async function postFlow(input: Omit<FlowBodyInput, 'facts'>, timeoutMs = 15_000): Promise<FlowOutcome> {
  try {
    const res = await fetch(`${FUNCTIONS_URL}/forms-submit`, {
      method: 'POST',
      keepalive: input.op === 'save',
      headers: HEADERS,
      body: JSON.stringify(flowBody({ ...input, facts: browserFacts() })),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    return flowOutcomeFor(res.status, body)
  } catch {
    return { ok: false, kind: 'network' }
  }
}

/** Masked details for a link token (server preview). Null for no token, an unknown token, or any failure. */
export async function fetchPrefill(formId: string, rawToken: string | null): Promise<PrefillCard | null> {
  const token = cleanToken(rawToken)
  if (!token) return null
  try {
    const res = await fetch(`${FUNCTIONS_URL}/forms-submit`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ action: 'flow', op: 'preview', form_id: formId, token }),
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return null
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    return prefillCardOf(body?.preview)
  } catch {
    return null
  }
}

/** #4847 S4b/S6: "Not you?" tells the server, which revokes the link so no answer is joined to that card. */
export async function postNotYou(formId: string, rawToken: string | null): Promise<boolean> {
  const token = cleanToken(rawToken)
  if (!token) return false
  try {
    const res = await fetch(`${FUNCTIONS_URL}/forms-submit`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({ action: 'flow', op: 'not_you', form_id: formId, token }),
      signal: AbortSignal.timeout(8_000),
    })
    return res.ok
  } catch {
    return false
  }
}
