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
//
// #4847 final gate 3 P3-F4-5: on a slow network the page's HTML arrives long before any of its code, so a holder that
// starts in a React effect is not listening yet and the first tap was dead. EARLY_SUBMIT_BOOT_SCRIPT is a few lines
// inlined into the server HTML of the lazy region: it holds a tap from the moment the form is on screen, marks the form
// (data-early-held) and shows the button busy. takeEarlySubmit reads that mark too, so the form goes on by itself.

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
/** Set by the boot script on a form whose submit it held before any code arrived. */
export const EARLY_HELD_ATTR = 'data-early-held'
/** Set by takeEarlySubmit on an element whose own code has mounted: the boot script leaves its submits alone. */
export const EARLY_READY_ATTR = 'data-early-ready'
/** The lazy region (components/flows/lazy.tsx). */
export const EARLY_REGION_ATTR = 'data-flow-lazy'

/**
 * Inlined into the lazy region's server HTML (no network, no React). A submit inside the region whose code has not
 * mounted is held: no reload, the form is marked held and its button shows busy. The same rules as holdEarlySubmits.
 */
export const EARLY_SUBMIT_BOOT_SCRIPT = `(function(){if(window.__minglaEarlySubmit)return;window.__minglaEarlySubmit=1;document.addEventListener('submit',function(e){var f=e.target;if(!f||!f.closest||!f.closest('[${EARLY_REGION_ATTR}]')||f.closest('[${FLOW_READY_ATTR}],[${EARLY_READY_ATTR}]'))return;e.preventDefault();f.setAttribute('${EARLY_HELD_ATTR}','');var b=e.submitter||f.querySelector('[type=submit]');if(b)b.setAttribute('aria-busy','true')},true)})()`

function isReady(form: object): boolean {
  if (ready.has(form)) return true
  const el = form as { closest?: (sel: string) => unknown }
  return typeof el.closest === 'function' && (el.closest(`[${FLOW_READY_ATTR}]`) != null || el.closest(`[${EARLY_READY_ATTR}]`) != null)
}

type Marked = {
  hasAttribute?: (k: string) => boolean; removeAttribute?: (k: string) => void; setAttribute?: (k: string, v: string) => void
  querySelector?: (sel: string) => unknown
}

/** The boot script's mark: on the form itself, or on a form inside the element given (a form renderer's root). */
function takeBootMark(el: Marked): boolean {
  const form = (el.hasAttribute?.(EARLY_HELD_ATTR) ? el : (el.querySelector?.(`form[${EARLY_HELD_ATTR}]`) ?? null)) as Marked | null
  if (!form) return false
  form.removeAttribute?.(EARLY_HELD_ATTR)
  const busy = (form.querySelector?.('[type=submit][aria-busy="true"]') ?? null) as Busy | null
  busy?.removeAttribute?.('aria-busy')
  return true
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
  const el = form as Marked
  el.setAttribute?.(EARLY_READY_ATTR, '')
  const booted = takeBootMark(el)
  if (!held.has(form)) return booted
  // The form's own code shows its busy state from here.
  held.get(form)?.removeAttribute?.('aria-busy')
  held.delete(form)
  return true
}
