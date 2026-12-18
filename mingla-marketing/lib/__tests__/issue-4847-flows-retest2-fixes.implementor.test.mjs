// #4847 retest 2 (FAIL, 17 Dec 2026) - the website half of the fixes.
//
//   Q-1  P3-1 a plain "What do you run?" step's answer (icp) never rides into the next questions step's answers (a
//        graded question set): each questions step starts empty (QuestionsView is keyed by its step), so a response
//        lists "What do you run?" once
//   N-1  P3-2 a moved form opened from a link never asks for a name: the name is optional whenever there is a card,
//        also when the card holds no name to show
//   A-1  P3-3 /apply/<key> of a form moved to Flows opens the form while the site's content still says it is not in
//        use (the switch-over's cache window), never the 404; an unmarked form is not opened by its key
//   E-1  P3-4 a Continue tapped before the lazily loaded flow's code arrives is held (no reload), remembered, and goes
//        on with what was typed once the code mounts; the forms carry method="dialog"
//   E-2  P3-4 the early-tap holder: only its own region, never a form whose code has mounted, never twice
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
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const lib = loader('issue-4847-flows-retest2-')
const prefill = await lib.load('flows/prefill')
const address = await lib.load('flows/address')
const early = await lib.load('flows/early-submit')

const CHOICES = [{ key: 'events', label: 'Events' }, { key: 'trips', label: 'Trips' }]
const FLOW = {
  schema: 'flow/1', design: { phone_steps: false }, entry_points: [{ id: 'own', kind: 'own_page', slug: 'book' }], tracking: {},
  steps: [
    { id: 'about_you', type: 'details', next: 'what_you_run', fields: [{ key: 'whatsapp', required: true }, { key: 'email', required: true }, { key: 'name', required: true }, { key: 'business', required: false }] },
    { id: 'what_you_run', type: 'questions', mode: 'plain', title: 'What do you run?', next: 'q_event_organizer',
      questions: [{ key: 'icp', wording: 'What do you run?', type: 'single', required: true, answers: CHOICES }] },
    { id: 'q_event_organizer', type: 'questions', mode: 'graded', question_set_id: 'q1', question_set_version: '1', next: 'done',
      questions: [{ key: 'eo_size', wording: 'How many tickets do you sell per event?', answers: [{ key: 'a', label: '300 or more' }, { key: 'b', label: '50 to 300' }] }] },
    { id: 'done', type: 'page', blocks: [{ type: 'heading', text: 'Thanks' }] },
  ],
}
const FORM = { id: '22222222-2222-4222-8222-222222222222', key: 'book-a-call-website', name: 'Book a call (website)', version: 1, audience: 'host', kind: 'flow', flow: FLOW }

function setupGlobals() {
  globalThis.window = globalThis
  globalThis.location = { search: '', pathname: '/schedule', origin: 'https://usemingla.com', assign: () => {} }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  const mem = new Map()
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) }
  globalThis.sessionStorage = globalThis.localStorage
  globalThis.document = { getElementById: () => null, referrer: '' }
}
function mountFlow(replies, { nodeMock } = {}) {
  setupGlobals()
  globalThis.__posts = []
  globalThis.__replies = [...replies]
  const renderer = tsxRenderer('issue-4847-flow-rt2-', {
    stubs: {
      ...TOOL_STUBS,
      '@/lib/flows/browser': `module.exports = {
        postFlow: async (i) => { globalThis.__posts.push(i); if (i.op === 'save') return { ok: true }; const r = globalThis.__replies.shift(); return r ?? { ok: false, kind: 'server' } },
        postNotYou: async () => true,
        fetchPrefill: async () => null }`,
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() {} }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
      '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
      '@/components/forms/embedded-schedule-island': "const React = require('react'); module.exports = { EmbeddedScheduleIsland: function S() { return React.createElement('div', null, 'scheduler') } }",
      '@mingla/calendar-web': 'module.exports = { CalendarInput() { return null } }',
    },
  })
  const earlyMod = renderer.load('lib/flows/early-submit.ts')
  const before = nodeMock?.before?.(earlyMod)
  const { FlowRenderer } = renderer.load('components/flows/flow-renderer.tsx')
  let m
  TestRenderer.act(() => {
    m = TestRenderer.create(renderer.React.createElement(FlowRenderer, { form: FORM, placement: 'form_page' }), nodeMock ? { createNodeMock: (el) => nodeMock.make(el, before) } : undefined)
  })
  const find = (pred) => m.root.findAll((n) => n.props && pred(n.props))
  return { m, find, done: () => { m.unmount(); renderer.cleanup?.() } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function submit(t) {
  const f = t.m.root.findAllByType('form')[0]
  await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await tick() })
}
async function press(t, pred) {
  const b = t.find(pred)[0]
  assert.ok(b, 'button found')
  await TestRenderer.act(async () => { b.props.onClick(); await tick() })
}
function fillAboutYou(t) {
  const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
  TestRenderer.act(() => {
    fields.find((p) => p.field.key === 'whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4417' }, false)
    fields.find((p) => p.field.key === 'email').onValue('email', 'tolu@harmattan-rt2.org', false)
    fields.find((p) => p.field.key === 'name').onValue('name', 'Tolu Bakare', false)
  })
}

test('Q-1 the plain "What do you run?" answer never rides into the graded step\'s answers', async () => {
  const t = mountFlow([
    { ok: true, responseId: 'resp-q1', next: { id: 'what_you_run', type: 'questions' }, ending: null, leadEventId: 'lead:form:resp-q1', handoffToken: null },
    { ok: true, responseId: 'resp-q1', next: { id: 'q_event_organizer', type: 'questions' }, ending: null, leadEventId: null, handoffToken: null },
    { ok: true, responseId: 'resp-q1', next: { id: 'done', type: 'page' }, ending: 'done', leadEventId: null, handoffToken: null },
  ])
  try {
    fillAboutYou(t)
    await submit(t)
    await press(t, (p) => p['data-qualifier-answer'] === 'icp:events')
    await submit(t)
    const plain = globalThis.__posts.filter((p) => p.op === 'step')[1]
    assert.equal(plain.stepId, 'what_you_run')
    assert.deepEqual(plain.answers, { icp: 'events' })
    await press(t, (p) => p['data-qualifier-answer'] === 'eo_size:a')
    await submit(t)
    const graded = globalThis.__posts.filter((p) => p.op === 'step')[2]
    assert.equal(graded.stepId, 'q_event_organizer')
    assert.deepEqual(graded.answers, { eo_size: 'a' }, 'the graded step posts only its own answers')
  } finally { t.done() }
})

test('N-1 a moved form opened from a link never asks for the name, with or without a name to show', () => {
  const FIELDS = [{ key: 'full_name', type: 'name', label: 'Your name', required: true }, { key: 'email', type: 'email', label: 'Email', required: true }]
  const noName = prefill.movedFieldsWithPrefill(FIELDS, { kind: 'outreach', masked: { email: 't•••@harmattan.club' }, source_label: 'From your link' })
  assert.deepEqual(noName[0], { ...FIELDS[0], required: false })
  assert.equal('placeholder' in noName[0], false, 'no name to show: no placeholder, never a value')
  const named = prefill.movedFieldsWithPrefill(FIELDS, { kind: 'outreach', masked: { name: 'Tolu B.' }, source_label: 'From your link' })
  assert.deepEqual(named[0], { ...FIELDS[0], placeholder: 'Tolu B.', required: false })
  assert.equal(prefill.movedFieldsWithPrefill(FIELDS, null)[0].required, true, 'no link: the form asks as it always did')
})

test('A-1 /apply/<key> of a moved form opens the form during the switch-over cache window, never the 404', () => {
  const moved = { id: 'f-moved', key: 'tool-pricing-followups', name: 'Pricing follow-up', version: 2, audience: 'host', fields: [], moved: true }
  const plain = { id: 'f-plain', key: 'newsletter-popup', name: 'Newsletter', version: 1, audience: 'host', fields: [] }
  const content = { pages: {}, forms: { [moved.id]: moved, [plain.id]: plain }, form_pages: {} }
  assert.deepEqual(address.applyAddress(content, 'tool-pricing-followups'), { form: moved })
  assert.equal(address.applyAddress(content, 'newsletter-popup'), null, 'a form that never moved gets no page by its key')
  assert.equal(address.applyAddress(content, 'nothing-here'), null)
  // The earlier answers keep their order: a slug, then a served flow, then a coded home page.
  const flow = { ...moved, id: 'f-flow', key: 'tool-pricing-followups', kind: 'flow', flow: { schema: 'flow/1', steps: [{ id: 'about_you', type: 'details' }] } }
  assert.equal(address.applyAddress({ ...content, forms: { ...content.forms, [flow.id]: flow } }, 'tool-pricing-followups').form.id, 'f-flow')
  assert.deepEqual(address.applyAddress(content, 'book-a-call-website'), { page: '/schedule' })
})

test('E-1 a Continue tapped before the flow\'s code arrived is held, then goes on with what was typed', async () => {
  const typed = { 'fk-whatsapp': '8030004417', 'fk-email': 'ada@harmattan-rt2.org', 'fk-name': 'Ada Okafor', 'fk-business': 'Harmattan Club' }
  const formNode = { tag: 'form' }
  const busy = []
  const t = mountFlow([
    { ok: true, responseId: 'resp-e1', next: { id: 'what_you_run', type: 'questions' }, ending: null, leadEventId: 'lead:form:resp-e1', handoffToken: null },
  ], { nodeMock: {
    before: (mod) => {
      // The page's HTML is there before the chunk: the holder listens and the person taps Continue.
      const listeners = []
      const win = { addEventListener: (_t, fn) => listeners.push(fn), removeEventListener() {} }
      mod.holdEarlySubmits(win, { contains: (n) => n === formNode })
      let prevented = false
      for (const fn of listeners) fn({ target: formNode, submitter: { setAttribute: (k, v) => busy.push([k, v]), removeAttribute: (k) => busy.push([k, null]) }, preventDefault: () => { prevented = true } })
      assert.equal(prevented, true, 'no native submit: no reload, nothing lost')
      return null
    },
    make: (el) => (el.type === 'form' && el.props['data-flow-step'] === 'details' ? formNode
      : el.type === 'input' && typed[el.props.id] ? { value: typed[el.props.id] }
      : { setAttribute() {}, scrollIntoView() {} }),
  } })
  try {
    assert.deepEqual(busy, [['aria-busy', 'true'], ['aria-busy', null]], 'busy while the code arrives; the form\'s own code takes over after')
    const step = globalThis.__posts.filter((p) => p.op === 'step')
    assert.equal(step.length, 1, 'the held tap went on by itself once the code mounted')
    assert.equal(step[0].stepId, 'about_you')
    assert.equal(step[0].contact.email, 'ada@harmattan-rt2.org', 'what was typed before the code arrived is sent')
    assert.equal(step[0].contact.name, 'Ada Okafor')
    assert.match(step[0].contact.phone_e164, /^\+2348030004417$/)
    assert.equal(step[0].answers.business, 'Harmattan Club')
  } finally { t.done() }
})

test('E-1b the forms never submit natively, and the lazy flow pages hold early taps', () => {
  const r = read('components/flows/flow-renderer.tsx')
  assert.match(r, /<form ref=\{formRef\} method="dialog" className="fk-form fl-form" noValidate onBlur=\{\(\) => saver\.current\?\.flush\(\)\}/, 'About you')
  assert.match(r, /<form ref=\{formRef\} method="dialog" className="fk-form fl-form" noValidate onSubmit/, 'questions')
  assert.match(r, /if \(takeEarlySubmit\(formRef\.current\)\) submit\(\)/)
  assert.match(r, /useEffect\(\(\) => \{ markFlowReady\(rootRef\.current\) \}\)/)
  const f = read('components/forms/form-renderer.tsx')
  assert.match(f, /<form ref=\{rootRef\} method="dialog" className="fk-form"/)
  assert.match(f, /if \(!takeEarlySubmit\(rootRef\.current\)\) return/)
  assert.equal((f.match(/useTypedBeforeHydration\(box, /g) ?? []).length, 2, 'text and phone fields keep what was typed')
  const lazy = read('components/flows/lazy.tsx')
  assert.match(lazy, /return holdEarlySubmits\(window, \{ contains: \(n\) => n instanceof Node && el\.contains\(n\) \}\)/)
  assert.match(lazy, /export function LazyFlowOwnPage\(props[^)]*\) \{\s*return <HoldEarlySubmits><FlowOwnPageChunk \{\.\.\.props\} \/><\/HoldEarlySubmits>/)
  assert.match(lazy, /export function LazyMovedFormClient\(props[^)]*\) \{\s*return <HoldEarlySubmits><MovedFormClientChunk \{\.\.\.props\} \/><\/HoldEarlySubmits>/)
})

test('E-2 the holder: only its own region, never a mounted form, a held tap is taken once', () => {
  const listeners = new Set()
  const win = { addEventListener: (_t, fn) => listeners.add(fn), removeEventListener: (_t, fn) => listeners.delete(fn) }
  const mine = { id: 'mine' }
  const other = { id: 'other' }
  const inReadyFlow = { closest: (sel) => (sel === `[${early.FLOW_READY_ATTR}]` ? {} : null) }
  const stop = early.holdEarlySubmits(win, { contains: (n) => n === mine || n === inReadyFlow })
  const fire = (target) => { let p = false; for (const fn of listeners) fn({ target, preventDefault: () => { p = true } }); return p }
  assert.equal(fire(other), false, 'a form outside the lazy region is never touched')
  assert.equal(fire(inReadyFlow), false, 'a form inside a mounted flow answers for itself')
  assert.equal(fire(mine), true)
  assert.equal(early.takeEarlySubmit(mine), true)
  assert.equal(early.takeEarlySubmit(mine), false, 'once')
  assert.equal(fire(mine), false, 'a form that has mounted is never held again')
  assert.equal(early.takeEarlySubmit(null), false)
  stop()
  assert.equal(listeners.size, 0)
  const root = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v } }
  early.markFlowReady(root)
  assert.deepEqual(root.attrs, { [early.FLOW_READY_ATTR]: '' })
})
