// #4238 — the video hero on a form's own page.
//
//   VH-1  the contract: design.hero shape (videoHeroOk / videoHeroOf), a bad hero is a photo hero
//   VH-2  media URLs are plain library objects (never /render/image), poster falls back to the clip's frame
//   VH-3  label, sticky split, preview gating (reduced motion, Save-Data, 2g), progress milestones
//   VH-4  the form page key is shared by the form and the video, and rotates after a send
//   VH-5  rendered card: poster first, no full-video request before the tap, preview only after idle
//   VH-6  reduced motion / Save-Data / 2g: never a preview loop
//   VH-7  tap: the player loads, preload none, captions on, video_play once, 25/50/75/100 once each
//   VH-8  the CTA closes the player and focuses the first visible question (never the honeypot); Esc closes
//   VH-9  half of visitors: the kept half is used, the other half sees the photo card; arm on the funnel
//   VH-10 the play icon is dark on the white disc even inside a landing page (whose `button { color: inherit }`
//         outranks .vh-play), no "Preview · no sound" label, and the strong shade + text shadow stay
//
// FAILS-ON-REVERT: rendering the full <video> in the card (or preload="auto" in the player) fails VH-5/VH-7;
// dropping previewAllowed fails VH-6; focusing the first input regardless of tabIndex fails VH-8;
// moving the icon colour back onto .vh-play only, or bringing back the preview pill, fails VH-10.
//
// Run: node --test lib/__tests__/issue-4238-video-hero.implementor.test.mjs (from mingla-marketing).
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { readFileSync } from 'node:fs'
import * as TestRenderer from 'react-test-renderer'
import { loader } from './issue-4452-ts-loader.mjs'
import { tsxRenderer } from './issue-4452-tsx-render.mjs'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
// act exists only in React's development build; prebuild runs this file with NODE_ENV=development
// because Vercel builds with NODE_ENV=production (the #4693 deploy failed on that).
const { act } = TestRenderer
if (typeof act !== 'function') throw new Error('react-test-renderer act is missing: run with NODE_ENV=development')

const lib = loader('issue-4238-video-hero-')
const contract = await lib.load('forms/contract')
const vh = await lib.load('forms/video-hero')
const visit = await lib.load('forms/page-visit')
const design = await lib.load('forms/design')
after(() => lib.cleanup?.())

const VIDEO = 'm:11111111-2222-4333-8444-555555555555'
const LOOP = 'm:11111111-2222-4333-8444-666666666666'
const PHOTO = 'm:11111111-2222-4333-8444-777777777777'
const ROOT = 'https://gqnoajqerqhnvulmnyvv.supabase.co/storage/v1/object/public'
const HERO = {
  kind: 'video', video: VIDEO, preview: LOOP, poster: null, duration_s: 40.4, title: 'Mingla for restaurants',
  captions: 'WEBVTT\n\n00:00.000 --> 00:02.000\nThursday is quiet.\n', cta: 'Book a free demo', show_to: 'all',
}

test('VH-1 the contract checks design.hero; a bad hero falls back to a photo hero', () => {
  assert.equal(contract.videoHeroOk(undefined), true)
  assert.equal(contract.videoHeroOk(HERO), true)
  assert.equal(contract.videoHeroOk({ kind: 'video' }), true, 'a draft can be a video hero before the video is chosen')
  for (const bad of [
    'video', { kind: 'gif' }, { autoplay: true }, { video: 'https://example.org/a.mp4' }, { duration_s: 0 }, { duration_s: 61 },
    { title: 'x'.repeat(49) }, { title: '<b>x</b>' }, { cta: 'x'.repeat(25) }, { captions: 'no header' }, { show_to: 'some' },
  ]) assert.equal(contract.videoHeroOk(bad), false, JSON.stringify(bad))
  assert.deepEqual(contract.videoHeroOf({ kind: 'gif' }), contract.VIDEO_HERO_DEFAULTS)
  assert.equal(contract.videoHeroOf({ kind: 'video', cta: '  ' }).cta, 'Book a free demo')
  assert.equal(contract.videoHeroOn(contract.videoHeroOf({ kind: 'video' })), false)
  assert.equal(contract.videoHeroOn(contract.videoHeroOf(HERO)), true)
  const def = { audience: 'creator', fields: [{ key: 'email', type: 'email', label: 'Email', required: true }], ads: { lead_on: false, goal: 'none' }, routing: { card: { on: false } }, design: { hero: { kind: 'gif' } } }
  assert.ok(contract.validateDefinition(def).some((e) => e.path === 'design.hero' && e.code === 'bad_video_hero'))
  // The site's designOf carries the checked hero (the builder's designOf calls the same videoHeroOf).
  assert.deepEqual(design.designOf({ hero: HERO }).hero, HERO)
  assert.equal(design.designOf({}).hero.kind, 'photo')
})

test('VH-2 media are plain library files; the poster falls back to the clip frame', () => {
  const m = vh.videoHeroMedia(HERO, ROOT)
  assert.equal(m.video, `${ROOT}/site-video/library/11111111-2222-4333-8444-555555555555.mp4`)
  assert.equal(m.preview, `${ROOT}/site-video/library/11111111-2222-4333-8444-666666666666.mp4`)
  assert.equal(m.poster, `${ROOT}/site-media/library/11111111-2222-4333-8444-555555555555_poster.jpg`)
  assert.equal(vh.videoHeroMedia({ ...HERO, poster: PHOTO }, ROOT).poster, `${ROOT}/site-media/library/11111111-2222-4333-8444-777777777777.jpg`)
  assert.equal(vh.videoHeroMedia({ ...HERO, preview: null }, ROOT).preview, null)
  assert.equal(vh.videoHeroMedia({ ...HERO, kind: 'photo' }, ROOT), null)
  assert.equal(vh.videoHeroMedia({ ...HERO, video: null }, ROOT), null)
  for (const url of Object.values(m)) assert.ok(!String(url).includes('/render/image'), 'never Image Transformations (#1643)')
})

test('VH-3 label, sticky split, preview gating and milestones', () => {
  assert.equal(vh.watchLabel(HERO), 'Watch: Mingla for restaurants · 0:40')
  assert.equal(vh.watchLabel({ ...HERO, title: '', duration_s: null }), 'Watch the video')
  assert.equal(vh.clockLabel(75), '1:15')
  const store = new Map()
  const s = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  assert.equal(vh.videoArm('f1', 'all', s, () => 0.9), 'video')
  assert.equal(store.size, 0, 'everyone: nothing kept')
  const first = vh.videoArm('f1', 'half', s, () => 0.9)
  assert.equal(first, 'none')
  assert.equal(vh.videoArm('f1', 'half', s, () => 0.1), 'none', 'the same visitor keeps their half')
  assert.equal(vh.videoArm('f2', 'half', s, () => 0.1), 'video')
  assert.equal(vh.videoArm('f3', 'half', { getItem() { throw new Error('off') }, setItem() { throw new Error('off') } }, () => 0.2), 'video')
  assert.equal(vh.previewAllowed({ reducedMotion: false, saveData: false, effectiveType: '4g' }), true)
  assert.equal(vh.previewAllowed({ reducedMotion: true, saveData: false, effectiveType: '4g' }), false)
  assert.equal(vh.previewAllowed({ reducedMotion: false, saveData: true, effectiveType: '4g' }), false)
  assert.equal(vh.previewAllowed({ reducedMotion: false, saveData: false, effectiveType: '2g' }), false)
  assert.equal(vh.previewAllowed({ reducedMotion: false, saveData: false, effectiveType: 'slow-2g' }), false)
  const sent = new Set()
  assert.deepEqual(vh.crossedSteps(31, 40, sent), [25, 50, 75])
  for (const p of [25, 50, 75]) sent.add(p)
  assert.deepEqual(vh.crossedSteps(32, 40, sent), [])
  assert.deepEqual(vh.crossedSteps(39, 40, sent), [100], '97% counts as the whole video')
  assert.deepEqual(vh.crossedSteps(1, 40, new Set(), true), [25, 50, 75, 100])
  assert.deepEqual(vh.crossedSteps(1, NaN, new Set()), [])
})

test('VH-4 one key per form page view, new after a send', () => {
  let n = 0
  const mint = () => `k${++n}`
  const a = visit.formPageKey('form-a', mint)
  assert.equal(visit.formPageKey('form-a', mint), a)
  assert.notEqual(visit.formPageKey('form-b', mint), a)
  visit.rotateFormPageKey('form-a')
  assert.notEqual(visit.formPageKey('form-a', mint), a)
})

// ---------------------------------------------------------------------------
// Rendered card and player (real components, browser stubs)
// ---------------------------------------------------------------------------
const STUBS = {
  '@/lib/forms/submit': 'globalThis.__track = []; module.exports = { trackFunnel(event, input) { globalThis.__track.push({ event, ...input }) } }',
  '@/lib/marketing-pixels': 'globalThis.__meta = []; module.exports = { fireMarketingVideo(name, props) { globalThis.__meta.push([name, props]) } }',
  'react-dom': 'module.exports = { createPortal: (el) => el }',
}
const r = tsxRenderer('issue-4238-video-card-', { stubs: STUBS })
after(() => r.cleanup())
const { VideoHeroCard } = r.load('components/forms/video-hero-card.tsx')
// The card imports the player only on the tap (a dynamic import); emit it beside the card.
r.load('components/forms/video-hero-player.tsx')
const React = r.React

function memoryStorage(seed = {}) {
  const m = new Map(Object.entries(seed))
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }
}

/** window / document / navigator / IntersectionObserver enough for the card and the player. */
function browser({ reduced = false, saveData = false, effectiveType = '4g', storage = memoryStorage(), fields = [] } = {}) {
  const docListeners = new Map()
  const observers = []
  globalThis.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; observers.push(this) }
    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'navigator', { value: { connection: { saveData, effectiveType } }, configurable: true, writable: true })
  globalThis.window = {
    localStorage: storage,
    matchMedia: (q) => ({ matches: reduced && q.includes('reduce'), addEventListener() {}, removeEventListener() {} }),
    requestIdleCallback: (cb) => { cb(); return 1 },
    cancelIdleCallback() {},
  }
  globalThis.requestAnimationFrame = (cb) => { cb(); return 1 }
  const form = {
    querySelectorAll: () => fields,
  }
  globalThis.document = {
    body: { style: {} },
    activeElement: null,
    addEventListener: (t, h) => docListeners.set(t, h),
    removeEventListener: (t) => docListeners.delete(t),
    querySelector: (sel) => (sel === '.ap-card form' ? form : null),
  }
  globalThis.URL.createObjectURL = () => 'blob:captions'
  globalThis.URL.revokeObjectURL = () => {}
  return { docListeners, observers }
}

function field(name, { tabIndex = 0, visible = true } = {}) {
  return {
    name, tabIndex, disabled: false, focused: false, scrolled: false,
    closest: () => null,
    getClientRects: () => (visible ? [{}] : []),
    focus() { this.focused = true },
    scrollIntoView() { this.scrolled = true },
  }
}

const MEDIA = vh.videoHeroMedia(HERO, ROOT)

async function mount(props = {}) {
  globalThis.__track = []
  globalThis.__meta = []
  const videoMock = { currentTime: 0, duration: 40, textTracks: [{ mode: 'disabled' }], play: () => Promise.resolve(), pause() {} }
  let tree
  await act(async () => {
    tree = TestRenderer.create(
      React.createElement(VideoHeroCard, {
        formId: '42380000-0000-4000-8000-000000000001', formKey: 'harmattan-club-demo', hero: HERO, media: MEDIA,
        head: 'Be the place people', em: 'choose tonight.', ...props,
      }),
      { createNodeMock: (el) => (el.type === 'video' ? videoMock : { querySelector: () => ({ focus() { globalThis.__focusedClose = true } }), querySelectorAll: () => [], focus() {} }) },
    )
  })
  return { tree, videoMock }
}

const srcs = (tree) => tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props.src === 'string').map((n) => n.props.src)

test('VH-5 poster first, no full video before the tap, preview loop only after idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  browser()
  const { tree } = await mount()
  const img = tree.root.findByType('img')
  assert.equal(img.props.src, MEDIA.poster)
  const play = tree.root.find((n) => n.props['data-video-play'] === '')
  assert.equal(play.type, 'button')
  assert.match(play.props['aria-label'], /Play the video \(0:40\): Mingla for restaurants/)
  assert.ok(JSON.stringify(tree.toJSON()).includes('Watch: Mingla for restaurants · 0:40'))
  assert.ok(!srcs(tree).includes(MEDIA.video), 'the full video is never requested before the tap')
  assert.equal(tree.root.findAll((n) => n.props['data-video-preview'] === '').length, 0, 'no preview before idle')
  assert.deepEqual(globalThis.__track.map((e) => [e.event, e.props?.arm, e.visitId.length > 0, e.placement]), [['video_assigned', 'video', true, 'form_page']])
  await act(async () => { t.mock.timers.tick(1300) })
  const loop = tree.root.find((n) => n.props['data-video-preview'] === '')
  assert.equal(loop.props.src, MEDIA.preview)
  assert.equal(loop.props.muted, true)
  assert.equal(loop.props.loop, true)
  assert.equal(loop.props.playsInline, true)
  assert.ok(!srcs(tree).includes(MEDIA.video))
  tree.unmount()
})

for (const [name, opts] of [['reduced motion', { reduced: true }], ['Save-Data', { saveData: true }], ['2g', { effectiveType: '2g' }]]) {
  test(`VH-6 ${name}: the preview loop never plays`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    browser(opts)
    const { tree } = await mount()
    await act(async () => { t.mock.timers.tick(5000) })
    assert.equal(tree.root.findAll((n) => n.props['data-video-preview'] === '').length, 0)
    assert.equal(tree.root.findByType('img').props.src, MEDIA.poster)
    tree.unmount()
  })
}

test('VH-7 the tap loads the player: preload none, captions on, play and milestones once', async () => {
  browser()
  const { tree, videoMock } = await mount()
  const play = tree.root.find((n) => n.props['data-video-play'] === '')
  await act(async () => { await play.props.onClick() })
  const full = tree.root.find((n) => n.props['data-video-full'] === '')
  assert.equal(full.props.src, MEDIA.video)
  assert.equal(full.props.preload, 'none')
  assert.equal(full.props.controls, true)
  const track = full.findByType('track')
  assert.equal(track.props.kind, 'captions')
  assert.equal(track.props.default, true)
  full.props.onLoadedMetadata({ currentTarget: videoMock })
  assert.equal(videoMock.textTracks[0].mode, 'showing')
  const dialog = tree.root.find((n) => n.props.role === 'dialog')
  assert.equal(globalThis.__focusedClose, true, 'focus moves into the player')
  assert.equal(dialog.props['aria-modal'], 'true')
  await act(async () => { full.props.onPlay(); full.props.onPlay() })
  videoMock.currentTime = 31
  await act(async () => { full.props.onTimeUpdate(); full.props.onTimeUpdate() })
  await act(async () => { full.props.onEnded() })
  const ev = globalThis.__track.map((e) => e.event)
  assert.deepEqual(ev.filter((e) => e !== 'video_assigned'), ['video_play', 'video_progress_25', 'video_progress_50', 'video_progress_75', 'video_progress_100'])
  assert.deepEqual(globalThis.__meta.map(([n]) => n), ['VideoPlay', 'VideoWatched25', 'VideoWatched50', 'VideoWatched75', 'VideoWatched100'])
  assert.equal(globalThis.__meta[0][1].form_key, 'harmattan-club-demo')
  assert.ok(tree.root.findAll((n) => n.props['data-video-cta'] === 'end').length === 1, 'the big CTA shows at the end')
  tree.unmount()
})

test('VH-8 the CTA closes the player and focuses the first visible question; Esc closes', async () => {
  const honeypot = field('hp', { tabIndex: -1 })
  const hidden = field('hidden', { visible: false })
  const name = field('name')
  const { docListeners } = browser({ fields: [honeypot, hidden, name] })
  const { tree } = await mount()
  const play = () => tree.root.find((n) => n.props['data-video-play'] === '')
  await act(async () => { await play().props.onClick() })
  await act(async () => { tree.root.find((n) => n.props['data-video-cta'] === 'bar').props.onClick() })
  assert.equal(tree.root.findAll((n) => n.props['data-video-player'] === '').length, 0, 'the player closed')
  assert.equal(name.focused, true)
  assert.equal(name.scrolled, true)
  assert.equal(honeypot.focused, false)
  assert.ok(globalThis.__track.some((e) => e.event === 'video_cta_click'))
  assert.ok(globalThis.__meta.some(([n]) => n === 'VideoCta'))
  await act(async () => { await play().props.onClick() })
  assert.equal(tree.root.findAll((n) => n.props['data-video-player'] === '').length, 1)
  await act(async () => { docListeners.get('keydown')({ key: 'Escape', preventDefault() {} }) })
  assert.equal(tree.root.findAll((n) => n.props['data-video-player'] === '').length, 0, 'Esc closes')
  tree.unmount()
})

test('VH-9 half of visitors: the kept half decides; the other half keeps the photo card (the card draws nothing)', async () => {
  const id = '42380000-0000-4000-8000-000000000001'
  browser({ storage: memoryStorage({ [`mingla:video-arm:${id}`]: 'none' }) })
  const none = await mount({ hero: { ...HERO, show_to: 'half' } })
  assert.equal(none.tree.toJSON(), null)
  assert.equal(none.tree.root.findAll((n) => n.props['data-video-hero'] === '').length, 0)
  assert.deepEqual(globalThis.__track.map((e) => [e.event, e.props.arm, e.props.split]), [['video_assigned', 'none', 'half']])
  none.tree.unmount()
  browser({ storage: memoryStorage({ [`mingla:video-arm:${id}`]: 'video' }) })
  const shown = await mount({ hero: { ...HERO, show_to: 'half' } })
  assert.equal(shown.tree.root.findAll((n) => n.props['data-video-hero'] === '').length, 1)
  assert.deepEqual(globalThis.__track.map((e) => [e.event, e.props.arm]), [['video_assigned', 'video']])
  shown.tree.unmount()
})

test('VH-10 the play icon stays dark on its white disc, no preview label, and the words sit on a strong shade', async (t) => {
  const css = readFileSync(new URL('../../components/forms/video-hero.css', import.meta.url), 'utf8')
  const rule = (sel) => (css.match(new RegExp(`(^|\\n)${sel.replace('.', '\\.')} \\{([^}]*)\\}`)) || [])[2] || ''
  // The colour lives on the disc span: [data-landing] button { color: inherit } (0,1,1) beats .vh-play (0,1,0).
  assert.match(rule('.vh-disc'), /background: #fff;/)
  assert.match(rule('.vh-disc'), /(^|;)\s*color: #111110;/)
  assert.doesNotMatch(css, /vh-pill|vh-dot/)
  assert.match(rule('.vh-shade'), /rgba\(0,0,0,\.94\) 100%/)
  assert.match(rule('.vh-copy'), /text-shadow:/)
  assert.match(rule('.vh-label'), /color: #fff;/)
  const card = readFileSync(new URL('../../components/forms/video-hero-card.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(card, /no sound/i)
  // Rendered: the play triangle draws in the disc's colour and no label appears while the loop plays.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { tree } = await mount({ hero: HERO })
  await act(async () => { t.mock.timers.tick(1300) })
  const loop = tree.root.findAll((n) => n.props['data-video-preview'] === '')
  if (loop.length) await act(async () => { loop[0].props.onPlaying() })
  const text = JSON.stringify(tree.toJSON())
  assert.doesNotMatch(text, /no sound/i)
  assert.match(text, /"fill":"currentColor"/)
  tree.unmount()
})
