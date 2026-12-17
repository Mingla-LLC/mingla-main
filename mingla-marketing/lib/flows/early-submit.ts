// #4847 retest 2 P3-4 - a tap on Continue before a lazily loaded flow's code has arrived.
//
// The flow renderer is its own chunk (components/flows/lazy.tsx). Its HTML is on the page at once, so a person can type
// and tap Continue before the chunk arrives. The browser then submitted the form natively: a reload to
// `?website_url=` (the honeypot is the only named input) that lost everything typed.
//
// Now, while the chunk is on its way, a submit inside the lazy region is held: no reload, the button says it is busy,
// and the tap is remembered. When the form's own code mounts it takes the held tap and continues (takeEarlySubmit),
// so the tap is never dead. The forms also carry method="dialog", so a tap before even this holder is listening does
// nothing at all rather than reload. Pure: no React, no DOM types beyond what is used.

/** The part of a submit event read here. */
export interface EarlySubmitEvent { target: unknown; submitter?: unknown; preventDefault(): void }
/** The lazy region: the element the chunk renders into. */
export interface EarlyHolder { contains(node: unknown): boolean }
/** Where the listener goes (window). */
export interface EarlyTarget {
  addEventListener(type: 'submit', fn: (e: EarlySubmitEvent) => void, capture: boolean): void
  removeEventListener(type: 'submit', fn: (e: EarlySubmitEvent) => void, capture: boolean): void
}

type Busy = { setAttribute?: (k: string, v: string) => void; removeAttribute?: (k: string) => void }
const held = new WeakMap<object, Busy | null>()
const ready = new WeakSet<object>()

/** The attribute the flow renderer puts on its root once its code has mounted (markFlowReady). */
export const FLOW_READY_ATTR = 'data-flow-ready'

function isReady(form: object): boolean {
  if (ready.has(form)) return true
  const el = form as { closest?: (sel: string) => unknown }
  return typeof el.closest === 'function' && el.closest(`[${FLOW_READY_ATTR}]`) != null
}

/**
 * Holds submits inside `holder` whose code has not mounted yet; returns the listener's removal. A form inside a
 * mounted flow (markFlowReady) or one that has taken its early tap (takeEarlySubmit) is never held: its own handler
 * answers, whichever of the two mounted first.
 */
export function holdEarlySubmits(target: EarlyTarget, holder: EarlyHolder): () => void {
  const onSubmit = (e: EarlySubmitEvent) => {
    const form = e.target
    if (!form || typeof form !== 'object' || !holder.contains(form) || isReady(form)) return
    e.preventDefault()
    const button = (e.submitter ?? null) as Busy | null
    held.set(form, button)
    button?.setAttribute?.('aria-busy', 'true')
  }
  target.addEventListener('submit', onSubmit, true)
  return () => target.removeEventListener('submit', onSubmit, true)
}

/** The flow renderer's code has mounted (`root` is its root element): every form inside it answers for itself. */
export function markFlowReady(root: { setAttribute?: (k: string, v: string) => void } | null | undefined): void {
  root?.setAttribute?.(FLOW_READY_ATTR, '')
}

/** A form's code has mounted. True (once) when the person tapped its submit before, so the form continues now. */
export function takeEarlySubmit(form: object | null | undefined): boolean {
  if (!form) return false
  ready.add(form)
  if (!held.has(form)) return false
  // The form's own code shows its busy state from here.
  held.get(form)?.removeAttribute?.('aria-busy')
  held.delete(form)
  return true
}
