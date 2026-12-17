// #4452 §2.6 — a form's own page at /apply/<slug>. Static with the site-pages
// tag. The current slug renders; an old slug 308-redirects to the current
// one; an unknown slug or an archived form is the 404 page. noindex unless the
// form's own_page.index is on.
import type { Metadata } from 'next'
import { notFound, permanentRedirect, redirect } from 'next/navigation'
import { resolveApplySlug as resolve } from './resolve'
import { SitePage } from '@/components/site/site-page'
import { landingMono, landingSans, landingSerif } from '@/app/site-fonts'
import { ApplyClient } from './apply-client'
import { FlowOwnPage } from './flow-page'
import { flowOf, isFlowForm, isMovedForm, type FlowFormLike } from '@/lib/flows/model'
import { MovedFormClient } from './moved-form-client'
import { CallAudienceProvider } from '@/components/site/call-audience'
import { FormLook } from '@/components/forms/form-look'
import { designOf } from '@/lib/forms/design'
import { videoHeroOn } from '@/lib/forms/contract'
import { videoHeroMedia } from '@/lib/forms/video-hero'
import { libraryRoot } from '@/lib/landing-media-ref'
import { VideoHeroCard } from '@/components/forms/video-hero-card'
import '@/components/forms/forms.css'

const BG: Record<string, string> = { night: '#15171c', moss: '#2f3a2e', clay: '#8c5a3c', paper: '#f5f4f0' }
const TERMS: Record<string, { href: string; label: string }> = {
  creator: { href: '/creator-agreement', label: 'Creator terms' },
  local: { href: '/local-agreement', label: 'Local agreement' },
  host: { href: '/organiser-terms', label: 'Organiser terms' },
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const r = await resolve((await params).slug)
  if (!r || !('form' in r)) return { robots: { index: false, follow: false } }
  // #4847 final test P1-3: a flow's title is its own words (own page, else its design title), never its internal name.
  const flowLike = r.form as unknown as FlowFormLike
  const flow = isFlowForm(flowLike) ? flowOf(flowLike) : null
  const own = (r.form.own_page ?? (flow?.design as { own_page?: Record<string, unknown> } | undefined)?.own_page ?? {}) as { h?: string; em?: string; lead?: string; index?: boolean }
  const words = [own.h, own.em].filter(Boolean).join(' ')
  return {
    // #4452 follow-up (B14): the root template adds " — Mingla" once.
    title: words || (flow ? designOf(flow.design, r.form.audience).title || undefined : r.form.name),
    description: own.lead,
    robots: own.index ? undefined : { index: false, follow: false },
  }
}

export default async function ApplyPage({ params }: { params: Promise<{ slug: string }> }) {
  const slug = (await params).slug
  const r = await resolve(slug)
  if (!r) notFound()
  if ('redirect' in r) permanentRedirect(`/apply/${r.redirect}`)
  // #4847 final test P0-2: a flow's key whose flow is not served opens its coded home page (the old booking page).
  if ('page' in r) redirect(r.page)
  const form = r.form
  const own = (form.own_page ?? {}) as { h?: string; em?: string; lead?: string; bg?: string }
  const design = designOf(form.design)
  // #4847 S3: a flow keeps its hero in the flow's own design.
  const flowDesign = isFlowForm(form as unknown as FlowFormLike) ? designOf((form as unknown as { flow?: { design?: unknown } }).flow?.design, form.audience) : null
  // #4238: a video hero (Forms builder › Design › Hero) covers the photo card in the same box. For
  // everyone, the photo is not loaded at all; in a half-and-half test it stays under the video for
  // the half that gets no video.
  const media = videoHeroOn((flowDesign ?? design).hero) ? videoHeroMedia((flowDesign ?? design).hero, libraryRoot()) : null
  if (media && design.hero.show_to === 'all') design.photo_url = null
  const bg = BG[own.bg ?? 'night'] ?? BG.night
  const dark = (own.bg ?? 'night') !== 'paper'
  const terms = TERMS[form.audience]
  // #4847 S3: a flow (forms.kind = 'flow') is rendered by the flow renderer, step by step.
  // #4847 S6: a form moved to Flows keeps its own page exactly (below); only its card is answered as a flow.
  const moved = isMovedForm(flowOf(form as unknown as FlowFormLike))
  if (isFlowForm(form as unknown as FlowFormLike) && !moved) {
    return (
      <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
        <CallAudienceProvider audience={form.audience}>
          <SitePage surface={form.audience === 'host' ? 'host' : 'explorer'}>
            <FlowOwnPage form={form as unknown as FlowFormLike} media={media} terms={terms} />
          </SitePage>
        </CallAudienceProvider>
      </div>
    )
  }
  return (
    <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
      <CallAudienceProvider audience={form.audience}>
      <SitePage surface={form.audience === 'host' ? 'host' : 'explorer'}>
        <section className="ap-sec" style={{ background: bg, color: dark ? '#fff' : '#111110' }}>
          <div className="wrap ap-grid" data-video-hero={media ? '' : undefined}>
            <div className="ap-look">
              <FormLook design={design} />
              {media ? (
                <VideoHeroCard formId={form.id} formKey={form.key} hero={design.hero} media={media} head={design.head} em={design.em} />
              ) : null}
            </div>
            <div className="ap-card">
              <div className="ap-copy">
                <h1 className="ap-title">
                  {own.h ?? form.name} {own.em ? <em>{own.em}</em> : null}
                </h1>
                {own.lead ? <p className="ap-lead">{own.lead}</p> : null}
              </div>
              {moved ? <MovedFormClient form={form as unknown as FlowFormLike} /> : <ApplyClient form={form} slug={slug} />}
              <p className="fk-legal">
                By sending this you agree to the <a href={terms.href}>{terms.label}</a> and <a href="/privacy-policy">Privacy policy</a>.
              </p>
            </div>
          </div>
        </section>
      </SitePage>
      </CallAudienceProvider>
    </div>
  )
}
