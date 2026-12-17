// #4936 — which sitemap rows the code owns, for the build-time tests.
//
// The sitemap is registry routes (code), then public blog posts (data), then
// live staff-made pages (data, #4636). On Vercel the build-time test servers
// run with the production database, so the data rows are whatever editors and
// staff have published at that minute. A test that checks the CODE must look
// only at the code rows; otherwise a post or staff page published in Admin
// fails the deploy (the /ng page did exactly that on 16 Dec 2026).
//
// A staff page can only live under a first segment the coded site does not
// answer (lib/site-pages/reserved-paths.json, kept current by
// scripts/issue-4636-reserved-paths.mjs --check), and a post is /blog/<slug>.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MARKETING = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RESERVED = new Set(JSON.parse(fs.readFileSync(path.join(MARKETING, 'lib/site-pages/reserved-paths.json'), 'utf8')).segments)

/** The <loc> values of a sitemap body, in order. */
export function sitemapLocs(body) {
  return [...String(body).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])
}

/** 'post' for /blog/<slug>, 'staff' for a staff-made page, 'code' for every coded route. */
export function sitemapRowOwner(loc) {
  const pathname = loc.startsWith('/') ? loc : new URL(loc).pathname
  if (/^\/blog\/(?!category(?:\/|$)|preview(?:\/|$))[^/]+$/.test(pathname)) return 'post'
  const first = pathname.split('/')[1] ?? ''
  if (first === '') return 'code'
  return RESERVED.has(first) ? 'code' : 'staff'
}

/** The sitemap rows the code owns (registry routes), in order. */
export function codeOwnedLocs(body) {
  return sitemapLocs(body).filter((loc) => sitemapRowOwner(loc) === 'code')
}
