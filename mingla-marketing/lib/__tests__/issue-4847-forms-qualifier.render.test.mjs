// #4847 U10 (S20, S22.12) — the Forms qualifier block, rendered (components/forms/qualifier-block.tsx).
//
//   U-1  ask mode asks "What do you run?" first, then that ICP's questions, one tap each; the page sends {icp, answers}
//   U-2  picking another ICP clears the answers (they belong to the other rubric)
//   U-3  fixed mode shows its one ICP's questions straight away and sends {answers}
//   U-4  the visitor never sees a grade, a score or points; with no questions yet it says so
//   U-5  the renderer and the contract know the field type (the switch, the error words)
// Hermetic: the real component with react-test-renderer.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import * as TestRenderer from 'react-test-renderer'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'
import { MARKETING } from './issue-4452-ts-loader.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const CHOICES = [
  { icp: 'restaurant_bar', label: 'Restaurant or bar', questions: [
    { key: 'rb_rev', wording: 'Roughly how much do you take in a month?', answers: [{ key: 'a', label: 'A lot' }, { key: 'b', label: 'Some' }, { key: 'c', label: 'Little' }] },
    { key: 'rb_book', wording: 'Do you take bookings today?', answers: [{ key: 'a', label: 'Yes, messy' }, { key: 'b', label: 'Yes, a tool' }, { key: 'c', label: 'No' }] },
  ] },
  { icp: 'event_organizer', label: 'Events', questions: [
    { key: 'eo_size', wording: 'How big is your usual event?', answers: [{ key: 'a', label: '300+' }, { key: 'b', label: '100 to 300' }, { key: 'c', label: 'Under 100' }] },
  ] },
]
function text(m) {
  const walk = (n) => (n == null ? '' : typeof n === 'string' ? n : Array.isArray(n) ? n.map(walk).join(' ') : walk(n.children))
  return walk(m.toJSON()).replace(/\s+/g, ' ').trim()
}
function mount(props) {
  const renderer = tsxRenderer('issue-4847-qualifier-', {})
  const { QualifierBlock } = renderer.load('components/forms/qualifier-block.tsx')
  const sent = []
  let m
  TestRenderer.act(() => { m = TestRenderer.create(renderer.React.createElement(QualifierBlock, { id: 'fk-qualify', fieldKey: 'qualify', onChange: (v) => sent.push(v), ...props })) })
  const tap = (k) => { const b = m.root.findAll((n) => n.props && n.props['data-qualifier-answer'] === k)[0]; assert.ok(b, `button ${k}`); TestRenderer.act(() => b.props.onClick()) }
  return { m, sent, tap, done: () => { m.unmount(); renderer.cleanup?.() } }
}

test('U-1 ask: "What do you run?" first, then that ICP\'s questions; sends {icp, answers}', () => {
  const t = mount({ choices: CHOICES, fixed: false, fixedIcp: null })
  try {
    assert.match(text(t.m), /What do you run\?/)
    assert.doesNotMatch(text(t.m), /Roughly how much/, 'no questions before the ICP')
    t.tap('icp:restaurant_bar')
    assert.match(text(t.m), /Roughly how much do you take in a month\?/)
    t.tap('rb_rev:a'); t.tap('rb_book:b')
    assert.deepEqual(t.sent.at(-1), { icp: 'restaurant_bar', answers: { rb_rev: 'a', rb_book: 'b' } })
  } finally { t.done() }
})

test('U-2 another ICP clears the answers', () => {
  const t = mount({ choices: CHOICES, fixed: false, fixedIcp: null })
  try {
    t.tap('icp:restaurant_bar'); t.tap('rb_rev:a'); t.tap('icp:event_organizer')
    assert.deepEqual(t.sent.at(-1), { icp: 'event_organizer', answers: {} })
    assert.match(text(t.m), /How big is your usual event\?/)
    assert.doesNotMatch(text(t.m), /Roughly how much/)
  } finally { t.done() }
})

test('U-3 fixed: one ICP\'s questions straight away; sends {answers}', () => {
  const t = mount({ choices: [CHOICES[0]], fixed: true, fixedIcp: 'restaurant_bar' })
  try {
    assert.doesNotMatch(text(t.m), /What do you run\?/)
    t.tap('rb_book:c')
    assert.deepEqual(t.sent.at(-1), { answers: { rb_book: 'c' } })
  } finally { t.done() }
})

test('U-4 never a grade, a score or points; no questions yet says so', () => {
  const t = mount({ choices: CHOICES, fixed: false, fixedIcp: null })
  try {
    t.tap('icp:restaurant_bar'); t.tap('rb_rev:a')
    assert.doesNotMatch(text(t.m), /\b(grade|score|points)\b/i)
  } finally { t.done() }
  const e = mount({ choices: [], fixed: false, fixedIcp: null })
  try { assert.match(text(e.m), /These questions are not ready yet\./) } finally { e.done() }
})

test('U-5 the renderer and the contract know the qualifier field', () => {
  const r = fs.readFileSync(path.join(MARKETING, 'components/forms/form-renderer.tsx'), 'utf8')
  assert.match(r, /case 'qualifier': return <QualifierField key=\{f\.key\} \{\.\.\.p\} \/>/)
  const c = fs.readFileSync(path.join(MARKETING, 'lib/forms/contract.ts'), 'utf8')
  assert.match(c, /"social", "date", "consent", "qualifier",/)
  assert.match(c, /"qualifier\.required": "Answer these few questions\."/)
})
