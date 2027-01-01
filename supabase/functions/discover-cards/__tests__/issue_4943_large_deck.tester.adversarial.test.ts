// #4943 large decks, independent adversarial test: the real request URLs built by the
// real supabase-js client, reads that reject or throw mid-flight, and answers that
// arrive in reverse order. No network: every fetch is a local double.
//
// FAILS-ON-REVERT: every test but G-2 fails when hydration reads every id at once (O-1 on its
// wave count); G-2 fails without ids= on the log line. R-1 fails if a failed read leaves
// the lookup hanging, or if queued batches still start after it.
//
// Run: deno test --allow-read --allow-env --no-check supabase/functions/discover-cards/__tests__/issue_4943_large_deck.tester.adversarial.test.ts

import { assert, assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { handleDiscoverCards, resetAdminPctCacheForTests } from '../index.ts';
import { resetVenueDeckFlagCacheForTests } from '../hostedLead.ts';
import { cellId, type CellRow, hydrateServableRows, ServingError } from '../../_shared/servingClient.ts';

const MAX_URL_BYTES = 8_000;
const USER = { lat: 6.45, lng: 3.4 };
const CHIPS = ['drinks_and_music', 'brunch', 'casual_food', 'upscale_fine_dining', 'nature', 'play', 'creative_arts', 'movies', 'theatre', 'icebreakers'];
const SIGNALS = ['drinks', 'brunch', 'casual_food', 'fine_dining', 'nature', 'play', 'creative_arts', 'movies', 'theatre', 'icebreakers'];
const ALL_DAY = { periods: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ open: { day, hour: 0, minute: 0 }, close: { day, hour: 23, minute: 59 } })) };

const uuid = (n: number) => `a1b2c3d4-e5f6-4a7b-8c9d-${String(n).padStart(12, '0')}`;
const snapshotRow = (id: string, key: number): CellRow => [id, 6.451, 3.4, key, 100, 1, null, null, null, null];
const place = (id: string) => ({
  id, google_place_id: `g-${id}`, name: `Place ${id}`, address: '1 Test St', lat: 6.451, lng: 3.4, rating: 4.5,
  review_count: 100, types: ['bar'], primary_type: 'bar', photos: [], stored_photo_urls: ['https://x.test/1.jpg'],
  opening_hours: ALL_DAY, utc_offset_minutes: 60, national_phone_number: '0801', country_code: 'NG',
  is_servable: true, is_active: true, ai_signal_scores: {},
});

/** `signals` selections of `per` distinct places each, no overlap. */
const selections = (signals: number, per: number) =>
  Array.from({ length: signals }, (_, s) => ({
    signalId: `sig${s}`, filterMin: 80, rows: Array.from({ length: per }, (_, k) => snapshotRow(uuid(s * per + k), 9000 - k)),
  }));

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** In-memory database double; `answer` decides when and how each read settles. */
function dbWith(answer: (readNo: number, data: unknown[]) => Promise<unknown>) {
  const reads: Array<{ table: string; ids: string[] }> = [];
  const read = (table: string, signal: string, ids: string[]) => {
    reads.push({ table, ids });
    return answer(reads.length, table === 'place_pool'
      ? ids.map(place)
      : ids.map((id) => ({ place_id: id, signal_id: signal, score: 150, contributions: {} })));
  };
  return {
    reads,
    from: (table: string) => ({
      select: () => ({
        in: (_c: string, ids: string[]) => read(table, '', ids),
        eq: (_c: string, signal: string) => ({ in: (_c2: string, ids: string[]) => read(table, signal, ids) }),
      }),
    }),
  };
}

type Wire = { url: URL; bytes: number; table: string; ids: string[] };

/** The real supabase-js client over a PostgREST double that refuses an oversized URL. */
function wireClient(rpc: (fn: string, args: any) => unknown = () => [], pct = 100, scoreOf = (_id: string) => 150, failRead = false) {
  const reads: Wire[] = [];
  const rpcs: string[] = [];
  const client = createClient('https://project-ref-local.supabase.co', 'local-test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const href = input instanceof Request ? input.url : String(input);
        const url = new URL(href);
        const table = url.pathname.replace('/rest/v1/', '');
        const reply = (body: unknown, status = 200) =>
          Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
        if (table.startsWith('rpc/')) {
          rpcs.push(table.slice(4));
          return reply(rpc(table.slice(4), JSON.parse(String(init?.body ?? '{}'))));
        }
        const list = url.searchParams.get(table === 'place_scores' ? 'place_id' : 'id');
        if ((table === 'place_pool' || table === 'place_scores') && list?.startsWith('in.(')) {
          const ids = list.slice(4, -1).split(',');
          const bytes = new TextEncoder().encode(href).length;
          reads.push({ url, bytes, table, ids });
          if (failRead || bytes > MAX_URL_BYTES) return reply({ message: 'Request headers too large' }, 400);
          const signal = (url.searchParams.get('signal_id') ?? '').replace('eq.', '');
          return reply(table === 'place_pool'
            ? ids.map(place)
            : ids.map((id) => ({ place_id: id, signal_id: signal, score: scoreOf(id), contributions: {} })));
        }
        if (table === 'admin_config') {
          const row = { value: url.searchParams.get('key') === 'eq.issue_4943_places_snapshot_pct' ? pct : 100 };
          const wantsObject = new Headers(init?.headers).get('accept')?.includes('pgrst.object');
          return reply(wantsObject ? row : [row]);
        }
        return reply([]);
      },
    },
  });
  return { client, reads, rpcs };
}

Deno.test('U-1 100 real-length ids with the real columns make a request URL under 8,000 bytes', async () => {
  const { client, reads } = wireClient();
  const [rows] = await hydrateServableRows(client, selections(1, 101));
  assertEquals(rows.length, 101);
  const sizes = reads.filter((r) => r.table === 'place_pool').map((r) => r.ids.length).sort((a, b) => b - a);
  assertEquals(sizes, [100, 1]);
  const full = reads.find((r) => r.table === 'place_pool' && r.ids.length === 100)!;
  const columns = (full.url.searchParams.get('select') ?? '').split(',');
  for (const c of ['ai_signal_scores', 'generative_summary', 'opening_hours', 'is_active']) assert(columns.includes(c), `real select carries ${c}`);
  assert(full.bytes > 3_700, `the ids really are in the URL: ${full.bytes} bytes`);
  assert(full.bytes < MAX_URL_BYTES, `place_pool URL is ${full.bytes} bytes`);
  const score = reads.find((r) => r.table === 'place_scores' && r.ids.length === 100)!;
  assert(score.bytes < MAX_URL_BYTES, `place_scores URL is ${score.bytes} bytes`);
});

Deno.test('U-2 1,100 distinct ids make 11 place reads and no oversized URL', async () => {
  const { client, reads } = wireClient();
  const out = await hydrateServableRows(client, selections(10, 110));
  assertEquals(reads.filter((r) => r.table === 'place_pool').length, 11);
  assertEquals(reads.filter((r) => r.table === 'place_scores').length, 20, 'two score reads per signal');
  assertEquals(reads.filter((r) => r.bytes >= MAX_URL_BYTES).length, 0);
  assertEquals(out.map((rows) => rows.length), Array(10).fill(110));
});

Deno.test('B-1 batch edges: 0, 1, 99, 100, 101 and 200 ids', async () => {
  for (const [n, batches] of [[0, 0], [1, 1], [99, 1], [100, 1], [101, 2], [200, 2]]) {
    const db = dbWith((_n, data) => Promise.resolve({ data, error: null }));
    const wanted = selections(1, n);
    const [rows] = await hydrateServableRows(db, wanted);
    assertEquals(rows.map((r) => r.place_id), wanted[0].rows.map((r) => r[0]), `${n} ids`);
    assertEquals(db.reads.filter((r) => r.table === 'place_pool').length, batches, `${n} ids: place reads`);
    assertEquals(db.reads.filter((r) => r.table === 'place_scores').length, batches, `${n} ids: score reads`);
  }
});

for (const how of ['rejects', 'throws before returning a promise'] as const) {
  Deno.test(`R-1 a read that ${how} fails the lookup, which starts nothing more`, async () => {
    // More bad reads than slots: a slot kept by a failed read must not hang the lookup.
    const db = dbWith((n, data) => {
      if (n <= 8) {
        if (how !== 'rejects') throw new TypeError('connection reset');
        return settle(1).then(() => Promise.reject(new TypeError('connection reset')));
      }
      return settle(1).then(() => ({ data, error: null }));
    });
    let hung: number | undefined;
    await assertRejects(
      () => Promise.race([
        hydrateServableRows(db, selections(10, 110)),
        new Promise((_r, reject) => { hung = setTimeout(() => reject(new Error('the lookup hung')), 2_000); }),
      ]),
      TypeError, 'connection reset',
    );
    clearTimeout(hung);
    await settle(20);
    assertEquals(db.reads.length, 6, 'only the reads already in flight: nothing queued was started');
  });
}

for (const [name, firstBad, text] of [['place', 3, 'hydration failed: first'], ['score', 12, 'score read failed: first']] as const) {
  Deno.test(`R-2 mixed failures report the first one (${name}), leave nothing unhandled and do not touch the next lookup`, async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: PromiseRejectionEvent) => { unhandled.push(e.reason); e.preventDefault(); };
    globalThis.addEventListener('unhandledrejection', onUnhandled);
    try {
      let broken = true;
      const db = dbWith(async (n, data) => {
        if (!broken || n < firstBad - 2) return { data, error: null };
        if (n === firstBad) return { data: null, error: { message: 'first' } };
        await settle(10);
        // The other reads in flight fail later, one by throwing and one by answering.
        if (n % 2 === 0) throw new TypeError('later throw');
        return { data: null, error: { message: 'later answer' } };
      });
      await assertRejects(() => hydrateServableRows(db, selections(10, 110)), ServingError, text);
      const started = db.reads.length;
      assertEquals(db.reads[firstBad - 1].table, name === 'place' ? 'place_pool' : 'place_scores');
      assert(started < 31, `reads started: ${started}`);
      await settle(40);
      assertEquals(db.reads.length, started, 'nothing queued was started afterwards');
      assertEquals(unhandled, []);
      broken = false;
      const next = await hydrateServableRows(db, selections(10, 110));
      assertEquals(next.map((rows) => rows.length), Array(10).fill(110), 'the next lookup is healthy');
      assertEquals(db.reads.length - started, 31);
    } finally {
      globalThis.removeEventListener('unhandledrejection', onUnhandled);
    }
  });
}

Deno.test('O-1 answers arriving in reverse order give the same rows in the same order', async () => {
  const wanted = selections(3, 190);
  // The same place under two signals, across batch edges.
  wanted[2].rows = [...wanted[0].rows.slice(95, 105), ...wanted[2].rows];
  const inOrder = await hydrateServableRows(dbWith((_n, data) => Promise.resolve({ data, error: null })), wanted);
  const finished: number[] = [];
  const open: Array<() => void> = [];
  // Hold the reads of each wave, then release the newest first.
  const db = dbWith((n, data) => new Promise((resolve) => {
    open.push(() => { finished.push(n); resolve({ data: [...data].reverse(), error: null }); });
    if (open.length === 1) setTimeout(() => { for (const release of open.splice(0).reverse()) release(); }, 3);
  }));
  const reversed = await hydrateServableRows(db, wanted);
  assert(finished.length > 6 && finished[0] > finished[1], `reads finished newest first: ${finished}`);
  assertEquals(reversed, inOrder);
  assertEquals(reversed.map((rows) => rows.map((r) => r.place_id)), wanted.map((s) => s.rows.map((r) => r[0])));
});

// ── The whole deck over the real client ──────────────────────────────────────

const PER_SIGNAL = 115;
const catalogue = new Map(SIGNALS.map((signal, s) => [signal, Array.from({ length: PER_SIGNAL }, (_, k) => uuid(s * 1000 + k))]));
const deckScore = (id: string) => 300 - (Number(id.slice(-12)) % 1000);

async function openDeck(pct: number, o: { brokenSignal?: string; failRead?: boolean } = {}) {
  resetVenueDeckFlagCacheForTests();
  resetAdminPctCacheForTests();
  const wire = wireClient((fn, args) => {
    if (fn === 'get_effective_tier') return 'free';
    if (fn === 'issue_1384_supported_currencies') return [{ code: 'NGN', minor_unit_exponent: 2 }];
    if (fn !== 'issue_1384_query_servable_places_by_signal') return [];
    return (catalogue.get(args.p_signal_id) ?? []).slice(0, args.p_limit).map((id) => {
      const { id: place_id, is_servable: _s, is_active: _a, ai_signal_scores: _r, ...rest } = place(id);
      return { ...rest, place_id, signal_score: deckScore(id), signal_contributions: {}, ai_reasoning: null, ai_score_raw: null,
        price_level: null, price_range_start_cents: null, price_range_end_cents: null, website: null, generative_summary: null };
    });
  }, pct, deckScore, o.failRead);
  const token = `${btoa('{"alg":"none"}')}.${btoa('{"sub":"u-4943"}').replace(/=+$/, '')}.sig`;
  const lines: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const res = await handleDiscoverCards(new Request('https://example.test/functions/v1/discover-cards', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ categories: CHIPS, location: USER, travelMode: 'driving', travelConstraintValue: 60, dateOption: 'today', excludeCardIds: [], limit: 50 }),
    }), {
      adminClient: wire.client,
      servingFetch: (url: string) => {
        const u = new URL(url);
        const signal = u.searchParams.get('signal')!;
        if (signal === o.brokenSignal) return Promise.resolve(new Response('{}', { status: 502 }));
        const cell = u.searchParams.get('cell')!;
        const here = cell === cellId(Number(cell[0]) as 0 | 1, 6.451, 3.4);
        return Promise.resolve(new Response(JSON.stringify({
          contract: 2, signal, cell, state: here ? 'built' : 'empty', version: 1, builtAt: null,
          rows: here ? catalogue.get(signal)!.map((id) => snapshotRow(id, deckScore(id) * 2)) : [],
        }), { status: 200 }));
      },
    });
    const body = await res.json();
    return {
      ...wire, status: res.status, cards: body.cards as any[],
      legacy: wire.rpcs.filter((fn) => fn === 'issue_1384_query_servable_places_by_signal').length,
      fallbackLines: lines.filter((l) => l.includes('serving_fallback')),
    };
  } finally {
    console.warn = warn;
  }
}
const strip = (cards: any[]) => cards.map(({ _signal_contributions: _c, ...rest }) => rest);

Deno.test('G-1 ten categories of 110 places are served from the snapshots alone, the same deck as before', async () => {
  const served = await openDeck(100);
  assertEquals(served.status, 200);
  assertEquals(served.legacy, 0, 'no chip used the legacy RPC');
  assertEquals(served.fallbackLines, []);
  const places = served.reads.filter((r) => r.table === 'place_pool');
  assertEquals(places.length, 11);
  assertEquals(new Set(places.flatMap((r) => r.ids)).size, 1_100, '10 categories x 110 places');
  assertEquals(served.reads.filter((r) => r.ids.length > 100).length, 0, 'no read over 100 ids');
  const legacy = await openDeck(0);
  assertEquals(legacy.legacy, 10);
  assert(legacy.cards.length > 0);
  assertEquals(strip(served.cards), strip(legacy.cards));
});

Deno.test('G-2 the fallback line counts only the ids the lookup asked for', async () => {
  const served = await openDeck(100, { brokenSignal: 'play', failRead: true });
  assertEquals(served.legacy, 10, 'the lookup failed whole');
  assertEquals(served.fallbackLines.length, 1);
  assert(served.fallbackLines[0].includes('count=10 of=10 reasons='), served.fallbackLines[0]);
  assert(served.fallbackLines[0].endsWith(' ids=990'), `nine usable categories x 110: ${served.fallbackLines[0]}`);
});
