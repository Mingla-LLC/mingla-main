// #4842 — the server's payout country -> currency list equals the app's.
//
// The bank's currency (and so the currency every creator rate is priced in)
// comes from issue_4842_payout_country_currency(text) on the server and from
// payoutCountry(code).currency in the app. Both must name exactly the payout
// countries in payoutService PAYOUT_COUNTRIES, with the currency from
// countryCurrencyService countryToCurrencyMap (USD when the map has none).
// FAILS-ON-REVERT: a country or currency added, removed or changed on one side.
// Runs under: node --experimental-strip-types --test <this file>
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '../../..');
const repoRoot = path.resolve(appRoot, '..');

async function appList() {
  const { countryToCurrencyMap } = await import(path.join(appRoot, 'src/services/countryCurrencyService.ts'));
  const source = fs.readFileSync(path.join(appRoot, 'src/services/payoutService.ts'), 'utf8');
  const block = source.match(/const PAYOUT_COUNTRY_NAMES[^=]*=\s*\[([\s\S]*?)\n\];/);
  assert.ok(block, 'PAYOUT_COUNTRY_NAMES not found in payoutService.ts');
  const codes = [...block[1].matchAll(/\['([A-Z]{2})',\s*'[^']*'\]/g)].map((m) => m[1]);
  assert.ok(codes.length > 0, 'no payout countries parsed');
  assert.match(source, /currency: countryToCurrencyMap\[code\] \?\? 'USD'/, 'payoutService no longer derives currency from countryToCurrencyMap');
  return new Map(codes.map((code) => [code, countryToCurrencyMap[code] ?? 'USD']));
}

function sqlList() {
  const dir = path.join(repoRoot, 'supabase/migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d{14}_.*\.sql$/.test(f)).sort();
  // The latest definition wins, like the migration chain.
  let body = null;
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = text.match(/FUNCTION public\.issue_4842_payout_country_currency\(p_country text\)[\s\S]*?\$function\$([\s\S]*?)\$function\$/);
    if (m) body = m[1];
  }
  assert.ok(body, 'issue_4842_payout_country_currency not found in supabase/migrations');
  const rows = [...body.matchAll(/\('([A-Z]{2})','([A-Z]{3})'\)/g)].map((m) => [m[1], m[2]]);
  assert.ok(rows.length > 0, 'no rows parsed from the SQL list');
  const map = new Map(rows);
  assert.equal(map.size, rows.length, 'a country appears twice in the SQL list');
  return map;
}

test('the SQL payout country list equals the app list, country by country', async () => {
  const app = await appList();
  const sql = sqlList();
  assert.deepEqual([...sql.keys()].sort(), [...app.keys()].sort(), 'payout countries differ');
  for (const [code, currency] of app) assert.equal(sql.get(code), currency, `${code}: app ${currency}, server ${sql.get(code)}`);
});

test('the anchors the design names', async () => {
  const app = await appList();
  assert.equal(app.get('NG'), 'NGN');
  assert.equal(app.get('GB'), 'GBP');
  assert.equal(app.get('IE'), 'EUR');
  assert.equal(app.get('US'), 'USD');
});
