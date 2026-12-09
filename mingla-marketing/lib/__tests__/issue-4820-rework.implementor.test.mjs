// #4820 rework after the tester's PASS WITH CONDITIONS (issue comment
// 7536416863). Each check fails on revert of its fix.
//
//   LASTDAY (P2-1) the calendar's last day is the later of the server's
//           horizon (in the booker's zone) and the last day with times, so an
//           offered time is never greyed out for a booker east of the team.
//   ZONE    (P3-3) the time-zone line names the zone on the shown day: May in
//           New York reads "Eastern Daylight Time", December "Eastern
//           Standard Time".
//   TEAM    (P3-4) a Mingla address with a trailing dot, in any case, gets the
//           "No need to add Mingla" message.
//
// LASTDAY and ZONE load BookingMonthPicker.tsx with the app's typescript
// (skipped when node_modules is not installed); the wiring and TEAM checks
// run without an install.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as nodeModule from 'node:module'
import { pathToFileURL } from 'node:url'
import { after, test } from 'node:test'
import { MARKETING } from './issue-4452-ts-loader.mjs'

const read = (rel) => fs.readFileSync(path.join(MARKETING, rel), 'utf8')
const strip = (src) => typeof nodeModule.stripTypeScriptTypes === 'function'
  ? nodeModule.stripTypeScriptTypes(src)
  : nodeModule.createRequire(path.join(MARKETING, 'package.json'))('typescript').transpileModule(src, { compilerOptions: { module: 99, target: 9 } }).outputText
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-4820-rework-'))
after(() => fs.rmSync(out, { recursive: true, force: true }))
fs.writeFileSync(path.join(out, 'booking-social.mjs'), strip(read('lib/booking-social.ts')))
const social = await import(pathToFileURL(path.join(out, 'booking-social.mjs')).href)

test('TEAM a trailing-dot or any-case Mingla address is refused like any team address', () => {
  for (const g of ['kemi@usemingla.com.', 'KEMI@UseMingla.Com', ' info@usemingla.com.. ']) {
    assert.deepEqual(social.guestErrors([g], 'ada@harmattan.club'), [social.GUEST_MESSAGES.team], g)
  }
  assert.deepEqual(social.guestErrors(['kemi@notusemingla.com'], 'ada@harmattan.club'), [undefined])
})

test('WIRE the page takes lastDay from lastPickerDay and the zone line from the shown day', () => {
  const client = read('app/schedule/ScheduleClient.tsx')
  assert.match(client, /const lastDay = lastPickerDay\(horizonEnd, days\.map\(\(d\) => d\.key\), todayKey\)/)
  assert.match(client, /const localZone = zoneNameAt\(selectedDay\?\.date \?\? new Date\(\)\)/)
  const picker = read('app/schedule/BookingMonthPicker.tsx')
  assert.match(picker, /const zone = zoneNameAt\(zoneDay\)/)
  assert.doesNotMatch(picker, /timeZoneName: 'long' \}\)\.formatToParts\(new Date\(\)\)/, 'never today\'s zone name')
})

const HAS_TS = fs.existsSync(path.join(MARKETING, 'node_modules/typescript')) && fs.existsSync(path.join(MARKETING, 'node_modules/react'))

test('LASTDAY and ZONE', { skip: !HAS_TS }, async () => {
  const { tsxRenderer } = await import('./issue-4452-tsx-render.mjs')
  const r = tsxRenderer('issue-4820-rework-', {
    stubs: { 'lucide-react': 'module.exports = { ArrowRight() { return null }, ChevronLeft() { return null }, ChevronRight() { return null } }' },
  })
  try {
    const { lastPickerDay, zoneNameAt, dayKey } = r.load('app/schedule/BookingMonthPicker.tsx')
    // The server's horizon ends on the 22nd (booker time) but a time is offered on the 23rd.
    const horizon = new Date(2026, 11, 22, 18, 0).toISOString()
    assert.equal(lastPickerDay(horizon, ['2026-12-21', '2026-12-23'], '2026-12-08'), '2026-12-23')
    assert.equal(lastPickerDay(horizon, ['2026-12-21'], '2026-12-08'), dayKey(new Date(horizon)))
    assert.equal(lastPickerDay(null, ['2026-12-21', '2027-01-04'], '2026-12-08'), '2027-01-04')
    assert.equal(zoneNameAt(new Date('2027-05-20T15:00:00Z'), 'America/New_York'), 'Eastern Daylight Time')
    assert.equal(zoneNameAt(new Date('2026-12-20T15:00:00Z'), 'America/New_York'), 'Eastern Standard Time')
  } finally {
    r.cleanup()
  }
})
