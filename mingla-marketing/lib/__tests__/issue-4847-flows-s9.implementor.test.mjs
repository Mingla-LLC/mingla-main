// #4847 S9 - About you's fields in ONE shape, from Admin to the page.
//
//   D-1  detailFieldsOf reads the one shape (objects { key, required, label }) and the older one (plain keys, "brand")
//   D-2  every field Admin can write reaches the rendered page: WhatsApp, email, name, business (Admin's "Brand or business"),
//        city and social, each with its own label and required
//   D-3  an About you saved in the older shape (plain keys and "brand") still renders city and business
//   D-4  the city a visitor types goes to the server with the step's answers, like business
//
// The server's public projection (M57) keeps exactly these keys; the Admin side of the contract is in
// mingla-admin/src/__tests__/issue4847_flows_s9.implementor.test.js.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer, TOOL_STUBS } from './issue-4452-tsx-render.mjs'
import { loader } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const lib = loader('issue-4847-flows-s9-')
const model = await lib.load('flows/model')

function text(m) {
  const walk = (n) => (n == null ? '' : typeof n === 'string' ? n : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children))
  return walk(m.toJSON()).replace(/\s+/g, ' ').trim()
}
function setupGlobals() {
  globalThis.window = globalThis
  globalThis.location = { search: '', pathname: '/apply/restaurants', origin: 'https://usemingla.com', assign: () => {} }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const mem = new Map()
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) }
  globalThis.sessionStorage = globalThis.localStorage
  globalThis.document = { getElementById: () => null, referrer: '' }
}
function mountFlow(replies, { form, placement = 'form_page', search = '' } = {}) {
  setupGlobals()
  globalThis.location.search = search
  globalThis.__posts = []
  globalThis.__replies = [...replies]
  globalThis.__leads = []
  const renderer = tsxRenderer('issue-4847-flow-', {
    stubs: {
      ...TOOL_STUBS,
      '@/lib/flows/browser': `module.exports = {
        postFlow: async (i) => { globalThis.__posts.push(i); if (i.op === 'save') return { ok: true }; const r = globalThis.__replies.shift(); return r ?? { ok: false, kind: 'server' } },
        postNotYou: async () => true,
        fetchPrefill: async () => globalThis.__prefill ?? null }`,
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead(l, id) { globalThis.__leads.push([l, id]) } }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
      '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
      '@/components/forms/embedded-schedule-island': "const React = require('react'); module.exports = { EmbeddedScheduleIsland: function S(p) { globalThis.__sched = p; return React.createElement('div', { 'data-scheduler': p.schedulerKey }, 'scheduler') } }",
      '@mingla/calendar-web': 'module.exports = { CalendarInput() { return null } }',
    },
  })
  const { FlowRenderer } = renderer.load('components/flows/flow-renderer.tsx')
  let m
  TestRenderer.act(() => { m = TestRenderer.create(renderer.React.createElement(FlowRenderer, { form, placement })) })
  const find = (pred) => m.root.findAll((n) => n.props && pred(n.props))
  return { m, find, renderer, done: () => { m.unmount(); renderer.cleanup?.() } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function submit(t) {
  const f = t.m.root.findAllByType('form')[0]
  await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await tick() })
}


const FORM = null
const ADMIN_FIELDS = [
  { key: 'whatsapp', required: true }, { key: 'email', required: true }, { key: 'name', required: true },
  { key: 'business', required: false }, { key: 'city', required: false }, { key: 'social', required: false },
]
const formWith = (fields) => ({
  id: '11111111-1111-4111-8111-111111111111', key: 'restaurants-get-started', name: 'Restaurants', version: 3, audience: 'host', kind: 'flow',
  flow: { schema: 'flow/1', design: {}, entry_points: [], tracking: {}, steps: [{ id: 'about', type: 'details', next: 'done', fields }, { id: 'done', type: 'page', blocks: [] }] },
})
const labelsOf = (t) => t.m.root.findAll((n) => n.type === 'label' && typeof n.props.className === 'string' && n.props.className.includes('fk-label'))
  .map((n) => text({ toJSON: () => n.children.map((c) => (typeof c === 'string' ? c : c.children?.join?.('') ?? '')) }).replace(/\s*\*$/, '').replace(/\s*\(optional\)$/i, ''))

test('D-1 detailFieldsOf: the one shape and the older shape', () => {
  assert.deepEqual(model.detailFieldsOf(ADMIN_FIELDS).map((f) => f.key), ['whatsapp', 'email', 'name', 'business', 'city', 'social'])
  assert.deepEqual(model.detailFieldsOf([{ key: 'city', required: true, label: 'Your city' }]), [{ key: 'city', label: 'Your city', required: true }])
  assert.deepEqual(model.detailFieldsOf(['name', 'whatsapp', 'email', 'city', 'brand']),
    [{ key: 'name', required: true }, { key: 'whatsapp', required: true }, { key: 'email', required: true }, { key: 'city', required: false }, { key: 'business', required: false }])
  assert.deepEqual(model.detailFieldsOf(['brand', { key: 'business', required: true }, 'phone', null, 7, { key: 3 }]), [{ key: 'business', required: false }], 'first wins; unknown dropped')
  assert.deepEqual(model.detailFieldsOf(undefined), [])
  assert.deepEqual([...model.DETAILS_KEYS], ['whatsapp', 'email', 'name', 'business', 'city', 'social'])
})

test('D-2 every field Admin writes reaches the page, in the page order', async () => {
  const t = mountFlow([], { form: formWith(ADMIN_FIELDS) })
  try {
    assert.deepEqual(labelsOf(t), ['WhatsApp number', 'Email', 'Your name', 'Business or brand name', 'City', 'Instagram or website'])
  } finally { t.done() }
})

test('D-2b a field left out in Admin is left off the page', async () => {
  const t = mountFlow([], { form: formWith([{ key: 'email', required: true }, { key: 'city', required: true }]) })
  try {
    assert.deepEqual(labelsOf(t), ['Email', 'City'])
  } finally { t.done() }
})

test('D-3 an older draft (plain keys and brand) still shows city and business', async () => {
  const t = mountFlow([], { form: formWith(['name', 'whatsapp', 'email', 'city', 'brand']) })
  try {
    assert.deepEqual(labelsOf(t), ['WhatsApp number', 'Email', 'Your name', 'Business or brand name', 'City'])
  } finally { t.done() }
})

test('D-4 the city typed goes to the server with the step answers', async () => {
  const t = mountFlow([{ ok: true, responseId: 'resp-1', next: { id: 'done', type: 'page' }, ending: null, leadEventId: null, handoffToken: null }], { form: formWith(ADMIN_FIELDS) })
  try {
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    const byKey = (k) => fields.find((p) => p.field.key === k)
    TestRenderer.act(() => {
      byKey('whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4417' }, false)
      byKey('email').onValue('email', 'adaeze@lanternroom.ng', false)
      byKey('name').onValue('name', 'Adaeze Okafor', false)
      byKey('business').onValue('business', 'Lantern Room', false)
      byKey('city').onValue('city', 'Lagos', false)
    })
    await submit(t)
    const p0 = globalThis.__posts.find((p) => p.op === 'step')
    assert.ok(p0, 'the step was posted')
    assert.equal(p0.answers.city, 'Lagos')
    assert.equal(p0.answers.business, 'Lantern Room')
  } finally { t.done() }
})
