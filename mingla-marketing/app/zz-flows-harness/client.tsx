'use client'
import { FlowRenderer } from '@/components/flows/flow-renderer'
import { PopupDialog } from '@/components/forms/popup-dialog'
import type { FlowFormLike } from '@/lib/flows/model'
export function HarnessInline({ form }: { form: FlowFormLike }) {
  return <section className="sb-form" style={{ padding: '96px 16px 48px', maxWidth: 560, margin: '0 auto' }}><div className="sb-form-card"><FlowRenderer form={form} placement="inline" spotKey="after-hero" blockId="b1" /></div></section>
}
export function HarnessPopup({ form }: { form: FlowFormLike }) {
  return <PopupDialog style="centre" form={form as never} block={{ id: 'p1', head: 'Fill the quiet nights', em: 'not just weekends.' }} confirmClose={false} onKeepGoing={() => {}} onClose={() => {}} done={null} onDone={() => {}} />
}
