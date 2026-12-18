// #4847 S3 - the public Flow runtime. Pure rules (flowOf, social field, placeholders, entry versions,
// prefill masking, hand-off, tracking, the server answer) and the real renderer driven against MOCKED
// server answers in the shape of S2's flows_step (forms-submit action "flow"): { ok, response_id,
// next_step {id,type}, ending, handoff_token, lead_event_id } and nothing else.
//
//   F-1  flowOf accepts a flow/1 snapshot and refuses a form, a bad id, a duplicate id, a missing step list
//   S-1  the social field takes @handle or a link and refuses free text
//   P-1  {business} {first name} {city} fill, with fallbacks; an empty value never leaves a hole
//   E-1  an entry point's own version (hero line, photo, reasons) lands on the design
//   M-1  masked prefill: masked values are never sent as answers; the token is 43 URL-safe characters only
//   L-1  Lead fires once per response with the server's id; never twice; never without an id
//   H-1  hand-off: phone OneLink carries af_sub1-3 and the token; computer host web carries utm, click id, token
//   B-1  a button that goes nowhere is never drawn (so no dead button, and never /start)
//   R-1  About you asks WhatsApp and email FIRST; Route is whatever the server's next step says
//   R-2  graded questions are 3-across one-tap chips; no score, grade or points anywhere; answers are posted as {question: answer}
//   R-3  the server's next step is rendered (booking / a page); a page's one button posts "next"
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer, TOOL_STUBS } from './issue-4452-tsx-render.mjs'
import { loader } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const lib = loader('issue-4847-flows-s3-')
const model = await lib.load('flows/model')
const social = await lib.load('flows/social')
const prefill = await lib.load('flows/prefill')
const tracking = await lib.load('flows/tracking')
const client = await lib.load('flows/client')
const handoffMod = await lib.load('flows/handoff')

const FLOW = {
  schema: 'flow/1',
  design: { phone_steps: false, placeholder_fallbacks: { business: 'your place' } },
  entry_points: [
    { id: 'own', kind: 'own_page', slug: 'restaurants', version: { head: 'Fill the quiet nights at {business}', reasons: ['Bookings', 'Deposits'] } },
    { id: 'meta_food', kind: 'ad', version: { head: 'Quiet Tuesdays?', photo_url: null } },
  ],
  tracking: {},
  steps: [
    { id: 'about', type: 'details', next: 'taps' },
    { id: 'taps', type: 'questions', mode: 'graded', question_set_id: 'q1', question_set_version: 2, next: 'route',
      questions: [
        { key: 'q_rev', wording: 'Roughly how much do you take in a month?', answers: [{ key: 'a', label: 'A lot' }, { key: 'b', label: 'Some' }, { key: 'c', label: 'Little' }] },
        { key: 'q_book', wording: 'Do you take bookings today?', answers: [{ key: 'a', label: 'Yes, messy' }, { key: 'b', label: 'Yes, a tool' }, { key: 'c', label: 'No' }] },
      ] },
    { id: 'route', type: 'route', paths: [{ id: 'a', next: 'book' }, { id: 'o', otherwise: true, next: 'start_free' }] },
    { id: 'book', type: 'booking', calendar_key: 'host-demo' },
    { id: 'start_free', type: 'page', blocks: [
      { type: 'heading', text: 'Here is what Host does for {business}', em: 'today.' },
      { type: 'list', items: ['Free to set up', 'One link for bookings'] },
      { type: 'button', label: 'Start free', to: { handoff: 'host_app' } },
    ] },
  ],
}
const FORM = { id: '11111111-1111-4111-8111-111111111111', key: 'restaurants-get-started', name: 'Restaurants', version: 3, audience: 'host', kind: 'flow', flow: FLOW }

test('F-1 flowOf: a flow/1 snapshot yes; a form, bad ids, duplicates, no steps no', () => {
  assert.ok(model.flowOf(FORM))
  assert.equal(model.flowOf({ ...FORM, kind: 'form' }), null)
  assert.equal(model.flowOf({ ...FORM, flow: { ...FLOW, steps: [] } }), null)
  assert.equal(model.flowOf({ ...FORM, flow: { ...FLOW, steps: [FLOW.steps[0], { ...FLOW.steps[0] }] } }), null)
  assert.equal(model.flowOf({ ...FORM, flow: { ...FLOW, steps: [{ id: 'Bad Id', type: 'page' }] } }), null)
  assert.equal(model.flowOf({ ...FORM, flow: { ...FLOW, schema: 'flow/2' } }), null)
  assert.equal(model.firstStep(model.flowOf(FORM)).id, 'about')
})

test('S-1 social: @handle or link; free text refused', () => {
  assert.equal(social.readSocial('@lanternroom').ok, true)
  assert.equal(social.readSocial('https://instagram.com/lanternroom').kind, 'url')
  assert.equal(social.readSocial('instagram.com/lanternroom').kind, 'url')
  for (const bad of ['my restaurant page', 'lanternroom', '@a', '@bad handle', '', '  ', 'https://', '@' + 'x'.repeat(40), 'hello world.com']) {
    const r = social.readSocial(bad)
    assert.equal(r.ok, false, `refuses ${JSON.stringify(bad)}`)
    assert.match(r.message, /handle or paste your link/)
  }
})

test('P-1 placeholders fill, with fallbacks', () => {
  const f = model.fillPlaceholders
  assert.equal(f('Hi {first name}, {business} in {city}', { first_name: 'Tolu', business: 'Harmattan Club', city: 'Lagos' }), 'Hi Tolu, Harmattan Club in Lagos')
  assert.equal(f('Hi {first name}, {business} in {city}', {}), 'Hi there, your business in your city')
  assert.equal(f('{business}', { business: '  ' }, { business: 'your place' }), 'your place')
  assert.equal(f('{First_Name}', { first_name: 'Ada' }), 'Ada')
  assert.equal(f('no tokens', {}), 'no tokens')
  assert.equal(model.firstNameOf('  Tolu Bakare '), 'Tolu')
  assert.equal(model.firstNameOf(''), null)
})

test('E-1 entry point versions: own words per entry point', () => {
  const flow = model.flowOf(FORM)
  const own = model.entryFor(flow, 'own_page')
  assert.equal(own.id, 'own')
  assert.equal(model.designFor(flow, own).head, 'Fill the quiet nights at {business}')
  assert.deepEqual(model.designFor(flow, own).reasons, ['Bookings', 'Deposits'])
  assert.equal(model.entryFor(flow, 'own_page', 'meta_food').id, 'meta_food', '?ep= names the entry')
  assert.equal(model.entryFor(flow, 'own_page', 'nope').id, 'own', 'an unknown ep falls back to the placement')
  assert.equal(model.designFor(flow, null).head, undefined, 'no entry: the flow design as it is')
  assert.equal(model.entryKindFor('form_page', { flow, ep: 'meta_food' }), 'ad')
  assert.equal(model.entryKindFor('inline'), 'website_block')
  assert.equal(model.entryKindFor('popup'), 'popup')
  assert.equal(model.entryKindFor('form_page', { token: true }), 'outreach_link')
})

test('M-1 masked prefill: masked is shown, never sent; token shape', () => {
  const card = prefill.prefillCardOf({ kind: 'outreach', masked: { name: 'Tolu B.', phone: '+234 ••• 4418', email: 't•••@harmattanclub.ng' } })
  assert.equal(card.masked.name, 'Tolu B.')
  assert.equal(prefill.isMasked(card.masked.email), true)
  assert.equal(prefill.isMasked('tolu@x.ng'), false)
  assert.equal(prefill.greetingFrom(card), 'Tolu')
  assert.equal(prefill.prefillCardOf({ kind: 'other', masked: { name: 'x' } }), null)
  assert.equal(prefill.prefillCardOf({ kind: 'outreach', masked: {} }), null)
  assert.equal(prefill.prefillCardOf(null), null)
  assert.equal(prefill.cleanToken('x'.repeat(43)), 'x'.repeat(43))
  assert.equal(prefill.cleanToken('x'.repeat(42)), null)
  assert.equal(prefill.cleanToken('x'.repeat(42) + '!'), null)
})

test('L-1 Lead fires once per response with the server id', () => {
  const fired = []
  const deps = () => ({ fire: (l, id) => fired.push([l, id]), memory: new Set() })
  const d = deps()
  assert.equal(tracking.fireFlowLeadOnce('r1', 'lead:form:r1', 'host', d), true)
  assert.equal(tracking.fireFlowLeadOnce('r1', 'lead:form:r1', 'host', d), false, 'same response, never twice')
  assert.equal(tracking.fireFlowLeadOnce('r1', 'lead:form:other', 'host', d), false, 'not even with another id')
  assert.equal(tracking.fireFlowLeadOnce('r2', 'lead:form:r2', 'host', d), true, 'a new response is its own lead')
  assert.equal(tracking.fireFlowLeadOnce('r3', null, 'host', d), false, 'no server id: nothing fires (ads off or already sent)')
  assert.equal(tracking.fireFlowLeadOnce(null, 'lead:form:x', 'host', d), false)
  assert.equal(tracking.fireFlowLeadOnce('r4', 'not-a-lead-id', 'host', d), false)
  assert.deepEqual(fired, [['host', 'lead:form:r1'], ['host', 'lead:form:r2']])
  const store = new Map([['mingla:flow-lead:r9', 'lead:form:r9']])
  assert.equal(tracking.fireFlowLeadOnce('r9', 'lead:form:r9', 'host', { ...deps(), store: { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) } }), false, 'a reload does not fire again')
})

test('C-1 the server answer: only the next step, ending, token, ids; never a grade', () => {
  const o = client.flowOutcomeFor(200, { ok: true, response_id: 'r', next_step: { id: 'book', type: 'booking' }, ending: null, lead_event_id: 'lead:form:r', grade: 'A', score: 45, flow_grade: 'A' })
  assert.deepEqual(Object.keys(o).sort(), ['ending', 'handoffToken', 'leadEventId', 'next', 'ok', 'responseId'])
  assert.equal(o.next.id, 'book')
  assert.equal(client.flowOutcomeFor(200, { ok: true, next_step: { id: 'Bad Id!' } }).next, null)
  assert.equal(client.flowOutcomeFor(410, { error: 'flow_paused' }).kind, 'paused')
  assert.equal(client.flowOutcomeFor(410, { error: 'form_closed' }).kind, 'form_closed')
  assert.equal(client.flowOutcomeFor(409, {}).kind, 'form_changed')
  assert.equal(client.flowOutcomeFor(429, {}).kind, 'rate_limited')
  assert.equal(client.flowOutcomeFor(500, null).kind, 'server')
  const body = client.flowBody({ op: 'step', formId: 'f', responseKey: 'k', stepId: 'about', contact: { email: ' a@b.co ', name: '', phone_e164: null }, entryPoint: 'own_page', openedAt: 1000, honeypot: '', facts: { utm: { source: 'meta' }, ad: { tracking_opt_out: true }, now: 5000 } })
  assert.equal(body.action, 'flow')
  assert.deepEqual(body.contact, { email: 'a@b.co' })
  assert.equal(body.t_open_ms, 4000)
  assert.equal(body.ad.tracking_opt_out, true, 'ads off travels to the server')
  assert.equal('route' in body, false, 'Route is never posted by the browser')
})

test('H-1 hand-off carries the token and the campaign', async () => {
  const campaign = { utm: { utm_source: 'meta', utm_campaign: 'food_v6' }, clickId: { key: 'fbclid', value: 'ABC' }, firstPartyClickId: 'fp1' }
  const token = 't'.repeat(43)
  const phone = handoffMod.flowHandoff('host_app', { platform: 'ios', campaign, token })
  assert.match(phone.href, /af_sub1=cmp%3Afood_v6/)
  assert.match(phone.href, /af_sub2=meta/)
  assert.match(phone.href, /af_sub3=fbclid%3AABC/)
  assert.ok(phone.href.includes(`deep_link_sub1=${token}`))
  const web = handoffMod.flowHandoff('host_app', { platform: 'other', campaign, token })
  assert.ok(web.href.includes(`/setup/${token}`), 'host web fallback is /setup/<token>')
  assert.match(web.href, /utm_source=meta/)
  assert.match(web.href, /fbclid=ABC/)
  assert.match(web.href, /mc_click=fp1/)
  const bare = handoffMod.flowHandoff('host_web', { platform: 'other', campaign: { utm: {}, clickId: null, firstPartyClickId: null }, token: null })
  assert.ok(bare.href.startsWith('http'), 'ads off, no token: still goes somewhere')
  assert.equal(handoffMod.flowHandoff('link', { platform: 'other', campaign, token, link: 'http://insecure.example' }), null)
  assert.equal(handoffMod.flowHandoff('link', { platform: 'other', campaign, token, link: 'https://example.com/x' }).newTab, true)
})

test('B-1 a button that goes nowhere is not drawn; /start is not a destination', () => {
  const flow = model.flowOf(FORM)
  const t = (to) => model.buttonTarget(flow, { type: 'button', label: 'x', to })
  assert.deepEqual(t({ next: 'book' }), { kind: 'next', step: 'book' })
  assert.deepEqual(t({ handoff: 'host_app' }), { kind: 'handoff', target: 'host_app' })
  assert.equal(t({ next: 'ghost' }), null)
  assert.equal(t({ link: '/start' }), null)
  assert.equal(t({ link: 'http://x.example/a' }), null)
  assert.equal(t(undefined), null)
  assert.equal(t({}), null)
})

// ---------------------------------------------------------------------------
// The renderer, against mocked server answers.
// ---------------------------------------------------------------------------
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
function mountFlow(replies, { form = FORM, placement = 'form_page', search = '' } = {}) {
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
async function press(t, pred) {
  const b = t.find(pred)[0]
  assert.ok(b, 'button found')
  await TestRenderer.act(async () => { b.props.onClick(); await tick() })
}
async function submit(t) {
  const f = t.m.root.findAllByType('form')[0]
  await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await tick() })
}

test('R-1 About you: WhatsApp then email then name then business; refuses an empty submit; no Lead before the server says', async () => {
  const t = mountFlow([])
  try {
    const labels = t.m.root.findAll((n) => n.type === 'label' && typeof n.props.className === 'string' && n.props.className.includes('fk-label')).map((n) => text({ toJSON: () => n.children.map((c) => (typeof c === 'string' ? c : c.children?.join('') ?? '')) }).replace(/\(optional\)/, '').trim())
    assert.deepEqual(labels.slice(0, 4), ['WhatsApp number', 'Email', 'Your name', 'Business or brand name'])
    assert.match(text(t.m), /We save your answers as you type/, 'the existing save notice')
    await submit(t)
    assert.equal(globalThis.__posts.filter((p) => p.op === 'step').length, 0, 'nothing posts while the details are empty')
    assert.match(text(t.m), /need a fix below/)
  } finally { t.done() }
})

test('R-2/R-3 questions are 3-across chips with no score; the server\'s next step is what shows; a page button posts next', async () => {
  const t = mountFlow([
    { ok: true, responseId: 'resp-1', next: { id: 'taps', type: 'questions' }, ending: null, leadEventId: 'lead:form:resp-1', handoffToken: null },
    { ok: true, responseId: 'resp-1', next: { id: 'start_free', type: 'page' }, ending: 'start_free', leadEventId: null, handoffToken: null },
  ])
  try {
    // About you, finished by driving the real fields through their onValue (the kit's own components).
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    assert.ok(fields.length >= 4)
    const byKey = (k) => fields.find((p) => p.field.key === k)
    TestRenderer.act(() => {
      byKey('whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4417' }, false)
      byKey('email').onValue('email', 'adaeze@lanternroom.ng', false)
      byKey('name').onValue('name', 'Adaeze Okafor', false)
      byKey('business').onValue('business', 'Lantern Room', false)
    })
    await submit(t)
    const p0 = globalThis.__posts.find((p) => p.op === 'step')
    assert.equal(p0.stepId, 'about')
    assert.equal(p0.contact.email, 'adaeze@lanternroom.ng')
    assert.match(p0.contact.phone_e164, /^\+234/)
    assert.equal(p0.answers.business, 'Lantern Room')
    assert.deepEqual(globalThis.__leads, [['host', 'lead:form:resp-1']], 'one Lead, with the server id')
    // The server said "questions": three-across chips, no score.
    const html = text(t.m)
    assert.match(html, /Roughly how much do you take in a month\?/)
    assert.match(html, /A lot/)
    assert.doesNotMatch(html, /score|grade|points|\bGrade [ABC]\b/i)
    assert.ok(t.find((p) => typeof p.className === 'string' && p.className.includes('fl-opts')).length >= 2, '3-across chip rows')
    // Continue with nothing picked is refused.
    await submit(t)
    assert.equal(globalThis.__posts.filter((p) => p.op === 'step').length, 1)
    await press(t, (p) => p['data-qualifier-answer'] === 'q_rev:a')
    await press(t, (p) => p['data-qualifier-answer'] === 'q_book:c')
    await submit(t)
    const p1 = globalThis.__posts.filter((p) => p.op === 'step')[1]
    assert.equal(p1.stepId, 'taps')
    assert.deepEqual(p1.answers, { q_rev: 'a', q_book: 'c' })
    assert.equal('grade' in p1 || 'route' in p1, false)
    // The server routed to the B page: it shows, with {business} filled and its one button.
    const after = text(t.m)
    assert.match(after, /Here is what Host does for Lantern Room/)
    assert.match(after, /Start free/)
    assert.equal(globalThis.__leads.length, 1, 'still one Lead')
  } finally { t.done() }
})

test('R-3b a booking step shows the scheduler with the details carried and the response id; no second Lead', async () => {
  const t = mountFlow([
    { ok: true, responseId: 'resp-2', next: { id: 'book', type: 'booking' }, ending: null, leadEventId: 'lead:form:resp-2', handoffToken: null },
  ], { form: { ...FORM, flow: { ...FLOW, steps: [FLOW.steps[0], { id: 'taps', type: 'page', blocks: [] }, ...FLOW.steps.slice(2)] } } })
  try {
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    TestRenderer.act(() => {
      fields.find((p) => p.field.key === 'whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4418' }, false)
      fields.find((p) => p.field.key === 'email').onValue('email', 'tolu@harmattanclub.ng', false)
      fields.find((p) => p.field.key === 'name').onValue('name', 'Tolu Bakare', false)
      fields.find((p) => p.field.key === 'business').onValue('business', 'Harmattan Club', false)
    })
    await submit(t)
    const s = globalThis.__sched
    assert.ok(s, 'the scheduler is mounted')
    assert.equal(s.schedulerKey, 'host-demo')
    assert.equal(s.formSubmissionId, 'resp-2', 'booking is tied to the response: the scheduler fires no second Lead')
    assert.equal(s.carried.name, 'Tolu Bakare')
    assert.equal(s.carried.business, 'Harmattan Club')
    assert.match(s.carried.phone, /^\+234/)
    assert.equal(s.skipQualify, true)
    assert.equal(s.bookingFor, true)
    assert.equal(globalThis.__leads.length, 1)
  } finally { t.done() }
})

test('R-4 not ready: no steps means a page that goes somewhere', () => {
  const t = mountFlow([], { form: { ...FORM, flow: { ...FLOW, steps: [] } } })
  try {
    assert.match(text(t.m), /isn.t ready yet/)
    assert.ok(t.m.root.findAll((n) => n.type === 'a' && n.props.href === '/').length === 1)
  } finally { t.done() }
})

test('R-5 Not you? clears the card and the token is no longer sent', async () => {
  setupGlobals()
  const token = 'k'.repeat(43)
  globalThis.__prefill = { kind: 'outreach', masked: { name: 'Tolu B.', phone: '+234 ••• 4418', email: 't•••@harmattanclub.ng' }, source_label: 'From your link' }
  const t = mountFlow([{ ok: true, responseId: 'r5', next: { id: 'start_free', type: 'page' }, ending: 'start_free', leadEventId: null, handoffToken: null }], { search: `?t=${token}` })
  globalThis.__prefill = { kind: 'outreach', masked: { name: 'Tolu B.', phone: '+234 ••• 4418', email: 't•••@harmattanclub.ng' }, source_label: 'From your link' }
  try {
    await TestRenderer.act(async () => { await tick() })
    // The masked card shows (prefill mocked as the server preview), the hint tells them to type the real value.
    const chip = t.find((p) => p['data-prefill-chip'] !== undefined)
    assert.ok(chip.length > 0, 'the masked card is shown')
    assert.match(text(t.m), /On your link/)
    await press(t, (p) => p['data-not-you'] !== undefined)
    assert.equal(t.find((p) => p['data-prefill-chip'] !== undefined).length, 0, 'the card is gone')
    const fields = t.find((p) => p.field && p.onValue && p.def).map((n) => n.props)
    TestRenderer.act(() => {
      fields.find((p) => p.field.key === 'whatsapp').onValue('whatsapp', { country: 'NG', dial: '+234', number: '803 000 4418' }, false)
      fields.find((p) => p.field.key === 'email').onValue('email', 'tolu@harmattanclub.ng', false)
      fields.find((p) => p.field.key === 'name').onValue('name', 'Tolu Bakare', false)
      fields.find((p) => p.field.key === 'business').onValue('business', 'Harmattan Club', false)
    })
    await submit(t)
    const post = globalThis.__posts.find((p) => p.op === 'step')
    assert.equal(post.token, null, 'after Not you? the link is dropped from the request')
    assert.ok(!JSON.stringify(post).includes('•'), 'a masked value is never sent')
  } finally { t.done() }
})
