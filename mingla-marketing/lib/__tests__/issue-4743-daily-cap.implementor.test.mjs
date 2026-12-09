// #4743 — the team's daily call cap, on the booking pages.
//   DC-1 the transport keeps growth-tools-book's 409 {error:"daily_cap_reached"} as its own error
//        (not "validation"), and an unknown 409 still reads as validation
//   DC-2 /schedule (normal and embedded): the day-full words, the chosen time cleared, the openings
//        reloaded, and the hand-off token kept (as for slot_taken)
//   DC-3 the in-form booking: the same words, the pick cleared, the times reloaded
// FAILS-ON-REVERT: dropping 'daily_cap_reached' from KNOWN_ERRORS fails DC-1 (it reads as validation
// and the page asks the person to fix their details); dropping either page branch fails DC-2 / DC-3.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { loader, MARKETING } from './issue-4452-ts-loader.mjs'

const L = loader('issue-4743-cap-')
after(() => L.cleanup())
const transport = await L.load('growth-tools-transport')
const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')

async function answer(status, body) {
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  try {
    return await transport.postGrowthTools('growth-tools-book', { action: 'book' })
  } finally {
    globalThis.fetch = real
  }
}

test('DC-1 the transport keeps daily_cap_reached as its own error', async () => {
  assert.deepEqual(await answer(409, { error: 'daily_cap_reached' }), { ok: false, error: 'daily_cap_reached', body: { error: 'daily_cap_reached' } })
  assert.equal((await answer(409, { error: 'slot_taken' })).error, 'slot_taken')
  assert.equal((await answer(409, { error: 'something_new' })).error, 'validation')
})

test('DC-2 /schedule: day-full words, the time cleared, openings reloaded, the hand-off token kept', () => {
  const src = read('app/schedule/ScheduleClient.tsx')
  // booking-call.ts pulls in page components, so its words are read from source.
  assert.match(read('lib/booking-call.ts'), /export const DAY_FULL = 'That day just filled up\. Pick another day\.'/)
  // [TEST-MOD] #4820: the page reads the whole window through fetchBookingCalendar.
  assert.match(src, /import \{ DAY_FULL, bookCall, fetchBookingCalendar, scheduleTokenFrom, type BookingSlot \} from '@\/lib\/booking-call'/)
  const start = src.indexOf("if (res.error === 'daily_cap_reached') {")
  assert.ok(start > 0, 'the page has its own daily_cap_reached branch')
  const branch = src.slice(start, src.indexOf('return\n', start))
  assert.match(branch, /setError\(DAY_FULL\)/)
  assert.match(branch, /setSelectedSlot\(null\)/)
  assert.match(branch, /void load\(true\)/)
  assert.doesNotMatch(branch, /setActiveHandoffToken|setPhase\('unavailable'\)/)
  // The branch runs before the embedded-only branches and the generic fallback.
  assert.ok(start < src.indexOf("if (res.error === 'booking_unconfigured')"), 'before the other refusals')
  assert.ok(!/embedded/.test(src.slice(start, start + 60)), 'for the normal and the embedded page alike')
})

test('DC-3 the in-form booking: the same words, the pick cleared, the times reloaded', () => {
  const src = read('components/forms/inform-booking.tsx')
  assert.match(src, /import \{ DAY_FULL, bookCall, fetchBookingSlots \} from '@\/lib\/booking-call'/)
  assert.match(src, /if \(res\.error === 'daily_cap_reached'\) \{ setProblem\(DAY_FULL\); setPick\(null\); void load\(\); return \}/)
})
