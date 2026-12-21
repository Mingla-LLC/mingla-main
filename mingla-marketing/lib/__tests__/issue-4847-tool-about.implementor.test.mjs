// MINGLA-INVARIANT: I-4847-TOOL-ABOUT-STEP-ON-EVERY-TOOL | issue #4847 | every free tool page renders the About your business step before the email and sends it with the unlock; every full-report page asks it when the server answers about_required.
// #4847 M60 (G-3, spec 7.1): the four tools share one gate (app/tools/_preview/PreviewGate.tsx), so each renders the
// About step and sends `about`. The server checks completeness again (growth-tools-gate, tool_about_save).
//   T-1  the gate loads the step ({action:'about'}) and renders it before the email: ICP, the questions, country, city
//   T-2  the unlock carries about {icp, answers, country, region_id}; Somewhere else sends region_id null
//   T-3  an incomplete step is refused on the page with the approved words
//   T-4  all four tool pages use the one gate
//   T-5  every report page asks About when the server holds the report (about_required), with the emailed token, and
//        reloads the report once it is saved; nothing of the report is shown before
// Run: node --test lib/__tests__/issue-4847-tool-about.implementor.test.mjs (from mingla-marketing).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')
// The gate's About step is the shared AboutFields (also used by the report page's ReportAboutStep).
const gate = read('app/tools/_preview/PreviewGate.tsx') + read('app/tools/_template/AboutFields.tsx')
const step = read('app/tools/_template/ReportAboutStep.tsx')
const transport = read('lib/growth-tools-transport.ts')
const submit = read('lib/growth-tools-submit.ts')

describe('#4847 M60 free tools: About your business', () => {
  it('T-1 the step loads from the gate and renders before the email', () => {
    assert.match(submit, /postGrowthTools\('growth-tools-gate', \{ action: 'about', run_id/)
    assert.match(gate, /useToolAbout\(\(nextIcp\) => fetchToolAbout\(runId, nextIcp\), runId\)/)
    assert.match(gate, /About your business/)
    assert.match(gate, /Three quick answers and your full report is yours\./)
    assert.match(gate, /What do you run\?/)
    assert.match(gate, /\['elsewhere', 'Somewhere else'\]/)
    const g = read('app/tools/_preview/PreviewGate.tsx')
    assert.ok(g.indexOf('<AboutFieldset s={about} idPrefix="pg" />') > 0 && g.indexOf('<AboutFieldset') < g.indexOf('id="pg-email"'), 'the About step comes before the email')
  })
  it('T-2 the unlock sends about; Somewhere else sends no city', () => {
    assert.match(gate, /submitGrowthToolsGate\(runId, email\.trim\(\), undefined, tips, about\.value\)/)
    assert.match(gate, /region_id: country === 'elsewhere' \? null : city \|\| null/)
    assert.match(submit, /\.\.\.\(about \? \{ about \} : \{\}\)/)
  })
  it('T-3 an incomplete step is refused with the approved words', () => {
    assert.match(gate, /if \(missing\.length > 0\) \{ setState\('incomplete'\); return \}/)
    assert.match(gate, /Answer the questions above to see your report\./)
  })
  it('T-5 every report page asks About when the server holds the report', () => {
    assert.match(transport, /'about_required',\n\]/)
    assert.match(submit, /postGrowthTools\('growth-tools-report', \{ action: 'about', run_id, token/)
    assert.match(submit, /postGrowthTools\('growth-tools-report', \{ action: 'about_save', run_id, token, about \}\)/)
    assert.match(step, /useToolAbout\(\(nextIcp\) => fetchReportAbout\(runId, token, nextIcp\)/)
    assert.match(step, /if \(about\.missing\.length > 0\) \{ setState\('incomplete'\); return \}/)
    assert.match(step, /const r = await saveReportAbout\(runId, token, about\.value\)\n\s+if \(r\.ok\) \{ onDone\(\); return \}/)
    assert.match(step, /Answer the questions above to see your report\./)
    // The step carries the tool scope (.tp) so the --tp-* tokens resolve: a filled, readable "Show my full report".
    assert.match(step, /<div className="tp" data-report-about-scope=""/)
    assert.ok(step.indexOf('className="tp"') < step.indexOf('className="tp-go"'), 'the button sits inside the token scope')
    assert.match(read('app/tools/_template/AboutFields.tsx'), /import '\.\/tools\.css'\nimport '@\/components\/forms\/forms\.css'/)
    for (const f of ['app/tools/events/report/EventReportPageClient.tsx', 'app/tools/pricing/report/PricingReportPageClient.tsx', 'app/tools/trips/report/TripReportPageClient.tsx', 'app/tools/venues/report/ReportPageClient.tsx']) {
      const c = read(f)
      assert.match(c, /res\.error === 'about_required' \? \{ phase: 'about' \}/, f)
      assert.match(c, /if \(state\.phase === 'about'\) return <ReportAboutStep runId=\{id\} token=\{token\} onDone=\{\(\) => \{ setState\(\{ phase: 'loading' \}\); setReload\(\(n\) => n \+ 1\) \}\} \/>/, f)
      assert.match(c, /\}, \[id, token, reload\]\)/, f)
      assert.ok(c.indexOf("state.phase === 'about'") < c.indexOf('ReportView report='), `${f}: the About step comes before any report`)
    }
  })
  it('T-4 all four tools use the one gate', () => {
    for (const f of ['app/tools/events/EventPredictorExperience.tsx', 'app/tools/pricing/PricingAuditExperience.tsx', 'app/tools/trips/TripQuoterExperience.tsx', 'app/tools/venues/GraderExperience.tsx']) {
      assert.match(read(f), /<PreviewGate\b/, f)
    }
  })
})
