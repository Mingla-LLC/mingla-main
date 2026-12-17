'use client'
// #4452 §2.6 — the form on its own page; after the server's 200 the browser
// goes to /apply/<slug>/thanks (a real, noindex page). The first name rides in
// sessionStorage only, never in the URL.
import { useRouter } from 'next/navigation'
import { FormRenderer, type RendererForm } from '@/components/forms/form-renderer'
import type { PublicForm } from '@/lib/site-pages/model'
import { setBookingHandoff } from '@/lib/forms/booking'
import { rotateFormPageKey } from '@/lib/forms/page-visit'
import { reopenAsFlow } from '@/lib/flows/address'

export function ApplyClient({ form, slug }: { form: PublicForm; slug: string }) {
  const router = useRouter()
  return (
    <FormRenderer
      form={form as unknown as RendererForm}
      placement="form_page"
      sendLabel={form.after_submit?.action === 'book_call' ? 'Send and pick a time' : 'Send application'}
      onSwitchedToFlow={form.moved === true ? () => reopenAsFlow(window.location) : undefined}
      onDone={(o, first, booking) => {
        // §2.8: the answers for in-form booking stay in memory for the thanks page (never stored, never in the URL).
        setBookingHandoff({ basics: booking ?? null, submissionId: o.submissionId, first, audience: form.audience })
        // #4238: a later visit to this page is a new visit with a new key.
        rotateFormPageKey(form.id)
        try {
          window.sessionStorage.setItem('mingla:apply-done', JSON.stringify({ first, sub: o.submissionId, audience: form.audience }))
        } catch {
          // storage off: the thanks page says "You're in."
        }
        router.push(`/apply/${slug}/thanks`)
      }}
    />
  )
}
