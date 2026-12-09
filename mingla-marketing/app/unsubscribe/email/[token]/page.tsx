import Link from 'next/link'
import { publicNoindexMetadata } from '@/lib/search/metadata'
import { EmailOptOutButton } from './EmailOptOutButton'

// #4809 — the page an email's "Unsubscribe" link opens (the function's GET
// redirects here: Supabase serves function GETs as text/plain). Opening it
// changes nothing: mail scanners and previews fetch links. The one button POSTs
// the signed token to marketing-unsubscribe (proxied at /unsubscribe/<token>).
// Never add a page at app/unsubscribe/[token]: it would take the mail clients'
// RFC 8058 one-click POST away from that proxy.
export const dynamic = 'force-dynamic'

// Registered under the /unsubscribe opt-out contract (never indexed); a
// token path is not a page of its own for search.
export const metadata = publicNoindexMetadata('/unsubscribe', {
  title: 'Stop marketing emails',
  description: 'Stop marketing emails from this host on Mingla.',
})

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,400}\.[A-Za-z0-9_-]{20,100}$/

export default async function EmailOptOutPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  const valid = TOKEN_SHAPE.test(token)
  return (
    <main
      id="main"
      className="relative min-h-screen overflow-hidden bg-[#08090b] px-5 py-8 text-text-primary sm:px-8 sm:py-10"
    >
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_18%_12%,rgba(235,120,37,0.18),transparent_32%),radial-gradient(ellipse_at_84%_18%,rgba(255,255,255,0.08),transparent_28%),linear-gradient(180deg,#08090b_0%,#0d0d10_58%,#07080a_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-black to-transparent" />
      </div>

      <div className="relative mx-auto w-full max-w-2xl">
        <Link
          href="/"
          className="mb-8 inline-flex w-fit min-h-10 items-center rounded-full border border-white/12 bg-white/8 px-4 text-sm font-semibold text-text-secondary transition hover:bg-white/12 hover:text-text-primary focus-ring"
        >
          Back to Mingla
        </Link>

        <article className="rounded-[28px] border border-white/12 bg-[#0d0d10]/94 p-6 shadow-[0_40px_120px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.08)] sm:p-8">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-warm">
            Manage your emails
          </p>
          <h1 className="mt-3 font-display text-4xl leading-tight text-white sm:text-5xl">
            Stop emails from this host
          </h1>
          <div className="mt-8">
            <EmailOptOutButton token={valid ? token : null} />
          </div>
          <div className="mt-8 flex flex-wrap gap-3 border-t border-white/10 pt-6 text-sm">
            <Link
              href="/privacy-policy"
              className="inline-flex min-h-10 items-center rounded-full border border-white/14 bg-white/8 px-4 font-semibold text-text-secondary transition hover:bg-white/12 hover:text-text-primary focus-ring"
            >
              Privacy Policy
            </Link>
          </div>
        </article>
      </div>
    </main>
  )
}
