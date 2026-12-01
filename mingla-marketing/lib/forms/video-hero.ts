// #4238 — the video hero on a form's own page, the pure parts (unit tested in
// plain node by stripping types). The settings are design.hero in the form
// definition (videoHeroOf in ./contract checks them); the media are #4636
// library items, served as plain public storage objects from the site-video /
// site-media buckets (never /render/image, #1643).

import type { VideoHero } from './contract'

const LIBRARY_REF = /^m:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

export interface VideoHeroMedia {
  /** The full video (MP4, loaded only when the visitor presses play). */
  video: string
  /** The silent preview loop, or null (then the poster stays still). */
  preview: string | null
  /** The still shown first: the poster photo, else the full video's library poster frame. */
  poster: string
}

function libraryId(ref: string | null): string | null {
  const m = ref ? LIBRARY_REF.exec(ref) : null
  return m?.[1] ?? null
}

/** The public file URLs for a hero, or null when it has no full video. `root` is …/storage/v1/object/public. */
export function videoHeroMedia(h: VideoHero, root: string): VideoHeroMedia | null {
  const video = libraryId(h.video)
  if (h.kind !== 'video' || !video || !root) return null
  const preview = libraryId(h.preview)
  const poster = libraryId(h.poster)
  return {
    video: `${root}/site-video/library/${video}.mp4`,
    preview: preview ? `${root}/site-video/library/${preview}.mp4` : null,
    poster: poster ? `${root}/site-media/library/${poster}.jpg` : `${root}/site-media/library/${video}_poster.jpg`,
  }
}

/** "0:40" from seconds; '' when unknown. */
export function clockLabel(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "Watch: Mingla for restaurants · 0:40" (the title alone falls back to "Watch the video"). */
export function watchLabel(h: VideoHero): string {
  const clock = clockLabel(h.duration_s)
  const title = h.title.trim() ? `Watch: ${h.title.trim()}` : 'Watch the video'
  return clock ? `${title} · ${clock}` : title
}

export type VideoArm = 'video' | 'none'

interface ArmStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Which half this visitor is in. "Everyone" is always the video. "Half" is
 * decided once per visitor and form and kept in this browser, so a returning
 * visitor sees the same page; without storage it is decided per page view.
 */
export function videoArm(formId: string, showTo: VideoHero['show_to'], store: ArmStore | null, random: () => number = Math.random): VideoArm {
  if (showTo !== 'half') return 'video'
  const key = `mingla:video-arm:${formId}`
  try {
    const kept = store?.getItem(key)
    if (kept === 'video' || kept === 'none') return kept
  } catch {
    // storage off: decided for this page view only
  }
  const arm: VideoArm = random() < 0.5 ? 'video' : 'none'
  try { store?.setItem(key, arm) } catch { /* storage off */ }
  return arm
}

/** The visitor's browser signals for the silent preview loop. */
export interface MotionSignals {
  reducedMotion: boolean
  saveData: boolean
  effectiveType: string | null
}

/** The preview loop plays only without reduced motion, without Save-Data and not on 2g. */
export function previewAllowed(s: MotionSignals): boolean {
  if (s.reducedMotion || s.saveData) return false
  return !(s.effectiveType === 'slow-2g' || s.effectiveType === '2g')
}

export const PROGRESS_STEPS = [25, 50, 75, 100] as const
export type ProgressStep = typeof PROGRESS_STEPS[number]

/**
 * The milestones crossed between what was already sent and the current time.
 * 100 counts at 97 % or at the end, so a video that stops a frame early still
 * counts as watched in full. Each milestone is returned once (the caller keeps `sent`).
 */
export function crossedSteps(currentTime: number, duration: number, sent: ReadonlySet<ProgressStep>, ended = false): ProgressStep[] {
  if (!(duration > 0)) return []
  const pct = ended ? 100 : (currentTime / duration) * 100
  return PROGRESS_STEPS.filter((p) => !sent.has(p) && (p === 100 ? pct >= 97 : pct >= p))
}

/** Funnel event name and Meta custom event for each milestone. */
export const STEP_EVENTS: Record<ProgressStep, { funnel: string; meta: 'VideoWatched25' | 'VideoWatched50' | 'VideoWatched75' | 'VideoWatched100' }> = {
  25: { funnel: 'video_progress_25', meta: 'VideoWatched25' },
  50: { funnel: 'video_progress_50', meta: 'VideoWatched50' },
  75: { funnel: 'video_progress_75', meta: 'VideoWatched75' },
  100: { funnel: 'video_progress_100', meta: 'VideoWatched100' },
}

/** The captions as a URL the <track> can load (made in the browser from the form's WebVTT text). */
export function captionsBlobUrl(vtt: string | null, make: (blob: Blob) => string = (b) => URL.createObjectURL(b)): string | null {
  if (!vtt || !vtt.startsWith('WEBVTT')) return null
  return make(new Blob([vtt], { type: 'text/vtt' }))
}
