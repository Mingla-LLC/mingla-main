// #4640 — render the real form and scheduler components through the approved
// form → embedded calendar → one confirmation journey. This is intentionally
// not a source-regex test: React mounts hooks, handlers are invoked, and the
// tab-scoped refresh state is mounted again.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'
import { MARKETING } from './issue-4452-ts-loader.mjs'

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

function browserGlobals(storage) {
  const locationCalls = []
  globalThis.window = {
    sessionStorage: storage,
    localStorage: memoryStorage(),
    location: { origin: 'https://usemingla.com', assign: (url) => locationCalls.push(url) },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (callback) => { callback(); return 1 },
    cancelAnimationFrame() {},
    setTimeout,
  }
  // [TEST-MOD #4238] the booked nudge's device link reads <html data-platform> after mount.
  globalThis.document = { getElementById: () => null, documentElement: { hasAttribute: () => true, getAttribute: () => 'ios', setAttribute() {} } }
  return locationCalls
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

function renderedText(renderer) {
  const walk = (node) => {
    if (node === null || node === undefined) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(walk).join(' ')
    return walk(node.children)
  }
  return walk(renderer.toJSON()).replace(/\s+/g, ' ').trim()
}

const SITE_PUBLIC_LARGE_EVENTS = {
  id: '4640f100-0000-4000-8000-000000000001',
  key: 'paid-large-events',
  name: 'Large events',
  version: 7,
  audience: 'host',
  fields: [
    { key: 'name', type: 'name', label: 'Your name', required: true },
    { key: 'email', type: 'email', label: 'Work email', required: true },
    { key: 'phone', type: 'phone', label: 'Phone number', required: true },
    { key: 'venue', type: 'short', label: 'What is the event called?', required: true },
    { key: 'pick_one', type: 'single', label: 'How big is your event?', required: true, options: ['1,000+ people'] },
    { key: 'pick_one_2', type: 'single', label: 'How often do you run it?', required: true, options: ['Several times a year'] },
    { key: 'social', type: 'social', label: 'Main social page', required: true },
  ],
  design: { layout: 'page', phone_steps: false },
  own_page: { on: true, slug: 'large-events' },
  ads: { lead_on: true, goal: 'call_booked' },
  // [TEST-MOD #4238] site_public_form now projects the booking default's ICP.
  after_submit: { action: 'book_call', scheduler_key: 'host-demo', icp: 'events' },
}

test('#4640 real-data form send mounts the scheduler in place and restores it after booking', async () => {
  const storage = memoryStorage()
  const locationCalls = browserGlobals(storage)
  globalThis.__issue4640IntegratedBookCalls = 0
  globalThis.__issue4640IntegratedBookInput = null
  const renderer = tsxRenderer('issue-4640-form-render-', {
    source: (rel) => {
      if (rel === 'app/schedule/ScheduleClient.tsx') {
        return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
          .replace("await import('@/lib/booking-handoff')", 'await Promise.resolve(require("@/lib/booking-handoff"))')
      }
      if (rel === 'app/schedule/EmbeddedScheduleClient.tsx') return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
      if (rel === 'app/schedule/EmbeddedScheduleState.tsx') return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
      if (rel === 'components/forms/embedded-schedule-island.tsx') {
        return "export { EmbeddedScheduleClient as EmbeddedScheduleIsland } from '@/app/schedule/EmbeddedScheduleClient'"
      }
      return null
    },
    stubs: {
      '@/lib/forms/submit': `
        module.exports = {
          clearDraft() {}, FAILURE_COPY: {}, readDraft() { return null }, sessionUtm() { return {} },
          submitBody(x) { return x }, trackFunnel() {}, writeDraft() {},
          async postForm() { return { ok: true, submissionId: '4640f100-0000-4000-8000-000000000002', leadEventId: 'lead:4640', deduped: false, goal: 'call_booked', handoffToken: 'secure_issue_4640_handoff_token_1234567890ABCDE', schedulerKey: 'host-demo' } }
        }`,
      '@/components/forms/form-events': 'module.exports = { formEvent() {} }',
      '@/components/marketing/marketing-capture': 'module.exports = { isMarketingAnalyticsOn() { return false }, captureMarketing() {}, captureSearchMeasurement() {} }',
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() {}, fireMarketingGoal() {} }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools() { return Promise.resolve({ ok: false }) } }',
      '@mingla/calendar-web': `const React = require('react'); module.exports = { CalendarInput(p) { return React.createElement('button', { type: 'button', id: p.id }, p.value || '') } }`,
      'next/navigation': `module.exports = { useSearchParams() { return { get() { return null } } } }`,
      'next/link': `const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href }, p.children) } }`,
      '@/components/landing/explorer-handoff': `const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }`,
      '@/lib/booking-call': `
        module.exports = {
          scheduleTokenFrom() { return undefined },
          async fetchBookingSlots() { return { ok: true, durationMinutes: 20, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:20:00.000Z' }] } },
          // [TEST-MOD] #4820: the scheduler reads the whole window through fetchBookingCalendar.
          async fetchBookingCalendar() { return { ok: true, durationMinutes: 20, horizonEnd: null, truncated: false, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:20:00.000Z' }] } },
          async bookCall(input) { globalThis.__issue4640IntegratedBookCalls++; globalThis.__issue4640IntegratedBookInput = input; return { ok: true, event_url: null, meet_url: 'https://meet.google.com/abc-defg-hij', start: input.start, lead_event_id: null, goal_event_id: null, replay: false } }
        }`,
      '@/lib/booking-handoff': `
        module.exports = { async hydrateBookingHandoff(_token, _key, setters) {
          const values = ['Ada Host', 'ada@example.com', '+2348012345678', 'events', 'website', 'https://somethingelse.live', 'Ada Hall', 'https://somethingelse.live', '', '', '']
          values.forEach((value, index) => { if (value) setters[index](value) })
          return { status: 'hydrated', filled: ['name','email','phone','icp','social_platform','social_handle','venue','website'] }
        } }`,
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/lib/forms/utm': 'module.exports = { sessionUtm() { return {} } }',
      '@/lib/page-measurement': 'module.exports = { landingIcp(value) { return value } }',
    },
  })
  let mounted
  try {
    const { FormRenderer } = renderer.load('components/forms/form-renderer.tsx')
    await TestRenderer.act(async () => {
      mounted = TestRenderer.create(renderer.React.createElement(FormRenderer, {
        form: SITE_PUBLIC_LARGE_EVENTS,
        placement: 'form_page',
      }))
      await flush()
    })
    const root = mounted.root
    const change = (id, value) => root.find((node) => typeof node.type === 'string' && node.props.id === id && typeof node.props.onChange === 'function').props.onChange({ target: { value } })
    await TestRenderer.act(async () => {
      change('fk-name', 'Ada Host')
      change('fk-email', 'ada@example.com')
      change('fk-phone', '801 234 5678')
      change('fk-venue', 'Ada Hall')
      root.findAll((node) => node.props.role === 'radio' && node.children.includes('1,000+ people'))[0].props.onClick()
      root.findAll((node) => node.props.role === 'radio' && node.children.includes('Several times a year'))[0].props.onClick()
      root.findAll((node) => node.props.role === 'radio' && node.children.includes('Website'))[0].props.onClick()
      change('fk-social', 'somethingelse.live')
      await flush()
    })
    await TestRenderer.act(async () => {
      root.findByType('form').props.onSubmit({ preventDefault() {} })
      await flush()
    })
    assert.equal(root.findByProps({ 'data-embedded-scheduler': '' }).props['aria-busy'], false)
    assert.equal(locationCalls.length, 0, 'send never navigates or puts the bearer in a URL')
    assert.doesNotMatch(renderedText(mounted), /You’re in|Send application/)
    assert.match(renderedText(mounted), /Pick a time, Ada\./)
    assert.match(renderedText(mounted), /Ada Hall.*Events/)
    assert.doesNotMatch(renderedText(mounted), /Let Ari/, '[TEST-MOD #4238] no nudge before the booking')

    await TestRenderer.act(async () => {
      root.findByProps({ 'data-schedule-slots': '' }).findByType('button').props.onClick()
      await flush()
    })
    await TestRenderer.act(async () => {
      root.findByProps({ 'data-schedule-confirm': '' }).props.onClick()
      await flush()
    })
    assert.match(renderedText(mounted), /You’re booked, Ada\s*\./)
    assert.equal(globalThis.__issue4640IntegratedBookCalls, 1)
    // [TEST-MOD #4238] the in-place confirmation carries the Mingla Host nudge with the form's ICP.
    assert.match(renderedText(mounted), /Get Mingla Host and let Ari set up your next event/)
    assert.match(renderedText(mounted), /Selling tickets in naira, paid out to your bank/)
    assert.doesNotMatch(renderedText(mounted), /Lantern Room/)
    assert.equal(mounted.root.findAll((n) => n.props['data-booked-type'] === 'events').length, 1)
    assert.equal(globalThis.__issue4640IntegratedBookInput.social_platform, 'website')
    assert.equal(globalThis.__issue4640IntegratedBookInput.social_handle, 'https://somethingelse.live')
    assert.equal(globalThis.__issue4640IntegratedBookInput.website, 'https://somethingelse.live')
    assert.equal(JSON.parse(storage.getItem(`mingla:handoff:${SITE_PUBLIC_LARGE_EVENTS.id}`)).booked, true)
    await TestRenderer.act(async () => mounted.unmount())

    await TestRenderer.act(async () => {
      mounted = TestRenderer.create(renderer.React.createElement(FormRenderer, {
        form: SITE_PUBLIC_LARGE_EVENTS,
        placement: 'form_page',
      }))
      await flush()
    })
    assert.match(renderedText(mounted), /You’re booked, Ada\s*\./, 'refresh restores the booked journey without reusing the bearer')
    assert.equal(mounted.root.findAllByType('form').length, 0, 'refresh never returns to the questions')
    assert.equal(globalThis.__issue4640IntegratedBookCalls, 1, 'refresh never books again')
  } finally {
    if (mounted) await TestRenderer.act(async () => mounted.unmount())
    renderer.cleanup()
    delete globalThis.__issue4640IntegratedBookCalls
    delete globalThis.__issue4640IntegratedBookInput
  }
})

test('#4640 canonical embedded scheduler renders prefill, confirmation and A7 refresh', async () => {
  const storage = memoryStorage()
  browserGlobals(storage)
  globalThis.__issue4640BookCalls = 0
  const renderer = tsxRenderer('issue-4640-scheduler-render-', {
    source: (rel) => {
      if (rel === 'app/schedule/ScheduleClient.tsx') {
        return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
          .replace("await import('@/lib/booking-handoff')", 'await Promise.resolve(require("@/lib/booking-handoff"))')
      }
      if (rel === 'app/schedule/EmbeddedScheduleClient.tsx') return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
      if (rel === 'app/schedule/EmbeddedScheduleState.tsx') return fs.readFileSync(path.join(MARKETING, rel), 'utf8')
      return null
    },
    stubs: {
      'next/navigation': `module.exports = { useSearchParams() { return { get() { return null } } } }`,
      'next/link': `const React = require('react'); module.exports = { __esModule: true, default: function Link(p) { return React.createElement('a', { href: p.href }, p.children) } }`,
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {} }',
      '@/components/landing/explorer-handoff': `const React = require('react'); module.exports = { ExplorerHandoffButton(p) { return React.createElement('button', null, p.children) } }`,
      '@/lib/booking-call': `
        module.exports = {
          scheduleTokenFrom() { return undefined },
          async fetchBookingSlots() { return { ok: true, durationMinutes: 20, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:20:00.000Z' }] } },
          // [TEST-MOD] #4820: the scheduler reads the whole window through fetchBookingCalendar.
          async fetchBookingCalendar() { return { ok: true, durationMinutes: 20, horizonEnd: null, truncated: false, slots: [{ start: '2030-01-02T10:00:00.000Z', end: '2030-01-02T10:20:00.000Z' }] } },
          async bookCall(input) { globalThis.__issue4640BookCalls++; return { ok: true, event_url: null, meet_url: 'https://meet.google.com/abc-defg-hij', start: input.start, lead_event_id: null, goal_event_id: null, replay: false } }
        }`,
      '@/lib/booking-handoff': `
        module.exports = { async hydrateBookingHandoff(_token, _key, setters) {
          const values = globalThis.__issue4640HandoffValues || ['Ada Host', 'ada@example.com', '+2348012345678', 'events', 'instagram', '@adahall', 'Ada Hall', '', '', '', '']
          values.forEach((value, index) => { if (value) setters[index](value) })
          return { status: 'hydrated', filled: ['name','email','phone','icp','social_platform','social_handle','venue'] }
        } }`,
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/lib/forms/utm': 'module.exports = { sessionUtm() { return {} } }',
      '@/lib/page-measurement': 'module.exports = { landingIcp(value) { return value } }',
      // [TEST-MOD #4847] the form already answered the questions, so the step goes straight to the times.
      '@/lib/scheduler-qualify': 'module.exports = { qualifyCountry() { return "NG" }, async fetchQualify() { return { ok: true, questions: [], next: { kind: "slots" }, answers: {} } } }',
    },
  })
  let mounted
  const props = {
    embedded: true,
    schedulerKey: 'host-demo',
    handoffToken: 'secure_issue_4640_handoff_token_1234567890ABCDE',
    formSubmissionId: '4640f100-0000-4000-8000-000000000002',
  }
  try {
    const { EmbeddedScheduleClient: ScheduleClient } = renderer.load('app/schedule/EmbeddedScheduleClient.tsx')
    await TestRenderer.act(async () => {
      mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, props))
      await flush()
    })
    assert.match(renderedText(mounted), /Pick a time, Ada\./)
    assert.match(renderedText(mounted), /Ada Hall.*Events/)
    assert.match(renderedText(mounted), /Times in your time zone/)

    await TestRenderer.act(async () => {
      mounted.root.findByProps({ 'data-schedule-slots': '' }).findByType('button').props.onClick()
      await flush()
    })
    await TestRenderer.act(async () => {
      mounted.root.findByProps({ 'data-schedule-confirm': '' }).props.onClick()
      await flush()
    })
    assert.match(renderedText(mounted), /You’re booked, Ada\s*\./)
    assert.match(renderedText(mounted), /Kunle will call/)
    assert.equal(globalThis.__issue4640BookCalls, 1)
    await TestRenderer.act(async () => mounted.unmount())

    await TestRenderer.act(async () => {
      mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, props))
      await flush()
    })
    assert.match(renderedText(mounted), /You’re booked, Ada\s*\./, 'refresh restores A7')
    assert.equal(globalThis.__issue4640BookCalls, 1, 'refresh does not book again')
    await TestRenderer.act(async () => mounted.unmount())

    globalThis.__issue4640HandoffValues = ['Ada Host', 'ada@example.com', '+2348012345678', 'events', 'website', 'javascript:alert(1)', 'Ada Hall', '', '', '', '']
    await TestRenderer.act(async () => {
      mounted = TestRenderer.create(renderer.React.createElement(ScheduleClient, {
        ...props,
        handoffToken: 'secure_issue_4640_invalid_handoff_token_1234567890',
        formSubmissionId: '4640f100-0000-4000-8000-000000000003',
      }))
      await flush()
    })
    await TestRenderer.act(async () => {
      mounted.root.findByProps({ 'data-schedule-slots': '' }).findByType('button').props.onClick()
      await flush()
    })
    await TestRenderer.act(async () => {
      mounted.root.findByProps({ 'data-schedule-confirm': '' }).props.onClick()
      await flush()
    })
    assert.match(renderedText(mounted), /Your details/, 'a hidden validation failure opens the details editor')
    assert.match(renderedText(mounted), /Use a web address, like yourplace.com/, 'the exact problem is visible in plain English')
    assert.equal(globalThis.__issue4640BookCalls, 1, 'invalid hidden data never calls the booking endpoint')
  } finally {
    if (mounted) await TestRenderer.act(async () => mounted.unmount())
    renderer.cleanup()
    delete globalThis.__issue4640BookCalls
    delete globalThis.__issue4640HandoffValues
  }
})
