// #4847 retest P3 - when the server refuses a flow (Flows was switched off after the page loaded), the visitor is sent
// to the flow's old booking page with ?flows=off. What they already typed in About you rides along in this tab's
// sessionStorage (never in the address), for ten minutes, and the old scheduler reads it once and forgets it, so
// nobody types their details twice.

export const FLOWS_OFF_CARRY_KEY = 'mingla:flows-off-carry'
const MAX_AGE_MS = 10 * 60 * 1000

export interface FlowsOffCarry { name: string; email: string; phone: string; business: string }
export interface CarryStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** Keeps the details for the old page. Nothing is kept when there is nothing to carry or storage is off. */
export function keepFlowsOffCarry(store: CarryStore | null, c: Partial<FlowsOffCarry>, now: number): void {
  const v: FlowsOffCarry = { name: clip(c.name, 120), email: clip(c.email, 254), phone: clip(c.phone, 20), business: clip(c.business, 120) }
  if (!store || (!v.name && !v.email && !v.phone && !v.business)) return
  try { store.setItem(FLOWS_OFF_CARRY_KEY, JSON.stringify({ ...v, at: now })) } catch { /* storage off: they type it again */ }
}

/** Reads the details once (they are removed at once) when they are fresh; anything else gives null. */
export function takeFlowsOffCarry(store: CarryStore | null, now: number): FlowsOffCarry | null {
  if (!store) return null
  let raw: string | null = null
  try { raw = store.getItem(FLOWS_OFF_CARRY_KEY); store.removeItem(FLOWS_OFF_CARRY_KEY) } catch { return null }
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (typeof o.at !== 'number' || now - o.at < 0 || now - o.at > MAX_AGE_MS) return null
    const v: FlowsOffCarry = { name: clip(o.name, 120), email: clip(o.email, 254), phone: clip(o.phone, 20), business: clip(o.business, 120) }
    return v.name || v.email || v.phone || v.business ? v : null
  } catch {
    return null
  }
}
