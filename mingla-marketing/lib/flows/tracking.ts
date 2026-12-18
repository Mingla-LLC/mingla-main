// #4847 S3 — browser tracking for a flow. One Lead per response, fired when About you is finished,
// with the SERVER's event id (the server sends `lead_event_id` only the first time; this guard is a
// second lock for double taps and re-sent answers). The booking never fires a second Lead.
// Consent is the privacy strip's: fireMarketingLead already does nothing with ads off, and the
// body's `ad` object carries tracking_opt_out so the server sends no browser ids either.

export interface LeadDeps {
  fire: (label: 'host' | 'creator' | 'local', eventId: string) => void
  memory?: Set<string>
  store?: { get(k: string): string | null; set(k: string, v: string): void }
}

const SEEN = new Set<string>()
const LEAD_ID = /^lead:[A-Za-z0-9:_-]{3,120}$/

/** Fires the browser Lead once per response. Returns true when it fired. */
export function fireFlowLeadOnce(
  responseId: string | null,
  leadEventId: string | null,
  label: 'host' | 'creator' | 'local',
  deps: LeadDeps,
): boolean {
  if (!responseId || !leadEventId || !LEAD_ID.test(leadEventId)) return false
  const memory = deps.memory ?? SEEN
  const key = `mingla:flow-lead:${responseId}`
  if (memory.has(key)) return false
  if (deps.store?.get(key)) { memory.add(key); return false }
  memory.add(key)
  try { deps.store?.set(key, leadEventId) } catch { /* storage off: the memory guard still holds */ }
  deps.fire(label, leadEventId)
  return true
}
