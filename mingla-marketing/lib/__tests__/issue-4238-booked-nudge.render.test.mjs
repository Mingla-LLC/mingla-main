// #4238 wave 2 — the "You're booked" page nudges into Mingla Host. Renders the
// real page (async server component) and its client pieces to HTML:
//   a. the heading and BookedLine stay; the Explorer /download button is gone;
//   b. every business type's approved words are in the HTML, generic shows first,
//      phone and computer headlines are both present for the CSS to pick;
//   c. ONE primary button: computer href host.usemingla.com, phone href the
//      attributed Host OneLink (c=business_booked), never the Explorer app;
//      the three device labels; a QR to /host/get shown on computers only;
//   d. the support row, "On the call we'll show you" and "I'll do it later" → /;
//   e. the business type resolves from the handoff icp, then the form default,
//      then the utm_content prefix, else generic.
// Needs node_modules (react, typescript); from mingla-marketing/:
//   node --test lib/__tests__/issue-4238-booked-nudge.render.test.mjs
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'
import { MARKETING, makeLoader } from './issue-4339-round-b-load.mjs'
const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')

const loader = makeLoader()
after(() => loader.cleanup())

const renderer = tsxRenderer('issue-4238-booked-', {
  stubs: {
    '../resolve': "module.exports = { async resolveApplySlug(slug) { const icp = slug.startsWith('host-demo-') ? { 'host-demo-large-events': 'events', 'host-demo-restaurants': 'restaurants', 'host-demo-hotels': 'hotels', 'host-demo-trips': 'trips' }[slug] : undefined; return slug === 'gone' ? null : { form: { id: 'f1', key: slug, audience: 'host', fields: [], after_submit: { action: 'book_call', scheduler_key: 'host-demo', ...(icp ? { icp } : {}) } } } } }",
    'next/navigation': "module.exports = { notFound() { throw new Error('404') }, permanentRedirect() { throw new Error('redirect') } }",
    'next/link': "const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href, className: p.className }, p.children) } }",
    '@/components/site/site-page': "const React = require('react'); module.exports = { SitePage(p) { return React.createElement('main', null, p.children) } }",
    '@/components/forms/form-events': "module.exports = { formEvent() { globalThis.__bk = (globalThis.__bk || 0) + 1 } }",
    '@/components/marketing/marketing-capture': 'module.exports = { isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
  },
})
after(() => renderer.cleanup())

let html
test('a. the heading stays and the Explorer app button is gone', async () => {
  const { default: Page } = renderer.load('app/apply/[slug]/booked/page.tsx')
  html = renderer.render(await Page({ params: Promise.resolve({ slug: 'host-demo' }) }))
  assert.match(html, /You’re <em>booked\.<\/em>/)
  assert.match(html, /The invite with the video link is on its way to your inbox\./)
  assert.doesNotMatch(html, /href="\/download"/)
  assert.doesNotMatch(html, /Get the Mingla app while you wait/)
  assert.match(html, /style="background:#15171c;color:#fff"/)
})

test('b. every type’s words are server-rendered and generic shows first', async () => {
  const copy = await loader.load('lib/forms/booked-nudge-copy.ts')
  assert.match(html, /data-booked-type="generic"/)
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const t of ['events', 'restaurants', 'hotels', 'generic']) {
    const c = copy.BOOKED_NUDGE[t]
    for (const words of [c.headline, c.desktopHeadline, c.sub, c.prompt, c.reply, ...c.bullets]) assert.match(html, new RegExp(esc(words)), `${t}: ${words}`)
    assert.match(html, new RegExp(`data-bt="${t}"`))
  }
  assert.equal(copy.BOOKED_NUDGE.events.prompt, 'Create a ticketed event: Harmattan Club Live, Sat 13 Dec, 8pm. Early bird ₦5,000, regular ₦8,000.')
  assert.equal(copy.BOOKED_NUDGE.restaurants.reply, 'Here’s your venue draft: Lantern Room, Victoria Island. Check it, then tap Confirm. Next, we can add your menu.')
  assert.match(html, /Before your call · 2 minutes/)
  assert.match(html, /Ari, your assistant in Mingla Host/)
  assert.match(html, /Ari drafts it, and nothing changes until you tap Confirm\./)
  assert.match(html, />Confirm<\/span><span class="bk-pill">Edit<\/span>/)
  assert.match(html, /<span data-cta-when="phone">Get Mingla Host and let Ari set you up<\/span><span data-cta-when="computer">Let Ari set you up before we talk<\/span>/)
})

test('c. one device-aware Host button, never the Explorer app, and a computer-only QR', () => {
  const buttons = html.match(/<a [^>]*class="fk-send bk-cta"[^>]*>/g) || []
  assert.equal(buttons.length, 1)
  const a = buttons[0]
  assert.match(a, /href="https:\/\/host\.usemingla\.com"/)
  assert.match(a, /data-cta-phone-href="https:\/\/biz\.usemingla\.com\/ZSCW\?pid=mingla_web&amp;c=business_booked"/)
  assert.match(a, /data-cta-surface="host"/)
  assert.doesNotMatch(html, /go\.usemingla\.com/, 'never the Explorer OneLink')
  assert.match(html, /<span data-cta-mark="ios">Get Mingla Host on the App Store<\/span><span data-cta-mark="android">Get Mingla Host on Google Play<\/span><span data-cta-mark="other">Start with Ari on Mingla Host web<\/span>/)
  assert.match(html, /<div class="bk-qr-slot" data-cta-when="computer"><div class="bk-qr" data-booked-qr=""><svg[^>]*>/)
  assert.match(html, /Or scan to get the app/)
})

test('d. support, what the call covers, and I’ll do it later', () => {
  assert.match(html, /<strong>Stuck\? A real person is in the app\.<\/strong> Ask Ari to get the Mingla team, or chat with us from Account › Help &amp; Support\./)
  assert.match(html, /On the call we’ll show you/)
  assert.match(html, /<a href="\/" class="bk-later">I’ll do it later<\/a>/)
})

test('e. the business type: handoff icp, then form default, then utm_content, else generic', async () => {
  const b = await loader.load('lib/forms/business-type.ts')
  assert.equal(b.resolveBusinessType({ handoffIcp: 'events', utmContent: 'fd_x' }), 'events')
  assert.equal(b.resolveBusinessType({ handoffIcp: 'trips' }), 'generic')
  assert.equal(b.resolveBusinessType({ handoffIcp: 'art', utmContent: 'evt_x' }), 'generic', 'a known handoff icp wins, even when generic')
  assert.equal(b.resolveBusinessType({ defaultIcp: 'hotels', utmContent: 'evt_x' }), 'hotels')
  assert.equal(b.resolveBusinessType({ utmContent: 'evt_lagos_v2' }), 'events')
  assert.equal(b.resolveBusinessType({ utmContent: 'FD_lunch' }), 'restaurants')
  assert.equal(b.resolveBusinessType({ utmContent: 'htl_ikoyi' }), 'hotels')
  assert.equal(b.resolveBusinessType({ utmContent: 'video-a' }), 'generic')
  assert.equal(b.resolveBusinessType({}), 'generic')
})

const pageHtml = async (slug) => {
  const { default: Page } = renderer.load('app/apply/[slug]/booked/page.tsx')
  return renderer.render(await Page({ params: Promise.resolve({ slug }) }))
}

test('f. a form with an ICP renders its own words on the server, and only those', async () => {
  const copy = await loader.load('lib/forms/booked-nudge-copy.ts')
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [slug, type] of [['host-demo-restaurants', 'restaurants'], ['host-demo-large-events', 'events'], ['host-demo-hotels', 'hotels'], ['host-demo-trips', 'generic']]) {
    const out = await pageHtml(slug)
    assert.match(out, new RegExp(`data-booked-type="${type}"`), slug)
    assert.match(out, new RegExp(esc(copy.BOOKED_NUDGE[type].headline)), slug)
    assert.match(out, new RegExp(esc(copy.BOOKED_NUDGE[type].bullets[0])), slug)
    for (const other of ['events', 'restaurants', 'hotels', 'generic'].filter((t) => t !== type)) {
      assert.doesNotMatch(out, new RegExp(`data-bt="${other}"`), `${slug}: no ${other} words`)
    }
    assert.doesNotMatch(out, /<span hidden=""><\/span>/, `${slug}: no client switch when the form has an ICP`)
  }
})

test('g. the embedded scheduler confirmation carries the nudge with the form’s ICP', () => {
  const { EmbeddedScheduleState } = renderer.load('app/schedule/EmbeddedScheduleState.tsx')
  const R = renderer.React
  const done = (extra) => renderer.render(R.createElement(EmbeddedScheduleState, {
    kind: 'done', icon: null, firstName: 'Ada', when: 'Tue 8 Dec, 12:00 WAT', durationMinutes: 20, email: 'ada@adaevents.ng', phone: '+2348012345678',
    headingRef: { current: null }, ...extra,
  }))
  const out = done({ audience: 'host', formIcp: 'restaurants', handoffIcp: 'events' })
  assert.match(out, /You’re booked, Ada\./)
  assert.match(out, /class="bk-side bk-light" data-booked-type="restaurants"/)
  assert.match(out, /Get Mingla Host and let Ari set up your restaurant/)
  assert.doesNotMatch(out, /data-bt="events"/)
  assert.match(out, /Start with Ari on Mingla Host web/)
  assert.match(out, /data-cta-phone-href="https:\/\/biz\.usemingla\.com\/ZSCW\?pid=mingla_web&amp;c=business_booked"/)
  assert.match(out, /I’ll do it later/)
  assert.match(done({ audience: 'host', handoffIcp: 'hotels' }), /data-booked-type="hotels"/, 'no form ICP: the handoff’s')
  assert.match(done({ audience: 'host' }), /data-booked-type="generic"/)
  assert.doesNotMatch(done({ audience: 'creator', formIcp: 'events' }), /data-booked-nudge/, 'creator and local calls get no Host nudge')
  assert.match(read('components/forms/form-renderer.tsx'), /businessIcp=\{form\.after_submit\?\.action === 'book_call' \? form\.after_submit\.icp : undefined\}/)
  assert.match(read('app/schedule/ScheduleClient.tsx'), /audience=\{audience\} formIcp=\{businessIcp\} handoffIcp=\{icp \|\| undefined\}/)
})
