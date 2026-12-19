// #4959 Admin texts — the text opt-out page /u/<code> (spec §6.3, SC-13).
//
//   P-1  opening the page changes nothing: the only POST is in the button's click handler, and it sends
//        { text_code } to self-serve-unsubscribe; the page answers a malformed code with "This link isn't valid".
//   P-2  the code is a per-recipient key: /u/ is an analytics-private prefix and the route is never indexed.
//   P-3  the route is listed in the site manifest's exclusions (the manifest check passes).
//
// Run: node --test lib/__tests__/issue-4959-text-optout-page.implementor.test.mjs
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { missingRoutes } from '../../scripts/issue-4452-site-manifest.check.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('#4959 /u/<code> text opt-out page', () => {
  it('P-1 opening the page never opts out; the click posts the code', () => {
    const page = read('app/u/[code]/page.tsx')
    const button = read('app/u/[code]/TextOptOutButton.tsx')
    assert.doesNotMatch(page, /fetch\(/, 'the server page makes no request')
    assert.match(page, /const CODE_SHAPE = \/\^\[0-9A-Za-z\]\{8\}\$\//)
    assert.match(page, /publicNoindexMetadata\('\/unsubscribe'/)
    const click = button.slice(button.indexOf('async function optOut'))
    assert.match(click, /method: 'POST'/)
    assert.match(click, /self-serve-unsubscribe/)
    assert.match(click, /JSON\.stringify\(\{ text_code: code \}\)/)
    assert.equal((button.match(/fetch\(/g) || []).length, 1, 'one request, inside the click handler')
    assert.match(button, /useState<Status>\(code === null \? 'invalid' : 'idle'\)/)
    assert.match(button, /Stop Mingla texts/)
    assert.match(button, /whitespace-nowrap/)
  })

  it('P-2 the code never reaches analytics', async () => {
    const src = read('lib/analytics-private-routes.ts')
    assert.match(src, /ANALYTICS_PRIVATE_PREFIXES = \[[^\]]*'\/u\/'/)
  })

  it('P-3 the route is in the site manifest exclusions', () => {
    const registry = JSON.parse(read('lib/site-pages/registry.json'))
    assert.ok(registry.excluded.some((x) => x.route === '/u/*' && x.reason))
    assert.deepEqual(missingRoutes(path.join(ROOT, 'app'), registry), [])
  })
})
