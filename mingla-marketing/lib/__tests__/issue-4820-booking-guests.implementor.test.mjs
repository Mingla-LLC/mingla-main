// #4820 guests on the booking page (addendum §6 web tests, SC-15 and SC-17).
//
//   RULES   guestErrors gives each row's message in the design's order
//           (address, the booker's own, a Mingla address, a repeat); empty
//           rows say nothing; at most 5 rows.
//   PAYLOAD guestPayload trims, lower-cases, drops empty rows and repeats,
//           and is undefined when there are none (the key is not sent).
//   WIRE    the page sends guest_emails only through guestPayload, puts a
//           count (never an address) on tool_book_confirmed, and maps the
//           server's field "guests" to the list message.
//   RENDER  (react-test-renderer; skipped when not installed): open the
//           control, 5 rows replace "Add another" with "Up to 5 guests.",
//           confirm sends the cleaned list, a server refusal shows the list
//           message, and the done screen counts the guests.
//
// FAILS-ON-REVERT: without #4820 guestErrors/guestPayload do not exist and
// the page has no "Add people to the invite".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { pathToFileURL } from 'node:url'
import { after, test } from 'node:test'
import { MARKETING } from './issue-4452-ts-loader.mjs'

const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')
const strip = (src) => typeof nodeModule.stripTypeScriptTypes === 'function'
  ? nodeModule.stripTypeScriptTypes(src)
  : nodeModule.createRequire(path.join(MARKETING, 'package.json'))('typescript').transpileModule(src, { compilerOptions: { module: 99, target: 9 } }).outputText
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-4820-guests-'))
after(() => fs.rmSync(out, { recursive: true, force: true }))
fs.writeFileSync(path.join(out, 'booking-social.mjs'), strip(read('lib/booking-social.ts')))
const social = await import(pathToFileURL(path.join(out, 'booking-social.mjs')).href)

test('RULES each row gets the design\'s message, in order; empty rows say nothing', () => {
  const m = social.GUEST_MESSAGES
  assert.deepEqual(
    social.guestErrors(['tolu@lanternroom', 'ADA@harmattan.club ', 'kunle@usemingla.com', 'femi@lanternroom.co', ' Femi@LanternRoom.co', '', `${'x'.repeat(250)}@a.co`], 'ada@harmattan.club'),
    [m.invalid, m.own, m.team, undefined, m.duplicate, undefined, m.invalid],
  )
  assert.equal(m.invalid, 'Check this email address.')
  assert.equal(m.own, 'That’s your email. You’re already invited.')
  assert.equal(m.team, 'No need to add Mingla. We’ll be on the call.')
  assert.equal(m.duplicate, 'Already added.')
  assert.equal(m.server, 'We couldn’t invite one of these people. Check the emails, or remove one.')
  assert.equal(m.cap, 'Up to 5 guests.')
  assert.equal(social.MAX_GUESTS, 5)
})

test('PAYLOAD trimmed, lower-case, no empty rows or repeats; undefined when none', () => {
  assert.deepEqual(social.guestPayload([' Tolu@LanternRoom.co ', '', 'femi@lanternroom.co', 'TOLU@lanternroom.co']), ['tolu@lanternroom.co', 'femi@lanternroom.co'])
  assert.equal(social.guestPayload([]), undefined)
  assert.equal(social.guestPayload(['', '  ']), undefined)
})

test('WIRE guests go out only through guestPayload, analytics carries a count, the server field maps to the list message', () => {
  const client = read('app/schedule/ScheduleClient.tsx')
  assert.match(client, /\.\.\.\(guestPayload\(guests\) \? \{ guest_emails: guestPayload\(guests\) \} : \{\}\)/)
  assert.match(client, /guest_count: res\.guests,/)
  assert.doesNotMatch(client, /captureMarketing\([^)]*guest_emails/, 'no address in analytics')
  assert.match(client, /res\.field === 'guests'[\s\S]{0,80}setGuestServer\(true\)/)
  assert.match(client, /Add people to the invite/)
  assert.match(client, /Each guest gets the calendar invite with the video link\./)
  assert.match(client, /Your guests get the invite too: \$\{n\} people\./)
  assert.match(read('lib/booking-call.ts'), /guest_emails\?: string\[\]/)
})

const HAS_RENDERER = fs.existsSync(path.join(MARKETING, 'node_modules/react-test-renderer'))
const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) }
const text = (r) => {
  const walk = (n) => n == null ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children)
  return walk(r.toJSON()).replace(/\s+/g, ' ').trim()
}

test('RENDER up to 5 rows, the cleaned list is sent, a refusal shows the list message, the done screen counts', { skip: !HAS_RENDERER }, async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const TR = await import('react-test-renderer')
  globalThis.window = {
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'https://usemingla.com', assign() {} },
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (cb) => { cb(); return 1 },
    setTimeout,
    innerHeight: 800,
  }
  globalThis.document = { getElementById: () => null, documentElement: { hasAttribute: () => false, getAttribute: () => null, setAttribute() {} } }
  const tomorrow = new Date(Date.now() + 2 * 86400e3)
  tomorrow.setHours(10, 0, 0, 0)
  globalThis.__i4820gSlots = [{ start: tomorrow.toISOString(), end: new Date(tomorrow.getTime() + 1200e3).toISOString() }]
  globalThis.__i4820gAnswers = [{ ok: false, error: 'validation', field: 'guests' }]
  const { tsxRenderer } = await import('./issue-4452-tsx-render.mjs')
  const renderer = tsxRenderer('issue-4820-guests-render-', {
    stubs: {
      // [TEST-MOD #4847] the host says what they run on the landing page (?icp=events), so the questions step can pick a rubric.
      'next/navigation': "module.exports = { useSearchParams() { return { get(k) { return k === 'icp' ? 'events' : null } } } }",
      'next/link': "const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href }, p.children) } }",
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing(name, props) { (globalThis.__i4820gEvents ||= []).push([name, props]) }, captureSearchMeasurement() {} }',
      '@/components/landing/explorer-handoff': "const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }",
      '@/lib/booking-call': `
        module.exports = {
          DAY_FULL: 'That day just filled up. Pick another day.',
          scheduleTokenFrom() { return undefined },
          async fetchBookingCalendar() { return { ok: true, durationMinutes: 20, horizonEnd: null, truncated: false, slots: globalThis.__i4820gSlots } },
          async bookCall(input) { (globalThis.__i4820gInputs ||= []).push(input); return globalThis.__i4820gAnswers.shift() || { ok: true, event_url: null, meet_url: null, start: input.start, lead_event_id: null, goal_event_id: null, replay: false, guests: (input.guest_emails || []).length } }
        }`,
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/lib/forms/utm': 'module.exports = { sessionUtm() { return {} } }',
      '@/lib/page-measurement': 'module.exports = { landingIcp(v) { return v } }',
      // [TEST-MOD #4847] no rubric for this ICP: the questions step goes straight to the times (S19.14).
      '@/lib/scheduler-qualify': 'module.exports = { qualifyCountry() { return "NG" }, async fetchQualify() { return { ok: true, questions: [], next: { kind: "slots" }, answers: {} } } }',
    },
  })
  const { ScheduleClient } = renderer.load('app/schedule/ScheduleClient.tsx')
  let mounted
  try {
    await TR.act(async () => { mounted = TR.create(renderer.React.createElement(ScheduleClient, { audience: 'host' })); await flush() })
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-slots': '' }).findAll((n) => n.type === 'button')[0].props.onClick(); await flush() })
    const input = (id) => mounted.root.findAll((n) => n.type === 'input' && n.props.id?.endsWith(id))[0]
    await TR.act(async () => {
      input('-name').props.onChange({ target: { value: 'Ada Harmattan' } })
      input('-email').props.onChange({ target: { value: 'ada@harmattan.club' } })
      input('-phone').props.onChange({ target: { value: '+2348012345678' } })
      input('-social').props.onChange({ target: { value: 'harmattanclub' } })
      mounted.root.findAll((n) => n.type === 'select' && n.props.id?.endsWith('-icp'))[0].props.onChange({ target: { value: 'events' } })
      await flush()
    })
    assert.match(text(mounted), /Add people to the invite/)
    await TR.act(async () => { mounted.root.findByProps({ 'data-guests-open': '' }).props.onClick(); await flush() })
    for (let i = 0; i < 4; i++) await TR.act(async () => { mounted.root.findByProps({ 'data-guests-add': '' }).props.onClick(); await flush() })
    assert.equal(mounted.root.findAll((n) => n.type === 'input' && n.props['data-guest'] !== undefined).length, 5)
    assert.equal(mounted.root.findAll((n) => n.props && n.props['data-guests-add'] === '').length, 0, 'Add another is gone at 5')
    assert.match(text(mounted), /Up to 5 guests\./)
    const guest = (i) => mounted.root.findAll((n) => n.type === 'input' && n.props['data-guest'] === i)[0]
    await TR.act(async () => {
      guest(0).props.onChange({ target: { value: ' Tolu@LanternRoom.co ' } })
      guest(1).props.onChange({ target: { value: 'femi@lanternroom.co' } })
      await flush()
    })
    // A bad row blocks Confirm and shows its message.
    await TR.act(async () => { guest(2).props.onChange({ target: { value: 'kunle@usemingla.com' } }); await flush() })
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-form': '' }).props.onSubmit({ preventDefault() {} }); await flush() })
    assert.match(text(mounted), /No need to add Mingla\. We’ll be on the call\./)
    assert.equal((globalThis.__i4820gInputs || []).length, 0, 'nothing sent with a bad row')
    await TR.act(async () => { guest(2).props.onChange({ target: { value: '' } }); await flush() })
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-form': '' }).props.onSubmit({ preventDefault() {} }); await flush() })
    assert.deepEqual(globalThis.__i4820gInputs[0].guest_emails, ['tolu@lanternroom.co', 'femi@lanternroom.co'])
    assert.match(text(mounted), /We couldn’t invite one of these people\. Check the emails, or remove one\./)
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-form': '' }).props.onSubmit({ preventDefault() {} }); await flush() })
    assert.match(text(mounted), /Your guests get the invite too: 2 people\./)
    const confirmed = globalThis.__i4820gEvents.find(([n]) => n === 'tool_book_confirmed')[1]
    assert.equal(confirmed.guest_count, 2)
    assert.ok(!JSON.stringify(globalThis.__i4820gEvents).includes('lanternroom'), 'no address in analytics')
  } finally {
    if (mounted) await TR.act(async () => mounted.unmount())
    renderer.cleanup()
  }
})
