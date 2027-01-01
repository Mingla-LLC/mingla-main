// #4943 step 1: "near you" served from CDN cell snapshots (server only, no app change).
//
// MINGLA-INVARIANT: I-4943-A1-CLIENT | issue #4943 | servingClient.selectServableRows over the cell snapshots returns exactly the legacy issue_1384_query_servable_places_by_signal rows in the legacy order (24 captured pg17 cases: 2 cities x 3 signals x 2 price filters x 2 radii, with exclusions, a limit and a cross-currency price filter), and coverCells covers every point within the radius.
// MINGLA-INVARIANT: I-4943-G1-DECK | issue #4943 | in the snapshot cohort a deck open makes zero calls to the shared RPC issue_1384_query_servable_places_by_signal, serves the same cards in the same order as the legacy path, and re-reads place_pool once per 100 selected places at most; at pct 0 nothing changes.
//
// MINGLA-INVARIANT: I-4943-F1-FALLBACK | issue #4943 | in the snapshot cohort, a chip whose snapshot cannot be used (route 5xx, a cell not built yet, an unreadable body, a fetch slower than the timeout, or a failed hydration read) is answered by the legacy RPC for that chip, so the deck is the legacy deck: never an error deck, never a silently missing or empty category.
// MINGLA-INVARIANT: I-4943-F5-TAKEDOWN | issue #4943 | a place taken down after the snapshot was built is never served, and the chip still returns as many places as the legacy RPC would (the snapshot is over-read before hydration and trimmed after).
//
// FAILS-ON-REVERT: S-1 fails on the pre-#4943 discover-cards (it always calls the shared RPC);
// L-a, L-b and L-c fail when hydration reads every id at once, L-e when the in-flight limit is not shared by the whole lookup, L-f when queued batches run after a failure; L-d1 and L-d2 fail without the
// single retry of a thrown cell fetch.
// P-1 fails if the overlay's order, radius, floor, exclusion or price predicate drifts from the
// legacy RPC; C-1..C-4 fail if the grid cover misses a cell.
//
// The parity fixture (fixtures/issue_4943_parity.json) was captured from a local PostgreSQL 17
// replay of every migration through 20290211004943 running the same fixture as
// supabase/migrations/__tests__/issue_4943_serving_place_cells.implementor.pg17.test.sql. The
// public payload carries order only, so the captured cells were re-keyed with a stand-in
// strictly increasing transform (3 * score^1.7 + 11) and a 120-floor flag; the legacy answers
// are the captured ones. The pg17 suite proves parity with the real (non-public) transform.
//
// MINGLA-INVARIANT: I-4943-ORDER-ONLY-CLIENT | issue #4943 | the client orders and floors snapshot rows only by the order key and the 120 flag, takes signal scores from the server-side hydration read, and never serves a row whose score is missing or below the chip floor at hydration time.
//
// Run: deno test --allow-read --allow-env --no-check supabase/functions/discover-cards/__tests__/issue_4943_serving_parity.test.ts

import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handleDiscoverCards, resetAdminPctCacheForTests } from '../index.ts';
import { resetVenueDeckFlagCacheForTests } from '../hostedLead.ts';
import {
  CellCache,
  type CellRow,
  cellId,
  coverCells,
  hydrateServableRows,
  legacyDistanceM,
  placesUrl,
  selectServableRows,
  SERVING_ORIGIN,
  ServingError,
} from '../../_shared/servingClient.ts';

const fixture = JSON.parse(
  await Deno.readTextFile(new URL('./fixtures/issue_4943_parity.json', import.meta.url)),
) as {
  cases: Array<{
    signalId: string; filterMin: number; lat: number; lng: number; radiusM: number;
    exclude: string[]; limit: number;
    price: { currency: string | null; minMinor: number | null; maxMinor: number | null; fxSnapshotId: string | null };
    legacy: string[];
  }>;
  cells: Record<string, CellRow[]>;
  projections: Record<string, Record<string, unknown>>;
};

/** A fetch that answers the places route from a map of `${signal}|${cell}` -> rows. */
function cellFetch(cells: Record<string, CellRow[]>, seen: string[] = []) {
  return (url: string): Promise<Response> => {
    seen.push(url);
    const u = new URL(url);
    assertEquals(`${u.origin}${u.pathname}`, `${SERVING_ORIGIN}/api/explore/v1/places`);
    const key = `${u.searchParams.get('signal')}|${u.searchParams.get('cell')}`;
    return Promise.resolve(new Response(JSON.stringify({
      contract: 2, signal: u.searchParams.get('signal'), cell: u.searchParams.get('cell'),
      state: cells[key] ? 'built' : 'empty',
      version: cells[key] ? 1 : null, builtAt: null, rows: cells[key] ?? [],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
}

function projectionDb(calls: string[] = []) {
  return {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push(fn);
      assertEquals(fn, 'place_discovery_ranges_for_viewer');
      assertEquals(args.p_display_currency, 'USD');
      const ids = args.p_place_pool_ids as string[];
      return Promise.resolve({ data: ids.map((id) => fixture.projections[id]).filter(Boolean), error: null });
    },
  };
}

// ── C: the grid cover ────────────────────────────────────────────────────────

Deno.test('C-1 small radii use level-0 cells, large radii level-1', () => {
  assert(coverCells(35.78, -78.64, 5000).every((c) => c.startsWith('0:')));
  assert(coverCells(35.78, -78.64, 58_500).every((c) => c.startsWith('1:')));
  assert(coverCells(35.78, -78.64, 4400).length <= 9, 'a walking radius reads at most 3 x 3 cells');
  assert(coverCells(35.78, -78.64, 100_000).length <= 25, 'the widest radius reads at most 5 x 5 cells');
});

Deno.test('C-2 every point inside the radius lies in a covered cell (property, 4000 points)', () => {
  let seed = 4943;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const centres = [[35.78, -78.64], [6.45, 3.39], [64.1, -21.9], [-17.7, 179.95], [-17.7, -179.97], [51.5, -0.12]];
  for (const [lat, lng] of centres) {
    for (const radius of [1500, 9999, 10_001, 58_500, 100_000]) {
      const cover = new Set(coverCells(lat, lng, radius));
      for (let k = 0; k < 140; k += 1) {
        const pLat = lat + (rand() - 0.5) * 2 * (radius / 100_000);
        let pLng = lng + (rand() - 0.5) * 2 * (radius / (100_000 * Math.cos((lat * Math.PI) / 180)));
        if (pLng > 180) pLng -= 360;
        if (pLng < -180) pLng += 360;
        if (legacyDistanceM(lat, lng, pLat, pLng) > radius) continue;
        const level = radius <= 10_000 ? 0 : 1;
        assert(cover.has(cellId(level, pLat, pLng)), `(${pLat}, ${pLng}) within ${radius} m of (${lat}, ${lng}) is not covered`);
      }
    }
  }
});

Deno.test('C-3 the cover splits at the antimeridian', () => {
  const cover = coverCells(-17.7, 179.98, 8000);
  assert(cover.some((c) => c.endsWith(':1799')), 'east side');
  assert(cover.some((c) => c.endsWith(':-1800')), 'wrapped west side');
});

Deno.test('C-5 near a pole every longitude is covered', () => {
  const cover = coverCells(89.95, 0, 15000);
  const lngCols = new Set(cover.map((c) => c.split(':')[2]));
  assertEquals(lngCols.size, 721, 'every level-1 longitude column from -360 to 360');
});

Deno.test('C-4 the cell id matches SQL issue_4943_cell_id (floor of IEEE division)', () => {
  // Values read back from the pg17 replay: SELECT issue_4943_cell_id(0, 35.3, -78.6), ...
  // including the IEEE quirks (0.3 / 0.1 = 2.999..., 0.7 / 0.1 = 6.999...).
  assertEquals(cellId(0, 35.3, -78.6), '0:352:-786');
  assertEquals(cellId(1, 35.3, -78.6), '1:70:-158');
  assertEquals(cellId(0, -0.05, 0.05), '0:-1:0');
  assertEquals(cellId(0, 0.3, 0.7), '0:2:6');
});

// ── P: parity with the legacy RPC ────────────────────────────────────────────

Deno.test('P-1 every captured case returns the legacy rows in the legacy order', async () => {
  assertEquals(fixture.cases.length, 24);
  let nonEmpty = 0;
  for (const c of fixture.cases) {
    const cache = new CellCache({ fetch: cellFetch(fixture.cells) });
    const rows = await selectServableRows({ ...c }, cache, projectionDb());
    assertEquals(rows.map((r) => r[0]), c.legacy, `${c.signalId} ${c.radiusM} m price=${c.price.currency}`);
    if (c.legacy.length > 0) nonEmpty += 1;
  }
  assert(nonEmpty >= 20, 'the fixture is not vacuous');
});

Deno.test('P-2 rows in the filter currency are decided without a database call', async () => {
  const usd = fixture.cases.find((c) => c.price.currency === 'USD' && c.lat > 30 && c.legacy.length > 0)!;
  const calls: string[] = [];
  const rows = await selectServableRows({ ...usd }, new CellCache({ fetch: cellFetch(fixture.cells) }), projectionDb(calls));
  assertEquals(rows.map((r) => r[0]), usd.legacy);
  assertEquals(calls, [], 'USD places under a USD filter need no projection');
});

Deno.test('P-3 a floor below the serving floor and a failing route are errors, not silent empties', async () => {
  const c = fixture.cases[0];
  await assertRejects(() => selectServableRows({ ...c, filterMin: 50 }, new CellCache({ fetch: cellFetch(fixture.cells) }), projectionDb()));
  await assertRejects(() => selectServableRows({ ...c, filterMin: 100 }, new CellCache({ fetch: cellFetch(fixture.cells) }), projectionDb()),
    ServingError, 'not a floor the snapshot answers');
  const down = () => Promise.resolve(new Response('{}', { status: 502 }));
  await assertRejects(() => selectServableRows({ ...c }, new CellCache({ fetch: down }), projectionDb()));
});

Deno.test('P-4 one fetch per (signal, cell) per request, canonical URL', async () => {
  const seen: string[] = [];
  const cache = new CellCache({ fetch: cellFetch(fixture.cells, seen) });
  const c = fixture.cases.find((x) => x.radiusM > 10_000)!;
  await selectServableRows({ ...c }, cache, projectionDb());
  await selectServableRows({ ...c, filterMin: c.filterMin === 80 ? 120 : 80 }, cache, projectionDb());
  assertEquals(seen.length, coverCells(c.lat, c.lng, c.radiusM).length);
  assertEquals(seen[0], placesUrl(SERVING_ORIGIN, c.signalId, coverCells(c.lat, c.lng, c.radiusM)[0]));
});

// ── H: hydration ─────────────────────────────────────────────────────────────

function placeRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, google_place_id: `g-${id}`, name: `Place ${id}`, address: 'Lagos', lat: 6.451, lng: 3.4, rating: 4.5,
    review_count: 100, price_level: null, price_range_start_cents: null, price_range_end_cents: null,
    opening_hours: null, website: null, photos: [], stored_photo_urls: ['https://example.test/p.jpg'],
    types: ['bar'], primary_type: 'bar', generative_summary: 'pitch',
    ai_signal_scores: { drinks: { reasoning: 'why', score_0_to_100: '87' } },
    utc_offset_minutes: 60, national_phone_number: '0801', country_code: 'NG',
    is_servable: true, is_active: true, ...extra,
  };
}

Deno.test('H-1 hydration keeps the legacy row shape, drops places taken down since the build, one read', async () => {
  let reads = 0;
  const scoreAsks: string[] = [];
  const SCORES: Record<string, number> = { 'drinks|p1': 150, 'drinks|gone': 140, 'play|p1': 130, 'drinks|low': 100 };
  const db = {
    from(table: string) {
      reads += 1;
      if (table === 'place_scores') {
        return {
          select: () => ({
            eq: (_c: string, sig: string) => ({
              in: (_c2: string, ids: string[]) => {
                scoreAsks.push(`${sig}:${[...ids].sort().join(',')}`);
                return Promise.resolve({
                  data: Object.entries(SCORES)
                    .map(([k, score]) => ({ signal_id: k.split('|')[0], place_id: k.split('|')[1], score, contributions: { c: 1 } }))
                    .filter((r) => ids.includes(r.place_id) && r.signal_id === sig),
                  error: null,
                });
              },
            }),
          }),
        };
      }
      assertEquals(table, 'place_pool');
      return {
        select: () => ({
          in: (_c: string, ids: string[]) => Promise.resolve({
            data: ids.map((id) => id === 'gone' ? placeRow(id, { is_servable: false }) : placeRow(id)),
            error: null,
          }),
        }),
      };
    },
  };
  const row = (id: string, key: number, p120: 0 | 1 = 1): CellRow => [id, 6.451, 3.4, key, 100, p120, null, null, null, null];
  const [a, b] = await hydrateServableRows(db, [
    { signalId: 'drinks', filterMin: 120, rows: [row('p1', 9.5), row('gone', 9.1), row('low', 8.0), row('noscore', 7)] },
    { signalId: 'play', filterMin: 80, rows: [row('p1', 3.3, 1)] },
  ]);
  assertEquals(reads, 3, 'one place read, and one score read per signal');
  assertEquals(scoreAsks.sort(), ['drinks:gone,low,noscore,p1', 'play:p1'], 'each signal asks only for its own kept places (N3)');
  assertEquals(a.map((r) => r.place_id), ['p1'], 'taken down, lowered below the floor since the build, or unscored: not served');
  assertEquals(a[0].signal_score, 150, 'the card score comes from the server-side read, not the public order key');
  assertEquals(a[0].signal_contributions, { c: 1 });
  assertEquals(a[0].ai_reasoning, { reasoning: 'why', score_0_to_100: '87' });
  assertEquals(a[0].ai_score_raw, 87);
  assertEquals(b[0].ai_reasoning, null);
  assertEquals(Object.keys(a[0]).sort(), [
    'address', 'ai_reasoning', 'ai_score_raw', 'country_code', 'generative_summary', 'google_place_id', 'lat', 'lng',
    'name', 'national_phone_number', 'opening_hours', 'photos', 'place_id', 'price_level', 'price_range_end_cents',
    'price_range_start_cents', 'primary_type', 'rating', 'review_count', 'signal_contributions', 'signal_score',
    'stored_photo_urls', 'types', 'utc_offset_minutes', 'website',
  ]);
});

// ── S: the deck end to end (discover-cards) ──────────────────────────────────

const USER = { lat: 6.45, lng: 3.4 };
const ALL_DAY = { periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 0, minute: 0 }, close: { day, hour: 23, minute: 59 } })) };
// signal -> places (id, score, reviews, lat offset)
const DEFAULT_PLACES: Record<string, Array<[string, number, number | null, number]>> = {
  drinks: [['d1', 190, 50, 0.001], ['d2', 180, null, 0.02], ['d3', 170, 900, -0.3], ['d4', 125, 10, 0.004], ['d5', 119, 99, 0.002]],
  play: [['p1', 200, 10, 0.01], ['p2', 150, 20, -0.05], ['d1', 140, 50, 0.001]],
};

type LookupFault = (table: string, ids: string[], readNo: number) => boolean;

function deckDb(snapshotPct: number, SIGNAL_PLACES: Record<string, Array<[string, number, number | null, number]>> = DEFAULT_PLACES, takenDown = new Set<string>(), fault?: LookupFault) {
  const calls: string[] = [];
  const placeReads: string[][] = [];
  const scoreReads: string[][] = [];
  const all = new Map<string, Record<string, unknown>>();
  for (const [sig, places] of Object.entries(SIGNAL_PLACES)) {
    for (const [id, , reviews, dLat] of places) {
      all.set(id, { ...placeRow(id, { lat: USER.lat + dLat, lng: USER.lng, review_count: reviews, opening_hours: ALL_DAY, is_servable: !takenDown.has(id) }), sig });
    }
  }
  const legacyRows = (sig: string, filterMin: number, exclude: string[], limit: number) =>
    (SIGNAL_PLACES[sig] ?? [])
      .filter(([id, score]) => score >= filterMin && !exclude.includes(id) && !takenDown.has(id))
      .sort((a, b) => b[1] - a[1] || (b[2] ?? -1) - (a[2] ?? -1))
      .slice(0, limit)
      .map(([id, score]) => {
        const p = all.get(id)!;
        return {
          place_id: id, google_place_id: p.google_place_id, name: p.name, address: p.address, lat: p.lat, lng: p.lng,
          rating: p.rating, review_count: p.review_count, price_level: null, price_range_start_cents: null,
          price_range_end_cents: null, opening_hours: p.opening_hours, website: null, photos: [],
          stored_photo_urls: p.stored_photo_urls, types: p.types, primary_type: p.primary_type,
          generative_summary: p.generative_summary, signal_score: score, signal_contributions: {},
          ai_reasoning: (p.ai_signal_scores as any)[sig] ?? null, ai_score_raw: (p.ai_signal_scores as any)[sig] ? 87 : null,
        };
      });
  const client = {
    calls,
    placeReads,
    scoreReads,
    rpc(fn: string, args: Record<string, unknown> = {}) {
      calls.push(fn);
      if (fn === 'issue_1384_query_servable_places_by_signal') {
        return Promise.resolve({ data: legacyRows(String(args.p_signal_id), Number(args.p_filter_min), (args.p_exclude_place_ids as string[]) ?? [], Number(args.p_limit)), error: null });
      }
      if (fn === 'get_effective_tier') return Promise.resolve({ data: 'free', error: null });
      if (fn === 'issue_1384_supported_currencies') return Promise.resolve({ data: [{ code: 'NGN', minor_unit_exponent: 2 }], error: null });
      return Promise.resolve({ data: [], error: null });
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const q: any = {
        select: () => q,
        eq: (c: string, v: unknown) => { filters[c] = v; return q; },
        in: (c: string, ids: string[]) => { filters[`in:${c}`] = ids; return q; },
        lt: () => q,
        maybeSingle: () => Promise.resolve(table === 'admin_config'
          ? { data: { value: filters.key === 'issue_4943_places_snapshot_pct' ? snapshotPct : 100 }, error: null }
          : { data: null, error: null }),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
          const asked = (filters['in:id'] ?? filters['in:place_id']) as string[] | undefined;
          if (asked && fault?.(table, asked, (table === 'place_pool' ? placeReads : scoreReads).length + 1)) {
            if (table === 'place_pool') placeReads.push(asked);
            return Promise.resolve({ data: null, error: { message: 'Request headers too large' } }).then(ok, bad);
          }
          if (table === 'place_pool') {
            const ids = (filters['in:id'] as string[]) ?? [];
            placeReads.push(ids);
            return Promise.resolve({ data: ids.map((id) => all.get(id)).filter(Boolean), error: null }).then(ok, bad);
          }
          if (table === 'place_scores') {
            const ids = new Set((filters['in:place_id'] as string[]) ?? []);
            const sigs = new Set([String(filters.signal_id)]);
            scoreReads.push([...ids]);
            const data = Object.entries(SIGNAL_PLACES).flatMap(([sig, places]) => places
              .filter(([id]) => ids.has(id) && sigs.has(sig))
              .map(([id, score]) => ({ place_id: id, signal_id: sig, score, contributions: {} })));
            return Promise.resolve({ data, error: null }).then(ok, bad);
          }
          return Promise.resolve({ data: [], error: null }).then(ok, bad);
        },
      };
      return q;
    },
  };
  return client;
}

function snapshotCells(SIGNAL_PLACES = DEFAULT_PLACES): Record<string, CellRow[]> {
  const cells: Record<string, CellRow[]> = {};
  for (const [sig, places] of Object.entries(SIGNAL_PLACES)) {
    for (const [id, score, reviews, dLat] of places) {
      if (score < 80) continue;
      for (const level of [0, 1] as const) {
        const key = `${sig}|${cellId(level, USER.lat + dLat, USER.lng)}`;
        (cells[key] ??= []).push([id, USER.lat + dLat, USER.lng, score * 2 + 5, reviews, score >= 120 ? 1 : 0, null, null, null, null]);
      }
    }
  }
  return cells;
}

function jwt(sub: string): string {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${b64({ alg: 'none' })}.${b64({ sub })}.sig`;
}

type DeckOpts = {
  places?: Record<string, Array<[string, number, number | null, number]>>;
  takenDown?: Set<string>;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  categories?: string[];
  limit?: number;
  timeoutMs?: number;
  fault?: LookupFault;
};

async function deck(snapshotPct: number, travel: { mode: string; minutes: number }, exclude: string[] = [], o: DeckOpts = {}) {
  resetVenueDeckFlagCacheForTests();
  resetAdminPctCacheForTests();
  const places = o.places ?? DEFAULT_PLACES;
  const db = deckDb(snapshotPct, places, o.takenDown, o.fault);
  const seen: string[] = [];
  const req = new Request('https://example.test/functions/v1/discover-cards', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt('u-4943')}` },
    body: JSON.stringify({
      categories: o.categories ?? ['drinks_and_music', 'play'], location: USER, travelMode: travel.mode,
      travelConstraintValue: travel.minutes, dateOption: 'today', excludeCardIds: exclude,
      ...(o.limit ? { limit: o.limit } : {}),
    }),
  });
  const base = cellFetch(snapshotCells(places), seen);
  const res = await handleDiscoverCards(req, {
    adminClient: db,
    servingFetch: o.fetch ? (url: string, init?: RequestInit) => { seen.push(url); return o.fetch!(url, init); } : base,
    servingTimeoutMs: o.timeoutMs,
  });
  const body = await res.json();
  return { db, seen, body, status: res.status };
}

const strip = (cards: any[]) => cards.map(({ _signal_contributions: _c, ...rest }) => rest);

Deno.test('O-1 snapshot rows carry an order key and a floor flag, never a score', async () => {
  const sample = Object.values(fixture.cells)[0][0];
  assertEquals(sample.length, 10);
  assert(sample[5] === 0 || sample[5] === 1);
  const src = await Deno.readTextFile(new URL('../../_shared/servingClient.ts', import.meta.url));
  assert(!/signal_score:\s*r\[3\]/.test(src), 'the card score never comes from the snapshot row');
});

for (const travel of [{ mode: 'walking', minutes: 30 }, { mode: 'driving', minutes: 60 }]) {
  Deno.test(`S-1 ${travel.mode}: snapshot cohort makes zero shared RPC calls and serves the legacy deck`, async () => {
    const legacy = await deck(0, travel, ['p2']);
    const served = await deck(100, travel, ['p2']);
    assertEquals(legacy.status, 200);
    assertEquals(served.status, 200);
    assert(legacy.db.calls.includes('issue_1384_query_servable_places_by_signal'), 'pct 0 keeps the legacy path');
    assertEquals(legacy.seen.length, 0, 'pct 0 fetches no snapshot');
    assertEquals(served.db.calls.filter((c) => c === 'issue_1384_query_servable_places_by_signal').length, 0,
      'G1: the shared RPC is not called on the request path');
    assert(served.seen.length > 0);
    assert(legacy.body.cards.length > 0, 'the deck is not empty');
    assertEquals(strip(served.body.cards), strip(legacy.body.cards), 'same cards, same order, same fields');
    assertEquals(served.db.placeReads.length, 1, 'one place_pool read for hydration; enrichment is not repeated');
    assertEquals(served.db.scoreReads.length, 2, 'one server-side score read per signal (drinks, play)');
  });
}

// ── F: fallbacks and takedowns (rework after the tester's FAIL on 33584188d1) ──

const DRIVE = { mode: 'driving', minutes: 60 };
const legacyCalls = (d: { db: { calls: string[] } }) => d.db.calls.filter((c) => c === 'issue_1384_query_servable_places_by_signal').length;
const status = (code: number, body: unknown = { error: 'x' }) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } }));

Deno.test('F1-a the route failing (502) serves the legacy deck, not an error deck', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  const served = await deck(100, DRIVE, ['p2'], { fetch: status(502) });
  assertEquals(served.status, 200);
  assertEquals(legacyCalls(served), 2, 'each chip fell back to the legacy RPC');
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('F1-b one chip failing falls back for that chip only; no category goes missing', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  const good = cellFetch(snapshotCells());
  const served = await deck(100, DRIVE, ['p2'], {
    fetch: (url) => new URL(url).searchParams.get('signal') === 'play' ? status(500)() : good(url),
  });
  assertEquals(legacyCalls(served), 1, 'only the failing chip used the legacy RPC');
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('F1-c an unreadable body falls back', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  const served = await deck(100, DRIVE, ['p2'], { fetch: () => Promise.resolve(new Response('<html>oops', { status: 200 })) });
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('F2 a cell not built yet (503, or state unbuilt) falls back instead of serving an empty deck', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  assert(legacy.body.cards.length > 0);
  const notReady = await deck(100, DRIVE, ['p2'], { fetch: status(503, { error: 'not_ready' }) });
  assertEquals(strip(notReady.body.cards), strip(legacy.body.cards));
  const unbuilt = await deck(100, DRIVE, ['p2'], {
    fetch: (url) => {
      const u = new URL(url);
      return status(200, { contract: 2, signal: u.searchParams.get('signal'), cell: u.searchParams.get('cell'), state: 'unbuilt', version: null, builtAt: null, rows: [] })();
    },
  });
  assertEquals(strip(unbuilt.body.cards), strip(legacy.body.cards));
  assertEquals(legacyCalls(unbuilt), 2);
});

Deno.test('F6 a hung route is abandoned after the timeout and the chip falls back', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  const hung: Array<Promise<Response>> = [];
  const hang = (_url: string, init?: RequestInit) => {
    const answer = new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response('{}', { status: 200 })), 2000);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('timed out', 'TimeoutError')); });
    });
    hung.push(answer);
    return answer;
  };
  const t0 = Date.now();
  const served = await deck(100, DRIVE, ['p2'], { fetch: hang, timeoutMs: 100 });
  assert(Date.now() - t0 < 1500, `the deck waited ${Date.now() - t0} ms for a hung route`);
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
  // A chip gives up on its first failed cell; let the other cells' retries time out too.
  await Promise.allSettled(hung);
});

Deno.test('F6-b the default timeout is about 1.5 s', async () => {
  const { SERVING_FETCH_TIMEOUT_MS } = await import('../../_shared/servingClient.ts');
  assert(SERVING_FETCH_TIMEOUT_MS >= 1000 && SERVING_FETCH_TIMEOUT_MS <= 2000);
});

Deno.test('F5 a place taken down after the build is not served and the chip is not one short', async () => {
  // 110 drinks places in range, limit 100: the chip's cap is 100.
  const many: Record<string, Array<[string, number, number | null, number]>> = {
    drinks: Array.from({ length: 110 }, (_, k) => [`m${String(k).padStart(3, '0')}`, 199 - k * 0.5, 1000 - k, 0.001 + k * 0.0001]),
  };
  const takenDown = new Set(['m003']);
  const legacy = await deck(0, DRIVE, [], { places: many, takenDown, categories: ['drinks_and_music'], limit: 100 });
  const served = await deck(100, DRIVE, [], { places: many, takenDown, categories: ['drinks_and_music'], limit: 100 });
  assertEquals(legacy.body.cards.length, 100);
  assertEquals(served.body.cards.length, 100, 'the chip still returns its full 100');
  assertEquals(served.body.cards.some((c: any) => c.id === 'm003'), false, 'the taken-down place is never served');
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
  assertEquals(legacyCalls(served), 0);
});

// ── L: large decks (the lookup is batched; a thrown cell fetch is retried once) ─

const TEN_CHIPS = ['drinks_and_music', 'brunch', 'casual_food', 'upscale_fine_dining', 'nature', 'play', 'creative_arts', 'movies', 'theatre', 'icebreakers'];
const TEN_SIGNALS = ['drinks', 'brunch', 'casual_food', 'fine_dining', 'nature', 'play', 'creative_arts', 'movies', 'theatre', 'icebreakers'];
const LARGE: Record<string, Array<[string, number, number | null, number]>> = Object.fromEntries(
  TEN_SIGNALS.map((sig) => [sig, Array.from({ length: 40 }, (_, k): [string, number, number | null, number] =>
    [`${sig}-${String(k).padStart(2, '0')}`, 199 - k, 500 - k, 0.001 + k * 0.0001])]),
);

async function withWarnings<T>(run: () => Promise<T>): Promise<{ result: T; fallbackLines: string[] }> {
  const warn = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const result = await run();
    return { result, fallbackLines: lines.filter((l) => l.includes('serving_fallback')) };
  } finally {
    console.warn = warn;
  }
}

/** 10 selections x 110 rows; neighbours share 5 places, so the ids overlap. */
function largeSelections(): Array<{ signalId: string; filterMin: number; rows: CellRow[] }> {
  return Array.from({ length: 10 }, (_, s) => ({
    signalId: `sig${s}`,
    filterMin: 80,
    rows: Array.from({ length: 110 }, (_, k): CellRow =>
      [`p${String(s * 105 + k).padStart(4, '0')}`, 6.451, 3.4, 500 - k, 100, 1, null, null, null, null]),
  }));
}

/** Records every `.in()` read; answers after a tick, newest row first; can fail one. */
function recordingDb(fail?: (table: string, readNo: number) => boolean) {
  const reads: Array<{ table: string; signal: string | null; ids: string[] }> = [];
  const flight = { now: new Map<string, number>(), max: 0 };
  const answer = (table: string, signal: string | null, ids: string[]) => {
    reads.push({ table, signal, ids: [...ids] });
    const readNo = reads.filter((r) => r.table === table && r.signal === signal).length;
    const key = `${table}|${signal}`;
    flight.now.set(key, (flight.now.get(key) ?? 0) + 1);
    flight.max = Math.max(flight.max, flight.now.get(key)!);
    return new Promise((resolve) => setTimeout(() => {
      flight.now.set(key, flight.now.get(key)! - 1);
      if (fail?.(table, readNo)) return resolve({ data: null, error: { message: 'boom' } });
      const data = table === 'place_pool'
        ? ids.map((id) => placeRow(id, { is_servable: !id.endsWith('7') }))
        : ids.filter((id) => !id.endsWith('3')).map((id) => ({ place_id: id, signal_id: signal, score: 100 + Number(id.slice(1)) % 50, contributions: { id } }));
      resolve({ data: data.reverse(), error: null });
    }, 1));
  };
  return {
    reads,
    flight,
    from: (table: string) => ({
      select: () => ({
        in: (_c: string, ids: string[]) => answer(table, null, ids),
        eq: (_c: string, signal: string) => ({ in: (_c2: string, ids: string[]) => answer(table, signal, ids) }),
      }),
    }),
  };
}

Deno.test('L-a a large lookup reads at most 100 ids at a time and returns the same rows in the same order', async () => {
  const selections = largeSelections();
  const db = recordingDb();
  const out = await hydrateServableRows(db, selections);
  const over = db.reads.filter((r) => r.ids.length > 100).map((r) => r.ids.length);
  assertEquals(over, [], 'no read carries more than 100 ids');
  const askedPlaces = db.reads.filter((r) => r.table === 'place_pool').flatMap((r) => r.ids);
  const distinct = [...new Set(selections.flatMap((s) => s.rows.map((r) => r[0])))];
  assertEquals([...askedPlaces].sort(), [...distinct].sort(), 'every place asked exactly once');
  for (const s of selections) {
    const asked = db.reads.filter((r) => r.table === 'place_scores' && r.signal === s.signalId).flatMap((r) => r.ids);
    assertEquals(asked.sort(), s.rows.map((r) => r[0]).sort(), `${s.signalId}: every score asked exactly once`);
  }
  assert(db.flight.max > 1 && db.flight.max <= 6, `batches in flight per lookup: ${db.flight.max}`);
  const expected = selections.map((s) => s.rows.map((r) => r[0]).filter((id) => !id.endsWith('7') && !id.endsWith('3'))
    .map((id) => {
      const p = placeRow(id);
      return {
        place_id: id, google_place_id: p.google_place_id, name: p.name, address: p.address, lat: p.lat, lng: p.lng,
        rating: p.rating, review_count: p.review_count, price_level: null, price_range_start_cents: null,
        price_range_end_cents: null, opening_hours: null, website: null, photos: [], stored_photo_urls: p.stored_photo_urls,
        types: p.types, primary_type: p.primary_type, generative_summary: p.generative_summary,
        signal_score: 100 + Number(id.slice(1)) % 50, signal_contributions: { id }, ai_reasoning: null, ai_score_raw: null,
        utc_offset_minutes: 60, national_phone_number: '0801', country_code: 'NG',
      };
    }));
  assertEquals(out, expected);
});

Deno.test('L-b a 10-category deck whose ids would not fit one URL is served from the snapshot', async () => {
  const tooLong: LookupFault = (_table, ids) => ids.length > 120;
  const o = { places: LARGE, categories: TEN_CHIPS };
  const { result: served, fallbackLines } = await withWarnings(() => deck(100, DRIVE, [], { ...o, fault: tooLong }));
  assertEquals(legacyCalls(served), 0, 'no chip used the legacy RPC');
  assertEquals(fallbackLines, []);
  assert(served.db.placeReads.flat().length > 120, 'the deck really is larger than one read');
  const legacy = await deck(0, DRIVE, [], o);
  assert(served.body.cards.length > 0);
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('L-c one failed batch fails the whole lookup and every chip falls back', async () => {
  await assertRejects(
    () => hydrateServableRows(recordingDb((table, readNo) => table === 'place_pool' && readNo === 2), largeSelections()),
    ServingError, 'hydration failed: boom',
  );
  await assertRejects(
    () => hydrateServableRows(recordingDb((table, readNo) => table === 'place_scores' && readNo === 2), largeSelections()),
    ServingError, 'score read failed: boom',
  );
  const secondPlaceRead: LookupFault = (table, _ids, readNo) => table === 'place_pool' && readNo === 2;
  const o = { places: LARGE, categories: TEN_CHIPS };
  const legacy = await deck(0, DRIVE, [], o);
  const { result: served, fallbackLines } = await withWarnings(() => deck(100, DRIVE, [], { ...o, fault: secondPlaceRead }));
  assertEquals(legacyCalls(served), TEN_CHIPS.length, 'no partial deck: every chip used the legacy RPC');
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
  assertEquals(fallbackLines.length, 1);
  assert(fallbackLines[0].includes(`count=10 of=10 reasons=`), fallbackLines[0]);
  assert(fallbackLines[0].endsWith(' ids=400'), `10 signals x 40 distinct places: ${fallbackLines[0]}`);
});

Deno.test('L-d1 a cell fetch that times out once is retried with a fresh timeout and served from the snapshot', async () => {
  const legacy = await deck(0, DRIVE, ['p2']);
  const good = cellFetch(snapshotCells());
  const tries = new Map<string, number>();
  const served = await deck(100, DRIVE, ['p2'], {
    timeoutMs: 100,
    fetch: (url, init) => {
      const n = (tries.get(url) ?? 0) + 1;
      tries.set(url, n);
      if (n > 1) {
        assertEquals(init?.signal?.aborted, false, 'the retry has its own timeout');
        return good(url);
      }
      return new Promise<Response>((_resolve, reject) => {
        const hold = setTimeout(() => reject(new Error('the timeout never fired')), 2000);
        init?.signal?.addEventListener('abort', () => { clearTimeout(hold); reject(new DOMException('timed out', 'TimeoutError')); });
      });
    },
  });
  assertEquals(legacyCalls(served), 0, 'served from the snapshot');
  assertEquals([...new Set(tries.values())], [2]);
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('L-d2 a fetch that throws twice falls back; a 503 answer is not retried', async () => {
  const c = fixture.cases[0];
  let calls = 0;
  const dropped = () => { calls += 1; return Promise.reject(new TypeError('error sending request')); };
  const cell = coverCells(c.lat, c.lng, c.radiusM)[0];
  await assertRejects(() => new CellCache({ fetch: dropped }).rows(c.signalId, cell), ServingError, 'serving fetch failed');
  assertEquals(calls, 2, 'one retry, no more');
  calls = 0;
  const notReady = () => { calls += 1; return Promise.resolve(new Response('{}', { status: 503 })); };
  await assertRejects(() => new CellCache({ fetch: notReady }).rows(c.signalId, cell), ServingError, 'serving 503');
  assertEquals(calls, 1, 'an answered request is not retried');
  const legacy = await deck(0, DRIVE, ['p2']);
  const served = await deck(100, DRIVE, ['p2'], { fetch: dropped });
  assertEquals(legacyCalls(served), 2);
  assertEquals(strip(served.body.cards), strip(legacy.body.cards));
});

Deno.test('L-e one lookup has at most 6 reads in flight across places and every signal', async () => {
  const selections = largeSelections();
  const inner = recordingDb();
  let now = 0;
  let max = 0;
  const track = async (read: Promise<unknown>) => {
    now += 1;
    max = Math.max(max, now);
    try {
      return await read;
    } finally {
      now -= 1;
    }
  };
  const db = {
    from: (table: string) => ({
      select: () => ({
        in: (c: string, ids: string[]) => track(inner.from(table).select().in(c, ids)),
        eq: (c: string, v: string) => ({ in: (c2: string, ids: string[]) => track(inner.from(table).select().eq(c, v).in(c2, ids)) }),
      }),
    }),
  };
  const out = await hydrateServableRows(db, selections);
  assert(max <= 6, `reads in flight at once: ${max}`);
  assert(max > 1, 'batches still run side by side');
  const distinct = [...new Set(selections.flatMap((s) => s.rows.map((r) => r[0])))];
  assertEquals(inner.reads.filter((r) => r.table === 'place_pool').flatMap((r) => r.ids).sort(), distinct.sort(), 'every place asked exactly once');
  for (const s of selections) {
    const asked = inner.reads.filter((r) => r.table === 'place_scores' && r.signal === s.signalId).flatMap((r) => r.ids);
    assertEquals(asked.sort(), s.rows.map((r) => r[0]).sort(), `${s.signalId}: every score asked exactly once`);
  }
  assertEquals(out, await hydrateServableRows(recordingDb(), selections));
});

for (const how of ['answer with an error', 'throw'] as const) {
  Deno.test(`L-f when reads ${how}, the lookup fails after one round and starts no queued batch (${how})`, async () => {
    const delay = 200;
    let started = 0;
    const inFlight: Array<Promise<unknown>> = [];
    const read = () => {
      const n = started++;
      // The later reads of the round fail a little after the lookup has already failed.
      const answer = new Promise((resolve, reject) => setTimeout(() => {
        if (how === 'throw') return reject(new TypeError(`boom ${n}`));
        resolve({ data: null, error: { message: `boom ${n}` } });
      }, delay + n * 5));
      inFlight.push(answer);
      return answer;
    };
    const db = { from: () => ({ select: () => ({ in: read, eq: () => ({ in: read }) }) }) };
    const t0 = Date.now();
    const error = await assertRejects(() => hydrateServableRows(db, largeSelections())) as Error;
    const elapsed = Date.now() - t0;
    assertEquals(started, 6, 'reads started when the lookup failed');
    assert(elapsed < delay * 3, `failed after ${elapsed} ms: one round is about ${delay} ms`);
    if (how === 'throw') assertEquals(error.message, 'boom 0');
    else {
      assert(error instanceof ServingError);
      assertEquals(error.message, 'hydration failed: boom 0');
    }
    await Promise.allSettled(inFlight);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assertEquals(started, 6, 'nothing queued was started afterwards');
  });
}
