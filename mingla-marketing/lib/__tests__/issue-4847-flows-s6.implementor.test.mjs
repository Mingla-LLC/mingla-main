// #4847 S6 - the website side of moving onto Flows, plus the S4b wiring the page still needed.
//
//   P-1  typed personal data never stays in a flow page's address; attribution (utm, click ids, ep, the link token) stays
//   K-1  the booking host type: what they said they run, else the step's Books as, else the question set's; else empty
//   E-1  a flow booking needs no host type and no social (the server fills the host type from Books as); others keep every rule
//   M-1  a moved form's About you is the form's own fields, same order and words, through the form kit; its answers go to
//        the flow (action "flow"), with one Lead carrying the server's id; its thank-you is the form's own success screen
//   N-1  "Not you?" tells the server (op not_you) and drops the link token from every later request
//   B-1  a flow booking carries name, email, phone and business, Books as for the host type, and no social
//   S-1  nothing on the site sends anyone to /start (the grade C page and the scheduler's walkthrough)
//   W-1  /schedule, /schedule/creators and /schedule/locals switch to their flows only when a live flow with their key is served
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer, TOOL_STUBS } from './issue-4452-tsx-render.mjs'
import { loader } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const lib = loader('issue-4847-flows-s6-')
const model = await lib.load('flows/model')

const FIELDS = [
  { key: 'name', type: 'name', label: 'Your name', required: true },
  { key: 'email', type: 'email', label: 'Email', required: true },
  { key: 'what', type: 'single', label: 'What do you host?', required: true, options: ['Parties', 'Dinners'] },
]
const MOVED = {
  id: '22222222-2222-4222-8222-222222222222', key: 'host-night', name: 'Host night', version: 4, audience: 'host', kind: 'flow', slug: 'host-night',
  flow: { schema: 'flow/1', design: { send: 'Send it' }, entry_points: [], tracking: {}, steps: [
    { id: 'about_you', type: 'details', next: 'thank_you', form_fields: FIELDS },
    { id: 'thank_you', type: 'page', blocks: [] },
  ] },
}
const BOOKS = {
  id: '33333333-3333-4333-8333-333333333333', key: 'book-a-call-website', name: 'Book a call', version: 1, audience: 'host', kind: 'flow',
  flow: { schema: 'flow/1', design: {}, entry_points: [], tracking: {}, steps: [
    { id: 'about_you', type: 'details', next: 'q', fields: [{ key: 'whatsapp' }, { key: 'email' }, { key: 'name' }, { key: 'business' }] },
    { id: 'q', type: 'questions', mode: 'graded', question_set_id: 'r1', question_set_version: 1, books_as: 'events', next: 'route',
      questions: [{ key: 'size', wording: 'How big?', answers: [{ key: 'a', label: 'Big' }, { key: 'b', label: 'Small' }] }] },
    { id: 'route', type: 'route' },
    { id: 'book', type: 'booking', calendar_key: 'host-demo' },
  ] },
}

test('P-1 personal data leaves the address; attribution stays', () => {
  assert.equal(model.withoutPersonalParams('?utm_source=meta&fbclid=abc&name=Ada&email=a%40b.co&venue=Lantern&ep=own'), '?utm_source=meta&fbclid=abc&ep=own')
  assert.equal(model.withoutPersonalParams('?Phone=%2B234&gclid=1'), '?gclid=1')
  assert.equal(model.withoutPersonalParams('?email=a%40b.co'), '')
  assert.equal(model.withoutPersonalParams('?utm_campaign=x&t=' + 'a'.repeat(43)), null, 'nothing to drop')
})

test('M-0 a moved form is recognised by its About you (form_fields); a born flow is not', () => {
  assert.equal(model.isMovedForm(model.flowOf(MOVED)), true)
  assert.equal(model.isMovedForm(model.flowOf(BOOKS)), false)
})

function text(m) {
  const walk = (n) => (n == null ? '' : typeof n === 'string' ? n : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children))
  return walk(m.toJSON()).replace(/\s+/g, ' ').trim()
}
function setupGlobals(search = '') {
  globalThis.window = globalThis
  globalThis.__replaced = null
  globalThis.history = { state: null, replaceState: (_s, _t, url) => { globalThis.__replaced = url } }
  globalThis.location = { search, pathname: '/apply/host-night', origin: 'https://usemingla.com', hash: '', assign: () => {} }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const mem = new Map()
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) }
  globalThis.sessionStorage = globalThis.localStorage
  globalThis.document = { getElementById: () => null, referrer: '' }
  if (!globalThis.IntersectionObserver) globalThis.IntersectionObserver = class { observe() {} disconnect() {} }
}
function mountFlow(form, replies, { search = '' } = {}) {
  setupGlobals(search)
  globalThis.__posts = []
  globalThis.__notYou = []
  globalThis.__replies = [...replies]
  globalThis.__leads = []
  const renderer = tsxRenderer('issue-4847-flow-s6-', {
    stubs: {
      ...TOOL_STUBS,
      '@/lib/flows/browser': `module.exports = {
        postFlow: async (i) => { globalThis.__posts.push(i); if (i.op === 'save') return { ok: true }; const r = globalThis.__replies.shift(); return r ?? { ok: false, kind: 'server' } },
        postNotYou: async (f, t) => { globalThis.__notYou.push([f, t]); return true },
        fetchPrefill: async () => globalThis.__prefill ?? null }`,
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead(l, id) { globalThis.__leads.push([l, id]) } }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
      '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
      '@/components/forms/embedded-schedule-island': "const React = require('react'); module.exports = { EmbeddedScheduleIsland: function S(p) { globalThis.__sched = p; return React.createElement('div', { 'data-scheduler': p.schedulerKey }, 'scheduler') } }",
      '@/components/forms/success-screen': "const React = require('react'); module.exports = { SuccessScreen: function S(p) { globalThis.__success = p; return React.createElement('div', { 'data-success': '' }, 'success-screen') } }",
      '@mingla/calendar-web': 'module.exports = { CalendarInput() { return null } }',
    },
  })
  const { FlowRenderer } = renderer.load('components/flows/flow-renderer.tsx')
  let m
  TestRenderer.act(() => { m = TestRenderer.create(renderer.React.createElement(FlowRenderer, { form, placement: 'form_page' })) })
  const find = (pred) => m.root.findAll((n) => n.props && pred(n.props))
  return { m, find, done: () => { m.unmount(); renderer.cleanup?.() } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function submit(t) {
  const f = t.m.root.findAllByType('form')[0]
  await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await tick() })
}

test('M-1 a moved form: the same fields in the same order and words; answers go to the flow; one Lead; the form\'s own success screen', async () => {
  const t = mountFlow(MOVED, [{ ok: true, responseId: 'resp-9', next: { id: 'thank_you', type: 'page' }, ending: 'thank_you', leadEventId: 'lead:form:resp-9', handoffToken: null }],
    { search: '?utm_source=meta&name=Ada&email=ada%40x.co' })
  try {
    assert.equal(globalThis.__replaced, '/apply/host-night?utm_source=meta', 'typed details leave the address, utm stays')
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    assert.deepEqual(fields.map((p) => [p.field.key, p.field.label]), FIELDS.map((f) => [f.key, f.label]), 'same keys, order and words')
    assert.ok(t.find((p) => p['data-moved-form'] === '').length === 1)
    assert.match(text(t.m), /Send application/, 'the own page keeps the form\'s button words')
    await submit(t)
    assert.equal(globalThis.__posts.filter((p) => p.op === 'step').length, 0, 'the form\'s own rules refuse an empty send')
    const byKey = (k) => fields.find((p) => p.field.key === k)
    TestRenderer.act(() => {
      byKey('name').onValue('name', 'Ada Obi', false)
      byKey('email').onValue('email', 'ada@harmattan.example.org', false)
    })
    // the single choice: drive the kit's own onValue
    const what = t.find((p) => p.field && p.field.key === 'what' && p.onValue)[0]
    TestRenderer.act(() => what.props.onValue('what', 'Parties', false))
    await submit(t)
    const p0 = globalThis.__posts.find((p) => p.op === 'step')
    assert.ok(p0, 'posted to the flow')
    assert.equal(p0.stepId, 'about_you')
    assert.equal(p0.contact.email, 'ada@harmattan.example.org')
    assert.deepEqual(Object.keys(p0.answers).sort(), ['email', 'name', 'what'])
    assert.deepEqual(globalThis.__leads, [['host', 'lead:form:resp-9']], 'one Lead with the server id')
    assert.match(text(t.m), /success-screen/, 'the form\'s own success screen')
    assert.equal(globalThis.__success.submissionId, 'resp-9')
  } finally { t.done() }
})

test('N-1/B-1 Not you? tells the server and drops the token; the booking carries the details, Books as, no social', async () => {
  globalThis.__prefill = { kind: 'outreach', masked: { name: 'Kemi A.', phone: '+234 ••• 4554', email: 'k•••@harmattan.example.org' }, source_label: 'From your link' }
  const tok = 'A'.repeat(43)
  const t = mountFlow(BOOKS, [
    { ok: true, responseId: 'resp-2', next: { id: 'q', type: 'questions' }, ending: null, leadEventId: 'lead:form:resp-2', handoffToken: null },
    { ok: true, responseId: 'resp-2', next: { id: 'book', type: 'booking' }, ending: null, leadEventId: null, handoffToken: null },
  ], { search: `?t=${tok}` })
  try {
    await TestRenderer.act(async () => { await tick(); await tick() })
    assert.match(text(t.m), /From your link/)
    await TestRenderer.act(async () => { t.find((p) => p['data-not-you'] === '')[0].props.onClick(); await tick() })
    assert.deepEqual(globalThis.__notYou, [[BOOKS.id, tok]], 'the server is told (op not_you)')
    assert.doesNotMatch(text(t.m), /From your link/)
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    const byKey = (k) => fields.find((p) => p.field.key === k)
    TestRenderer.act(() => {
      byKey('whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4417' }, false)
      byKey('email').onValue('email', 'tunde@lantern.example.org', false)
      byKey('name').onValue('name', 'Tunde Bello', false)
      byKey('business').onValue('business', 'Lantern Room', false)
    })
    await submit(t)
    const p0 = globalThis.__posts.find((p) => p.op === 'step')
    assert.equal(p0.token ?? null, null, 'no token after Not you?')
    await TestRenderer.act(async () => { t.find((p) => p['data-qualifier-answer'] === 'size:a')[0].props.onClick(); await tick() })
    await submit(t)
    const s = globalThis.__sched
    assert.ok(s, 'the scheduler shows')
    assert.equal(s.formSubmissionId, 'resp-2')
    assert.equal(s.carried.name, 'Tunde Bello')
    assert.equal(s.carried.email, 'tunde@lantern.example.org')
    assert.match(s.carried.phone, /^\+234/)
    assert.equal(s.carried.business, 'Lantern Room')
    assert.equal(s.carried.icp, 'events', 'Books as from the question set')
    assert.equal(s.carried.social_handle, '', 'social left empty')
    assert.equal(s.bookingFor, true)
  } finally { t.done(); globalThis.__prefill = null }
})

test('K-1/E-1 the booking host type and the flow booking rules', () => {
  const src = fs.readFileSync(path.join(ROOT, 'components/flows/flow-renderer.tsx'), 'utf8')
  assert.match(src, /export function bookingIcpFor/)
  const sc = fs.readFileSync(path.join(ROOT, 'app/schedule/ScheduleClient.tsx'), 'utf8')
  assert.match(sc, /const flowBooking = bookingFor && Boolean\(formSubmissionId\)/)
  assert.match(sc, /flowBooking \? carried\.business : \(carried\.icp && carried\.social_handle\)/, 'a flow booking skips details on name, email, phone and business')
  // The pure rule, evaluated.
  const m = /export function flowBookingErrors[\s\S]*?\n}\n/.exec(sc)
  assert.ok(m)
  const js = m[0].replace(/export function flowBookingErrors<K extends string>\(errors: Partial<Record<K, string>>, flowBooking: boolean, icp: string, socialHandle: string\): Partial<Record<K, string>>/, 'function flowBookingErrors(errors, flowBooking, icp, socialHandle)')
    .replace(/ as Record<string, string>/g, '').replace(/ as Partial<Record<K, string>>/g, '')
  const flowBookingErrors = new Function(`${js}; return flowBookingErrors`)()
  assert.deepEqual(flowBookingErrors({ icp: 'x', social: 'y', name: 'z' }, true, '', ''), { name: 'z' })
  assert.deepEqual(flowBookingErrors({ social: 'bad' }, true, 'events', 'not a handle'), { social: 'bad' }, 'a social that is given is still checked')
  assert.deepEqual(flowBookingErrors({ icp: 'x', social: 'y' }, false, '', ''), { icp: 'x', social: 'y' }, 'other bookings keep every rule')
})

test('S-1 nothing on the site sends anyone to /start', () => {
  const files = ['app/schedule/QualifyStep.tsx', 'components/flows/flow-renderer.tsx', 'lib/flows/model.ts']
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), /usemingla\.com\/start\b/, f)
  assert.match(fs.readFileSync(path.join(ROOT, 'app/schedule/QualifyStep.tsx'), 'utf8'), /usemingla\.com\/host\/get/)
})

test('W-1 the flow switches: /schedule, Creators and Locals render a flow only when a live flow with their key is served', () => {
  // Final test P0-2/P1-2: the keys have one owner (lib/flows/address.ts) and the pages read them through servedFlow.
  const addr = fs.readFileSync(path.join(ROOT, 'lib/flows/address.ts'), 'utf8')
  assert.match(addr, /SCHEDULE_FLOW_KEY = 'book-a-call-website'/)
  assert.match(addr, /PROGRAM_FLOW_KEY = \{ creator: 'creators-call', local: 'locals-call' \} as const/)
  assert.match(addr, /f\.key === key && isFlowForm\(f as unknown as FlowFormLike\)/)
  const sched = fs.readFileSync(path.join(ROOT, 'app/schedule/page.tsx'), 'utf8')
  assert.match(sched, /servedFlow\(await flowPagesContent\(\), SCHEDULE_FLOW_KEY\)/)
  assert.match(sched, /<SchedulerBlock \/>/, 'the current page stays as the fallback')
  const prog = fs.readFileSync(path.join(ROOT, 'app/schedule/ProgramCallPage.tsx'), 'utf8')
  assert.match(prog, /servedFlow\(await flowPagesContent\(\), PROGRAM_FLOW_KEY\[audience\]\)/)
  assert.match(prog, /<ScheduleClient audience=\{audience\}/, 'the scheduler stays as the fallback')
})
