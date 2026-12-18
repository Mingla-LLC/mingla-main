// #4847 final gate 4 (FAIL, 17 Dec 2026) - the website half of the fixes.
//
//   W-2  P2-F5-1 a plain visit to a moved form makes no fresh read; the switch-over read is one form (site_public_form_now),
//        shared by every request in a 5-second window (20 visits in a window: 1 read), its failure kept for the window,
//        never the whole site's content
//   W-3  the switch-over mark: only ?switched=1 asks for it; the reopened address keeps the link token and entry point and
//        is never reopened twice; forms-submit's 409 use_flow is read as the switch-over
//   W-4  a moved form's Send refused with 409 use_flow reopens the page once with ?switched=1 (no failure line); already
//        reopened, the failure line shows instead (never a loop); a form that was never moved never reopens
//   K-1  P3-F5-6 the Admin builder's preview of a moved host form is drawn in the form's own words (its own page, or a
//        tool follow-up's), never the Creators heading "Apply to make with Mingla"
//
// FAILS-ON-REVERT: restore the 787adb6764 content.ts (no movedFormNow) and W-2 fails; restore its address.ts (a fresh read
// on every moved-form visit) and W-2's plain-visit count and W-3 fail; restore its outcome.ts or form-renderer.tsx and W-4
// fails; restore its forms-kit-entry.tsx (no moved preview) and K-1 fails.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer, TOOL_STUBS } from './issue-4452-tsx-render.mjs'
import { loader } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const lib = loader('issue-4847-flows-final4-')
const address = await lib.load('flows/address')
const outcome = await lib.load('forms/outcome')

const MOVED = { id: '48470000-f4f4-4000-8000-000000000001', key: 'tool-venues-followups', name: 'Free tool follow-ups: Venue grader', version: 3, audience: 'host', moved: true,
  design: {}, fields: [{ key: 'email', type: 'email', label: 'Email', required: true }] }
const FLOW = { ...MOVED, moved: undefined, kind: 'flow', flow: { schema: 'flow/1', steps: [{ id: 'about_you', type: 'details', form_fields: MOVED.fields }] } }
const content = (forms) => ({ pages: {}, forms: Object.fromEntries(forms.map((f) => [f.id, f])), form_pages: {} })

test('W-2 a plain visit to a moved form reads nothing fresh; the switch-over read is one shared row', async () => {
  // The address: a plain visit never asks for the fresh read, however many visits.
  let fresh = 0
  const reads = { cached: async () => content([MOVED]), now: async () => { fresh++; return FLOW } }
  for (let i = 0; i < 20; i++) assert.equal((await address.resolveApplyAddress('tool-venues-followups', reads)).form.moved, true)
  assert.equal(fresh, 0, '20 plain visits: no fresh read')
  assert.equal((await address.resolveApplyAddress('tool-venues-followups', reads, true)).form.kind, 'flow', 'reopened in the switch-over: the flow')
  assert.equal(fresh, 1)
  // The read itself (lib/site-pages/content.ts): one form, shared across requests in a 5-second window.
  const calls = []
  let fail = false
  const r = tsxRenderer('issue-4847-final4-content-', {
    stubs: {
      'next/cache': `globalThis.__store = new Map(); module.exports = { unstable_cache(fn, parts, opts) { (globalThis.__cacheOpts = globalThis.__cacheOpts || {})[parts[0]] = opts; return async (...args) => { const k = JSON.stringify([parts, args]); if (!globalThis.__store.has(k)) globalThis.__store.set(k, await fn(...args)); return globalThis.__store.get(k) } } }`,
    },
  })
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.example.org'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-test-key'
  const realFetch = globalThis.fetch
  const realNow = Date.now
  let clock = 1_800_000_000_000
  Date.now = () => clock
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) })
    if (fail) throw new Error('down')
    return { ok: true, status: 200, json: async () => FLOW }
  }
  try {
    const c = r.load('lib/site-pages/content.ts')
    assert.equal(typeof c.flowPagesContentNow, 'undefined', 'the whole-site uncached read is gone')
    for (let i = 0; i < 20; i++) assert.equal((await c.movedFormNow('tool-venues-followups')).kind, 'flow')
    assert.equal(calls.length, 1, '20 reads in one window: one database read')
    assert.match(calls[0].url, /\/rest\/v1\/rpc\/site_public_form_now$/, 'one form, never site_public_content')
    assert.deepEqual(calls[0].body, { p_key: 'tool-venues-followups' })
    clock += c.MOVED_FORM_NOW_SECONDS * 1000
    await c.movedFormNow('tool-venues-followups')
    assert.equal(calls.length, 2, 'the next window reads once more (never a stale answer)')
    clock += c.MOVED_FORM_NOW_SECONDS * 1000
    fail = true
    assert.equal(await c.movedFormNow('tool-venues-followups'), null, 'a failed read is the cached page')
    for (let i = 0; i < 5; i++) await c.movedFormNow('tool-venues-followups')
    assert.equal(calls.length, 3, 'a failure is kept for its window: errors never buy extra reads')
    assert.equal(await c.movedFormNow(''), null)
    assert.equal(calls.length, 3, 'no key, no read')
    assert.ok(calls.every((x) => !/site_public_content/.test(x.url)))
    assert.ok(globalThis.__cacheOpts['site-public-form-now-v1'].revalidate <= 10, 'its entries are short-lived')
  } finally {
    globalThis.fetch = realFetch
    Date.now = realNow
    r.cleanup()
  }
})

test('W-3 the switch-over mark: asked only by ?switched=1, kept with the link, never twice', () => {
  assert.equal(address.switchedRequested({ switched: '1' }), true)
  assert.equal(address.switchedRequested({ switched: ['1'] }), true)
  for (const s of [null, {}, { switched: 'yes' }, { switched: '0' }, { t: 'x' }]) assert.equal(address.switchedRequested(s), false)
  const T = 'A'.repeat(43)
  assert.equal(address.switchedHref(`https://usemingla.com/apply/tool-venues-followups?t=${T}&ep=tool_report`), `/apply/tool-venues-followups?t=${T}&ep=tool_report&switched=1`)
  assert.equal(address.switchedHref('https://usemingla.com/apply/x?switched=1'), null)
  const replaced = []
  const loc = { href: 'https://usemingla.com/apply/x?ep=own_page', replace: (u) => replaced.push(u) }
  assert.equal(address.reopenAsFlow(loc), true)
  assert.deepEqual(replaced, ['/apply/x?ep=own_page&switched=1'])
  assert.equal(address.reopenAsFlow({ href: 'https://usemingla.com/apply/x?switched=1', replace: (u) => replaced.push(u) }), false)
  assert.equal(replaced.length, 1, 'never a reload loop')
  assert.deepEqual(outcome.outcomeFor(409, { error: 'use_flow' }), { ok: false, kind: 'form_changed', switched: true })
  assert.deepEqual(outcome.outcomeFor(409, { error: 'form_changed' }), { ok: false, kind: 'form_changed' })
})

function setupWindow(href) {
  globalThis.window = globalThis
  const u = new URL(href)
  globalThis.__replaced = []
  globalThis.location = { href, search: u.search, pathname: u.pathname, hash: '', origin: u.origin, assign: () => {}, replace: (x) => globalThis.__replaced.push(x) }
  globalThis.history = { state: null, replaceState() {} }
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1 }
  globalThis.cancelAnimationFrame = () => {}
  const mem = new Map()
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) }
  globalThis.sessionStorage = globalThis.localStorage
  globalThis.document = { getElementById: () => null, referrer: '', documentElement: { hasAttribute: () => true, getAttribute: () => 'ios', setAttribute() {} } }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function flush() { await tick(); await tick(); await tick() }
function text(m) {
  const walk = (node) => (node == null ? '' : typeof node === 'string' ? node : Array.isArray(node) ? node.map(walk).join(' ') : walk(node.children))
  return walk(m.toJSON()).replace(/\s+/g, ' ').trim()
}

async function sendMoved(form, href, reply) {
  setupWindow(href)
  const posts = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    posts.push(String(url))
    return { ok: false, status: reply.status, json: async () => reply.body }
  }
  const r = tsxRenderer('issue-4847-final4-apply-', {
    stubs: {
      ...TOOL_STUBS,
      'next/navigation': 'module.exports = { useRouter() { return { push() {} } }, useSearchParams() { return { get() { return null } } } }',
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() {}, fireMarketingGoal() {} }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
      '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
      '@/components/forms/embedded-schedule-island': "module.exports = { EmbeddedScheduleIsland() { return null } }",
    },
  })
  const { ApplyClient } = r.load('app/apply/[slug]/apply-client.tsx')
  let m
  TestRenderer.act(() => { m = TestRenderer.create(r.React.createElement(ApplyClient, { form, slug: form.key })) })
  try {
    await TestRenderer.act(async () => { await flush() })
    const email = m.root.findAll((n) => n.props && n.props.field && n.props.onValue && n.props.field.key === 'email')[0]
    TestRenderer.act(() => { email.props.onValue('email', 'tolu@harmattan-f4.org', false) })
    const f = m.root.findAllByType('form')[0]
    await TestRenderer.act(async () => { f.props.onSubmit({ preventDefault() {} }); await flush() })
    return { posts, replaced: globalThis.__replaced, text: text(m) }
  } finally {
    m.unmount()
    globalThis.fetch = realFetch
    r.cleanup()
  }
}

test('W-4 a moved form refused with use_flow reopens once as the flow; never a loop; a plain form never reopens', async () => {
  const T = 'B'.repeat(43)
  const use = { status: 409, body: { error: 'use_flow' } }
  let x = await sendMoved(MOVED, `https://usemingla.com/apply/tool-venues-followups?t=${T}&ep=tool_report`, use)
  assert.equal(x.posts.filter((u) => u.endsWith('/forms-submit')).length, 1, 'one Send')
  assert.deepEqual(x.replaced, [`/apply/tool-venues-followups?t=${T}&ep=tool_report&switched=1`], 'the page reopens with the mark, the link kept')
  assert.doesNotMatch(x.text, /This form was just updated/, 'no failure line while it reopens')
  x = await sendMoved(MOVED, 'https://usemingla.com/apply/tool-venues-followups?switched=1', use)
  assert.deepEqual(x.replaced, [], 'already reopened: no second reload')
  assert.match(x.text, /This form was just updated\. Check your answers and send again\./)
  x = await sendMoved({ ...MOVED, moved: undefined, key: 'newsletter' }, 'https://usemingla.com/apply/newsletter', use)
  assert.deepEqual(x.replaced, [], 'a form that was never moved never reopens')
  x = await sendMoved(MOVED, 'https://usemingla.com/apply/tool-venues-followups', { status: 409, body: { error: 'form_changed' } })
  assert.deepEqual(x.replaced, [], 'another 409 is not the switch-over')
})

test('K-1 the builder preview of a moved host form is in its own words, never the Creators heading', () => {
  globalThis.document = { getElementById: () => null }
  const r = tsxRenderer('issue-4847-final4-kit-', {
    stubs: {
      ...TOOL_STUBS,
      'react-dom/client': 'module.exports = { createRoot() { return { render() {} } } }',
      '@/lib/marketing-pixels': 'module.exports = { fireMarketingLead() {}, fireMarketingGoal() {} }',
      '@/lib/growth-tools-transport': 'module.exports = { postGrowthTools: async () => null }',
      '@/lib/visitor-region': 'module.exports = { visitorRegion: () => null }',
      '@/lib/marketing-ad-context': 'module.exports = { marketingAdContext() { return null } }',
      '@/components/marketing/marketing-capture': 'module.exports = { captureMarketing() {}, captureSearchMeasurement() {}, isMarketingAnalyticsOn() { return false }, isMarketingAdsOn() { return false } }',
      '@/components/forms/embedded-schedule-island': "module.exports = { EmbeddedScheduleIsland() { return null } }",
    },
  })
  try {
    const { MovedStage } = r.load('components/forms/kit/forms-kit-entry.tsx')
    const html = (form) => r.render(r.React.createElement(MovedStage, { form: { ...form, preview: true }, phone: true, done: false, onDone() {} }))
    const tool = html({ ...MOVED, own_page: {} })
    assert.match(tool, /Want a hand with the next step\?/, 'a tool follow-up says what its follow-on block says')
    assert.doesNotMatch(tool, /Apply to make with Mingla|Make with|Paid gigs/, 'never the Creators words')
    const own = html({ ...MOVED, key: 'host-night-form', own_page: { h: 'Run a night', em: 'with Mingla.', lead: 'Tell us about it.' } })
    assert.match(own, /Run a night/)
    assert.match(own, /Tell us about it\./)
    assert.doesNotMatch(own, /Apply to make with Mingla/)
    assert.doesNotMatch(own, /Free tool follow-ups/, 'never its internal name')
  } finally { r.cleanup() }
})
