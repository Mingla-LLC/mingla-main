// Issue #5022: the contract file, its JSON copy and the database say the same thing.
// MINGLA-INVARIANT: I-5022-LOYALTY-CONTRACT | issue #5022 | the contract, its JSON copy and the database list the same shapes, refusals and alert kinds
// The database half (every live answer against examples.json) is
// supabase/migrations/__tests__/issue_5022_loyalty_calls.implementor.pg17.test.sql.
import { LOYALTY_ALERT_KINDS, LOYALTY_REFUSALS } from '../src/index.ts'
import { LOYALTY_EXAMPLES, LOYALTY_HOLD_ENDS } from '../src/examples.ts'

const read = (path: string) => Deno.readTextFileSync(new URL(path, import.meta.url))
const same = (a: unknown, b: unknown, what: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} differs`)
}

Deno.test('examples.json is the same as the typed examples', () => {
  same(JSON.parse(read('../src/examples.json')), { answers: LOYALTY_EXAMPLES, refusals: LOYALTY_REFUSALS, alertKinds: LOYALTY_ALERT_KINDS, holdEnds: LOYALTY_HOLD_ENDS }, 'examples.json')
})

Deno.test('no refusal or message uses a long dash or straight quotes', () => {
  for (const words of Object.values(LOYALTY_REFUSALS)) {
    if (/[\u2014\u2013'"]/.test(words)) throw new Error(words)
  }
})

// FAILS ON REVERT: a refusal or an alert the database can send that the contract
// doesn't list, or one listed here that the database never sends.
const migrations = new URL('../../../supabase/migrations/', import.meta.url)
const sql = [...Deno.readDirSync(migrations)]
  .map((file) => file.name)
  .filter((name) => /_issue_5022_loyalty_\w+\.sql$/.test(name))
  .sort()
  .map((name) => Deno.readTextFileSync(new URL(name, migrations)))
  .join('\n')
const found = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].flatMap((match) => match.slice(1).filter(Boolean))
const between = (from: string, to: string): string => {
  const at = sql.indexOf(from)
  const end = sql.indexOf(to, at)
  if (at < 0 || end < 0) throw new Error(`can't find ${from}`)
  return sql.slice(at, end)
}
const inOrder = (codes: Iterable<string>): string[] => [...new Set(codes)].sort()

Deno.test('every refusal the database can send is in the contract, word for word', () => {
  const words = [...between('FUNCTION public.loyalty_refusal_words', '$fn$;').matchAll(/\('(\w+)', '([^']+)'\)/g)]
  same(Object.fromEntries(words.map((row) => [row[1], row[2]]).sort()), Object.fromEntries(Object.entries(LOYALTY_REFUSALS).sort()), 'the words')
  const sent = found(sql, /loyalty_refus(?:e|al)\('(\w+)'/g)
  if (sent.length < 100) throw new Error(`only ${sent.length} refusals read`)
  const missing = inOrder(sent).filter((code) => !Object.hasOwn(LOYALTY_REFUSALS, code))
  same(missing, [], `refusals ${missing}`)
})

Deno.test('the reasons a hold can stop early are the ones the database sends', () => {
  const sent = found(between('FUNCTION public.loyalty_last_hold(', '$fn$;'), /'reason', CASE x\.kind WHEN '(\w+)' THEN x\.kind END/g)
  same(inOrder(sent), inOrder(LOYALTY_HOLD_ENDS.flatMap((end) => end.reason ?? [])), 'the reasons')
  if (sent.length === 0) throw new Error('no reason read')
})

Deno.test('every alert the database can raise is in the contract', () => {
  // Every place that raises one names it, except the nightly check, which raises
  // what its list of wrong things found: one kind for each part of that list.
  const named = found(sql, /loyalty_alert\((?!p_kind text)\s*([^,\s]+)\s*,/g)
  const odd = named.filter((kind) => !/^'\w+'$/.test(kind))
  same(odd, ['x.kind'], `alerts not named in place: ${odd}`)
  const nightly = between('FUNCTION public.loyalty_nightly_check', 'END $fn$;').replace(/--.*/g, '')
  const from = nightly.indexOf('wrong AS (')
  const to = nightly.indexOf('SELECT w.kind,', from)
  if (from < 0 || to < 0 || !nightly.slice(to).includes('loyalty_alert(x.kind,')) throw new Error("can't find the list of wrong things")
  const parts = nightly.slice(from + 'wrong AS ('.length, to).split('UNION ALL')
  if (parts.length < 7) throw new Error(`only ${parts.length} parts read`)
  const wrong = parts.flatMap((part) => {
    const kind = /^\s*SELECT (?:'(\w+)'|CASE WHEN [^']+ THEN '(\w+)' ELSE '(\w+)' END)(?: AS kind)?,/.exec(part)
    if (kind === null) throw new Error(`can't read the kind of: ${part.trim().slice(0, 80)}`)
    return kind.slice(1).filter(Boolean)
  })
  const raised = [...named.filter((kind) => kind !== 'x.kind').map((kind) => kind.slice(1, -1)), ...wrong]
  same(inOrder(raised), inOrder(LOYALTY_ALERT_KINDS), `the alerts (${inOrder(raised)})`)
})
