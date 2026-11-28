// #4452 §2.9 / §7.6 — pure: how a preview token's content joins the live content.
import type { SiteContent } from './model'

/**
 * #4452 §2.9 / §7.6 (the preview-token scope): a token shows the draft of ITS
 * page only. Every other page keeps its live content, and every form in the
 * preview is a preview form (Send never submits).
 */
export function mergePreview(
  live: SiteContent,
  raw: { page_key: string; content: unknown; forms?: unknown; changes?: unknown; expires_at?: unknown },
): SiteContent & { pageKey: string; changes: number; expiresAt: string } {
  const forms: SiteContent['forms'] = { ...live.forms, ...((raw.forms ?? {}) as SiteContent['forms']) }
  for (const k of Object.keys(forms)) forms[k] = { ...forms[k], preview: true }
  return {
    pages: { ...live.pages, [raw.page_key]: raw.content as SiteContent['pages'][string] },
    forms,
    form_pages: live.form_pages,
    pageKey: raw.page_key,
    changes: Number(raw.changes ?? 0),
    expiresAt: String(raw.expires_at ?? ''),
  }
}

/** Equal as JSON values, whatever the key order (the database returns jsonb's order). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  const ka = Object.keys(a as Record<string, unknown>)
  const kb = Object.keys(b as Record<string, unknown>)
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/**
 * #4636 fix 1 (QA P2-1) — how many block-list positions a draft changes against a
 * converted page's CODED sections (page-defaults.json), for a page with no
 * published block list (the database's coded_baseline). The editor gives the
 * coded sections the ids s0, s1, … (Admin stableIds), so an untouched page is 0.
 * The same position rule as site_content_changes.
 */
export function codedSectionChanges(coded: readonly unknown[], draft: unknown): number {
  const base = coded.map((s, i) => (s && typeof s === 'object' && !('id' in s) ? { ...(s as Record<string, unknown>), id: `s${i}` } : s))
  const list = Array.isArray(draft) ? draft : []
  let n = 0
  for (let i = 0; i < Math.max(base.length, list.length); i++) if (!sameJson(base[i], list[i])) n++
  return n
}
