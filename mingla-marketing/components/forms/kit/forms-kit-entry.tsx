// #4452 §7.4 — the forms kit: the REAL marketing field kit and pop-up, bundled
// into mingla-admin/public/forms-kit/ at Admin build time
// (mingla-admin/scripts/build-forms-kit.mjs) and drawn in the builder's
// preview iframe (srcdoc, sandboxed: scripts only, an opaque origin, no
// cookies, no network calls: the form is always in preview mode, so Send
// never reaches forms-submit and nothing is tracked).
//
// The builder posts {type:"mingla-forms-kit", form, device} to the frame; the
// kit only listens to its own parent window.
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PopupDialog } from '../popup-dialog'
import { FormRenderer, type RendererForm } from '../form-renderer'
import { FormLook } from '../form-look'
import { designOf, lookIsEmpty } from '@/lib/forms/design'
import { movedFormWords } from '@/lib/flows/model'

type Device = 'desktop' | 'phone' | 'visitor'
interface PreviewForm extends RendererForm {
  name: string
  own_page?: { h?: string; em?: string; lead?: string }
  /** #4847 final gate 4 P3-F5-6: a form moved to Flows (the Flows builder's preview): drawn as its /apply page is. */
  moved?: boolean
}

/**
 * #4847 final gate 4 P3-F5-6: a moved form's preview is its own page as visitors see it (app/apply/[slug]/page.tsx):
 * its own words (movedFormWords: own page, its design title, a tool follow-up's words), never the Creators defaults or
 * its internal name, and its look left out when empty.
 */
export function MovedStage({ form, phone, done, onDone }: { form: PreviewForm; phone: boolean; done: boolean; onDone: (id: string, first: string | null) => void }) {
  const design = designOf(form.design, form.audience)
  const words = movedFormWords(form, design.title)
  const noLook = lookIsEmpty(design)
  return (
    <div className={`kit-page kit-page${phone ? ' kit-phone' : ''}`} data-kit-moved="">
      <div className="kit-card">
        {noLook ? null : <FormLook design={design} compact={phone} />}
        <div className="kit-card-form">
          {words.h ? <h2 className="pu-title">{words.h} {words.em ? <em>{words.em}</em> : null}</h2> : null}
          {words.lead ? <p className="fk-help">{words.lead}</p> : null}
          {done ? <p className="fk-help">Sent (preview: nothing was submitted).</p> : (
            <FormRenderer form={form} placement="form_page" sendLabel={design.send} onDone={(o, first) => onDone(o.submissionId, first)} />
          )}
        </div>
      </div>
    </div>
  )
}
interface KitMessage { type: 'mingla-forms-kit'; form: PreviewForm; device: Device }

function Stage({ msg }: { msg: KitMessage }) {
  const [done, setDone] = useState<{ id: string; first: string | null } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [closed, setClosed] = useState(false)
  const form = { ...msg.form, preview: true }
  const design = designOf(form.design)
  const own = form.own_page ?? {}
  const phone = msg.device === 'phone'
  useEffect(() => { setDone(null); setClosed(false) }, [msg.device, design.layout])
  if (form.moved === true) {
    return <MovedStage form={form} phone={phone} done={done !== null} onDone={(id, first) => setDone({ id, first })} />
  }
  if (closed) {
    return <div className="kit-closed"><p>The visitor closed it.</p><button type="button" className="fk-send" onClick={() => { setClosed(false); setDone(null) }}>Show it again</button></div>
  }
  if (design.layout === 'inline' || design.layout === 'page') {
    return (
      <div className={`kit-page kit-${design.layout}${phone ? ' kit-phone' : ''}`}>
        <div className="kit-card">
          {design.layout === 'page' || (!phone && design.layout === 'inline') ? <FormLook design={design} compact={phone} /> : null}
          <div className="kit-card-form">
            <h2 className="pu-title">
              {design.layout === 'page' ? own.h ?? form.name : design.head}{' '}
              {design.layout === 'page' ? (own.em ? <em>{own.em}</em> : null) : (design.em ? <em>{design.em}</em> : null)}
            </h2>
            {design.layout === 'page' && own.lead ? <p className="fk-help">{own.lead}</p> : null}
            {done ? <p className="fk-help">Sent (preview: nothing was submitted).</p> : (
              <FormRenderer form={form} placement={design.layout === 'page' ? 'form_page' : 'inline'} sendLabel={design.send}
                onDone={(o, first) => setDone({ id: o.submissionId, first })} />
            )}
          </div>
        </div>
      </div>
    )
  }
  const style = phone ? 'sheet' : design.layout === 'side' ? 'side' : 'centre'
  return (
    <PopupDialog framed style={style} form={form} block={{ id: 'preview', head: undefined, em: undefined }}
      confirmClose={confirm} onKeepGoing={() => setConfirm(false)}
      onClose={(how) => { if (how === 'done' || how === 'not_now' || how === 'close_button' || how === 'esc') { setConfirm(false); setClosed(true) } }}
      done={done} onDone={(o, first) => setDone({ id: o.submissionId, first })} />
  )
}

function Kit() {
  const [msg, setMsg] = useState<KitMessage | null>(null)
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== window.parent) return
      const data = e.data as KitMessage
      if (data && data.type === 'mingla-forms-kit' && data.form && Array.isArray(data.form.fields)) setMsg(data)
    }
    window.addEventListener('message', on)
    window.parent.postMessage({ type: 'mingla-forms-kit-ready' }, '*')
    return () => window.removeEventListener('message', on)
  }, [])
  if (!msg) return <p className="kit-wait">Loading the preview…</p>
  return <Stage msg={msg} />
}

const el = document.getElementById('kit')
if (el) createRoot(el).render(<Kit />)
