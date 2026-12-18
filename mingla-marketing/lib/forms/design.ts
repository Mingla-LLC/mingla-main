// #4452 §7.4 Design tab, rendered on the site. The builder saves these choices
// in the form definition's `design`; the site (and the builder's live preview,
// which runs this same code) reads them through designOf, which checks every
// value and fills every default. Mirrors mingla-admin/src/lib/formsModel.js
// designOf (same keys, limits and defaults; parity is tested).
// #4238: `hero` (photo or video) is checked by the shared contract's videoHeroOf.

import { type VideoHero, videoHeroOf } from './contract'

export type Layout = 'centre' | 'side' | 'inline' | 'page'
export type Row = 'top' | 'centre' | 'bottom'
export type Col = 'left' | 'centre' | 'right'
export type Backdrop = 'night' | 'ink' | 'moss' | 'clay' | 'paper'
export type Tick = 'orange' | 'white' | 'sand'

export interface FormDesign {
  layout: Layout
  photo_url: string | null
  row: Row
  col: Col
  align: Col
  text_color: string
  backdrop: Backdrop
  tick: Tick
  title: string
  head: string
  em: string
  reasons: string[]
  send: string
  dismiss: string
  small: string
  columns: 1 | 2
  phone_steps: boolean
  hero: VideoHero
}

export const DESIGN_LIMITS = { title: 40, head: 24, em: 20, reason: 44, send: 24, dismiss: 16, small: 60 } as const
export const SCRIM_RGBA: Record<Backdrop, [number, number, number, number]> = {
  night: [21, 23, 28, 0.72],
  ink: [17, 17, 16, 0.7],
  moss: [47, 58, 46, 0.74],
  clay: [140, 90, 60, 0.74],
  paper: [245, 244, 240, 0.86],
}
export const TICK_HEX: Record<Tick, string> = { orange: '#f0904a', white: '#ffffff', sand: '#d9cbb4' }

const DEFAULTS: FormDesign = {
  layout: 'centre',
  photo_url: null,
  row: 'centre',
  col: 'centre',
  align: 'left',
  text_color: '#ffffff',
  backdrop: 'night',
  tick: 'orange',
  title: 'Apply to make with Mingla',
  head: 'Make with',
  em: 'Mingla.',
  reasons: ['Paid gigs at places people love', 'Your name on the work', 'Lagos, Raleigh, London, Dublin, Helsinki'],
  send: 'Send application',
  dismiss: 'Not now',
  small: 'Takes 2 minutes · we reply in 3 days',
  columns: 1,
  phone_steps: false,
  hero: videoHeroOf(null),
}

const ROWS: Row[] = ['top', 'centre', 'bottom']
const COLS: Col[] = ['left', 'centre', 'right']

/**
 * A photo is shown only from the site-media bucket (an uploaded or library
 * photo) on Supabase storage, as stored: never /render/image (#1643).
 */
export function safePhotoUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null
  return /^https:\/\/[a-z0-9-]+\.supabase\.co\/storage\/v1\/object\/public\/site-media\/[A-Za-z0-9/_.%-]+\.(jpe?g|png|webp)$/i.test(v) ? v : null
}

/**
 * #4847 final test P1-3: the words a design falls back to. The defaults above are a Creators application; a flow for
 * hosts or locals never borrows them: its unset head, title, reasons and small print stay empty (no invented copy).
 * Forms (no audience given) keep the defaults exactly, as the Admin builder's mirror does.
 */
function copyDefaults(audience: string | null | undefined): FormDesign {
  if (audience === undefined || audience === null || audience === 'creator') return DEFAULTS
  return { ...DEFAULTS, title: '', head: '', em: '', reasons: [], small: '' }
}

export function designOf(raw: unknown, audience?: string | null): FormDesign {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const base = copyDefaults(audience)
  const text = (k: keyof typeof DESIGN_LIMITS & keyof FormDesign, max: number): string =>
    typeof d[k] === 'string' ? (d[k] as string).slice(0, max) : (base[k] as string)
  const pos = typeof d.text_pos === 'string' ? (d.text_pos === 'centre' ? 'centre-centre' : d.text_pos) : 'centre-centre'
  const [row, col] = pos.split('-') as [Row, Col]
  const reasons = Array.isArray(d.reasons)
    ? [0, 1, 2].map((i) => {
        const r = (d.reasons as unknown[])[i]
        return typeof r === 'string' ? r.slice(0, DESIGN_LIMITS.reason) : ''
      })
    : base.reasons.slice()
  return {
    layout: (['centre', 'side', 'inline', 'page'] as const).includes(d.layout as Layout) ? (d.layout as Layout) : base.layout,
    photo_url: safePhotoUrl(d.photo_url),
    row: ROWS.includes(row) && COLS.includes(col) ? row : 'centre',
    col: ROWS.includes(row) && COLS.includes(col) ? col : 'centre',
    align: COLS.includes(d.align as Col) ? (d.align as Col) : base.align,
    text_color: typeof d.text_color === 'string' && /^#[0-9a-f]{6}$/i.test(d.text_color) ? d.text_color : base.text_color,
    backdrop: Object.hasOwn(SCRIM_RGBA, d.backdrop as string) ? (d.backdrop as Backdrop) : base.backdrop,
    tick: Object.hasOwn(TICK_HEX, d.tick as string) ? (d.tick as Tick) : base.tick,
    title: text('title', DESIGN_LIMITS.title),
    head: text('head', DESIGN_LIMITS.head),
    em: text('em', DESIGN_LIMITS.em),
    reasons,
    send: text('send', DESIGN_LIMITS.send),
    dismiss: text('dismiss', DESIGN_LIMITS.dismiss),
    small: text('small', DESIGN_LIMITS.small),
    columns: d.columns === 2 ? 2 : 1,
    phone_steps: d.phone_steps === true,
    hero: videoHeroOf(d.hero),
  }
}

export function scrimCss(b: Backdrop): string {
  const [r, g, bl, a] = SCRIM_RGBA[b]
  return `rgba(${r},${g},${bl},${a})`
}

/**
 * #4847 retest (P1-E, P3): a look with nothing to show (no photo, no headline, no reasons). A flow or moved form whose
 * design is empty (a host flow never borrows the Creators words) would otherwise draw an empty dark box beside its
 * card; the page leaves the look out and the card stands alone.
 */
export function lookIsEmpty(design: Pick<FormDesign, 'photo_url' | 'head' | 'em' | 'reasons'>): boolean {
  return !design.photo_url && design.head.trim() === '' && design.em.trim() === '' && design.reasons.every((r) => r.trim() === '')
}
