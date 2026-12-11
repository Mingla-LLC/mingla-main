// #4847 S19.14 to S19.17 (SC-29) — the scheduler's questions step, rendered.
//
//   Q-1  a host straight to the scheduler answers the questions first (one tap each); no times yet
//   Q-2  an A goes to the scheduler its grade names (the 30-minute one), a B to the 20-minute one
//   Q-3  a C sees the walkthrough and Start free; "Talk to someone anyway" opens the 15-minute times
//   Q-4  the page never shows a grade or a score; the answers ride on the booking (qualify_answers)
//   Q-5  the server answer is kept to questions and a destination (parseQualify)
// Hermetic: the real ScheduleClient and QualifyStep over stubbed calls.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'
import { MARKETING, loader } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function memoryStorage() {
  const values = new Map()
  return { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, String(v)), removeItem: (k) => values.delete(k), clear: () => values.clear() }
}
function browserGlobals() {
  globalThis.window = {
    sessionStorage: memoryStorage(), localStorage: memoryStorage(), location: { origin: 'https://usemingla.com', assign() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (cb) => { cb(); return 1 }, cancelAnimationFrame() {}, setTimeout,
  }
  globalThis.document = { getElementById: () => null, documentElement: { hasAttribute: () => true, getAttribute: () => 'ios', setAttribute() {} } }
}
async function flush() { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) }
function text(renderer) {
  const walk = (n) => (n == null ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children))
  return walk(renderer.toJSON()).replace(/\s+/g, ' ').trim()
}
const QUESTIONS = [
  { key: 'rb_rev', wording: 'Roughly how much do you take in a month?', answers: [{ key: 'a', label: '₦2m or more' }, { key: 'b', label: '₦300k to ₦2m' }, { key: 'c', label: 'Under ₦300k' }] },
  { key: 'rb_book', wording: 'Do you take bookings or deposits today?', answers: [{ key: 'a', label: 'Yes, messy' }, { key: 'b', label: 'Yes, a tool' }, { key: 'c', label: 'No bookings' }] },
]

function mount(nextFor) {
  browserGlobals()
  globalThis.__q = { calendars: [], books: [], qualify: [] }
  globalThis.__nextFor = nextFor
  const renderer = tsxRenderer('issue-4847-scheduler-q-', {
    source: (rel) => (rel === 'app/schedule/ScheduleClient.tsx' || rel === 'app/schedule/QualifyStep.tsx' ? fs.readFileSync(path.join(MARKETING, rel), 'utf8') : null),
    stubs: {
      'next/navigation': `module.exports = { useSearchParams() { return { get(k) { return k === 'icp' ? 'restaurants' : null } } } }`,
      'next/link': `const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href }, p.children) } }`,
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {}, isMarketingAdsOn() { return false } }',
      '@/components/landing/explorer-handoff': `const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }`,
      '@/lib/booking-call': `
        module.exports = {
          scheduleTokenFrom() { return undefined },
          async fetchBookingCalendar(key) { globalThis.__q.calendars.push(key); return { ok: true, durationMinutes: key === 'host-demo-30' ? 30 : key === 'host-talk-15' ? 15 : 20, horizonEnd: null, truncated: false, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:30:00.000Z' }] } },
          async bookCall(input) { globalThis.__q.books.push(input); return { ok: true, event_url: null, meet_url: null, start: input.start, lead_event_id: null, goal_event_id: null, replay: false } }
        }`,
      '@/lib/scheduler-qualify': `module.exports = {
        qualifyCountry() { return 'NG' },
        async fetchQualify(input) {
          globalThis.__q.qualify.push(input)
          if (Object.keys(input.answers).length < 2) return { ok: true, questions: ${JSON.stringify(QUESTIONS)}, next: null, answers: {} }
          return { ok: true, questions: [], next: globalThis.__nextFor(input.answers), answers: input.answers }
        } }`,
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/lib/forms/utm': 'module.exports = { sessionUtm() { return {} } }',
      '@/lib/page-measurement': 'module.exports = { landingIcp(value) { return value } }',
    },
  })
  return renderer
}

async function answerAll(mounted, key) {
  for (const q of QUESTIONS) {
    const btn = mounted.root.findAll((n) => n.props && n.props['data-qualify-answer'] === `${q.key}:${key}`)[0]
    await TestRenderer.act(async () => { btn.props.onClick(); await flush() })
  }
  const next = mounted.root.findAll((n) => n.props && n.props['data-qualify-next'] === '')[0]
  await TestRenderer.act(async () => { next.props.onClick(); await flush() })
}

test('Q-1/Q-2 an A is asked first, then gets the 30-minute scheduler; never a grade', async () => {
  const renderer = mount(() => ({ kind: 'slots', scheduler_key: 'host-demo-30' }))
  const { ScheduleClient } = renderer.load('app/schedule/ScheduleClient.tsx')
  let mounted
  try {
    await TestRenderer.act(async () => { mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, { audience: 'host' })); await flush() })
    assert.match(text(mounted), /A few quick questions/)
    assert.match(text(mounted), /Roughly how much do you take in a month\?/)
    assert.doesNotMatch(text(mounted), /Times in your time zone/, 'no times before the answers')
    assert.equal(globalThis.__q.qualify[0].bookingIcp, 'restaurants')
    await answerAll(mounted, 'a')
    assert.deepEqual(globalThis.__q.calendars.at(-1), 'host-demo-30', 'the A grade\'s scheduler')
    assert.doesNotMatch(text(mounted), /A few quick questions/)
    assert.doesNotMatch(text(mounted), /\b(grade|score)\b/i, 'the visitor never sees a grade')
  } finally { mounted?.unmount(); renderer.cleanup?.() }
})

test('Q-2 a B gets the 20-minute scheduler', async () => {
  const renderer = mount(() => ({ kind: 'slots', scheduler_key: 'host-demo-20' }))
  const { ScheduleClient } = renderer.load('app/schedule/ScheduleClient.tsx')
  let mounted
  try {
    await TestRenderer.act(async () => { mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, { audience: 'host' })); await flush() })
    await answerAll(mounted, 'b')
    assert.equal(globalThis.__q.calendars.at(-1), 'host-demo-20')
  } finally { mounted?.unmount(); renderer.cleanup?.() }
})

test('Q-3 a C sees the walkthrough, Start free, and can talk to someone for 15 minutes', async () => {
  const renderer = mount(() => ({ kind: 'walkthrough', url: 'https://usemingla.com/start/walkthrough', talk_scheduler_key: 'host-talk-15' }))
  const { ScheduleClient } = renderer.load('app/schedule/ScheduleClient.tsx')
  let mounted
  try {
    await TestRenderer.act(async () => { mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, { audience: 'host' })); await flush() })
    await answerAll(mounted, 'c')
    assert.match(text(mounted), /Start with the 4-minute walkthrough/)
    assert.match(text(mounted), /Start free/)
    assert.doesNotMatch(text(mounted), /\b(grade|score)\b/i)
    const talk = mounted.root.findAll((n) => n.props && n.props['data-talk-anyway'] === '')[0]
    assert.match(text(mounted), /Talk to someone anyway \(15 minutes\)/)
    await TestRenderer.act(async () => { talk.props.onClick(); await flush() })
    assert.equal(globalThis.__q.calendars.at(-1), 'host-talk-15')
  } finally { mounted?.unmount(); renderer.cleanup?.() }
})

test('Q-4 the booking carries the answers; Q-5 the server answer keeps only questions and a destination', async () => {
  const src = fs.readFileSync(path.join(MARKETING, 'app/schedule/ScheduleClient.tsx'), 'utf8')
  assert.match(src, /\.\.\.\(Object\.keys\(qualifyAnswers\)\.length \? \{ qualify_answers: qualifyAnswers \} : \{\}\)/)
  // parseQualify is pure; the transport it imports is never called here.
  const l = loader('issue-4847-qualify-')
  const { parseQualify } = await l.load('scheduler-qualify')
  const parsed = parseQualify({ grade: 'A', score: 50, questions: [], next: { kind: 'slots', scheduler_key: 'host-demo-30', grade: 'A' }, answers: { rb_rev: 'a', bad: 'NOT OK' } })
  assert.deepEqual(parsed, { ok: true, questions: [], next: { kind: 'slots', scheduler_key: 'host-demo-30' }, answers: { rb_rev: 'a' } })
  assert.equal(parseQualify({ next: { kind: 'walkthrough', url: 'http://not-https' } }).next, null)
  l.cleanup()
})
