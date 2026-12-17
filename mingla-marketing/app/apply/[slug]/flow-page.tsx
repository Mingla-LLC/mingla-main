'use client'
// #4847 S3 - a flow on its own page (/apply/<slug>): the same card-on-page look as a form's own
// page (photo or video hero beside the card), with the entry point's own hero line, photo and
// reasons, and {business} / {first name} / {city} filled with fallbacks. The steps are the
// FlowRenderer's; this file only dresses the page around them.
import { useMemo, useState } from 'react'
import { FlowRenderer } from '@/components/flows/flow-renderer'
import { FormLook } from '@/components/forms/form-look'
import { VideoHeroCard } from '@/components/forms/video-hero-card'
import { designOf, lookIsEmpty } from '@/lib/forms/design'
import type { VideoHeroMedia } from '@/lib/forms/video-hero'
import { designFor, fillPlaceholders, flowOf, type FlowEntry, type FlowFormLike, type PlaceholderValues } from '@/lib/flows/model'
import type { PrefillCard } from '@/lib/flows/prefill'

const BG: Record<string, string> = { night: '#15171c', moss: '#2f3a2e', clay: '#8c5a3c', paper: '#f5f4f0' }

export function FlowOwnPage({ form, media, terms, cities }: { form: FlowFormLike; media: VideoHeroMedia | null; terms: { href: string; label: string }; cities?: readonly string[] }) {
  const flow = useMemo(() => flowOf(form), [form])
  const [entry, setEntry] = useState<FlowEntry | null>(null)
  const [facts, setFacts] = useState<PlaceholderValues & { prefill: PrefillCard | null }>({ prefill: null })
  if (!flow) return null
  const own = (form.own_page ?? (flow.design as { own_page?: Record<string, string> }).own_page ?? {}) as { h?: string; em?: string; lead?: string; bg?: string }
  // #4847 final test P1-3: a host or locals flow never falls back to the Creators application words.
  const design = designOf(designFor(flow, entry), form.audience)
  if (media && design.hero.show_to === 'all') design.photo_url = null
  const heading = own.h ?? design.title
  const fallbacks = (flow.design as { placeholder_fallbacks?: Partial<PlaceholderValues> }).placeholder_fallbacks ?? {}
  const fill = (t: string | undefined) => (t ? fillPlaceholders(t, facts, fallbacks) : '')
  const dark = (own.bg ?? 'night') !== 'paper'
  const bg = BG[own.bg ?? 'night'] ?? BG.night
  // #4847 retest P3: a look with nothing in it (no photo, words or reasons) is left out, not drawn as an empty box.
  const noLook = !media && lookIsEmpty(design)
  return (
    <section className="ap-sec" style={{ background: bg, color: dark ? '#fff' : '#111110' }}>
      <div className="wrap ap-grid" data-video-hero={media ? '' : undefined} data-no-look={noLook ? '' : undefined} data-flow-page="">
        {noLook ? null : (
          <div className="ap-look">
            <FormLook design={{ ...design, head: fill(design.head), em: fill(design.em), reasons: design.reasons.map(fill) }} />
            {media ? <VideoHeroCard formId={form.id} formKey={form.key} hero={design.hero} media={media} head={design.head} em={design.em} /> : null}
          </div>
        )}
        <div className="ap-card">
          <div className="ap-copy">
            {/* #4847 final test P1-3: the flow's own words; its internal name never shows to visitors. */}
            {heading ? <h1 className="ap-title">{fill(heading)} {own.em ? <em>{fill(own.em)}</em> : null}</h1> : null}
            {own.lead ? <p className="ap-lead">{fill(own.lead)}</p> : null}
          </div>
          <FlowRenderer form={form} placement="form_page" onFacts={setFacts} onEntry={setEntry} cities={cities} />
          <p className="fk-legal">
            By continuing you agree to the <a href={terms.href}>{terms.label}</a> and <a href="/privacy-policy">Privacy policy</a>.
          </p>
        </div>
      </div>
    </section>
  )
}
