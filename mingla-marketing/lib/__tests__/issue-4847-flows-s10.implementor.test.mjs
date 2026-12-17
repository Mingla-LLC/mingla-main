// #4847 S10 - the website side of "every free-tool report makes or matches a card".
//
//   F-1  the report page trusts only "available" and a same-site /apply link carrying the card link token (ep=tool_report)
//   F-2  adversarial: an off-site link, a missing or short token, an extra field or nothing at all gives no link
//   W-1  all four tool report pages show the follow-on block, with the emailed report token (never the email gate)
//   W-2  the block asks first without making a link; the link (a token) is made only when the button is pressed
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loader } from './issue-4452-ts-loader.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const lib = loader('issue-4847-flows-s10-')
const gt = await lib.load('tool-follow-on')
const T = 'A'.repeat(43)
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

test('F-1 available, then a same-site /apply link with the token and the tool entry point', () => {
  assert.deepEqual(gt.readFollowOnAnswer({ follow_on: { available: true } }), { available: true, url: null })
  assert.deepEqual(gt.readFollowOnAnswer({ follow_on: { available: true, url: `/apply/book-a-call-website?t=${T}&ep=tool_report` } }),
    { available: true, url: `/apply/book-a-call-website?t=${T}&ep=tool_report` })
})

test('F-2 adversarial: anything else is no link', () => {
  for (const body of [null, {}, { follow_on: null }, { follow_on: { available: 'yes' } }, { report: {} }]) {
    assert.deepEqual(gt.readFollowOnAnswer(body), { available: false, url: null })
  }
  for (const url of [`https://evil.example/apply/x?t=${T}&ep=tool_report`, `/apply/x?t=short&ep=tool_report`, `//evil.example/apply/x?t=${T}&ep=tool_report`,
    `/apply/x?t=${T}`, `/apply/x?t=${T}&ep=tool_report&email=a@b.c`, `/apply/../x?t=${T}&ep=tool_report`]) {
    assert.equal(gt.readFollowOnAnswer({ follow_on: { available: true, url } }).url, null, url)
  }
})

test('W-1 the four report pages show the follow-on with the emailed report token', () => {
  for (const [file, tool] of [['app/tools/venues/report/ReportPageClient.tsx', 'venues'], ['app/tools/events/report/EventReportPageClient.tsx', 'events'],
    ['app/tools/trips/report/TripReportPageClient.tsx', 'trips'], ['app/tools/pricing/report/PricingReportPageClient.tsx', 'experiences']]) {
    const src = read(file)
    assert.match(src, new RegExp(`<ToolFollowOn tool="${tool}" runId=\\{state\\.runId\\} token=\\{token\\} />`), file)
    assert.match(src, /const token = params\.get\('t'\)/, file)
  }
  // The email gate (an email nobody has proved yet) never offers the follow-on.
  assert.doesNotMatch(read('lib/growth-tools-submit.ts').split('export async function submitGrowthToolsGate')[1].split('export ')[0], /follow_on/)
})

test('W-2 asking makes no link; only the button makes one', () => {
  const src = read('app/tools/_template/ToolFollowOn.tsx')
  assert.match(src, /useEffect\(\(\) => \{[\s\S]*fetchToolFollowOn\(runId, token, false\)/)
  const click = src.split('const open = async () => {')[1]
  assert.ok(click, 'the button handler exists')
  assert.match(click.split('return (')[0], /fetchToolFollowOn\(runId, token, true\)/)
  assert.equal((src.match(/fetchToolFollowOn\(runId, token, true\)/g) || []).length, 1)
  assert.match(src, /if \(!available\) return null/)
})
