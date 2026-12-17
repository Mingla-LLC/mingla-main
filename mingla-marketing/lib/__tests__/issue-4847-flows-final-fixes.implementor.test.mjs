// #4847 final test (FAIL, 17 Dec 2026) - the website half of the fixes.
//
//   A-1  P0-2 both link producers open their flow: Admin's "Send a flow" link (mingla-admin flowsModel outreachUrl) and the
//        tool report's follow-on link (growth-tools-report readFollowOn) both go to /apply/<flow key>?t=..., and /apply
//        resolves a served flow by its key (the token stays in the address); a slug still wins; nothing else matches
//   A-2  P0-2 + P1-2 a flow key whose flow is not served opens its coded home page (the old booking page), never a 404
//   S-1  P1-2 the flow pages read the switch from a short-lived read (seconds), and ?flows=off shows the old page
//   S-2  P1-2 when the server refuses a flow, the visitor is sent to the working old page (or asked to reload a moved form)
//   D-1  P1-3 a host or locals flow never falls back to the Creators application words; forms keep their defaults
//   D-2  P1-3 the flow page never shows the flow's internal name (heading and page title)
//   C-1  P2-2 the answer chips never break a word: up to 3 across while a word fits, else fewer
//   L-1  P3 a saved link to usemingla.com opens on the site the visitor is on (relative, same tab); others open as given
//   N-1  P3 a new step's heading clears the sticky nav
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loader } from './issue-4452-ts-loader.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const REPO = path.resolve(ROOT, '..')
const lib = loader('issue-4847-flows-final-')
const address = await lib.load('flows/address')
const model = await lib.load('flows/model')
const design = await lib.load('forms/design')
const admin = await import(pathToFileURL(path.join(REPO, 'mingla-admin/src/lib/flowsModel.js')).href)
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const T = 'Ab_-'.repeat(10) + 'xyz'

const flowForm = (key, extra = {}) => ({
  id: `id-${key}`, key, name: `Internal ${key}`, version: 1, audience: 'host', kind: 'flow', fields: [],
  flow: { schema: 'flow/1', design: {}, entry_points: [], tracking: {}, steps: [{ id: 'about_you', type: 'details', next: 'done' }, { id: 'done', type: 'page', blocks: [] }] },
  ...extra,
})
const content = (forms, formPages = {}) => ({ pages: {}, forms: Object.fromEntries(forms.map((f) => [f.id, f])), form_pages: formPages })

/** The path and query of a link, as the website's router sees it. */
function route(url) {
  const u = new URL(url, 'https://usemingla.com')
  const m = u.pathname.match(/^\/apply\/([^/]+)$/)
  return { slug: m ? decodeURIComponent(m[1]) : null, t: u.searchParams.get('t'), ep: u.searchParams.get('ep'), keys: [...u.searchParams.keys()] }
}

/** The tool report's follow-on link, built by the edge function's own template (growth-tools-report readFollowOn). */
function toolReportUrl(flowKey, token) {
  const src = fs.readFileSync(path.join(REPO, 'supabase/functions/growth-tools-report/index.ts'), 'utf8')
  const m = src.match(/url: (`\/apply\/\$\{encodeURIComponent\(d\.flow_key\)\}\?t=\$\{encodeURIComponent\(d\.token\)\}&ep=tool_report`)/)
  assert.ok(m, 'readFollowOn builds /apply/<flow key>?t=<token>&ep=tool_report')
  return new Function('d', `return ${m[1]}`)({ flow_key: flowKey, token })
}

test('A-1 both link producers open their flow by its key, with the token (and nothing personal) in the address', () => {
  const served = flowForm('book-a-call-website')
  const tool = flowForm('tool-events-followups')
  const own = flowForm('host-night', { slug: 'host-night-page' })
  const c = content([served, tool, own], { 'host-night-page': { form_id: own.id, current_slug: 'host-night-page' } })
  for (const [url, form] of [[admin.outreachUrl('book-a-call-website', T), served], [toolReportUrl('tool-events-followups', T), tool], [admin.outreachUrl('host-night', T), own]]) {
    const r = route(url)
    assert.equal(r.t, T, url)
    assert.deepEqual(r.keys.filter((k) => !['t', 'ep'].includes(k)), [], `URL-1: only the token and the entry point (${url})`)
    assert.deepEqual(address.applyAddress(c, r.slug), { form }, `${url} opens its flow`)
  }
  assert.equal(route(toolReportUrl('tool-events-followups', T)).ep, 'tool_report')
  assert.deepEqual(address.applyAddress(c, 'host-night-page'), { form: own }, 'a page slug still opens its form or flow')
  assert.equal(address.applyAddress(c, 'no-such-thing'), null, 'an unknown address is still the 404')
  const moved = { ...flowForm('old-form'), kind: undefined, flow: undefined }
  assert.equal(address.applyAddress(content([moved]), 'old-form'), null, 'a form that is not served as a flow is not opened by its key')
})

test('A-1 the /apply page renders what the address opens, and its thanks and booked pages follow it', () => {
  // [TEST-MOD #4847 final gate 3 P3-F4-6] was /applyAddress\(await flowPagesContent\(\), slug\)/: the address is still read from
  // the short-lived flow pages content, and only a moved form in its switch-over is read once more past the cache.
  // [TEST-MOD #4847 final gate 4 P2-F5-1] was `now: flowPagesContentNow }`: the fresh read is one form (movedFormNow), only for a
  // page reopened with the switch-over mark.
  assert.match(read('app/apply/[slug]/resolve.ts'), /resolveApplyAddress\(slug, \{ cached: flowPagesContent, now: movedFormNow \}, switchedRequested\(search\)\)/)
  for (const f of ['app/apply/[slug]/page.tsx', 'app/apply/[slug]/thanks/page.tsx', 'app/apply/[slug]/booked/page.tsx']) {
    assert.match(read(f), /if \('page' in r\) redirect\(r\.page\)/, f)
  }
})

test('A-2 a flow key whose flow is not served opens the old booking page (never a 404)', () => {
  const none = content([])
  assert.deepEqual(address.applyAddress(none, 'book-a-call-website'), { page: '/schedule' })
  assert.deepEqual(address.applyAddress(none, 'creators-call'), { page: '/schedule/creators' })
  assert.deepEqual(address.applyAddress(none, 'locals-call'), { page: '/schedule/locals' })
  assert.deepEqual(address.applyAddress(content([flowForm('creators-call')]), 'creators-call'), { form: flowForm('creators-call') }, 'served: the flow itself')
})

test('S-1 the switch reaches the flow pages within seconds; ?flows=off shows the old page', () => {
  const src = read('lib/site-pages/content.ts')
  assert.match(src, /FLOW_PAGES_REVALIDATE_SECONDS = 30\b/)
  assert.match(src, /\['site-public-content-flow-pages-v1'\],\n  \{ tags: \[SITE_PAGES_CACHE_TAG\], revalidate: FLOW_PAGES_REVALIDATE_SECONDS \}/)
  const sched = read('app/schedule/page.tsx')
  assert.match(sched, /flowOffRequested\(searchParams \? await searchParams : null\) \? null : servedFlow\(await flowPagesContent\(\), SCHEDULE_FLOW_KEY\)/)
  assert.match(sched, /<SchedulerBlock \/>/, 'the old page stays as the fallback')
  assert.doesNotMatch(sched, /siteContent\(\)/, 'never the long cache for the switch')
  const prog = read('app/schedule/ProgramCallPage.tsx')
  assert.match(prog, /flowsOff \? null : servedFlow\(await flowPagesContent\(\), PROGRAM_FLOW_KEY\[audience\]\)/)
  assert.match(prog, /<ScheduleClient audience=\{audience\}/, 'the scheduler stays as the fallback')
  for (const f of ['app/schedule/creators/page.tsx', 'app/schedule/locals/page.tsx']) assert.match(read(f), /flowsOff=\{flowsOff\}/, f)
  assert.equal(address.flowOffRequested({ flows: 'off' }), true)
  assert.equal(address.flowOffRequested({ flows: ['off'] }), true)
  assert.equal(address.flowOffRequested({ flows: 'on' }), false)
  assert.equal(address.flowOffRequested(null), false)
  assert.equal(address.SCHEDULE_FLOW_KEY, 'book-a-call-website')
  assert.deepEqual({ ...address.PROGRAM_FLOW_KEY }, { creator: 'creators-call', local: 'locals-call' })
})

test('S-2 a refused flow sends the visitor to the working old page, never a dead end', () => {
  assert.equal(address.flowClosedFallback('book-a-call-website'), '/schedule?flows=off')
  assert.equal(address.flowClosedFallback('creators-call'), '/schedule/creators?flows=off')
  assert.equal(address.flowClosedFallback('locals-call'), '/schedule/locals?flows=off')
  assert.equal(address.flowClosedFallback('host-night'), null, 'a flow with no old page keeps its message')
  const r = read('components/flows/flow-renderer.tsx')
  // [TEST-MOD #4847 retest P3] before the visitor is sent on, About you is kept for the old page (retest C-1).
  assert.match(r, /if \(o\.kind === 'form_closed' && !preview\) \{\n\s+const to = flowClosedFallback\(form\.key\)\n\s+if \(to\) \{[\s\S]{0,700}?window\.location\.assign\(to\)\n\s+return\n\s+\}\n\s+if \(flow && isMovedForm\(flow\)\) \{ setFailure\(FLOW_FAILURE_COPY\.form_changed\); return \}/)
})

test('D-1 a host or locals flow never falls back to the Creators application words', () => {
  for (const aud of ['host', 'local']) {
    const d = design.designOf({}, aud)
    assert.equal(d.head, '', aud)
    assert.equal(d.em, '', aud)
    assert.equal(d.title, '', aud)
    assert.deepEqual(d.reasons, [], aud)
    assert.doesNotMatch(JSON.stringify(d), /Make with|Paid gigs|Your name on the work|Apply to make/, aud)
  }
  assert.equal(design.designOf({ head: 'Grab 20 minutes', em: 'with Mingla.' }, 'host').head, 'Grab 20 minutes', 'its own words are kept')
  assert.equal(design.designOf({}, 'creator').head, 'Make with', 'a Creators flow keeps the Creators defaults')
  assert.equal(design.designOf({}).head, 'Make with', 'forms are unchanged (parity with the Admin builder)')
  assert.match(read('app/apply/[slug]/flow-page.tsx'), /designOf\(designFor\(flow, entry\), form\.audience\)/)
  assert.match(read('app/apply/[slug]/page.tsx'), /flow\?\.design, form\.audience\) : null/)
  assert.match(read('components/forms/popup-dialog.tsx'), /designOf\(form\.design, isFlowForm\(form as unknown as FlowFormLike\) \? form\.audience : undefined\)/)
})

test('D-2 the flow page never shows the internal name', () => {
  const page = read('app/apply/[slug]/flow-page.tsx')
  assert.doesNotMatch(page, /form\.name/, 'the flow page never reads the internal name')
  assert.match(page, /const heading = own\.h \?\? design\.title/)
  const apply = read('app/apply/[slug]/page.tsx')
  // [TEST-MOD #4847 retest P3] a moved form's own words come before the flow design title (retest M-3).
  assert.match(apply, /title: words \|\| movedWords\?\.h \|\| \(flow \? designOf\(flow\.design, r\.form\.audience\)\.title \|\| undefined : r\.form\.name\)/)
})

test('C-1 answer chips: up to 3 across while a word fits, a word never breaks', () => {
  const css = read('components/flows/flows.css')
  const grid = css.match(/\.fl-opts \.fk-cards \{([^}]*)\}/)
  assert.ok(grid)
  assert.match(grid[1], /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 128px\), 1fr\)\)/)
  const btn = css.match(/\.fl-opts \.fk-cards button \{([^}]*)\}/)
  assert.ok(btn)
  assert.doesNotMatch(btn[1], /overflow-wrap: anywhere|word-break: break-all/)
  assert.match(btn[1], /overflow-wrap: normal; word-break: normal/)
  // At 375 the card's answer area is about 287 px: 2 chips of 139 px (padding 8 + 8) leave 123 px, wider than the
  // longest one-word answer at 15 px ("Experiences" is about 85 px). Three across would leave 75 px and break it.
  const cols = (w) => Math.max(1, Math.floor((w + 8) / (128 + 8)))
  assert.equal(cols(287), 2)
  assert.equal(cols(420), 3)
})

test('L-1 a saved link to usemingla.com opens on this site, in the same tab; any other link opens as given', () => {
  const flow = model.flowOf(flowForm('x'))
  const btn = (link) => model.buttonTarget(flow, { type: 'button', label: 'Go', to: { link } })
  assert.deepEqual(btn('https://usemingla.com/host/get'), { kind: 'link', href: '/host/get', sameSite: true })
  assert.deepEqual(btn('https://www.usemingla.com/host/get?x=1#a'), { kind: 'link', href: '/host/get?x=1#a', sameSite: true })
  assert.deepEqual(btn('https://host.usemingla.com/setup'), { kind: 'link', href: 'https://host.usemingla.com/setup', sameSite: false })
  assert.deepEqual(btn('https://usemingla.com.evil.example/x'), { kind: 'link', href: 'https://usemingla.com.evil.example/x', sameSite: false })
  assert.equal(btn('http://usemingla.com/host/get'), null, 'not https: no button')
  assert.match(read('components/flows/flow-renderer.tsx'), /if \(to\.kind === 'link' && to\.sameSite\) return <a key=\{i\} className="fk-send fl-btn" href=\{to\.href\}>\{label\}<\/a>/)
})

test('N-1 a new step scrolls into view below the sticky nav', () => {
  assert.match(read('components/flows/flows.css'), /\.fl-root \{ display: block; min-width: 0; scroll-margin-top: 110px; \}/)
})
