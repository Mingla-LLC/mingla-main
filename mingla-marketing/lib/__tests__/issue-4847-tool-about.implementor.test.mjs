// MINGLA-INVARIANT: I-4847-TOOL-ABOUT-STEP-ON-EVERY-TOOL | issue #4847 | every free tool page renders the About your business step before the email and sends it with the unlock.
// #4847 M60 (G-3, spec 7.1): the four tools share one gate (app/tools/_preview/PreviewGate.tsx), so each renders the
// About step and sends `about`. The server checks completeness again (growth-tools-gate, tool_about_save).
//   T-1  the gate loads the step ({action:'about'}) and renders it before the email: ICP, the questions, country, city
//   T-2  the unlock carries about {icp, answers, country, region_id}; Somewhere else sends region_id null
//   T-3  an incomplete step is refused on the page with the approved words
//   T-4  all four tool pages use the one gate
// Run: node --test lib/__tests__/issue-4847-tool-about.implementor.test.mjs (from mingla-marketing).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const gate = read('app/tools/_preview/PreviewGate.tsx')
const submit = read('lib/growth-tools-submit.ts')

describe('#4847 M60 free tools: About your business', () => {
  it('T-1 the step loads from the gate and renders before the email', () => {
    assert.match(submit, /postGrowthTools\('growth-tools-gate', \{ action: 'about', run_id/)
    assert.match(gate, /fetchToolAbout\(runId, nextIcp\)/)
    assert.match(gate, /About your business/)
    assert.match(gate, /Three quick answers and your full report is yours\./)
    assert.match(gate, /What do you run\?/)
    assert.match(gate, /\['elsewhere', 'Somewhere else'\]/)
    assert.ok(gate.indexOf('data-tool-about') < gate.indexOf('id="pg-email"'), 'the About step comes before the email')
  })
  it('T-2 the unlock sends about; Somewhere else sends no city', () => {
    assert.match(gate, /submitGrowthToolsGate\(runId, email\.trim\(\), undefined, tips, \{/)
    assert.match(gate, /region_id: country === 'elsewhere' \? null : city \|\| null/)
    assert.match(submit, /\.\.\.\(about \? \{ about \} : \{\}\)/)
  })
  it('T-3 an incomplete step is refused with the approved words', () => {
    assert.match(gate, /if \(missing\.length > 0\) \{ setState\('incomplete'\); return \}/)
    assert.match(gate, /Answer the questions above to see your report\./)
  })
  it('T-4 all four tools use the one gate', () => {
    for (const f of ['app/tools/events/EventPredictorExperience.tsx', 'app/tools/pricing/PricingAuditExperience.tsx', 'app/tools/trips/TripQuoterExperience.tsx', 'app/tools/venues/GraderExperience.tsx']) {
      assert.match(read(f), /<PreviewGate\b/, f)
    }
  })
})
