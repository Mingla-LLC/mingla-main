// Issue #5022: the contract file, its JSON copy and the database say the same thing.
// The database half (every live answer against examples.json) is
// supabase/migrations/__tests__/issue_5022_loyalty_calls.implementor.pg17.test.sql.
import { LOYALTY_REFUSALS } from '../src/index.ts'
import { LOYALTY_EXAMPLES } from '../src/examples.ts'

const read = (path: string) => Deno.readTextFileSync(new URL(path, import.meta.url))
const same = (a: unknown, b: unknown, what: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} differs`)
}

Deno.test('examples.json is the same as the typed examples', () => {
  same(JSON.parse(read('../src/examples.json')), { answers: LOYALTY_EXAMPLES, refusals: LOYALTY_REFUSALS }, 'examples.json')
})

Deno.test('no refusal or message uses a long dash or straight quotes', () => {
  for (const words of Object.values(LOYALTY_REFUSALS)) {
    if (/[\u2014\u2013'"]/.test(words)) throw new Error(words)
  }
})
