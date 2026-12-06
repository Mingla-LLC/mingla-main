// #4318 section 7 (Seth): one thin "Privacy & ad choices" strip at the very
// bottom of every usemingla.com page is the ONE place people make and change
// their analytics and ads choice. No first-visit banner, no OK prompt, no
// toast, and no separate "Your privacy choices" link on any page, footer or
// sheet. Analytics and ads stay on unless turned off (#4128).
//
// This suite pins:
//   (a) no marketing source renders the retired link or its copy, and the
//       privacy policy names the strip, not the retired footer link;
//   (b) the strip is server-rendered on every route from the root layout,
//       28px plus the safe area, holding the inset from the first paint;
//   (c) the strip opens the choices sheet; Save is the real choice (it turns
//       analytics on again), the strip reads "Saved" for 1.8s (aria-live),
//       and the sheet traps focus, closes on Escape and returns focus.
//
// Run from mingla-marketing/:
//   node --test lib/__tests__/issue-4318-privacy-bar-only.implementor.test.mjs

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const MARKETING = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const full = path.join(dir, name)
    if (fs.statSync(full).isDirectory()) walk(full, out)
    else if (/\.(tsx?|jsx?|mjs|css)$/.test(name)) out.push(full)
  }
  return out
}

test('(a) no marketing page, footer or sheet renders a separate privacy link or its copy', () => {
  assert.equal(fs.existsSync(path.join(MARKETING, 'components/marketing/privacy-choices-link.tsx')), false)
  const offenders = []
  for (const root of ['app', 'components', 'lib']) {
    for (const file of walk(path.join(MARKETING, root))) {
      const rel = path.relative(MARKETING, file)
      const source = code(fs.readFileSync(file, 'utf8'))
      if (/PrivacyChoicesLink|privacy-choices-link|ps-footer-privacy|openPrivacyChoices/.test(source)) offenders.push(rel)
      if (/Your privacy choices|Ad privacy choices/i.test(source)) offenders.push(`${rel} (copy)`)
    }
  }
  assert.deepEqual(offenders, [])
  const policy = read('lib/privacyContent.ts')
  assert.match(policy, /You can opt out at any time from the “Privacy & ad choices” strip at the bottom of every page\./)
})

test('(b) the strip is server-rendered on every route and holds the inset from the first paint', () => {
  const layout = code(read('app/layout.tsx'))
  assert.match(layout, /<ConsentBanner \/>/)
  const banner = code(read('components/marketing/consent-banner.tsx'))
  // No mounted gate and no saved-choice gate: the strip is in the server HTML.
  assert.doesNotMatch(banner, /if \(!mounted\)|setMounted|const visible|privacy\.saved/)
  assert.match(banner, /<style id="mingla-privacy-bar-style" dangerouslySetInnerHTML=\{\{ __html: BAR_CSS \}\} \/>/)
  // #4452 §2.14: the inset is clamped at 0 (max(...)) now that viewport-fit=cover makes it real.
  // [TEST-MOD-APPROVED #2331] One CSS constant, --mingla-privacy-strip; the strip is that band.
  assert.match(banner, /:root\{\$\{PRIVACY_STRIP_PROPERTY\}:calc\(28px \+ max\(env\(safe-area-inset-bottom,0px\),0px\)\)\}/)
  assert.match(banner, /\.mps\{position:fixed;left:0;right:0;bottom:0;[^}]*height:var\(--mingla-privacy-strip\)/)
  assert.match(banner, /\.mps\{[^}]*background:#15171c;color:rgba\(255,255,255,\.9\)/)
  // No first-visit banner, OK, toast or folded icon.
  assert.doesNotMatch(banner, /privacy-bar-ok|privacy-bar-options|privacy-toast|privacy-bar-folded|Mingla uses cookies|Turn off all/)
})

test('(c) the strip opens the sheet; Save takes effect and shows Saved; focus is trapped and returned', () => {
  const banner = code(read('components/marketing/consent-banner.tsx'))
  assert.match(banner, /export const PRIVACY_STRIP_LABEL = 'Privacy & ad choices'/)
  assert.match(banner, /data-testid="privacy-strip"[\s\S]*onClick=\{\(\) => \(open \? close\(\) : window\.dispatchEvent\(new Event\(PRIVACY_CHOICES_EVENT\)\)\)\}/)
  assert.match(banner, /window\.addEventListener\(PRIVACY_CHOICES_EVENT, reopen\)/)
  // The switches start from what is running (or, once, from a sheet the visitor
  // opened before hydration, #4318).
  assert.match(banner, /setDraft\(adopted \?\? \{ analytics: privacy\.analytics, ads: privacy\.ads \}\)/)
  assert.match(banner, /saveMarketingPrivacy\(choice\)/)
  assert.match(banner, /if \(choice\.analytics\) void posthogOptIn\(\)/)
  assert.match(banner, /<span aria-live="polite"[^>]*>\s*\{saved \? PRIVACY_SAVED_LABEL : PRIVACY_STRIP_LABEL\}/)
  assert.match(banner, /const SAVED_MS = 1800/)
  // #4318: a dialog only while open, so a closed sheet never reads as one.
  assert.match(banner, /role=\{open \? 'dialog' : undefined\}\s*aria-modal=\{open \? true : undefined\}/)
  assert.match(banner, /if \(event\.key === 'Escape'\)/)
  assert.match(banner, /if \(event\.key !== 'Tab'\) return/)
  assert.match(banner, /window\.requestAnimationFrame\(\(\) => stripRef\.current\?\.focus\(\)\)/)
})

// #1243 (Seth approved the wording 1 Dec 2026): pages and event screens load
// some fonts from Google Fonts, so the policy's service-provider list names it.
test('the privacy policy names Google Fonts as a service the pages load fonts from', () => {
  const policy = read('lib/privacyContent.ts')
  assert.match(policy, /Google Fonts, which supplies some of the fonts on Mingla pages and event screens/)
  assert.match(policy, /requests it from Google, which receives your IP address/)
})

// #1243 (Seth approved the wording 1 Dec 2026): Cloudinary is no longer used
// (no media in the database points to it), so it leaves both legal pages, and
// the providers that took its place or were missing are named.
test('the privacy policy and terms drop Cloudinary and name the providers in use', () => {
  const policy = read('lib/privacyContent.ts')
  const terms = read('lib/termsContent.ts')
  assert.doesNotMatch(policy, /Cloudinary/)
  assert.doesNotMatch(terms, /Cloudinary/)
  for (const name of ['Bunny — ', 'Paystack — ', 'PostHog — ', 'Termii — ', 'OpenAI — ', 'Open-Meteo — ']) {
    assert.ok(policy.includes(`'${name}`), `privacy policy names ${name.trim()}`)
  }
  assert.match(policy, /Gemini, one of the AI models that powers Ari/)
  assert.match(policy, /'Stripe — payment processing for tickets, orders and Mingla Plus subscriptions, and payouts to hosts\./)
  assert.match(policy, /including Supabase, Mixpanel, PostHog, Sentry, AppsFlyer, OneSignal, Resend, Bunny, Google, OpenAI, Anthropic, Amazon Web Services, Stripe, and RevenueCat/)
  for (const name of ['Bunny', 'Termii', 'OpenAI', 'Open-Meteo', 'PostHog', 'Paystack']) {
    assert.ok(terms.includes(name), `terms name ${name}`)
  }
})

// #4599 (Seth approved the wording 6 Dec 2026): before Ari sends a message to a
// model from Anthropic, OpenAI or Amazon, both legal pages name every company
// that receives what people share with Ari.
test('the privacy policy and terms name every company that receives Ari messages', () => {
  const policy = read('lib/privacyContent.ts')
  const terms = read('lib/termsContent.ts')
  for (const name of ['Anthropic — ', 'Amazon Web Services — ', 'OpenAI — ']) {
    assert.ok(policy.includes(`'${name}`), `privacy policy names ${name.trim()}`)
  }
  assert.equal((policy.match(/receives the messages and content you share with Ari/g) ?? []).length, 4,
    'Google (Gemini), OpenAI, Anthropic and Amazon Web Services each say they receive what people share with Ari')
  assert.match(policy, /Amazon Bedrock, which runs AI models in the United States/)
  for (const name of ['Anthropic', 'Amazon Web Services']) {
    assert.ok(terms.includes(name), `terms name ${name}`)
  }
})
