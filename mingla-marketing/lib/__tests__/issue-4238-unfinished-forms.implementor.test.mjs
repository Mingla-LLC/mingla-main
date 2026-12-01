// MINGLA-INVARIANT: I-4238-UNFINISHED-SAVE-FIRST-PARTY | issue #4238 | A usemingla.com form saves unfinished answers only when its published definition has capture.unfinished on, never on a preview or a private-token page or with the honeypot filled, at most once per 1.5 s, and a save never fires an ad pixel or ad event.
//
// #4238 — implementor regression test for "Save unfinished answers" (no install:
// runs the real lib/forms/unfinished.ts and lib/forms/submit.ts through the
// round B type-strip loader in a fake browser):
//   a. the switch: on only for capture.unfinished true and never for a preview;
//   b. private pages (#4273 paths, tool report pages, any `t` token) never save;
//   c. only defined, non-consent answers are sent; the body is action "save"
//      with the submit's key as the session key;
//   d. the debounce: one save 1.5 s after typing stops, a blur saves at once,
//      never twice within 1.5 s, nothing when nothing changed, cancel drops it;
//   e. postSave posts with keepalive to forms-submit, never throws, and no
//      pixel or ad vendor call is made;
//   f. the renderer wires it: the notice copy and Privacy policy link, the
//      Saved tick, the blur flush, the honeypot and private-page guards, and
//      the save path imports no pixel module.
// The React render proof is issue-4238-unfinished-forms.render.test.mjs
// (needs node_modules: node --test lib/__tests__/issue-4238-unfinished-forms.render.test.mjs).
//
// Run from mingla-marketing/ (Node 22.13+):
//   node --test lib/__tests__/issue-4238-unfinished-forms.implementor.test.mjs

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { MARKETING, makeLoader } from './issue-4339-round-b-load.mjs'
import { installFakeBrowser, vendorCalls } from './issue-4238-fake-browser.mjs'

const loader = makeLoader()
after(() => loader.cleanup())

const FIELDS = [
  { key: 'name', type: 'name' },
  { key: 'email', type: 'email' },
  { key: 'phone', type: 'phone' },
  { key: 'venue', type: 'short' },
  { key: 'consent', type: 'consent' },
]

test('a. the switch is on only for capture.unfinished true and never for a preview', async () => {
  const u = await loader.load('lib/forms/unfinished.ts')
  assert.equal(u.unfinishedOn({ capture: { unfinished: true } }), true)
  assert.equal(u.unfinishedOn({ capture: { unfinished: false } }), false)
  assert.equal(u.unfinishedOn({}), false)
  assert.equal(u.unfinishedOn({ capture: { unfinished: true }, preview: true }), false)
})

test('b. a page with a private token never saves', async () => {
  const u = await loader.load('lib/forms/unfinished.ts')
  assert.equal(u.isPrivateFormPage('/host', ''), false)
  assert.equal(u.isPrivateFormPage('/apply/host-demo', '?utm_source=meta'), false)
  assert.equal(u.isPrivateFormPage('/unsubscribe/sms/abc.def', ''), true)
  assert.equal(u.isPrivateFormPage('/tools/menu-check/report', '?id=1'), true)
  assert.equal(u.isPrivateFormPage('/host', '?t=secret'), true)
})

test('c. only defined, non-consent answers; the body is a save with the session key', async () => {
  const u = await loader.load('lib/forms/unfinished.ts')
  const sent = u.unfinishedAnswers(FIELDS, { name: 'Ada', consent: true, hacker: 'x', venue: 'Hall' })
  assert.deepEqual(sent, { name: 'Ada', venue: 'Hall' })
  const body = u.saveBody({
    formId: 'f-1', sessionKey: 'k-1', answers: sent, lastField: 'venue', placement: 'inline', honeypot: '',
    utm: { content: 'video-a' }, ad: { tracking_opt_out: true }, pageUrl: 'https://usemingla.com/host', timeZone: 'Africa/Lagos',
  })
  assert.deepEqual(body, {
    action: 'save', form_id: 'f-1', session_key: 'k-1', answers: { name: 'Ada', venue: 'Hall' }, last_field: 'venue',
    placement: 'inline', page_url: 'https://usemingla.com/host', utm: { content: 'video-a' }, ad: { tracking_opt_out: true },
    time_zone: 'Africa/Lagos', hp: '',
  })
  assert.equal(u.SAVE_NOTICE, 'We save your answers as you type so we can help if you get stuck.')
})

function fakeClock() {
  let t = 0
  let seq = 0
  const timers = new Map()
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + ms, fn }); return id },
    clearTimer: (id) => { timers.delete(id) },
    advance(ms) {
      const end = t + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        timers.delete(due[0])
        t = due[1].at
        due[1].fn()
      }
      t = end
    },
  }
}

test('d. one save 1.5 s after typing stops; a blur saves at once but never twice in 1.5 s', async () => {
  const u = await loader.load('lib/forms/unfinished.ts')
  const clock = fakeClock()
  const sends = []
  const saver = u.createUnfinishedSaver({ send: () => sends.push(clock.now()), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  assert.equal(u.SAVE_DEBOUNCE_MS, 1500)
  // Typing: one keystroke every 200 ms for 1 s, then a pause.
  for (let i = 0; i < 6; i++) { saver.schedule(); clock.advance(200) }
  assert.equal(sends.length, 0, 'nothing while typing')
  clock.advance(1500)
  assert.equal(sends.length, 1, 'one save after typing stops')
  // A blur with nothing new sends nothing.
  saver.flush()
  assert.equal(sends.length, 1)
  // A new answer then an immediate blur: waits out the 1.5 s spacing, then sends once.
  saver.schedule()
  saver.flush()
  assert.equal(sends.length, 1, 'never twice within 1.5 s')
  clock.advance(1500)
  assert.equal(sends.length, 2)
  assert.ok(sends[1] - sends[0] >= 1500)
  // Far from the last save, a blur sends at once.
  clock.advance(5000)
  saver.schedule()
  saver.flush()
  assert.equal(sends.length, 3, 'a blur saves at once')
  // Cancel (the form was sent) drops a pending save.
  saver.schedule()
  saver.cancel()
  clock.advance(10_000)
  assert.equal(sends.length, 3)
  // A throwing send never breaks the form.
  const bad = u.createUnfinishedSaver({ send: () => { throw new Error('x') }, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  bad.schedule()
  assert.doesNotThrow(() => clock.advance(2000))
})

test('e. postSave posts with keepalive, never throws, and calls no pixel', async () => {
  const browser = installFakeBrowser({ url: 'https://usemingla.com/host' })
  const submit = await loader.load('lib/forms/submit.ts')
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ ok: true, saved: true, accepted: ['name'] }), { status: 200 })
  }
  const res = await submit.postSave({ action: 'save', form_id: 'f', session_key: 'k', answers: { name: 'Ada' } })
  assert.deepEqual(res, { ok: true, saved: true, accepted: ['name'] })
  assert.equal(calls.length, 1)
  assert.match(String(calls[0].url), /\/forms-submit$/)
  assert.equal(calls[0].init.keepalive, true)
  assert.equal(JSON.parse(calls[0].init.body).action, 'save')
  globalThis.fetch = async () => { throw new Error('offline') }
  assert.equal(await submit.postSave({ action: 'save' }), null)
  globalThis.fetch = async () => new Response('{}', { status: 500 })
  assert.equal(await submit.postSave({ action: 'save' }), null)
  assert.deepEqual(vendorCalls(browser.window), { fbq: [], snaptr: [], rdt: [], ttq: [] }, 'no pixel call for a save')
  assert.equal(browser.markers().length, 0, 'no pixel script for a save')
})

test('f. the renderer wires the switch, notice, tick, guards, and no pixel on the save path', () => {
  const src = fs.readFileSync(path.join(MARKETING, 'components/forms/form-renderer.tsx'), 'utf8')
  const unfinished = fs.readFileSync(path.join(MARKETING, 'lib/forms/unfinished.ts'), 'utf8')
  assert.match(src, /const saveOn = useMemo\(\(\) => unfinishedOn\(form\), \[form\]\)/)
  assert.match(src, /\{SAVE_NOTICE\} <a href="\/privacy-policy">Privacy policy<\/a>/)
  assert.match(src, /data-saved-tick=""[\s\S]{0,400}Saved/)
  assert.match(src, /onBlur=\{saveOn \? \(\) => saver\.current\?\.flush\(\) : undefined\}/)
  assert.match(src, /if \(\(honeypot\.current\?\.value \?\? ''\) !== ''\) return/)
  assert.match(src, /if \(isPrivateFormPage\(window\.location\.pathname, window\.location\.search\)\) return/)
  assert.match(src, /idem\.current/, 'the session key is the submit idempotency key')
  // The save path (the saver's send) calls no pixel or lead function.
  const send = src.slice(src.indexOf('const s = createUnfinishedSaver({'), src.indexOf('saver.current = s'))
  assert.ok(send.length > 100)
  assert.doesNotMatch(send, /fireMarketing|fbq|ttq|snaptr|rdt|formEvent|trackFunnel/)
  assert.doesNotMatch(unfinished, /from '@\/lib\/marketing-pixels'|import\(|fbq|ttq|snaptr|rdt/)
  // The contract mirrors accept the switch.
  for (const rel of ['lib/forms/contract.ts', '../supabase/functions/_shared/formsContract.ts']) {
    assert.match(fs.readFileSync(path.join(MARKETING, rel), 'utf8'), /push\("capture", "bad_capture"\)/)
  }
})
