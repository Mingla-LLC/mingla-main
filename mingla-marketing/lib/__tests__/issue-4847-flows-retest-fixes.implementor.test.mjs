// #4847 retest 1 (FAIL, 17 Dec 2026) - the website half of the fixes.
//
//   B-1  P1-C the flow renderer is its own chunk: /schedule, /schedule/creators, /schedule/locals and /apply/<slug>
//        load it through components/flows/lazy.tsx (next/dynamic), never by a static import (the #4339 budget)
//   F-1  P1-D the tool report's follow-on block carries the report's scope and section frame (.rp .rsec), and
//        Continue is the tools' one-line solid button (.tp-go)
//   M-1  P1-E a moved form's fields show the link's masked details (and the name is then not asked), never as values
//   M-2  P1-E a moved form shows the "From your link" line with Not you?
//   M-3  P1-E a moved form's words: its own page words, its design title, a tool follow-up's follow-on words, never
//        its internal name; the page and its tab title use them
//   E-1  P3 an empty look (no photo, words or reasons) is left out and the card stands alone
//   C-1  P3 a flow refused for Flows-off carries About you to the old page in this tab, once, for ten minutes
//   L-2  link handling hardened (siteRelative always returns one leading slash)
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loader } from './issue-4452-ts-loader.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const lib = loader('issue-4847-flows-retest-')
const model = await lib.load('flows/model')
const prefill = await lib.load('flows/prefill')
const carry = await lib.load('flows/carry')
const design = await lib.load('forms/design')
const address = await lib.load('flows/address')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('B-1 the flow pages load the flow renderer as its own chunk', () => {
  const lazy = read('components/flows/lazy.tsx')
  assert.match(lazy, /^'use client'/)
  // TEST-MOD (retest 2 P3-4): the chunks are still next/dynamic; the exported pages wrap them in the early-tap holder
  // (lib/flows/early-submit), asserted in the retest 2 suite (E-1b).
  assert.match(lazy, /const FlowOwnPageChunk = dynamic\(\(\) => import\('@\/app\/apply\/\[slug\]\/flow-page'\)/)
  assert.match(lazy, /const MovedFormClientChunk = dynamic\(\(\) => import\('@\/app\/apply\/\[slug\]\/moved-form-client'\)/)
  assert.match(lazy, /export function LazyFlowOwnPage\(/)
  assert.match(lazy, /export function LazyMovedFormClient\(/)
  for (const p of ['app/schedule/page.tsx', 'app/schedule/ProgramCallPage.tsx', 'app/apply/[slug]/page.tsx']) {
    const src = read(p)
    assert.doesNotMatch(src, /from '(?:@\/app\/apply\/\[slug\]|\.)\/flow-page'/, `${p} imports the flow page statically`)
    assert.doesNotMatch(src, /from '(?:@\/app\/apply\/\[slug\]|\.)\/moved-form-client'/, `${p} imports the moved form statically`)
    assert.doesNotMatch(src, /from '@\/components\/flows\/flow-renderer'/, `${p} imports the renderer statically`)
    assert.match(src, /from '@\/components\/flows\/lazy'/, `${p} uses the lazy flow page`)
  }
})

test('F-1 the follow-on block is styled as part of the report, with a solid one-line Continue', () => {
  const src = read('app/tools/_template/ToolFollowOn.tsx')
  assert.match(src, /<section className="rp" data-tool-follow-on="">\s*<div className="rsec"/)
  assert.match(src, /<button type="button" className="tp-go" [^\n]*style=\{\{ whiteSpace: 'nowrap' \}\}>/)
  assert.doesNotMatch(src, /className="a1"/, 'the action bar button is only styled inside that bar')
  const css = read('app/tools/_template/tools.css')
  assert.match(css, /\.rp \.offer \{/)
  assert.match(css, /@media \(max-width: 760px\) \{[\s\S]*?\.rp \.rsec \{ padding: 20px 16px; \}/, 'side padding at phone width')
})

const CARD = { kind: 'outreach', masked: { name: 'Tolu B.', phone: '+234 ••• 4418', email: 't•••@harmattan.club' }, source_label: 'From your link' }
const FIELDS = [
  { key: 'full_name', type: 'name', label: 'Your name', required: true },
  { key: 'email', type: 'email', label: 'Email', required: true },
  { key: 'whatsapp', type: 'phone', label: 'WhatsApp', required: true },
  { key: 'venue', type: 'short', label: 'Venue', required: true },
]

test('M-1 a moved form shows the link\'s masked details on its own fields, never as values', () => {
  const out = prefill.movedFieldsWithPrefill(FIELDS, CARD)
  assert.deepEqual(out[0], { ...FIELDS[0], placeholder: 'Tolu B.', required: false })
  assert.deepEqual(out[1], { ...FIELDS[1], placeholder: 't•••@harmattan.club', help: 'On your link: t•••@harmattan.club. Type it to confirm.' })
  assert.deepEqual(out[2], { ...FIELDS[2], help: 'On your link: +234 ••• 4418. Type it to confirm.' })
  assert.deepEqual(out[3], FIELDS[3])
  for (const f of out) assert.equal('value' in f || 'default' in f, false)
  assert.deepEqual(prefill.movedFieldsWithPrefill(FIELDS, null), FIELDS, 'no card: the fields as they are')
  assert.notEqual(prefill.movedFieldsWithPrefill(FIELDS, null), FIELDS, 'a copy, never the form\'s own array')
})

test('M-2 a moved form shows "From your link" with Not you?, and its fields carry the card', () => {
  const src = read('components/flows/flow-renderer.tsx')
  const moved = src.slice(src.indexOf('const moved = movedFormStep(step)'), src.indexOf("} else if (step.type === 'page' && fromForm"))
  assert.match(moved, /fields: movedFieldsWithPrefill\(moved\.form_fields as unknown as RendererForm\['fields'\], card\)/)
  assert.match(moved, /\{card \? \(\s*<p className="fl-from" role="status">\s*<span className="fl-chip" data-prefill-chip="">✓ \{card\.source_label\}<\/span>\{' '\}\s*<button type="button" className="fk-link" data-not-you="" onClick=\{notYou\}>Not you\?<\/button>/)
})

test('M-3 a moved form is titled by its own words, never its internal name', () => {
  const tool = { key: 'tool-venues-followups', name: 'Free tool follow-ups: Venue grader' }
  assert.deepEqual(model.movedFormWords(tool, ''), { h: 'Want a hand with the next step?', em: null, lead: 'Answer a few quick questions and we will show you what to do next.' })
  assert.deepEqual(model.movedFormWords({ ...tool, own_page: { h: 'Grow your venue', em: 'faster', lead: 'Two minutes.' } }, ''), { h: 'Grow your venue', em: 'faster', lead: 'Two minutes.' })
  assert.deepEqual(model.movedFormWords({ key: 'host-demo-x', name: 'Internal' }, 'Book a demo'), { h: 'Book a demo', em: null, lead: null })
  assert.deepEqual(model.movedFormWords({ key: 'host-demo-x', name: 'Internal' }, '  '), { h: null, em: null, lead: null })
  assert.deepEqual(model.movedFormWords({ key: 'tool-venues-followups-x', name: 'n' }, ''), { h: null, em: null, lead: null }, 'only the four tool keys')
  const page = read('app/apply/[slug]/page.tsx')
  // [TEST-MOD #4847 final gate 3 P3-F4-6] was `moved ?`: ownWords is moved, or a moved form still served as the form.
  assert.match(page, /const design = designOf\(form\.design, ownWords \? form\.audience : undefined\)/)
  assert.match(page, /const words = ownWords \? movedFormWords\(form, design\.title\) : \{ h: own\.h \?\? form\.name/)
  assert.match(page, /title: words \|\| movedWords\?\.h \|\|/)
  assert.doesNotMatch(page, /\{own\.h \?\? form\.name\} \{own\.em/, 'the moved branch no longer prints the internal name')
})

test('E-1 an empty look is left out and the card stands alone', () => {
  const base = design.designOf({}, 'host')
  assert.equal(design.lookIsEmpty(base), true, 'a host design with no words borrows nothing')
  assert.equal(design.lookIsEmpty({ ...base, head: 'Hello' }), false)
  assert.equal(design.lookIsEmpty({ ...base, photo_url: 'https://usemingla.com/a.jpg' }), false)
  assert.equal(design.lookIsEmpty({ ...base, reasons: ['', 'One', ''] }), false)
  assert.equal(design.lookIsEmpty(design.designOf({}, 'creator')), false, 'a creator form keeps its default look')
  for (const p of ['app/apply/[slug]/flow-page.tsx', 'app/apply/[slug]/page.tsx']) {
    const src = read(p)
    assert.match(src, /data-no-look=\{noLook \? '' : undefined\}/, p)
    assert.match(src, /\{noLook \? null : \(/, p)
  }
  assert.match(read('components/forms/forms.css'), /\.ap-grid\[data-no-look\] \{ grid-template-columns: minmax\(0, 640px\); justify-content: center; \}/)
})

function memStore() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }
}

test('C-1 About you goes with a visitor sent to the old page, in this tab, once, for ten minutes', () => {
  const s = memStore()
  carry.keepFlowsOffCarry(s, { name: ' Ada Okafor ', email: 'ada@harmattan.club', phone: '+2348030000101', business: 'Harmattan Club' }, 1000)
  assert.deepEqual(carry.takeFlowsOffCarry(s, 2000), { name: 'Ada Okafor', email: 'ada@harmattan.club', phone: '+2348030000101', business: 'Harmattan Club' })
  assert.equal(carry.takeFlowsOffCarry(s, 2000), null, 'read once')
  carry.keepFlowsOffCarry(s, { email: 'ada@harmattan.club' }, 0)
  assert.equal(carry.takeFlowsOffCarry(s, 10 * 60 * 1000 + 1), null, 'stale after ten minutes')
  assert.equal(s.m.size, 0, 'removed even when stale')
  carry.keepFlowsOffCarry(s, {}, 0)
  assert.equal(s.m.size, 0, 'nothing to carry: nothing kept')
  s.setItem(carry.FLOWS_OFF_CARRY_KEY, 'not json')
  assert.equal(carry.takeFlowsOffCarry(s, 0), null)
  assert.equal(carry.takeFlowsOffCarry(null, 0), null)
  const thrower = { getItem() { throw new Error('off') }, setItem() { throw new Error('off') }, removeItem() {} }
  carry.keepFlowsOffCarry(thrower, { email: 'a@b.co' }, 0)
  assert.equal(carry.takeFlowsOffCarry(thrower, 0), null)
  const renderer = read('components/flows/flow-renderer.tsx')
  assert.match(renderer, /if \(to\) \{[\s\S]{0,600}keepFlowsOffCarry\(store, \{[\s\S]{0,300}\}, Date\.now\(\)\)\s*window\.location\.assign\(to\)/)
  assert.match(renderer, /if \(!o\.ok\) \{ fail\(o, extra\); return \}/)
  const sched = read('app/schedule/ScheduleClient.tsx')
  assert.match(sched, /if \(params\.get\('flows'\) !== 'off'\) return[\s\S]{0,200}takeFlowsOffCarry\(store, Date\.now\(\)\)/)
  assert.doesNotMatch(read('lib/flows/carry.ts'), /location|URLSearchParams/, 'never in the address')
})

test('L-2 link handling hardened', () => {
  assert.equal(model.siteRelative('https://usemingla.com//evil.example'), '/evil.example')
  assert.equal(model.siteRelative('https://usemingla.com///evil.example/x?y=1#z'), '/evil.example/x?y=1#z')
  assert.equal(model.siteRelative('https://usemingla.com/\\evil.example'), '/evil.example')
  assert.equal(model.siteRelative('https://usemingla.com/%2F%2Fevil.example'), '/%2F%2Fevil.example')
  assert.equal(model.siteRelative('https://usemingla.com/host/get'), '/host/get')
  assert.equal(model.siteRelative('https://usemingla.com'), '/')
  for (const href of ['https://usemingla.com//evil.example', 'https://usemingla.com/\\/evil.example', 'https://www.usemingla.com////a']) {
    const out = model.siteRelative(href)
    assert.ok(out.startsWith('/') && !out.startsWith('//') && !out.startsWith('/\\'), `${href} -> ${out}`)
  }
})

test('B-2 the flow home pages are keyed by the program flow keys, with no minified ".local" read in the built output', () => {
  assert.deepEqual({ ...address.FLOW_HOME_PAGES }, {
    [address.SCHEDULE_FLOW_KEY]: '/schedule',
    [address.PROGRAM_FLOW_KEY.creator]: '/schedule/creators',
    [address.PROGRAM_FLOW_KEY.local]: '/schedule/locals',
  })
  assert.doesNotMatch(read('lib/flows/address.ts'), /PROGRAM_FLOW_KEY\.local\]/)
})
