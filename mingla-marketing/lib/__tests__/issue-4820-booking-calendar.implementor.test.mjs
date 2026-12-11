// #4820 — the month calendar on every Mingla scheduler (main spec §7 web
// tests, SC-1, SC-4, SC-8 data contract).
//
//   PARSE   fetchBookingCalendar's body check: a compact body becomes slots;
//           an older function's legacy body is accepted with horizonEnd null;
//           a malformed body (not ascending, not numbers, nothing) is server.
//   WIRE    the page asks for shape compact, keys days by the booker's local
//           date, and the day-button row is gone (the picker replaces it).
//   RENDER  (react-test-renderer from the app's node_modules; skipped when not
//           installed): the next-month arrow reaches an open day 5 months
//           out, choosing it shows its times; a month with no open days shows
//           "No times in {Month}." with the jump to the next open day; after a
//           daily_cap_reached refresh the month stays and the next open day is
//           chosen, with the error kept.
//
// FAILS-ON-REVERT: without #4820 fetchBookingCalendar does not exist (PARSE)
// and the page renders no month calendar (RENDER).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import * as nodeModule from 'node:module'
import { pathToFileURL } from 'node:url'
import { after, test } from 'node:test'
import { MARKETING } from './issue-4452-ts-loader.mjs'

const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')
// lib/booking-call.ts with its two transport imports swapped for stubs (the
// body check under test is pure), types stripped (Node 22.13+, else typescript).
const strip = (src) => typeof nodeModule.stripTypeScriptTypes === 'function'
  ? nodeModule.stripTypeScriptTypes(src)
  : nodeModule.createRequire(path.join(MARKETING, 'package.json'))('typescript').transpileModule(src, { compilerOptions: { module: 99, target: 9 } }).outputText
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-4820-calendar-'))
after(() => fs.rmSync(out, { recursive: true, force: true }))
fs.writeFileSync(path.join(out, 'booking-call.mjs'), strip(read('lib/booking-call.ts')
  .replace(/^import \{ postGrowthTools[^\n]*$/m, 'const postGrowthTools = async () => ({ ok: false, error: "network" })')
  .replace(/^import \{ leadEventIdFrom[^\n]*$/m, 'const leadEventIdFrom = () => null')))
const { parseBookingCalendar } = await import(pathToFileURL(path.join(out, 'booking-call.mjs')).href)

test('PARSE a compact body becomes slots of the stated length, with the horizon', () => {
  const s0 = Date.parse('2027-05-03T14:00:00Z') / 1000
  const got = parseBookingCalendar({ tz: 'America/New_York', duration_minutes: 30, horizon_end: '2027-06-06T15:00:00.000Z', starts: [s0, s0 + 1800], truncated: false })
  assert.equal(got.ok, true)
  assert.equal(got.durationMinutes, 30)
  assert.equal(got.horizonEnd, '2027-06-06T15:00:00.000Z')
  assert.equal(got.truncated, false)
  assert.deepEqual(got.slots, [
    { start: '2027-05-03T14:00:00.000Z', end: '2027-05-03T14:30:00.000Z' },
    { start: '2027-05-03T14:30:00.000Z', end: '2027-05-03T15:00:00.000Z' },
  ])
})

test('PARSE an older function\'s legacy body is accepted with horizonEnd null', () => {
  const got = parseBookingCalendar({ slots: [{ start: '2027-01-04T15:00:00.000Z', end: '2027-01-04T15:20:00.000Z' }], tz: 'UTC', duration_minutes: 20 })
  assert.equal(got.ok, true)
  assert.equal(got.horizonEnd, null)
  assert.equal(got.slots.length, 1)
})

test('PARSE a malformed body is refused as server', () => {
  for (const bad of [null, 'x', {}, { starts: [3, 2] }, { starts: [1, '2'] }, { starts: [1, NaN] }, { starts: [1, 1] }, { slots: [{ start: 'nope' }] }]) {
    assert.deepEqual(parseBookingCalendar(bad), { ok: false, error: 'server' }, JSON.stringify(bad))
  }
})

test('WIRE the page asks for the whole window and the month calendar replaces the day row', () => {
  const call = read('lib/booking-call.ts')
  assert.match(call, /shape: 'compact'/)
  assert.match(call, /export async function fetchBookingSlots\(/, 'the form success-screen chips keep the legacy call')
  const client = read('app/schedule/ScheduleClient.tsx')
  assert.match(client, /const \[slotKey, setSlotKey\] = useState\(schedulerKey\)[\s\S]*fetchBookingCalendar\(key\)/)
  assert.match(client, /<BookingMonthPicker/)
  assert.doesNotMatch(client, /className="days"/, 'the row of day buttons is gone')
  assert.match(client, /const key = dayKey\(date\)/, 'days are keyed by the booker\'s local date')
  assert.match(client, /'Morning'[\s\S]*'Afternoon'[\s\S]*'Evening'/)
  const picker = read('app/schedule/BookingMonthPicker.tsx')
  assert.match(picker, /role="grid"/)
  assert.match(picker, /aria-labelledby=\{`cal-\$\{month\}`\}/)
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) assert.match(picker, new RegExp(`'${key}'`), key)
  assert.match(picker, /, no times/)
  assert.match(picker, /You can book up to /)
  assert.doesNotMatch(picker, /from '(date-fns|dayjs|moment|luxon)/, 'no date library')
  assert.doesNotMatch(read('components/forms/inform-booking.tsx'), /fetchBookingCalendar/, 'inform-booking stays on the legacy answer')
})

// ─────────────────────────── RENDER ───────────────────────────
const HAS_RENDERER = fs.existsSync(path.join(MARKETING, 'node_modules/react-test-renderer'))

function browser() {
  const store = new Map()
  globalThis.window = {
    sessionStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { origin: 'https://usemingla.com', assign() {} },
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (cb) => { cb(); return 1 },
    cancelAnimationFrame() {},
    setTimeout,
    innerHeight: 800,
  }
  globalThis.document = { getElementById: () => null, documentElement: { hasAttribute: () => false, getAttribute: () => null, setAttribute() {} } }
}
const flush = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) }
const text = (r) => {
  const walk = (n) => n == null ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children)
  return walk(r.toJSON()).replace(/\s+/g, ' ').trim()
}
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Weekday times at 10:00 and 10:20 local from tomorrow for 160 days, none in the 3rd month after this one. */
function windowSlots({ skipMonth = 3, fullDay = null } = {}) {
  const today = new Date()
  const gap = new Date(today.getFullYear(), today.getMonth() + skipMonth, 1)
  const out = []
  for (let i = 1; i <= 160; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i, 10, 0)
    if (d.getDay() === 0 || d.getDay() === 6) continue
    if (d.getFullYear() === gap.getFullYear() && d.getMonth() === gap.getMonth()) continue
    if (fullDay && key(d) === fullDay) continue
    out.push({ start: d.toISOString(), end: new Date(d.getTime() + 1200e3).toISOString() })
    out.push({ start: new Date(d.getTime() + 1200e3).toISOString(), end: new Date(d.getTime() + 2400e3).toISOString() })
  }
  return out
}

async function mountPage(TR) {
  const { tsxRenderer } = await import('./issue-4452-tsx-render.mjs')
  const renderer = tsxRenderer('issue-4820-calendar-render-', {
    stubs: {
      // [TEST-MOD #4847] the host says what they run on the landing page (?icp=events), so the questions step can pick a rubric.
      'next/navigation': "module.exports = { useSearchParams() { return { get(k) { return k === 'icp' ? 'events' : null } } } }",
      'next/link': "const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href }, p.children) } }",
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {} }',
      '@/components/landing/explorer-handoff': "const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }",
      '@/lib/booking-call': `
        module.exports = {
          DAY_FULL: 'That day just filled up. Pick another day.',
          scheduleTokenFrom() { return undefined },
          async fetchBookingCalendar() { globalThis.__i4820Loads = (globalThis.__i4820Loads || 0) + 1; return globalThis.__i4820Calendar() },
          async bookCall(input) { globalThis.__i4820Book = input; return globalThis.__i4820BookAnswer || { ok: false, error: 'daily_cap_reached' } }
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
  await TR.act(async () => {
    mounted = TR.create(renderer.React.createElement(ScheduleClient, { audience: 'host' }))
    await flush()
  })
  return { mounted, renderer }
}

test('RENDER the next-month arrow reaches an open day 5 months out; a month with none says so', { skip: !HAS_RENDERER }, async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const TR = await import('react-test-renderer')
  browser()
  const horizon = new Date(Date.now() + 180 * 86400e3).toISOString()
  globalThis.__i4820Calendar = () => ({ ok: true, durationMinutes: 20, horizonEnd: horizon, truncated: false, slots: windowSlots() })
  const { mounted, renderer } = await mountPage(TR)
  try {
    const now = new Date()
    const monthName = (offset) => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(now.getFullYear(), now.getMonth() + offset, 1))
    assert.match(text(mounted), /Choose a day/)
    const next = () => mounted.root.findByProps({ 'data-schedule-next-month': '' })
    for (let i = 1; i <= 3; i++) {
      await TR.act(async () => { next().props.onClick(); await flush() })
    }
    assert.match(text(mounted), new RegExp(`No times in ${monthName(3).split(' ')[0]}\\s*\\.`), 'the 3rd month has no open days')
    assert.match(text(mounted), /Every call this month is taken\. The next open day is /)
    assert.equal(mounted.root.findAll((n) => n.props && n.props['aria-selected'] === true).length, 0, 'no day is chosen')
    await TR.act(async () => { next().props.onClick(); await flush() })
    await TR.act(async () => { next().props.onClick(); await flush() })
    assert.match(text(mounted), new RegExp(monthName(5)))
    const open = mounted.root.findAll((n) => n.type === 'button' && typeof n.props['data-d'] === 'string')
    assert.ok(open.length > 5, 'open days 5 months out are buttons')
    const target = open[open.length - 1]
    await TR.act(async () => { target.props.onClick(); await flush() })
    const slots = mounted.root.findByProps({ 'data-schedule-slots': '' })
    assert.equal(slots.findAll((n) => n.type === 'button').length, 2, 'its two times show')
    assert.match(text(mounted), /Morning/)
    const chosen = new Date(`${target.props['data-d']}T00:00:00`)
    assert.ok(chosen.getTime() - Date.now() >= 120 * 86400e3, 'the chosen day is months ahead')
    assert.equal(mounted.root.findAll((n) => n.type === 'span' && n.props['aria-label']?.endsWith(', no times')).length > 0, true, 'grey days are not buttons')
  } finally {
    await TR.act(async () => mounted.unmount())
    renderer.cleanup()
  }
})

test('RENDER after daily_cap_reached the month stays and the next open day is chosen, with the message', { skip: !HAS_RENDERER }, async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const TR = await import('react-test-renderer')
  browser()
  let full = null
  globalThis.__i4820Calendar = () => ({ ok: true, durationMinutes: 20, horizonEnd: null, truncated: false, slots: windowSlots({ skipMonth: 9, fullDay: full }) })
  globalThis.__i4820BookAnswer = { ok: false, error: 'daily_cap_reached' }
  const { mounted, renderer } = await mountPage(TR)
  try {
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-next-month': '' }).props.onClick(); await flush() })
    const days = mounted.root.findAll((n) => n.type === 'button' && typeof n.props['data-d'] === 'string')
    const pick = days[2]
    const shownMonth = pick.props['data-d'].slice(0, 7)
    await TR.act(async () => { pick.props.onClick(); await flush() })
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-slots': '' }).findAll((n) => n.type === 'button')[0].props.onClick(); await flush() })
    // Fill in the details, then confirm: the server says the day filled up.
    const input = (id) => mounted.root.findAll((n) => n.type === 'input' && n.props.id?.endsWith(id))[0]
    await TR.act(async () => {
      input('-name').props.onChange({ target: { value: 'Ada Harmattan' } })
      input('-email').props.onChange({ target: { value: 'ada@harmattan.club' } })
      input('-phone').props.onChange({ target: { value: '+2348012345678' } })
      input('-social').props.onChange({ target: { value: 'harmattanclub' } })
      mounted.root.findAll((n) => n.type === 'select' && n.props.id?.endsWith('-icp'))[0].props.onChange({ target: { value: 'events' } })
      await flush()
    })
    full = pick.props['data-d']
    const loadsBefore = globalThis.__i4820Loads
    await TR.act(async () => { mounted.root.findByProps({ 'data-schedule-form': '' }).props.onSubmit({ preventDefault() {} }); await flush() })
    assert.equal(globalThis.__i4820Loads, loadsBefore + 1, 'the openings were reloaded')
    assert.match(text(mounted), /That day just filled up\. Pick another day\./)
    const chosen = mounted.root.findAll((n) => n.type === 'td' && n.props['aria-selected'] === true)
    assert.equal(chosen.length, 1)
    const next = chosen[0].findByType('button').props['data-d']
    assert.ok(next > full, `the next open day after ${full} is chosen (${next})`)
    const month = mounted.root.findAll((n) => n.type === 'h3' && n.props.className === 'month')[0]
    if (next.slice(0, 7) === shownMonth) assert.match(String(month.props.id), new RegExp(shownMonth), 'the month stays')
  } finally {
    await TR.act(async () => mounted.unmount())
    renderer.cleanup()
    delete globalThis.__i4820BookAnswer
  }
})
