// MINGLA-INVARIANT: I-4636-PREVIEW-DRAFT-MEDIA | issue #4636 | the preview's draft render completes the media map for library items picked after the preview token was saved (completeMediaMap before previewBody), so the section is drawn, not skipped.
// Happy: a new library id with a probe answering 'image' resolves with nothing missing.
// Adversarial: non-uuid strings ignored; a null probe leaves it missing; cap of 24; known ids not re-probed;
// a throwing probe leaves it missing; actions.tsx must call completeMediaMap before previewBody.
// Run from mingla-marketing/: node --test lib/__tests__/issue-4636-preview-library-media.implementor.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { loader, MARKETING } from './issue-4452-ts-loader.mjs'

const L = loader('issue-4636-preview-media-')
after(L.cleanup)
const media = await L.load('site-blocks/media')
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('a library id picked after the token was saved is probed and resolves', async () => {
  const content = [{ type: 'hero', content: { image: `m:${uuid(1)}`, clip: `m:${uuid(2)}` } }]
  const probe = async (id) => (id === uuid(1) ? 'image' : 'video')
  const map = await media.completeMediaMap(content, {}, probe)
  const r = media.resolveLibraryRefs(content, map)
  assert.deepEqual(r.missing, [])
  assert.equal(r.value[0].content.image, `mp:${uuid(1)}`)
  assert.equal(r.value[0].content.clip, `mv:${uuid(2)}`)
})

test('adversarial: non-uuid ignored, null probe stays missing, throwing probe stays missing', async () => {
  const calls = []
  const content = { a: 'm:not-a-uuid', b: `m:${uuid(3)}`, c: `m:${uuid(4)}`, d: 'plain' }
  const probe = async (id) => {
    calls.push(id)
    if (id === uuid(4)) throw new Error('network')
    return null
  }
  const map = await media.completeMediaMap(content, {}, probe)
  assert.deepEqual(calls.sort(), [uuid(3), uuid(4)])
  assert.deepEqual(media.resolveLibraryRefs(content, map).missing.sort(), [uuid(3), uuid(4)])
})

test('adversarial: cap of 24 and known entries are not re-probed', async () => {
  const content = Array.from({ length: 40 }, (_, i) => `m:${uuid(i + 10)}`)
  const known = { [uuid(10)]: { kind: 'image', path: 'x' } }
  const calls = []
  const map = await media.completeMediaMap(content, known, async (id) => (calls.push(id), 'image'))
  assert.equal(calls.length, 24)
  assert.ok(!calls.includes(uuid(10)))
  assert.deepEqual(map[uuid(10)], known[uuid(10)])
  assert.equal(Object.keys(map).length, 25)
})

test('actions.tsx completes the media map before previewBody renders', () => {
  const src = fs.readFileSync(path.join(MARKETING, 'app/site-preview/[token]/actions.tsx'), 'utf8')
  const a = src.indexOf('completeMediaMap(')
  const b = src.indexOf('await previewBody(')
  assert.ok(a > 0 && b > a, 'completeMediaMap must be called before previewBody')
  assert.match(src, /value\.media = await completeMediaMap\(/)
  assert.doesNotMatch(src, /render\/image/)
})
