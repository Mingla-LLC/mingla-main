// #4847 final gate 3 (FAIL, 17 Dec 2026) - the website half of the fixes. Real components rendered (react-test-renderer):
//
//   D-1  P1-F4-1 About you with an Instagram or website answer goes on: one step post carries it, no summary
//   D-2  P1-F4-1 a bad handle is the one problem counted, and it is marked on its own field
//   D-3  every refused answer is marked: a server refusal that names a field (email) marks that field, "1 answer"
//   B-1  P1-F4-2 a Creators flow books as a creator: the real scheduler asks the city and what they make (never "What
//        do you run?"), carries the handle, and the booking carries audience, city, makes and the response; booked
//   B-2  P1-F4-2 a Locals flow books as a local, with its own questions
//   B-3  P1-F4-2 a refused booking is never silent: the folded details open on the field the server named, with a line
//   B-4  the booking's social and audience helpers
//   N-1  P1-F4-3 a moved form opened from a link with a known card sends with the name left blank; a refused answer
//        (field:what) is marked on that field
//   E-1  P3-F4-5 the boot holder in the server HTML holds a tap before any code arrives (no reload, busy), and the form
//        goes on by itself once its code mounts, even when the effect holder never ran
//   C-1  the page reads the field a server refusal names (forms-submit { error, field })
//   W-1  P3-F4-6 a moved form in its switch-over is read again past the cache: the flow when it is served now (Send
//        works), else the cached form; other addresses never read twice
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer, TOOL_STUBS } from './issue-4452-tsx-render.mjs'
import { loader, MARKETING } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const lib = loader('issue-4847-flows-final3-')
const address = await lib.load('flows/address')
const early = await lib.load('flows/early-submit')

const RESP = '48470000-f3f3-4000-8000-0000000000a1'
const TOKEN = 'A'.repeat(43)

function creatorFlow(audience = 'creator', calendar = 'creator-call', social = true) {
  return {
    id: '48470000-f3f3-4000-8000-000000000001', key: audience === 'local' ? 'locals-call' : 'creators-call', name: 'Creators call', version: 1, audience, kind: 'flow',
    flow: {
      schema: 'flow/1', design: {}, entry_points: [], tracking: { lead_on: true },
      steps: [
        { id: 'about_you', type: 'details', next: 'book', fields: [{ key: 'whatsapp', required: true }, { key: 'email', required: true }, { key: 'name', required: true }, ...(social ? [{ key: 'social', required: false }] : [])] },
        { id: 'book', type: 'booking', calendar_key: calendar },
      ],
    },
  }
}
const HOST_FLOW = {
  id: '48470000-f3f3-4000-8000-000000000002', key: 'book-a-call-website', name: 'Book a call', version: 1, audience: 'host', kind: 'flow',
  flow: {
    schema: 'flow/1', design: {}, entry_points: [], tracking: {},
    steps: [
      { id: 'about_you', type: 'details', next: 'book', fields: [{ key: 'whatsapp', required: true }, { key: 'email', required: true }, { key: 'name', required: true }, { key: 'business', required: true }] },
      { id: 'book', type: 'booking', calendar_key: 'host-demo' },
    ],
  },
}
const MOVED_FLOW = {
  id: '48470000-f3f3-4000-8000-000000000003', key: 'tool-venue-followups', name: 'Free tool follow-ups: Venue grader', version: 2, audience: 'host', kind: 'flow',
  flow: {
    schema: 'flow/1', design: {}, entry_points: [], tracking: {},
    steps: [
      { id: 'about_you', type: 'details', next: 'thanks', form_fields: [
        { key: 'full_name', type: 'name', label: 'Your name', required: true },
        { key: 'email', type: 'email', label: 'Email', required: true },
        { key: 'what', type: 'single', label: 'What do you run?', required: true, options: ['A restaurant', 'Events'] },
      ] },
      { id: 'thanks', type: 'page', blocks: [] },
    ],
  },
}

function setupGlobals(search = '') {
  globalThis.window = globalThis
  globalThis.location = { search, pathname: '/schedule/creators', hash: '', origin: 'https://usemingla.com', assign: () => {} }
  globalThis.history = { state: null, replaceState() {} }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1 }
  globalThis.cancelAnimationFrame = () => {}
  const mem = new Map()
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) }
  globalThis.sessionStorage = globalThis.localStorage
  globalThis.document = { getElementById: () => null, referrer: '', documentElement: { hasAttribute: () => true, getAttribute: () => 'ios', setAttribute() {} } }
}

const BROWSER_STUB = `module.exports = {
  postFlow: async (i) => { globalThis.__posts.push(i); if (i.op === 'save') return { ok: true }; const r = globalThis.__replies.shift(); return r ?? { ok: false, kind: 'server' } },
  postNotYou: async () => true,
  fetchPrefill: async () => globalThis.__prefill ?? null }`

/** The flow with a stand-in scheduler (props recorded), or the real embedded scheduler (realScheduler). */
function mountFlow(form, replies, { realScheduler = false, nodeMock, cities, search = '', prefill = null } = {}) {
  setupGlobals(search)
  globalThis.__posts = []
  globalThis.__replies = [...replies]
  globalThis.__prefill = prefill
  globalThis.__schedProps = []
  globalThis.__bookInputs = []
  const stubs = {
    ...TOOL_STUBS,
    '@/lib/flows/browser': BROWSER_STUB,
    '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() {}, fireMarketingGoal() {} }',
    '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
    '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
    '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
    '@mingla/calendar-web': 'module.exports = { CalendarInput() { return null } }',
  }
  if (realScheduler) {
    Object.assign(stubs, {
      'next/navigation': 'module.exports = { useSearchParams() { return { get() { return null } } } }',
      '@/components/landing/explorer-handoff': "const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }",
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/lib/forms/utm': 'module.exports = { sessionUtm() { return {} } }',
      '@/lib/page-measurement': 'module.exports = { landingIcp(value) { return value } }',
      '@/lib/booking-handoff': 'module.exports = { async hydrateBookingHandoff() { return { status: "none", filled: [] } } }',
      // The server's own refusals (growth-tools-book parseBookingContext): no audience means a host booking, which needs
      // what they run; a program booking needs its city and (Creators) what they make.
      '@/lib/booking-call': `module.exports = {
        DAY_FULL: 'That day just filled up.',
        scheduleTokenFrom() { return undefined },
        async fetchBookingCalendar() { return { ok: true, durationMinutes: 20, horizonEnd: null, truncated: false, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:20:00.000Z' }] } },
        async bookCall(input) {
          globalThis.__bookInputs.push(input)
          const forced = globalThis.__bookRefuse
          if (forced) return { ok: false, error: 'validation', field: forced }
          const aud = input.audience ?? 'host'
          if (aud === 'host' && !input.icp) return { ok: false, error: 'validation', field: 'icp' }
          if (aud !== 'host' && !input.city) return { ok: false, error: 'validation', field: 'city' }
          if (aud === 'creator' && !input.makes) return { ok: false, error: 'validation', field: 'makes' }
          return { ok: true, event_url: null, meet_url: 'https://meet.google.com/abc-defg-hij', start: input.start, lead_event_id: null, goal_event_id: null, replay: false, guests: 0 }
        } }`,
    })
  } else {
    stubs['@/components/forms/embedded-schedule-island'] = "const React = require('react'); module.exports = { EmbeddedScheduleIsland: function S(p) { globalThis.__schedProps.push(p); return React.createElement('div', { 'data-sched': '' }, 'scheduler') } }"
  }
  const renderer = tsxRenderer('issue-4847-flow-f3-', {
    stubs,
    source: realScheduler ? (rel) => {
      if (rel === 'app/schedule/ScheduleClient.tsx') {
        return fs.readFileSync(path.join(MARKETING, rel), 'utf8').replace("await import('@/lib/booking-handoff')", 'await Promise.resolve(require("@/lib/booking-handoff"))')
      }
      if (rel === 'components/forms/embedded-schedule-island.tsx') return "export { EmbeddedScheduleClient as EmbeddedScheduleIsland } from '@/app/schedule/EmbeddedScheduleClient'"
      return null
    } : undefined,
  })
  const earlyMod = renderer.load('lib/flows/early-submit.ts')
  const before = nodeMock?.before?.(earlyMod)
  const { FlowRenderer } = renderer.load('components/flows/flow-renderer.tsx')
  let m
  TestRenderer.act(() => {
    m = TestRenderer.create(renderer.React.createElement(FlowRenderer, { form, placement: 'form_page', cities }), nodeMock ? { createNodeMock: (el) => nodeMock.make(el, before) } : undefined)
  })
  const find = (pred) => m.root.findAll((n) => n.props && pred(n.props))
  return { m, find, done: () => { m.unmount(); renderer.cleanup?.() } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function flush() { await tick(); await tick(); await tick() }
async function submitForm(t, pred = () => true) {
  const f = t.m.root.findAllByType('form').filter((n) => pred(n.props))[0]
  assert.ok(f, 'form found')
  await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await flush() })
}
function text(m) {
  const walk = (node) => (node == null ? '' : typeof node === 'string' ? node : Array.isArray(node) ? node.map(walk).join(' ') : walk(node.children))
  return walk(m.toJSON()).replace(/\s+/g, ' ').trim()
}
function fillAboutYou(t, { social } = {}) {
  const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
  TestRenderer.act(() => {
    fields.find((p) => p.field.key === 'whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4471' }, false)
    fields.find((p) => p.field.key === 'email').onValue('email', 'bisi@lantern-f3.org', false)
    fields.find((p) => p.field.key === 'name').onValue('name', 'Bisi Lawal', false)
    fields.find((p) => p.field.key === 'business')?.onValue('business', 'Lantern Room', false)
    if (social !== undefined) t.m.root.findAll((n) => n.type === 'input' && n.props.id === 'fk-social')[0].props.onChange({ target: { value: social } })
  })
}
const toBooking = { ok: true, responseId: RESP, next: { id: 'book', type: 'booking' }, ending: null, leadEventId: `lead:form:${RESP}`, handoffToken: null }
const fieldShell = (t, key) => t.find((p) => p['data-field'] === key && typeof p.className === 'string' && p.className.startsWith('fk-field'))[0]

test('D-1 About you with an Instagram or a website answer goes on (one step post, no summary)', async () => {
  for (const social of ['@bisi.lawal', 'https://instagram.com/bisi']) {
    const t = mountFlow(creatorFlow(), [toBooking])
    try {
      fillAboutYou(t, { social })
      await submitForm(t)
      const steps = globalThis.__posts.filter((p) => p.op === 'step')
      assert.equal(steps.length, 1, `Continue posts the step with ${social}`)
      assert.equal(steps[0].answers.social, social === '@bisi.lawal' ? '@bisi.lawal' : 'https://instagram.com/bisi')
      assert.doesNotMatch(text(t.m), /needs? a fix/, 'no "needs a fix" summary')
    } finally { t.done() }
  }
})

test('D-2 a bad handle is the one problem counted, and it is marked on its field', async () => {
  const t = mountFlow(creatorFlow(), [])
  try {
    fillAboutYou(t, { social: 'Bisi Lawal on IG' })
    await submitForm(t)
    assert.equal(globalThis.__posts.filter((p) => p.op === 'step').length, 0)
    assert.match(text(t.m), /1 answer need ?s a fix below\./)
    assert.match(fieldShell(t, 'social').props.className, /fk-bad/, 'the social field is marked')
    for (const k of ['whatsapp', 'email', 'name']) assert.doesNotMatch(fieldShell(t, k).props.className, /fk-bad/, `${k} is not marked`)
  } finally { t.done() }
})

test('D-3 a server refusal that names a field marks that field ("1 answer"), never a bare summary', async () => {
  const t = mountFlow(creatorFlow(), [{ ok: false, kind: 'validation', field: 'email' }])
  try {
    fillAboutYou(t, { social: '@bisi.lawal' })
    await submitForm(t)
    assert.match(text(t.m), /1 answer need ?s a fix below\./)
    assert.match(fieldShell(t, 'email').props.className, /fk-bad/, 'email is marked')
    assert.doesNotMatch(text(t.m), /Some answers need a fix/, 'never the unmarked line')
    // Changing the answer clears the server's mark.
    TestRenderer.act(() => { t.find((p) => p.field?.key === 'email' && p.onValue && p.def)[0].props.onValue('email', 'bisi.two@lantern-f3.org', false) })
    assert.doesNotMatch(fieldShell(t, 'email').props.className, /fk-bad/)
  } finally { t.done() }
})

async function bookThrough(t) {
  const root = t.m.root
  await TestRenderer.act(async () => { root.findByProps({ 'data-schedule-slots': '' }).findByType('button').props.onClick(); await flush() })
  await TestRenderer.act(async () => { root.findByProps({ 'data-schedule-confirm': '' }).props.onClick(); await flush() })
}

test('B-1 a Creators flow books as a creator, with its own questions, and the booking succeeds', async () => {
  const t = mountFlow(creatorFlow(), [toBooking, { ok: true, responseId: RESP, next: null, ending: 'book', leadEventId: null, handoffToken: null }], { realScheduler: true, cities: ['Lagos', 'Abuja', 'Somewhere else'] })
  try {
    fillAboutYou(t, { social: '@bisi.lawal' })
    await submitForm(t)
    await TestRenderer.act(async () => { await flush() })
    const page = text(t.m)
    assert.doesNotMatch(page, /What do you run\?|Where can we see your business online\?/, 'never the host questions')
    assert.match(page, /What do you make\?/)
    const root = t.m.root
    // The details open on the Creators questions; the handle came from About you (a valid carried handle is not asked again).
    assert.equal(root.findAll((n) => n.type === 'input' && n.props['data-field'] === 'social').length, 0)
    await TestRenderer.act(async () => {
      root.findAll((n) => n.type === 'select' && n.props['data-field'] === 'city')[0].props.onChange({ target: { value: 'Lagos' } })
      root.findAll((n) => n.type === 'input' && n.props.type === 'radio' && n.props.value === 'video')[0].props.onChange()
      await flush()
    })
    await submitForm(t, (p) => p['data-schedule-form'] === '')
    await bookThrough(t)
    const input = globalThis.__bookInputs.at(-1)
    assert.equal(input.audience, 'creator')
    assert.equal(input.city, 'Lagos')
    assert.equal(input.makes, 'video')
    assert.equal(input.social_platform, 'instagram')
    assert.equal(input.social_handle, 'bisi.lawal')
    assert.equal(input.form_submission_id, RESP)
    assert.equal(input.scheduler_key, 'creator-call')
    assert.equal('icp' in input, false, 'no host type on a creator booking')
    assert.match(text(t.m), /You’re booked, Bisi/)
    assert.doesNotMatch(text(t.m), /video demo/, 'a Creators call, not a demo')
  } finally { t.done() }
})

test('B-2 a Locals flow books as a local, with its own questions', async () => {
  const t = mountFlow(creatorFlow('local', 'local-call', false), [toBooking, { ok: true, responseId: RESP, next: null, ending: 'book', leadEventId: null, handoffToken: null }], { realScheduler: true, cities: ['Lagos', 'Somewhere else'] })
  try {
    fillAboutYou(t)
    await submitForm(t)
    await TestRenderer.act(async () => { await flush() })
    const root = t.m.root
    assert.doesNotMatch(text(t.m), /What do you run\?/)
    assert.match(text(t.m), /A place you’d review first/)
    await TestRenderer.act(async () => {
      root.findAll((n) => n.type === 'select' && n.props['data-field'] === 'city')[0].props.onChange({ target: { value: 'Lagos' } })
      root.findAll((n) => n.type === 'input' && n.props['data-field'] === 'social')[0].props.onChange({ target: { value: '@ada.eats' } })
      await flush()
    })
    await submitForm(t, (p) => p['data-schedule-form'] === '')
    await bookThrough(t)
    const input = globalThis.__bookInputs.at(-1)
    assert.deepEqual([input.audience, input.city, input.scheduler_key, input.social_handle], ['local', 'Lagos', 'local-call', '@ada.eats'])
    assert.match(text(t.m), /You’re booked/)
  } finally { t.done() }
})

test('B-3 a refused booking is never silent: the folded details open on the field the server named', async () => {
  const t = mountFlow(HOST_FLOW, [toBooking], { realScheduler: true })
  try {
    fillAboutYou(t)
    await submitForm(t)
    await TestRenderer.act(async () => { await flush() })
    globalThis.__bookRefuse = 'icp'
    await bookThrough(t)
    const root = t.m.root
    assert.ok(root.findAll((n) => n.props && n.props['data-schedule-form'] === '').length === 1, 'the details are open again')
    assert.match(text(t.m), /Check the detail marked below, then book\./)
    const icpField = root.findAll((n) => n.props && n.props['data-field'] === 'icp' && n.props['aria-invalid'] === true)
    assert.equal(icpField.length, 1, 'the field the server named is shown and marked')
  } finally { delete globalThis.__bookRefuse; t.done() }
})

test('B-4 the booking carries the flow\'s own audience and the About you social', async () => {
  const fr = (await import('./issue-4452-tsx-render.mjs')).tsxRenderer('issue-4847-f3-helpers-', { stubs: { ...TOOL_STUBS, '@/lib/flows/browser': BROWSER_STUB, '@/components/forms/embedded-schedule-island': 'module.exports = { EmbeddedScheduleIsland() { return null } }', '@/lib/marketing-pixels': 'module.exports = {}', '@/components/marketing/marketing-capture': 'module.exports = { isMarketingAdsOn() { return false } }' } })
  try {
    const { bookingSocialOf, bookingAudienceOf } = fr.load('components/flows/flow-renderer.tsx')
    assert.deepEqual(bookingSocialOf('@bisi.lawal', 'creator'), { platform: 'instagram', handle: 'bisi.lawal' })
    assert.deepEqual(bookingSocialOf('https://www.tiktok.com/@bisi', 'creator'), { platform: 'tiktok', handle: 'https://www.tiktok.com/@bisi' })
    assert.deepEqual(bookingSocialOf('https://lanternroom.org/', 'host'), { platform: 'website', handle: 'https://lanternroom.org/' })
    assert.deepEqual(bookingSocialOf('https://lanternroom.org/', 'creator'), { platform: 'instagram', handle: '' }, 'a website is never a Creators social: they are asked')
    assert.deepEqual(bookingSocialOf('', 'host'), { platform: 'instagram', handle: '' })
    assert.deepEqual(['creator', 'local', 'host', 'none'].map(bookingAudienceOf), ['creator', 'local', 'host', 'host'])
  } finally { fr.cleanup?.() }
})

test('N-1 a moved form from a link with a known card sends with the name blank; a refused answer is marked on its field', async () => {
  const card = { kind: 'outreach', masked: { email: 't•••@harmattan.club' }, source_label: 'From your link' }
  const t = mountFlow(MOVED_FLOW, [{ ok: false, kind: 'validation', field: 'what' }, { ok: true, responseId: RESP, next: { id: 'thanks', type: 'page' }, ending: 'thanks', leadEventId: null, handoffToken: null }], { search: `?t=${TOKEN}&ep=tool_report`, prefill: card })
  try {
    await TestRenderer.act(async () => { await flush() })
    const fields = () => t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    const name = fields().find((p) => p.field.key === 'full_name')
    assert.equal(name.field.required, false, 'the name says (optional)')
    TestRenderer.act(() => {
      fields().find((p) => p.field.key === 'email').onValue('email', 'tolu@harmattan.club', false)
      fields().find((p) => p.field.key === 'what').onValue('what', 'Events', false)
    })
    await submitForm(t)
    const first = globalThis.__posts.filter((p) => p.op === 'step')
    assert.equal(first.length, 1, 'sent with the name left blank')
    assert.equal(first[0].contact.name ?? null, null)
    assert.equal(first[0].token, TOKEN, 'the link travels with it, so the server knows the card')
    assert.match(text(t.m), /1 answer need ?s a fix below\./)
    assert.match(fieldShell(t, 'what').props.className, /fk-bad/, 'the refused answer is marked on its field')
    await submitForm(t)
    assert.equal(globalThis.__posts.filter((p) => p.op === 'step').length, 2)
  } finally { t.done() }
})

test('E-1 the boot holder holds a tap before any code arrives; the form goes on by itself when its code mounts', async () => {
  // The boot script as the browser runs it from the server HTML.
  const listeners = []
  const fakeWindow = {}
  const fakeDocument = { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }) }
  new Function('window', 'document', early.EARLY_SUBMIT_BOOT_SCRIPT)(fakeWindow, fakeDocument)
  new Function('window', 'document', early.EARLY_SUBMIT_BOOT_SCRIPT)(fakeWindow, fakeDocument)
  assert.equal(listeners.length, 1, 'installed once, in the capture phase')
  assert.equal(listeners[0].capture, true)
  const el = (attrs = {}) => ({
    attrs, setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] }, hasAttribute(k) { return k in this.attrs },
  })
  const button = el({ type: 'submit' })
  const region = el({ 'data-flow-lazy': '' })
  const form = el()
  form.querySelector = (sel) => (sel.startsWith('form[') ? null : sel.includes('aria-busy') ? ('aria-busy' in button.attrs ? button : null) : button)
  form.closest = (sel) => (sel === '[data-flow-lazy]' ? region : sel.includes('data-early-ready') && form.hasAttribute('data-early-ready') ? form : null)
  let prevented = 0
  const fire = (target) => listeners[0].fn({ target, submitter: button, preventDefault: () => { prevented++ } })
  fire(form)
  assert.equal(prevented, 1, 'no native submit: no reload')
  assert.equal(form.attrs['data-early-held'], '', 'the tap is remembered on the form')
  assert.equal(button.attrs['aria-busy'], 'true', 'Continue shows it is pending')
  const outside = el(); outside.closest = () => null
  fire(outside)
  assert.equal(prevented, 1, 'a form outside the lazy region is never touched')
  assert.equal(early.takeEarlySubmit(form), true, 'the mounted form takes the held tap')
  assert.equal('data-early-held' in form.attrs, false)
  assert.equal('aria-busy' in button.attrs, false)
  assert.equal(early.takeEarlySubmit(form), false, 'once')
  fire(form)
  assert.equal(prevented, 1, 'a form whose code has mounted answers for itself')

  // The real flow: only the boot script held the tap (no effect holder ran); the form goes on once its code mounts.
  const formNode = { attrs: { 'data-early-held': '' }, setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] }, hasAttribute(k) { return k in this.attrs }, querySelector: () => null }
  const typed = { 'fk-whatsapp': '8030004471', 'fk-email': 'ada@lantern-f3.org', 'fk-name': 'Ada Okafor', 'fk-business': 'Lantern Room' }
  const t = mountFlow(HOST_FLOW, [toBooking], { nodeMock: {
    make: (n) => (n.type === 'form' && n.props['data-flow-step'] === 'details' ? formNode
      : n.type === 'input' && typed[n.props.id] ? { value: typed[n.props.id] }
      : { setAttribute() {}, scrollIntoView() {} }),
  } })
  try {
    await TestRenderer.act(async () => { await flush() })
    const step = globalThis.__posts.filter((p) => p.op === 'step')
    assert.equal(step.length, 1, 'the tap held before any code went on by itself')
    assert.equal(step[0].contact.email, 'ada@lantern-f3.org')
    assert.equal('data-early-held' in formNode.attrs, false)
    // The held tap goes on with the response key, entry and timing already set (never an empty key, never "too fast").
    assert.match(step[0].responseKey, /^[0-9a-f-]{36}$/, 'the response key is set before the held tap is sent')
    assert.equal(step[0].entryPoint, 'own_page')
    assert.ok(step[0].openedAt > 0 && step[0].openedAt <= Date.now(), 'the page clock starts when the page opened')
  } finally { t.done() }
  assert.match(read('components/flows/lazy.tsx'), /<script dangerouslySetInnerHTML=\{\{ __html: EARLY_SUBMIT_BOOT_SCRIPT \}\} suppressHydrationWarning \/>/, 'the boot script is in the lazy region\'s server HTML')
})

// [TEST-MOD #4847 final gate 4 P2-F5-1] W-1 read every moved-form visit fresh (the whole site's content, uncached). A plain
// visit now reads only the cached content; only a page reopened with the switch-over mark reads that one form now.
test('W-1 a moved form in its switch-over is read again past the cache', async () => {
  const movedForm = { id: 'f-moved', key: 'tool-venue-followups', name: 'Free tool follow-ups: Venue grader', version: 2, audience: 'host', fields: [], moved: true }
  const flowForm = { ...movedForm, kind: 'flow', moved: undefined, flow: { schema: 'flow/1', steps: [{ id: 'about_you', type: 'details', form_fields: [{ key: 'email', type: 'email' }] }] } }
  const plain = { id: 'f-plain', key: 'newsletter-popup', name: 'Newsletter', version: 1, audience: 'host', fields: [] }
  const content = (forms) => ({ pages: {}, forms: Object.fromEntries(forms.map((f) => [f.id, f])), form_pages: {} })
  let nowReads = 0
  const reads = (cached, now) => ({ cached: async () => cached, now: async () => { nowReads++; return now } })
  assert.equal((await address.resolveApplyAddress('tool-venue-followups', reads(content([movedForm]), flowForm), true)).form.kind, 'flow', 'reopened in the switch-over, served now: the flow (Send works)')
  assert.equal((await address.resolveApplyAddress('tool-venue-followups', reads(content([movedForm]), { ...movedForm }), true)).form.moved, true, 'not served yet: the form')
  assert.equal((await address.resolveApplyAddress('tool-venue-followups', reads(content([movedForm]), null), true)).form.moved, true, 'no fresh read: the cached form')
  nowReads = 0
  await address.resolveApplyAddress('tool-venue-followups', reads(content([movedForm]), flowForm))
  await address.resolveApplyAddress('newsletter-popup', reads(content([plain, movedForm]), null), true)
  await address.resolveApplyAddress('nothing-here', reads(content([plain]), null), true)
  assert.equal(nowReads, 0, 'a plain visit, and every other address, reads once, from the cache')
  assert.equal(address.inSwitchOver({ form: flowForm }), false)
  assert.match(read('app/apply/[slug]/resolve.ts'), /resolveApplyAddress\(slug, \{ cached: flowPagesContent, now: movedFormNow \}, switchedRequested\(search\)\)/)
  const page = read('app/apply/[slug]/page.tsx')
  assert.match(page, /const moved = servedAsFlow \|\| form\.moved === true/, 'a moved form still served as the form wears its own words')
  assert.match(page, /\{servedAsFlow \? <MovedFormClient form=/, 'only a served flow gets the flow client')
})

test('C-1 the page reads the field a refusal names, and only a field key', async () => {
  const client = await lib.load('flows/client')
  assert.deepEqual(client.flowOutcomeFor(400, { error: 'validation', field: 'name' }), { ok: false, kind: 'validation', field: 'name' })
  assert.deepEqual(client.flowOutcomeFor(400, { error: 'validation', field: 'full_name' }), { ok: false, kind: 'validation', field: 'full_name' })
  assert.deepEqual(client.flowOutcomeFor(400, { error: 'validation' }), { ok: false, kind: 'validation' })
  assert.deepEqual(client.flowOutcomeFor(400, { error: 'validation', field: '<img src=x>' }), { ok: false, kind: 'validation' })
  assert.deepEqual(client.flowOutcomeFor(409, { error: 'form_changed', field: 'name' }), { ok: false, kind: 'form_changed' })
})
