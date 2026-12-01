'use client'
// #4238 — the video hero card on a form's own page (/apply/<slug>), set in the
// Forms builder (Design › Hero › Video). Same box as the photo card, so nothing
// moves: the poster shows first; once the page is idle (and only without
// reduced motion, Save-Data or 2g) the silent preview loop plays inline and
// pauses out of view. The play button opens the full video with sound in a
// player that is loaded only on that press (preload none until then).
//
// It covers the photo card, which stays underneath: "Half of visitors (test)"
// keeps each visitor in one half, and the other half sees the photo card
// exactly as before (this card then draws nothing). Every video event goes through the
// forms funnel (analytics choice only) with the form's own page key as the
// visit id, so Admin can join it to the send and the booked call.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { VideoHero } from '@/lib/forms/contract'
import { formPageKey } from '@/lib/forms/page-visit'
import { trackFunnel } from '@/lib/forms/submit'
import { type VideoArm, type VideoHeroMedia, clockLabel, previewAllowed, videoArm, watchLabel } from '@/lib/forms/video-hero'
import { fireMarketingVideo } from '@/lib/marketing-pixels'
import './video-hero.css'

type PlayerModule = typeof import('./video-hero-player')

export interface VideoHeroCardProps {
  formId: string
  formKey: string
  hero: VideoHero
  media: VideoHeroMedia
  head: string
  em: string
}

function motionSignals() {
  const nav = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  return {
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    saveData: nav.connection?.saveData === true,
    effectiveType: nav.connection?.effectiveType ?? null,
  }
}

function whenIdle(run: () => void): () => void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
  let idleId: number | null = null
  const t = setTimeout(() => {
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(run, { timeout: 3000 })
    else run()
  }, 1200)
  return () => {
    clearTimeout(t)
    if (idleId !== null) w.cancelIdleCallback?.(idleId)
  }
}

export function VideoHeroCard({ formId, formKey, hero, media, head, em }: VideoHeroCardProps) {
  const [arm, setArm] = useState<VideoArm | null>(hero.show_to === 'half' ? null : 'video')
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [Player, setPlayer] = useState<PlayerModule['VideoHeroPlayer'] | null>(null)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const cardRef = useRef<HTMLDivElement>(null)
  const loopRef = useRef<HTMLVideoElement>(null)
  const playRef = useRef<HTMLButtonElement>(null)
  const track = useCallback((event: string, props?: Record<string, string | number | boolean>) => {
    trackFunnel(event, { formId, visitId: formPageKey(formId), placement: 'form_page', props })
  }, [formId])

  // Which half, once per page view, recorded on the funnel.
  useEffect(() => {
    let store: Storage | null = null
    try { store = window.localStorage } catch { store = null }
    const a = videoArm(formId, hero.show_to, store)
    setArm(a)
    track('video_assigned', { arm: a, split: hero.show_to })
  }, [formId, hero.show_to, track])

  // "Saw the card": at least half of it in view for one second, once.
  useEffect(() => {
    const el = cardRef.current
    if (arm !== 'video' || !el || typeof IntersectionObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | null = null
    const io = new IntersectionObserver(([e]) => {
      if (e.intersectionRatio >= 0.5) {
        timer = timer ?? setTimeout(() => { track('video_preview_seen'); io.disconnect() }, 1000)
      } else if (timer) { clearTimeout(timer); timer = null }
    }, { threshold: [0, 0.5, 1] })
    io.observe(el)
    return () => { io.disconnect(); if (timer) clearTimeout(timer) }
  }, [arm, track])

  // The silent preview loop: only after idle, only when the visitor's settings allow it.
  useEffect(() => {
    if (arm !== 'video' || !media.preview || !previewAllowed(motionSignals())) return
    return whenIdle(() => setPreviewSrc(media.preview))
  }, [arm, media.preview])

  // Plays while in view, pauses when scrolled away or when the player is open.
  useEffect(() => {
    const v = loopRef.current
    const el = cardRef.current
    if (!previewSrc || !v || !el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !open) void v.play().catch(() => {})
      else v.pause()
    }, { threshold: 0.25 })
    io.observe(el)
    return () => io.disconnect()
  }, [previewSrc, open])

  const openPlayer = useCallback(async () => {
    if (Player) { setOpen(true); return }
    setLoading(true)
    try {
      const mod = await import('./video-hero-player')
      setPlayer(() => mod.VideoHeroPlayer)
      setOpen(true)
    } finally {
      setLoading(false)
    }
  }, [Player])

  const clock = clockLabel(hero.duration_s)
  const label = watchLabel(hero)
  const decided = arm !== null
  if (arm === 'none') return null
  return (
    <div className="vh-box" data-video-arm={arm ?? 'pending'}>
      {(
        <div ref={cardRef} className={`vh-card${decided ? '' : ' vh-card--pending'}`} aria-hidden={decided ? undefined : true} data-video-hero="">
          {/* eslint-disable-next-line @next/next/no-img-element -- a library file served as stored (#1643: no image transforms) */}
          <img className="vh-poster" src={media.poster} alt="" decoding="async" fetchPriority="high" />
          {previewSrc ? (
            <video
              ref={loopRef}
              className={`vh-loop${previewing ? ' is-on' : ''}`}
              src={previewSrc}
              muted
              playsInline
              loop
              preload="auto"
              aria-hidden="true"
              tabIndex={-1}
              onPlaying={() => setPreviewing(true)}
              onPause={() => setPreviewing(false)}
              data-video-preview=""
            />
          ) : null}
          <div className="vh-shade" aria-hidden="true" />
          {previewing ? <p className="vh-pill" aria-hidden="true"><span className="vh-dot" />Preview · no sound</p> : null}
          <button
            ref={playRef}
            type="button"
            className="vh-play"
            onClick={openPlayer}
            disabled={!decided}
            aria-label={`Play the video${clock ? ` (${clock})` : ''}: ${hero.title.trim() || 'Mingla'}`}
            aria-busy={loading || undefined}
            data-video-play=""
          >
            <span className="vh-ring" aria-hidden="true" />
            <span className="vh-ring vh-ring--late" aria-hidden="true" />
            <span className="vh-disc" aria-hidden="true">
              <svg width="30" height="30" viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z" fill="currentColor" /></svg>
            </span>
          </button>
          <div className="vh-copy">
            <p className="vh-head">{head} {em ? <em>{em}</em> : null}</p>
            <p className="vh-label"><b>{label}</b><span className="vh-wide"> · opens in a large window with sound</span></p>
          </div>
        </div>
      )}
      {open && Player ? (
        <Player
          media={media}
          hero={hero}
          onClose={() => { setOpen(false); requestAnimationFrame(() => playRef.current?.focus()) }}
          onEvent={(name, meta) => {
            track(name)
            if (meta) fireMarketingVideo(meta, { form_key: formKey, title: hero.title })
          }}
        />
      ) : null}
    </div>
  )
}
