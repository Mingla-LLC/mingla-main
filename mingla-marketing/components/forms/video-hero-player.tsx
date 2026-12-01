'use client'
// #4238 — the full video with sound, loaded only when the visitor presses play
// (this module is a dynamic import of the video hero card). A full-screen sheet
// on phones and a large centred dialog on computers: a real dialog (focus kept
// inside, Esc and the close button close it, focus returns to the play button),
// captions on by default, the browser's own accessible controls, and the CTA
// button ("Book a free demo") always on screen: it closes the player and takes
// the visitor to the first question of the form on the page.
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { VideoHero } from '@/lib/forms/contract'
import { type ProgressStep, type VideoHeroMedia, STEP_EVENTS, captionsBlobUrl, crossedSteps } from '@/lib/forms/video-hero'
import type { MarketingVideoEvent } from '@/lib/marketing-pixels'

export interface VideoHeroPlayerProps {
  media: VideoHeroMedia
  hero: VideoHero
  onClose: () => void
  onEvent: (funnel: string, meta: MarketingVideoEvent | null) => void
}

const FOCUSABLE = 'button:not([disabled]), [href], video[controls], [tabindex]:not([tabindex="-1"])'

/** The first visible, enabled question of the form page's form (never the hidden honeypot). */
export function firstFormField(doc: Document = document): HTMLElement | null {
  const form = doc.querySelector('.ap-card form')
  if (!form) return null
  const list = Array.from(form.querySelectorAll<HTMLElement>('input:not([type="hidden"]), select, textarea, button'))
  return list.find((el) => {
    if ((el as HTMLInputElement).disabled || el.tabIndex < 0 || el.closest('[aria-hidden="true"]')) return false
    return el.getClientRects().length > 0
  }) ?? null
}

export function goToForm(doc: Document = document): void {
  const field = firstFormField(doc)
  if (!field) return
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  field.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' })
  field.focus({ preventScroll: true })
}

export function VideoHeroPlayer({ media, hero, onClose, onEvent }: VideoHeroPlayerProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const sent = useRef(new Set<ProgressStep>())
  const played = useRef(false)
  const [ended, setEnded] = useState(false)
  const captions = useMemo(() => captionsBlobUrl(hero.captions), [hero.captions])
  useEffect(() => () => { if (captions) URL.revokeObjectURL(captions) }, [captions])

  // Page behind: no scroll while the player is open; focus moves into the player.
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.querySelector<HTMLElement>('[data-video-close]')?.focus()
    return () => { document.body.style.overflow = prev }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
      if (e.key !== 'Tab' || !dialogRef.current) return
      const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const progress = (isEnd = false) => {
    const v = videoRef.current
    if (!v) return
    for (const step of crossedSteps(v.currentTime, v.duration, sent.current, isEnd)) {
      sent.current.add(step)
      onEvent(STEP_EVENTS[step].funnel, STEP_EVENTS[step].meta)
    }
  }

  const cta = () => {
    onEvent('video_cta_click', 'VideoCta')
    onClose()
    requestAnimationFrame(() => goToForm())
  }

  return createPortal(
    <div className="vh-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={dialogRef} className="vh-dialog" role="dialog" aria-modal="true" aria-label={hero.title.trim() || 'Video'} data-video-player="">
        <div className="vh-top">
          <p className="vh-title">{hero.title.trim() || 'Mingla'}</p>
          <button type="button" className="vh-close" aria-label="Close the video" onClick={onClose} data-video-close="">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="vh-stage">
          <video
            ref={videoRef}
            className="vh-full"
            src={media.video}
            poster={media.poster}
            preload="none"
            controls
            playsInline
            autoPlay
            onLoadedMetadata={(e) => { const t = e.currentTarget.textTracks[0]; if (t) t.mode = 'showing' }}
            onPlay={() => {
              setEnded(false)
              if (!played.current) { played.current = true; onEvent('video_play', 'VideoPlay') }
            }}
            onTimeUpdate={() => progress()}
            onEnded={() => { progress(true); setEnded(true) }}
            data-video-full=""
          >
            {captions ? <track kind="captions" srcLang="en" label="English" src={captions} default /> : null}
          </video>
          {ended ? (
            <div className="vh-end">
              <button type="button" className="vh-cta vh-cta--big" onClick={cta} data-video-cta="end">{hero.cta}</button>
              <button type="button" className="vh-again" onClick={() => { const v = videoRef.current; if (v) { v.currentTime = 0; void v.play() } }}>Watch again</button>
            </div>
          ) : null}
        </div>
        <div className="vh-bottom">
          <button type="button" className="vh-cta" onClick={cta} data-video-cta="bar">{hero.cta}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
