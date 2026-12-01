// MINGLA-INVARIANT: I-4238-BOOKED-NUDGE-HOST-APP | issue #4238 | The form "You're booked" page sends hosts only to Mingla Host (the attributed business OneLink on a phone, host.usemingla.com on a computer), never to the Explorer app, and fires no ad pixel for its button.
//
// #4238 wave 2 — no-install proof of the booked page nudge (the React render
// proof is issue-4238-booked-nudge.render.test.mjs): business type resolution,
// the approved copy, and the page's wiring.
// Run from mingla-marketing/: node --test lib/__tests__/issue-4238-booked-nudge.implementor.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { MARKETING, makeLoader } from './issue-4339-round-b-load.mjs'

const loader = makeLoader()
after(() => loader.cleanup())
const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')

test('the business type: handoff icp, form default, utm_content prefix, else generic', async () => {
  const b = await loader.load('lib/forms/business-type.ts')
  assert.equal(b.resolveBusinessType({ handoffIcp: 'restaurants', utmContent: 'evt_x' }), 'restaurants')
  for (const icp of ['trips', 'experiences', 'art', 'play', 'other', 'weird']) assert.equal(b.typeFromIcp(icp), 'generic')
  assert.equal(b.resolveBusinessType({ defaultIcp: 'events' }), 'events')
  assert.equal(b.resolveBusinessType({ utmContent: 'htl_ikoyi_v1' }), 'hotels')
  assert.equal(b.resolveBusinessType({ utmContent: 'fd_lunch' }), 'restaurants')
  assert.equal(b.resolveBusinessType({ utmContent: 'evt_a' }), 'events')
  assert.equal(b.resolveBusinessType({ utmContent: 'other' }), 'generic')
  assert.equal(b.resolveBusinessType({}), 'generic')
})

test('the approved words', async () => {
  const c = await loader.load('lib/forms/booked-nudge-copy.ts')
  assert.equal(c.BOOKED_NUDGE.hotels.headline, 'Get Mingla Host and let Ari set up your property')
  assert.equal(c.BOOKED_NUDGE.hotels.desktopHeadline, 'Let Ari set up your property before we talk')
  assert.equal(c.BOOKED_NUDGE.generic.desktopHeadline, 'Let Ari set you up before we talk')
  for (const t of ['events', 'restaurants', 'hotels']) assert.equal(c.BOOKED_NUDGE[t].desktopHeadline, `Let Ari set up ${c.BOOKED_NUDGE[t].headline.split('set up ')[1]} before we talk`)
  assert.equal(c.BOOKED_NUDGE.events.prompt, 'Create a ticketed event: Harmattan Club Live, Sat 13 Dec, 8pm. Early bird ₦5,000, regular ₦8,000.')
  assert.deepEqual(c.BOOKED_NUDGE.restaurants.bullets, ['Your menu and table QR ordering', 'Table reservations, with deposits if you want them', 'Bringing regulars back on quiet nights'])
  assert.equal(c.SUPPORT_BODY, 'Ask Ari to get the Mingla team, or chat with us from Account › Help & Support.')
  assert.equal(c.BUTTON_IOS, 'Get Mingla Host on the App Store')
  assert.equal(c.BUTTON_ANDROID, 'Get Mingla Host on Google Play')
  assert.equal(c.BUTTON_COMPUTER, 'Start with Ari on Mingla Host web')
  assert.match(c.BUTTON_COMPUTER, /Host/, 'every Host button says Host')
})

test('the page wiring: Mingla Host only, device words by CSS, no pixel', () => {
  const page = read('app/apply/[slug]/booked/page.tsx')
  const client = read('components/forms/booked-nudge-client.tsx') + read('components/forms/booked-nudge.tsx')
  assert.doesNotMatch(page, /\/download/)
  assert.match(client, /surface="host"/)
  assert.match(client, /siteAttribution\('business_booked'\)/)
  assert.match(client, /formEvent\('next_step', null, \{ choice:/)
  assert.doesNotMatch(client + page, /marketing-pixels|fireMarketing|fbq|ttq/)
  assert.match(client, /<span data-cta-mark="ios">Get Mingla Host on the App Store<\/span>\s*<span data-cta-mark="android">Get Mingla Host on Google Play<\/span>\s*<span data-cta-mark="other">Start with Ari on Mingla Host web<\/span>/)
  assert.match(client, /className="bk-qr-slot" data-cta-when="computer"/)
  assert.match(page, /typeFromIcp\(r\.form\.after_submit\?\.icp\)/)
  assert.match(client, /https:\/\/usemingla\.com\/host\/get/)
  assert.match(read('lib/links-src.ts'), /\| 'business_booked'/)
  const css = read('components/forms/forms.css')
  assert.match(css, /@media \(min-width: 900px\) \{[\s\S]*?\.bk-grid \{ grid-template-columns:/)
})

test('wave 4 layout: left column at 900px+, orange dots, a one-line button, a frameless nudge in the form on phones', () => {
  const css = read('components/forms/forms.css')
  const wide = css.slice(css.indexOf('@media (min-width: 900px) {\n  /* The heading'), css.indexOf('}\n', css.indexOf(".bk-head h1 { font-size: clamp(64px")) + 2)
  assert.match(wide, /\.bk-grid > \.bk-side \{ display: contents; \}/)
  assert.match(wide, /\.bk-grid \.bk-call \{ grid-column: 1; grid-row: 2; \}/)
  assert.match(wide, /\.bk-grid \.bk-later \{ grid-column: 1; grid-row: 3;/)
  assert.match(wide, /\.bk-grid \.bk-card \{ grid-column: 2; grid-row: 1 \/ span 3;/)
  assert.match(wide, /\.bk-grid \.bk-head h1 \{ font-size: clamp\(64px, 6vw, 80px\)/)
  assert.match(css, /\.bk-bullets li::before \{[^}]*background: #eb7825;/)
  assert.match(css, /\.bk-bullets \{[^}]*list-style: none;/)
  assert.match(css, /\.bk-cta \{[^}]*min-height: 52px;[^}]*font-size: 15px; white-space: nowrap;/)
  const phone = css.slice(css.lastIndexOf('@media (max-width: 599px) {'))
  assert.match(phone, /\.bk-light \.bk-card \{ border: 0; border-radius: 0; padding: 20px 0 0; border-top: 1px solid #e7e3da; \}/)
})

test('the slot list asks with the booker’s own time zone (host demo booker window)', () => {
  const src = read('lib/booking-call.ts')
  assert.match(src, /action: 'slots', scheduler_key: schedulerKey, \.\.\.\(timeZone \? \{ time_zone: timeZone \} : \{\}\)/)
  assert.match(src, /Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/)
})
