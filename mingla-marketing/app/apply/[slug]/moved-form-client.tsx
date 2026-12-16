'use client'
// #4847 S6 — a form moved to Flows, on its own page once its flow is in use: the same page as the form (headline, photo
// or video hero, card, legal line), with the card answered by the flow renderer (its About you is the form's own fields).
import { FlowRenderer } from '@/components/flows/flow-renderer'
import type { FlowFormLike } from '@/lib/flows/model'

export function MovedFormClient({ form }: { form: FlowFormLike }) {
  return <FlowRenderer form={form} placement="form_page" />
}
