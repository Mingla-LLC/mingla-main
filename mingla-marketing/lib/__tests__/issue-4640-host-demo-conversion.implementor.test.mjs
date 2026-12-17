// #4640 — a short paid-Host form hands off to Mingla's scheduler without PII
// in the URL, and every scheduler profile uses the same future-safe routes.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

test('#4640 the form mounts the canonical scheduler without putting a bearer or PII in the URL', () => {
  const renderer = read('components/forms/form-renderer.tsx')
  assert.match(renderer, /<ScheduleClient\s+[\s\S]*embedded[\s\S]*schedulerKey=\{schedulerHandoff\.scheduler_key\}/)
  assert.match(renderer, /handoffToken=\{schedulerHandoff\.booked \? undefined : schedulerHandoff\.token\}/)
  assert.doesNotMatch(renderer, /searchParams\.set\('handoff'/)
  assert.doesNotMatch(renderer, /searchParams\.set\('profile'/)
  for (const pii of ['name', 'email', 'phone', 'venue', 'answers']) {
    assert.doesNotMatch(renderer, new RegExp(`next\\.searchParams\\.set\\('${pii}'`))
  }
  assert.match(renderer, /sessionStorage\.setItem\(`mingla:handoff:\$\{form\.id\}`/)
});

test('#4640 the scheduler hydrates server-saved answers and requires phone for every audience', () => {
  const client = read('app/schedule/ScheduleClient.tsx')
  const transport = read('lib/booking-call.ts')
  const handoff = read('lib/booking-handoff.ts')
  assert.match(client, /await import\('\@\/lib\/booking-handoff'\)/)
  assert.doesNotMatch(client, /import \{[^}]*hydrateBookingHandoff[^}]*\} from/)
  assert.match(client, /hydrateBookingHandoff\(activeHandoffToken, schedulerKey, \[setName, setEmail, setPhone, setIcp, setSocialPlatform, setSocialHandle/)
  for (const setter of ['setName', 'setEmail', 'setPhone', 'setIcp', 'setSocialPlatform', 'setSocialHandle']) {
    assert.match(client, new RegExp(`hydrateBookingHandoff\\([^\\n]*${setter}`))
  }
  assert.match(handoff, /\[p\.name, p\.email, p\.phone, p\.icp, p\.social_platform, p\.social_handle/)
  assert.match(client, /Your phone[\s\S]*data-field="phone"[\s\S]*required/)
  assert.match(client, /phone: phone\.trim\(\)/)
  assert.match(transport, /export interface BookCallExtras \{\s+phone: string/)
});

test('#4640 route aliases select stable profiles while future keys remain data', () => {
  // #4636: /schedule renders the registry block `scheduler`, which carries the key.
  assert.match(read('app/schedule/page.tsx'), /<SchedulerBlock\b/)
  assert.match(read('components/site-blocks/sections/scheduler-block.tsx'), /schedulerKey="host-demo"/)
  const programs = read('app/schedule/ProgramCallPage.tsx')
  assert.match(programs, /audience === 'creator' \? 'creator-call' : 'local-call'/)
  // [TEST-MOD #4847] the page starts on the route's scheduler (slotKey) and a host's grade may
  // move it to that grade's scheduler (S19.15); the route key is still the starting point.
  assert.match(read('app/schedule/ScheduleClient.tsx'), /const \[slotKey, setSlotKey\] = useState\(schedulerKey\)/)
  assert.match(read('app/schedule/ScheduleClient.tsx'), /scheduler_key: slotKey/)
});

test('#4640 a dedicated Host form page renders the approved photo column at the same height as the form', () => {
  const page = read('app/apply/[slug]/page.tsx')
  const kit = read('components/forms/kit/forms-kit-entry.tsx')
  const kitCss = read('components/forms/kit/kit.css')
  const css = read('components/forms/forms.css')

  // [TEST-MOD #4847 retest P1-E] a form moved to Flows reads its design with its audience (a host form never borrows
  // the Creators words); a form still reads it as before. An empty moved look is left out (data-no-look).
  assert.match(page, /const design = designOf\(form\.design, moved \? form\.audience : undefined\)/)
  assert.match(page, /<div className="ap-look">\s*<FormLook design=\{design\} \/>/)
  assert.match(page, /<div className="ap-card">\s*<div className="ap-copy">/)
  assert.match(kit, /design\.layout === 'page'[\s\S]*<FormLook design=\{design\} compact=\{phone\} \/>/)
  assert.match(kit, /design\.layout === 'page' \? own\.h \?\? form\.name/)
  assert.match(kitCss, /\.kit-page:not\(\.kit-phone\) \.kit-card \{[^}]*align-items: stretch/)
  assert.match(css, /\.ap-grid \{[^}]*align-items: stretch/)
  assert.match(css, /\.ap-look > \.fl-look \{[^}]*min-height: 100%/)
  assert.match(css, /@media \(max-width: 860px\)[\s\S]*\.ap-look \{ min-height: 360px; \}/)
})

test('#4640 the approved Host form is conversational on desktop and mobile', () => {
  const renderer = read('components/forms/form-renderer.tsx')
  const css = read('components/forms/forms.css')
  const admin = read('../mingla-admin/src/components/forms/DesignTab.jsx')

  assert.match(renderer, /design\.phone_steps && \(placement === 'form_page' \|\| isPhone\)/)
  assert.match(renderer, /Question \{at \+ 1\} of \{visibleFields\.length\}/)
  assert.match(renderer, /role="progressbar"[\s\S]*aria-valuenow=\{progress\}/)
  assert.match(renderer, /requestAnimationFrame[\s\S]*target\?\.focus\(\)/)
  assert.match(renderer, /lastStep \? \(form\.after_submit\?\.action === 'book_call' \? 'Send and pick a time' : sendLabel\) : 'Continue'/)
  assert.match(renderer, />Back<\/button>/)
  assert.match(css, /\.fk-form\[data-steps\] \.fk-fields \{ grid-template-columns: minmax\(0, 1fr\)/)
  assert.match(css, /\.fk-form\[data-steps\] \.fk-label \{[^}]*font-size: clamp\(25px, 2\.4vw, 32px\)/)
  assert.match(css, /\.fk-progress-track \{[^}]*height: 5px/)
  assert.match(admin, /title="Conversational steps"/)
  assert.match(admin, /one question at a time on every screen/)
})

// #4674 invariant: the nav-to-content gap equals the content-to-footer gap on
// every /apply page (form, thanks, booked). Enforced here: .ap-sec adds the
// fixed pill nav's height to its top padding and centres its content.
test('#4674 apply pages space the content evenly between the fixed nav and the footer', () => {
  const css = read('components/forms/forms.css')
  const site = read('components/site/site.css')
  const sec = css.match(/\.ap-sec \{([^}]*)\}/)?.[1] ?? ''
  assert.match(sec, /--ap-nav: calc\(max\(14px, env\(safe-area-inset-top\)\) \+ 58px\)/)
  assert.match(sec, /padding: calc\(var\(--ap-nav\) \+ var\(--ap-gap\)\) 0 var\(--ap-gap\)/)
  assert.match(sec, /justify-content: center/)
  assert.match(sec, /min-height: 100svh/)
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.ap-sec \{ --ap-nav: calc\(max\(14px, env\(safe-area-inset-top\)\) \+ 54px\); \}/)
  // The nav numbers the rule mirrors: change one, change the other.
  assert.match(site, /\.site-nav \{[^}]*top: max\(14px, env\(safe-area-inset-top\)\)/)
  assert.match(site, /\.nav-in \{[^}]*height: 58px/)
  assert.match(site, /@media \(max-width: 640px\)[\s\S]*?\.nav-in \{\s*height: 54px/)
  for (const page of ['app/apply/[slug]/page.tsx', 'app/apply/[slug]/thanks/page.tsx', 'app/apply/[slug]/booked/page.tsx']) {
    assert.match(read(page), /<section className="ap-sec"[^>]*>\s*<div className="wrap ap-/)
  }
})
