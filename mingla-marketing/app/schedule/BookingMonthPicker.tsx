'use client'
// #4820 — the month calendar that replaces the row of day buttons on every
// Mingla scheduler (/schedule, /schedule/creators, /schedule/locals, the
// embedded after-form scheduler and the scheduler site block).
//
// Data contract (spec §4.3): open dates in the booker's own zone as
// 'YYYY-MM-DD' with how many times each has, today, the last bookable day,
// the chosen day and the shown month ('YYYY-MM'), both owned by ScheduleClient
// so they survive a refresh. Months run from today's month to lastDay's.
// Days before today, after lastDay or without times are shown but are not
// buttons and never take focus ("…, no times"). No date library: Intl only.
//
// Keyboard (one Tab stop, roving tabindex): ←/→ previous/next day with times
// (skipping grey days, crossing months), ↑/↓ a week the same way, Home/End the
// first/last day with times in that week, PageUp/PageDown the same date (or
// the nearest day with times) in the previous/next month; a month with none
// moves focus to its "Go to" button. Arrows move focus only; Enter or Space
// chooses.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'

export interface BookingMonthPickerProps {
  openDays: ReadonlyMap<string, number>
  today: string
  lastDay: string
  selected: string | null
  /** A day with times; null when an arrow or month pill opens a month with none (no day is chosen). */
  onSelect: (date: string | null) => void
  month: string
  onMonth: (month: string) => void
  /** The element id the times column's empty-state button carries ("Go to …"). */
  emptyActionId?: string
}

export const dayKey = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const fromKey = (k: string): Date => {
  const [y, m, d] = k.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}
export const monthOf = (k: string): string => k.slice(0, 7)
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

const fMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' })
const fShort = new Intl.DateTimeFormat(undefined, { month: 'short' })
const fWk = new Intl.DateTimeFormat(undefined, { weekday: 'short' })
const fWkLong = new Intl.DateTimeFormat(undefined, { weekday: 'long' })
export const fDay = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' })

/** The first day of the week from the locale (Monday fallback, Sunday for en-US). */
function firstWeekday(): number {
  try {
    const lang = typeof navigator === 'undefined' ? 'en-US' : navigator.language || 'en-US'
    const loc = new Intl.Locale(lang) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
    const info = loc.getWeekInfo ? loc.getWeekInfo() : loc.weekInfo
    if (info && info.firstDay) return info.firstDay % 7
    return /^en-US/.test(lang) ? 0 : 1
  } catch {
    return 1
  }
}

/**
 * #4820 rework: the long zone name AT a given date, so a May day reads
 * "Eastern Daylight Time" and a December day "Eastern Standard Time".
 */
export function zoneNameAt(date: Date, timeZone?: string): string | null {
  try {
    return new Intl.DateTimeFormat(undefined, { timeZoneName: 'long', ...(timeZone ? { timeZone } : {}) })
      .formatToParts(date).find((p) => p.type === 'timeZoneName')?.value ?? null
  } catch {
    return null
  }
}

/**
 * #4820 rework (P2-1): the last day the calendar opens: the later of the
 * server's horizon (its last offerable start, in the booker's zone) and the
 * last day that has times, so an offered time is never greyed out.
 */
export function lastPickerDay(horizonEnd: string | null, openKeys: readonly string[], today: string): string {
  const horizon = horizonEnd && Number.isFinite(Date.parse(horizonEnd)) ? dayKey(new Date(horizonEnd)) : null
  const lastOpen = openKeys.length ? [...openKeys].sort()[openKeys.length - 1] : null
  return [horizon, lastOpen, today].filter((k): k is string => Boolean(k)).sort().pop() as string
}

/** Months from today's to lastDay's, as 'YYYY-MM'. */
export function pickerMonths(today: string, lastDay: string): string[] {
  const out: string[] = []
  const end = monthOf(lastDay)
  for (let d = fromKey(`${monthOf(today)}-01`); out.length < 36; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
    const m = dayKey(d).slice(0, 7)
    out.push(m)
    if (m >= end) break
  }
  return out
}

/** The first open day in a month, or null. */
export function firstOpenIn(openDays: ReadonlyMap<string, number>, month: string): string | null {
  let best: string | null = null
  for (const k of openDays.keys()) if (monthOf(k) === month && (best === null || k < best)) best = k
  return best
}

/** The first open day strictly after `from` (a 'YYYY-MM-DD'), or null. */
export function nextOpenAfter(openDays: ReadonlyMap<string, number>, from: string): string | null {
  let best: string | null = null
  for (const k of openDays.keys()) if (k > from && (best === null || k < best)) best = k
  return best
}

export function BookingMonthPicker({ openDays, today, lastDay, selected, onSelect, month, onMonth, emptyActionId }: BookingMonthPickerProps) {
  const [firstDay] = useState(firstWeekday)
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const [anim, setAnim] = useState('')
  const gridRef = useRef<HTMLTableElement>(null)
  const wantFocus = useRef<string | null>(null)
  const months = pickerMonths(today, lastDay)
  const i = Math.max(0, months.indexOf(month))
  const prev = months[i - 1]
  const next = months[i + 1]
  const isOpen = (k: string) => k >= today && k <= lastDay && openDays.has(k)

  useEffect(() => {
    if (!wantFocus.current) return
    const k = wantFocus.current
    wantFocus.current = null
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-d="${k}"]`)?.focus()
  })

  const turn = (m: string, select: boolean) => {
    setAnim(m > month ? 'slide-n' : 'slide-p')
    onMonth(m)
    if (select) onSelect(firstOpenIn(openDays, m))
  }

  const first = fromKey(`${month}-01`)
  const lead = (first.getDay() - firstDay + 7) % 7
  const dim = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const inMonth = (k: string | null) => (k && monthOf(k) === month ? k : null)
  const tabKey = inMonth(focusKey) ?? inMonth(selected && isOpen(selected) ? selected : null) ?? firstOpenIn(openDays, month)

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, k: string) => {
    const d = fromKey(k)
    const wd = (d.getDay() - firstDay + 7) % 7
    let n: Date
    let step = 1
    switch (event.key) {
      case 'ArrowLeft': n = addDays(d, -1); step = -1; break
      case 'ArrowRight': n = addDays(d, 1); break
      case 'ArrowUp': n = addDays(d, -7); step = -7; break
      case 'ArrowDown': n = addDays(d, 7); step = 7; break
      case 'Home': n = addDays(d, -wd); step = 1; break
      case 'End': n = addDays(d, 6 - wd); step = -1; break
      case 'PageUp':
      case 'PageDown': {
        event.preventDefault()
        const dir = event.key === 'PageDown' ? 1 : -1
        const target = months[i + dir]
        if (!target) return
        const t = fromKey(`${target}-01`)
        const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate()
        const same = dayKey(new Date(t.getFullYear(), t.getMonth(), Math.min(d.getDate(), last)))
        let pick: string | null = null
        for (const kk of [...openDays.keys()].filter((x) => monthOf(x) === target).sort()) {
          if (pick === null || Math.abs(fromKey(kk).getTime() - fromKey(same).getTime()) < Math.abs(fromKey(pick).getTime() - fromKey(same).getTime())) pick = kk
        }
        setAnim(dir > 0 ? 'slide-n' : 'slide-p')
        onMonth(target)
        if (pick) {
          setFocusKey(pick)
          wantFocus.current = pick
        } else if (emptyActionId) {
          window.requestAnimationFrame(() => document.getElementById(emptyActionId)?.focus())
        }
        return
      }
      default:
        return
    }
    event.preventDefault()
    let key = dayKey(n)
    if (event.key === 'Home' || event.key === 'End') {
      // The first (last) day with times in this week, walking in from the edge.
      for (let g = 0; g < 7 && !isOpen(key); g++) key = dayKey(addDays(fromKey(key), step))
      if (!isOpen(key) || Math.abs(fromKey(key).getTime() - d.getTime()) > 7 * 86_400_000) return
    } else {
      for (let g = 0; g < 60 && key >= today && key <= lastDay && !isOpen(key); g++) key = dayKey(addDays(fromKey(key), step))
      if (!isOpen(key)) return
    }
    if (monthOf(key) !== month) {
      setAnim(key > month ? 'slide-n' : 'slide-p')
      onMonth(monthOf(key))
    }
    setFocusKey(key)
    wantFocus.current = key
  }

  const cells: ReactElement[] = []
  for (let c = 0; c < lead; c++) cells.push(<td key={`l${c}`} role="presentation" />)
  for (let dd = 1; dd <= dim; dd++) {
    const date = new Date(first.getFullYear(), first.getMonth(), dd)
    const k = dayKey(date)
    const isToday = k === today
    const n = openDays.get(k) ?? 0
    if (!isOpen(k)) {
      cells.push(
        <td key={k} role="gridcell" aria-disabled="true">
          <span className={isToday ? 'd today' : 'd'} aria-label={`${fDay.format(date)}${isToday ? ', today' : ''}, no times`} aria-current={isToday ? 'date' : undefined}>{dd}</span>
        </td>,
      )
      continue
    }
    const on = selected === k
    cells.push(
      <td key={k} role="gridcell" aria-selected={on}>
        <button
          type="button"
          className={on ? 'd open on' : 'd open'}
          data-d={k}
          tabIndex={k === tabKey ? 0 : -1}
          aria-label={`${fDay.format(date)}, ${n} ${n === 1 ? 'time' : 'times'}`}
          onFocus={() => setFocusKey(k)}
          onKeyDown={(e) => onKey(e, k)}
          onClick={() => { setFocusKey(k); onSelect(k) }}
        >
          {dd}
        </button>
      </td>,
    )
  }
  for (let c = 0; c < (7 - ((lead + dim) % 7)) % 7; c++) cells.push(<td key={`t${c}`} role="presentation" />)
  const rows: ReactElement[][] = []
  for (let c = 0; c < cells.length; c += 7) rows.push(cells.slice(c, c + 7))

  const heads = Array.from({ length: 7 }, (_, c) => new Date(2026, 10, 1 + ((firstDay + c) % 7)))
  const nextOpen = nextOpenAfter(openDays, selected ?? dayKey(addDays(first, -1)))
  const monthLabel = (m: string) => fMonth.format(fromKey(`${m}-01`))
  // #4820 rework: the zone's name on the chosen day (or mid-month), not today's.
  const zoneDay = selected && monthOf(selected) === month ? fromKey(selected) : new Date(first.getFullYear(), first.getMonth(), 15)
  const zone = zoneNameAt(zoneDay) ?? 'your local time'

  return (
    <div className="cal" data-schedule-days="">
      <div className="calh">
        <h3 className="month" id={`cal-${month}`} aria-live="polite">{monthLabel(month)}</h3>
        <div className="calnav">
          <button type="button" className="nb" disabled={!prev} aria-label={prev ? `Previous month, ${monthLabel(prev)}` : 'Previous month'} onClick={() => prev && turn(prev, true)}>
            <ChevronLeft aria-hidden="true" />
          </button>
          <button type="button" className="nb" disabled={!next} aria-label={next ? `Next month, ${monthLabel(next)}` : 'Next month'} onClick={() => next && turn(next, true)} data-schedule-next-month="">
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="ms" role="group" aria-label="Jump to a month">
        {months.map((m) => {
          const has = firstOpenIn(openDays, m) !== null
          const on = m === month
          const d = fromKey(`${m}-01`)
          return (
            <button key={m} type="button" className={`${has ? 'has' : ''}${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${monthLabel(m)}${has ? '' : ', no open times'}`} onClick={() => turn(m, true)} data-m={m}>
              {fShort.format(d)}{d.getMonth() === 0 ? ` ’${String(d.getFullYear()).slice(2)}` : ''}
            </button>
          )
        })}
      </div>
      <table className={`g ${anim}`} role="grid" aria-labelledby={`cal-${month}`} ref={gridRef} key={month} onAnimationEnd={() => setAnim('')}>
        <thead>
          <tr>
            {heads.map((h) => (
              <th key={h.getDay()} scope="col" abbr={fWkLong.format(h)}>{fWk.format(h).slice(0, 3)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => <tr key={ri}>{r}</tr>)}
        </tbody>
      </table>
      {i === months.length - 1 ? (
        <p className="tz cal-last">You can book up to {fDay.format(fromKey(lastDay))}. A new day opens each morning.</p>
      ) : null}
      <div className="calf">
        <p className="tz">Times in your time zone ({zone}).</p>
        {nextOpen ? (
          <button type="button" className="btn soft" onClick={() => { if (monthOf(nextOpen) !== month) turn(monthOf(nextOpen), false); setFocusKey(nextOpen); onSelect(nextOpen) }} data-schedule-next-open="">
            Next open day <ArrowRight aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
