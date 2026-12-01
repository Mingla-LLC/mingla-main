// #4238 — one key per form page view, shared by the form and its video hero.
// The form uses it as its submit key (idempotency) and its funnel visit id; the
// video hero sends its events with the same visit id, so the Admin report can
// join "pressed play" to the submission (form_submissions.idempotency_key) and
// the booked call. A new key after a successful send (rotateFormPageKey).

const keys = new Map<string, string>()

export function formPageKey(formId: string, mint: () => string = () => crypto.randomUUID()): string {
  let k = keys.get(formId)
  if (!k) {
    k = mint()
    keys.set(formId, k)
  }
  return k
}

export function rotateFormPageKey(formId: string): void {
  keys.delete(formId)
}
