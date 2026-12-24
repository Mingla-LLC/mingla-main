// #4972 S3 — r.campaigns.usemingla.com serves tracked promo links only.
// MINGLA-INVARIANT: I-4972-LINK-HOST-LINKS-ONLY | issue #4972 | r.campaigns.usemingla.com answers /m/<id> (tracked promo links) and a disallow-all robots.txt; every other path 308s to the same path on usemingla.com, so the marketing site is never served under the link host.
// FAILS-ON-REVERT: drop the linkHostDecision call from middleware.ts, widen TRACKED_LINK, or
// change LINK_HOST away from the host marketing-send allows, and a case below fails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const read = (rel) => readFileSync(path.join(root, rel), 'utf8')
const { LINK_HOST, LINK_HOST_ROBOTS, linkHostDecision } = await import('../linkHost.ts')

test('a tracked link passes through on the link host', () => {
  assert.deepEqual(linkHostDecision(LINK_HOST, '/m/0a1b2c3d', ''), { kind: 'pass' })
  assert.deepEqual(linkHostDecision(LINK_HOST, '/m/abc', '?x=1'), { kind: 'pass' })
})

test('everything else on the link host goes to the same path on usemingla.com', () => {
  assert.deepEqual(linkHostDecision(LINK_HOST, '/', ''), { kind: 'redirect', location: 'https://usemingla.com/' })
  assert.deepEqual(linkHostDecision(LINK_HOST, '/hosts', '?a=1'), { kind: 'redirect', location: 'https://usemingla.com/hosts?a=1' })
  assert.deepEqual(linkHostDecision(LINK_HOST, '/unsubscribe/tok', ''), { kind: 'redirect', location: 'https://usemingla.com/unsubscribe/tok' })
  // Only one segment after /m/ is a tracked link.
  assert.equal(linkHostDecision(LINK_HOST, '/m/', '').kind, 'redirect')
  assert.equal(linkHostDecision(LINK_HOST, '/m/a/b', '').kind, 'redirect')
  assert.equal(linkHostDecision(LINK_HOST, '/m', '').kind, 'redirect')
})

test('robots are told to stay out of the link host', () => {
  assert.deepEqual(linkHostDecision(LINK_HOST, '/robots.txt', ''), { kind: 'robots' })
  assert.match(LINK_HOST_ROBOTS, /^User-agent: \*\nDisallow: \/\n$/)
})

test('other hosts are untouched', () => {
  for (const host of ['usemingla.com', 'www.usemingla.com', 'career.usemingla.com', 'campaigns.usemingla.com', 'r.campaigns.usemingla.com.evil.com', null]) {
    assert.deepEqual(linkHostDecision(host, '/m/abc', ''), { kind: 'not-link-host' })
    assert.deepEqual(linkHostDecision(host, '/', ''), { kind: 'not-link-host' })
  }
})

test('the middleware applies the link-host rule first, with the normalized host', () => {
  const mw = read('middleware.ts')
  const call = mw.indexOf('linkHostDecision(hostnameFromHeader(host), pathname, search)')
  assert.ok(call > -1, 'middleware calls linkHostDecision with the normalized host')
  assert.ok(call < mw.indexOf('if (isCareersHost(host))'), 'it runs before every other host rule')
  assert.match(mw, /NextResponse\.redirect\(linkHost\.location, 308\)/)
})

test('the tracked-link rewrite and the sender agree on the link host', () => {
  assert.match(read('next.config.ts'), /source: '\/m\/:trackingId', destination: `\$\{functions\}\/marketing-track-click\/:trackingId`/)
  const sender = readFileSync(path.resolve(root, '../supabase/functions/marketing-send/deliverability.ts'), 'utf8')
  assert.ok(sender.includes(`"https://${LINK_HOST}/m"`), 'marketing-send allows exactly this link host')
})
