// LOCAL ONLY (not committed): the UI audit's page. ?mode=own|block|popup
import { SitePage } from '@/components/site/site-page'
import { landingMono, landingSans, landingSerif } from '@/app/site-fonts'
import { FlowOwnPage } from '@/app/apply/[slug]/flow-page'
import { HarnessInline, HarnessPopup } from './client'
import type { FlowFormLike } from '@/lib/flows/model'
import { FIXTURE } from './fixture'
import '@/components/forms/forms.css'
import '@/components/forms/video-hero.css'

export const dynamic = 'force-dynamic'
export default async function Page({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  const mode = (await searchParams).mode ?? 'own'
  const form = FIXTURE as unknown as FlowFormLike
  return (
    <div className={`${landingSerif.variable} ${landingSans.variable} ${landingMono.variable}`}>
      <SitePage surface="host">
        {mode === 'own' ? <FlowOwnPage form={form} media={null} terms={{ href: '/organiser-terms', label: 'Organiser terms' }} /> : null}
        {mode === 'block' ? <HarnessInline form={form} /> : null}
        {mode === 'popup' ? <HarnessPopup form={form} /> : null}
      </SitePage>
    </div>
  )
}
