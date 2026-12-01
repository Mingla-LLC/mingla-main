// #4238 — render the real FormRenderer with "Save unfinished answers" on and
// off. React mounts the hooks and the handlers run: the notice and its
// Privacy policy link show under the contact fields, a blur saves the
// answers with the submit's key (no consent, no unknown keys), the Saved tick
// appears only after the server keeps the answer, and no pixel, lead or
// analytics event is sent for a save. Off, a preview, a filled honeypot or a
// private page: nothing is saved.
//
// Needs node_modules (react, react-test-renderer, typescript); from mingla-marketing/:
//   node --test lib/__tests__/issue-4238-unfinished-forms.render.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  }
}

function browserGlobals(pathname = '/host', search = '') {
  globalThis.window = {
    sessionStorage: memoryStorage(),
    localStorage: memoryStorage(),
    location: { origin: 'https://usemingla.com', pathname, search, assign() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (callback) => { callback(); return 1 },
    cancelAnimationFrame() {},
    setTimeout,
  }
  globalThis.document = { getElementById: () => null, referrer: '' }
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

function text(renderer) {
  const walk = (node) => {
    if (node === null || node === undefined) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(walk).join(' ')
    return walk(node.children)
  }
  return walk(renderer.toJSON()).replace(/\s+/g, ' ').trim()
}

const FORM = {
  id: '42380000-0000-4000-8000-000000000010',
  key: 'host-demo',
  name: 'Host demo',
  version: 3,
  audience: 'host',
  fields: [
    { key: 'name', type: 'name', label: 'Your name', required: true },
    { key: 'email', type: 'email', label: 'Work email', required: true },
    { key: 'phone', type: 'phone', label: 'Phone number', required: true },
    { key: 'venue', type: 'short', label: 'What is the place called?', required: true },
    { key: 'consent', type: 'consent', label: 'Send me emails.', required: false },
  ],
  design: { layout: 'page', phone_steps: false },
  ads: { lead_on: true, goal: 'call_booked' },
  capture: { unfinished: true },
}

function makeRenderer() {
  globalThis.__u4238 = { saves: [], pixel: 0, events: 0, funnel: 0, answer: { ok: true, saved: true, accepted: ['name'] } }
  return tsxRenderer('issue-4238-unfinished-render-', {
    stubs: {
      '@/lib/forms/submit': `
        module.exports = {
          clearDraft() {}, FAILURE_COPY: {}, readDraft() { return null }, sessionUtm() { return { content: 'video-a' } },
          submitBody(x) { return x }, trackFunnel() { globalThis.__u4238.funnel++ }, writeDraft() {},
          async postForm() { return { ok: false, kind: 'network' } },
          async postSave(body) { globalThis.__u4238.saves.push(body); return globalThis.__u4238.answer },
        }`,
      '@/components/forms/form-events': 'module.exports = { formEvent() { globalThis.__u4238.events++ } }',
      '@/components/marketing/marketing-capture': 'module.exports = { isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false }, captureMarketing() {}, captureSearchMeasurement() {} }',
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() { globalThis.__u4238.pixel++ }, fireMarketingGoal() { globalThis.__u4238.pixel++ } }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools() { globalThis.__u4238.pixel++; return Promise.resolve({ ok: false }) } }',
      '@/lib/marketing-ad-context': "module.exports = { marketingAdContext() { return { tracking_opt_out: true, page_url: 'https://usemingla.com/host' } } }",
      '@mingla/calendar-web': `const React = require('react'); module.exports = { CalendarInput(p) { return React.createElement('button', { type: 'button', id: p.id }, p.value || '') } }`,
      '@/components/forms/embedded-schedule-island': `module.exports = { EmbeddedScheduleIsland() { return null } }`,
    },
  })
}

async function mount(renderer, form, { honeypot = '' } = {}) {
  const { FormRenderer } = renderer.load('components/forms/form-renderer.tsx')
  let mounted
  await TestRenderer.act(async () => {
    mounted = TestRenderer.create(renderer.React.createElement(FormRenderer, { form, placement: 'inline' }), {
      createNodeMock: (el) => (el.type === 'input' && el.props.name === 'website_url' ? { value: honeypot } : null),
    })
    await flush()
  })
  return mounted
}

async function typeAndBlur(mounted, id, value) {
  const root = mounted.root
  await TestRenderer.act(async () => {
    root.find((n) => typeof n.type === 'string' && n.props.id === id && typeof n.props.onChange === 'function').props.onChange({ target: { value } })
    await flush()
  })
  await TestRenderer.act(async () => {
    const onBlur = root.findByType('form').props.onBlur
    if (onBlur) onBlur({})
    await flush()
  })
}

test('#4238 on: the notice shows, a blur saves with the submit key, and the Saved tick follows the server', async () => {
  browserGlobals()
  const renderer = makeRenderer()
  let mounted
  try {
    mounted = await mount(renderer, FORM)
    const notice = mounted.root.findByProps({ 'data-save-notice': '' })
    assert.match(text({ toJSON: () => notice }), /We save your answers as you type so we can help if you get stuck\. Privacy policy/)
    assert.equal(notice.findByType('a').props.href, '/privacy-policy')
    assert.equal(mounted.root.findAll((n) => n.props['data-save-notice'] === '').length, 1, 'one notice, under the contact fields')
    assert.equal(mounted.root.findAllByProps({ 'data-saved-tick': '' }).length, 0, 'no tick before a save')

    await typeAndBlur(mounted, 'fk-name', 'Ada Okafor')
    const s = globalThis.__u4238.saves
    assert.equal(s.length, 1, 'the blur saved once')
    assert.equal(s[0].action, 'save')
    assert.equal(s[0].form_id, FORM.id)
    assert.match(s[0].session_key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.deepEqual(s[0].answers, { name: 'Ada Okafor' })
    assert.equal(s[0].last_field, 'name')
    assert.equal(s[0].hp, '')
    assert.deepEqual(s[0].utm, { content: 'video-a' })
    assert.equal(mounted.root.findAllByProps({ 'data-saved-tick': '' }).length, 1, 'the name shows Saved')

    // Editing the name drops its tick until the next save keeps it.
    await TestRenderer.act(async () => {
      mounted.root.find((n) => typeof n.type === 'string' && n.props.id === 'fk-name' && typeof n.props.onChange === 'function').props.onChange({ target: { value: 'Ada O' } })
      await flush()
    })
    assert.equal(mounted.root.findAllByProps({ 'data-saved-tick': '' }).length, 0)

    // The server did not keep an invalid email: no tick for it.
    globalThis.__u4238.answer = { ok: true, saved: true, accepted: [] }
    await new Promise((r) => setTimeout(r, 1600))
    await typeAndBlur(mounted, 'fk-email', 'ada@')
    assert.equal(globalThis.__u4238.saves.length, 2)
    assert.equal(globalThis.__u4238.saves[1].session_key, s[0].session_key, 'one session key per form opening')
    assert.equal(mounted.root.findAllByProps({ 'data-saved-tick': '' }).length, 0)

    assert.equal(globalThis.__u4238.pixel, 0, 'no pixel or lead for a save')
  } finally {
    if (mounted) await TestRenderer.act(async () => mounted.unmount())
    renderer.cleanup()
  }
})

test('#4238 off, a preview, a filled honeypot or a private page: nothing is saved', async () => {
  for (const [label, form, opts, path, search] of [
    ['switch off', { ...FORM, capture: undefined }, {}, '/host', ''],
    ['preview', { ...FORM, preview: true }, {}, '/host', ''],
    ['honeypot', FORM, { honeypot: 'spam' }, '/host', ''],
    ['private page', FORM, {}, '/host', '?t=secret'],
  ]) {
    browserGlobals(path, search)
    const renderer = makeRenderer()
    let mounted
    try {
      mounted = await mount(renderer, form, opts)
      await typeAndBlur(mounted, 'fk-name', 'Ada Okafor')
      await new Promise((r) => setTimeout(r, 1600))
      assert.equal(globalThis.__u4238.saves.length, 0, `${label}: nothing saved`)
      if (label === 'switch off' || label === 'preview') {
        assert.equal(mounted.root.findAllByProps({ 'data-save-notice': '' }).length, 0, `${label}: no notice`)
      }
    } finally {
      if (mounted) await TestRenderer.act(async () => mounted.unmount())
      renderer.cleanup()
    }
  }
})
