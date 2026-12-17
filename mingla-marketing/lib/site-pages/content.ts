// #4452 §2.3 — the published blocks, forms and form pages, for server components.
//
// One anonymous PostgREST call to site_public_content(), cached under the
// 'site-pages' tag (revalidated by POST /api/blog/revalidate {"tag":"pages"}).
// A failed call renders nothing: every page shows as designed, and a
// console.error with no payload is logged. Preview content (one-hour token)
// is set per request by app/site-preview/[token] through previewSlot().
import { mergePreview } from './preview'
import { cache } from 'react'
import { unstable_cache } from 'next/cache'
import { EMPTY_CONTENT, type PublicForm, type SiteContent } from './model'
import { SITE_PAGES_CACHE_TAG } from './tags'

function runtimeEnv(name: 'NEXT_PUBLIC_SUPABASE_URL' | 'NEXT_PUBLIC_SUPABASE_ANON_KEY'): string {
  const env: Record<string, string | undefined> = process.env
  return (env[name] ?? '').trim()
}

/**
 * #4936 — the database these reads come from. Every cached read below is keyed
 * by it, so an answer cached from one database (production, during
 * `next build`) is never served by a server pointed at another (a build-time
 * test's fixture, or none). Before this, the build's production staff-page
 * index leaked into the #4137 sitemap test and failed the deploy.
 */
export function dataOrigin(): string {
  return runtimeEnv('NEXT_PUBLIC_SUPABASE_URL').replace(/\/$/, '')
}

export async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const base = dataOrigin()
  const key = runtimeEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY')
  if (!base || !key) return null
  const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    cache: 'no-store',
    signal: AbortSignal.timeout(8_000),
  })
  if (!res.ok) throw new Error(`site_rpc_${res.status}`)
  return res.json()
}

function shaped(raw: unknown): SiteContent {
  const r = (raw ?? {}) as Partial<SiteContent>
  return { pages: r.pages ?? {}, forms: r.forms ?? {}, form_pages: r.form_pages ?? {} }
}

// #4936: `origin` only keys the entry (unstable_cache adds the arguments to the key).
const cachedContent = unstable_cache(
  async (_origin: string): Promise<SiteContent> => shaped(await rpc('site_public_content', {})),
  ['site-public-content-v2'],
  { tags: [SITE_PAGES_CACHE_TAG], revalidate: false },
)
const liveContent = (): Promise<SiteContent> => cachedContent(dataOrigin())

/**
 * #4847 final test P1-2: the pages that choose between a flow and their old page (/apply/<slug>, /schedule,
 * /schedule/creators, /schedule/locals) read the same content under a short life, so switching Flows on or off (done
 * in the database; nothing calls the revalidate route) reaches them within this many seconds. Every other page keeps
 * the long cache above.
 */
export const FLOW_PAGES_REVALIDATE_SECONDS = 30
const cachedFlowPagesContent = unstable_cache(
  async (_origin: string): Promise<SiteContent> => shaped(await rpc('site_public_content', {})),
  ['site-public-content-flow-pages-v1'],
  { tags: [SITE_PAGES_CACHE_TAG], revalidate: FLOW_PAGES_REVALIDATE_SECONDS },
)

export function siteBlocksOn(): boolean {
  return (process.env.NEXT_PUBLIC_SITE_BLOCKS ?? 'on') !== 'off'
}

/** The preview content of one request (#4636 adds the library media map and the staff page's settings). */
export type PreviewValue = SiteContent & {
  pageKey: string
  changes: number
  editor?: { origin: string } | null
  media?: Record<string, unknown>
  custom?: Record<string, unknown> | null
  /** #4636 fix 1: `changes` leaves the block list out; diff it against the page's coded defaults. */
  codedBaseline?: boolean
}

/** Per-request preview content (set by the preview route before it renders the page). */
export const previewSlot = cache((): { value: PreviewValue | null } => ({ value: null }))

/** #4452 §7.6: inside the Website pages editor's preview, the Admin origin markers talk to; else null. */
export function editorMode(): { origin: string; pageKey: string } | null {
  const v = previewSlot().value
  return v?.editor ? { origin: v.editor.origin, pageKey: v.pageKey } : null
}

export async function siteContent(): Promise<SiteContent> {
  const preview = previewSlot().value
  if (preview) return preview
  if (!siteBlocksOn()) return EMPTY_CONTENT
  try {
    return await liveContent()
  } catch {
    console.error('[site-pages] content unavailable; pages render as designed')
    return EMPTY_CONTENT
  }
}

/** #4847 final test P1-2: the content for a page that chooses between a flow and its old page (see above). */
export async function flowPagesContent(): Promise<SiteContent> {
  const preview = previewSlot().value
  if (preview) return preview
  if (!siteBlocksOn()) return EMPTY_CONTENT
  try {
    return await cachedFlowPagesContent(dataOrigin())
  } catch {
    console.error('[site-pages] content unavailable; pages render as designed')
    return EMPTY_CONTENT
  }
}

/**
 * #4847 final gate 4 P2-F5-1: how long one moved form's fresh entry is shared by every request (seconds). The site reads
 * it only for the switch-over (a visitor whose Send on a moved form was refused because its flow is in use now comes
 * back with ?switched=1), so at most one database read per moved form in each window, whatever the traffic.
 */
export const MOVED_FORM_NOW_SECONDS = 5

// The slot (a 5-second window number) is part of the key, so an entry is never served after its window: a new window
// is a new read, and nobody waits on a stale answer. A failed read is kept for its window too (null): a visitor cannot
// turn errors into extra reads.
const cachedMovedFormNow = unstable_cache(
  async (_origin: string, key: string, _slot: number): Promise<PublicForm | null> => {
    try {
      const raw = await rpc('site_public_form_now', { p_key: key })
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as PublicForm) : null
    } catch {
      console.error('[site-pages] the moved form could not be read now; the cached page is used')
      return null
    }
  },
  ['site-public-form-now-v1'],
  { tags: [SITE_PAGES_CACHE_TAG], revalidate: MOVED_FORM_NOW_SECONDS * 2 },
)

/**
 * One moved form's public entry as the server serves it now (the flow once it is in use, else the form), or null. One
 * row (site_public_form_now), shared for MOVED_FORM_NOW_SECONDS, and read once per request (generateMetadata and the
 * page share it).
 */
export const movedFormNow = cache(async (key: string): Promise<PublicForm | null> => {
  if (previewSlot().value || !siteBlocksOn() || !key) return null
  return cachedMovedFormNow(dataOrigin(), key, Math.floor(Date.now() / (MOVED_FORM_NOW_SECONDS * 1000)))
})

export async function sitePreview(token: string): Promise<(PreviewValue & { expiresAt: string }) | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  try {
    const raw = (await rpc('site_public_preview', { p_token: token })) as Record<string, unknown> | null
    if (!raw || typeof raw.page_key !== 'string') return null
    const live = await liveContent().catch(() => EMPTY_CONTENT)
    const merged = mergePreview(live, raw as { page_key: string; content: unknown; forms?: unknown; changes?: unknown; expires_at?: unknown })
    // #4636: the library items the previewed content uses, and a staff page's address and SEO fields.
    const media = raw.media && typeof raw.media === 'object' ? (raw.media as Record<string, unknown>) : {}
    const custom = raw.custom && typeof raw.custom === 'object' ? (raw.custom as Record<string, unknown>) : null
    return { ...merged, media, custom, codedBaseline: raw.coded_baseline === true }
  } catch {
    return null
  }
}

