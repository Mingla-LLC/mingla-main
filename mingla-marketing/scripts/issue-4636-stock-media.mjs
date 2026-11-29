#!/usr/bin/env node
// #4636 — writes lib/site-blocks/stock-media.json: the site's own clips (`v:<name>`,
// public/marketing/site/m/<name>.mp4 with its <name>.jpg poster) and photos (`p:<name>`,
// public/marketing/site/p/<name>.jpg). A block may only name one of these (or a media
// library item `m:<uuid>`); a made-up name would draw a broken clip on the live page.
//
// The database refuses unknown names through site_stock_media() (the #4636 migration);
// a parity test keeps that list identical to this file. Admin reads the JSON at build
// time to say so on the field before a save. `--check` fails when the JSON is stale.
//
//   node scripts/issue-4636-stock-media.mjs          # write
//   node scripts/issue-4636-stock-media.mjs --check  # verify, exit 1 when stale
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MARKETING = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const STOCK_JSON = path.join(MARKETING, 'lib/site-blocks/stock-media.json')
const SLUG = /^[a-z0-9][a-z0-9-]{0,60}$/

/** Clip names: an <name>.mp4 (not the -sm phone copy) with its <name>.jpg poster. */
export function stockClips(dir = path.join(MARKETING, 'public/marketing/site/m')) {
  const files = new Set(fs.readdirSync(dir))
  return [...files]
    .filter((f) => f.endsWith('.mp4') && !f.endsWith('-sm.mp4'))
    .map((f) => f.slice(0, -4))
    .filter((n) => SLUG.test(n) && files.has(`${n}.jpg`))
    .sort()
}

/** Photo names: public/marketing/site/p/<name>.jpg. */
export function stockPhotos(dir = path.join(MARKETING, 'public/marketing/site/p')) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).map((f) => f.slice(0, -4)).filter((n) => SLUG.test(n)).sort()
}

export function stockJsonText() {
  return `${JSON.stringify({ clips: stockClips(), photos: stockPhotos() })}\n`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = stockJsonText()
  if (process.argv.includes('--check')) {
    const now = fs.existsSync(STOCK_JSON) ? fs.readFileSync(STOCK_JSON, 'utf8') : ''
    if (now !== text) { console.error('lib/site-blocks/stock-media.json is stale: run node scripts/issue-4636-stock-media.mjs'); process.exit(1) }
    console.log('stock-media.json is current')
  } else {
    fs.writeFileSync(STOCK_JSON, text)
    console.log(`wrote ${path.relative(MARKETING, STOCK_JSON)}`)
  }
}
