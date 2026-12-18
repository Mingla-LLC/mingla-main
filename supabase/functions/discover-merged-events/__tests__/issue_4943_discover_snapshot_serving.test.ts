// #4943 step 1: Discover served from the per-city snapshot, end to end through handleDiscoverV2.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-CITY | issue #4943 | the snapshot is fetched per server-defined Discover city by name and country only (no coordinates in the URL, one CDN copy per city) and narrowed to the request's exact coordinates; the request is never rewritten (the legacy fallback answers the exact question), and nothing registers a city from a request: a name that is not a Discover city, a place beyond the city's reach, an unbuilt or an expired snapshot is answered by the legacy RPCs.
// MINGLA-INVARIANT: I-4943-DISCOVER-F1-KINDS | issue #4943 | Experiences and Trips requests in the snapshot cohort make no discover_v2_city_context / discover_v2_facets / discover_v2_items call and return the legacy response; a snapshot that cannot be used falls back to the legacy RPCs; Venues and Stays are served the same way (H-9, H-10).
// MINGLA-INVARIANT: I-4943-DISCOVER-F1 | issue #4943 | with issue_4943_discover_snapshot_pct on, an Events facets or page request for a Discover city with a built snapshot makes no discover_v2_city_context / discover_v2_facets / discover_v2_items call and returns the legacy response; a route error, timeout, unreadable body, unbuilt or expired snapshot (or a question the snapshot cannot answer) returns the legacy response from the legacy RPCs; other kinds and pct 0 never touch the snapshot.
//
// FAILS-ON-REVERT: H-2/H-3 fail on the pre-#4943 handler (it always calls the shared RPCs) and on
// 6f55ae4278 (it snapped the place to a grid and asked for the grid point's snapshot); H-4 fails
// on 6f55ae4278 (it rewrote the fallback's coordinates and called a registration RPC); H-4..H-7
// fail if a snapshot failure is not answered from the legacy RPCs.
//
// Run: deno test --allow-read --allow-env supabase/functions/discover-merged-events/__tests__/issue_4943_discover_snapshot_serving.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handleDiscoverV2 } from '../_v2_handler.ts';
import { resetTicketmasterPoolForTests } from '../_v2_tm_pool.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_parity.json', import.meta.url)));
const NOW = new Date(fixture.now);
// The person's exact place: off any grid, 2.3 km from the city centre.
const place = fixture.places[1];
const anchor = { name: 'T4943 City', stateCode: null, countryCode: 'US', lat: place.lat, lng: place.lng, radiusKm: 50 };
const caseOf = (n: number) => place.cases[n];
const userFilters = (filters: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(filters).filter(([k]) => !k.startsWith('_')));

function fakeClient(pct: number, c: any, context: unknown = place.context, windows: Record<string, string> = fixture.windows) {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const client = {
    calls,
    rpc(name: string, args?: Record<string, unknown>) {
      calls.push({ name, args });
      switch (name) {
        case 'discover_v2_city_context':
          return Promise.resolve({ data: structuredClone(context), error: null });
        case 'issue_2009_event_discovery_generation':
          return Promise.resolve({ data: 7, error: null });
        case 'discover_v2_window':
          return Promise.resolve({ data: windows[String(args?.p_when)] ?? null, error: null });
        case 'discover_v2_facets':
          return Promise.resolve({ data: structuredClone(c.facets), error: null });
        case 'discover_v2_items':
          return Promise.resolve({ data: structuredClone(Number(args?.p_offset) === 0 ? c.page : c.page2), error: null });
        default:
          return Promise.resolve({ data: null, error: { message: `no ${name} in this test` } });
      }
    },
    from(table: string) {
      const q: any = {
        select: () => q,
        eq: () => q,
        gte: () => q,
        maybeSingle: () => Promise.resolve(table === 'admin_config' ? { data: { value: pct }, error: null } : { data: null, error: null }),
        then: (ok: any, bad: any) => Promise.resolve({ data: [], error: null }).then(ok, bad),
      };
      return q;
    },
  };
  return client;
}

const json = (status: number, body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const builtBody = (snapshot: unknown, at: string) =>
  ({ contract: 2, state: 'built', version: 1, builtAt: at, validUntil: '2099-01-01T00:00:00Z', snapshot });
const builtRoute = (seen: string[] = []) => (url: string) => {
  seen.push(url);
  return json(200, builtBody(fixture.snapshot, fixture.now))();
};

async function run(op: 'facets' | 'page', pct: number, caseN: number, fetch?: (url: string, init?: RequestInit) => Promise<Response>, kind = 'events', timeoutMs?: number, where = anchor) {
  resetTicketmasterPoolForTests();
  const c = caseOf(caseN);
  const client = fakeClient(pct, c);
  const jsonError = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const request = { contract: 2, op, anchor: where, deviceTz: 'Europe/London', size: 20,
    filters: { kind, f: kind === 'events' ? userFilters(c.filters) : {} } };
  const res = await handleDiscoverV2(request as never, client as never, jsonError, { fetch, timeoutMs, now: () => NOW });
  const body = await res.json();
  delete body.generatedAt;
  return { client, body, status: res.status, names: client.calls.map((x) => x.name) };
}

const SHARED = ['discover_v2_city_context', 'discover_v2_facets', 'discover_v2_items'];

Deno.test('H-1 pct 0: no snapshot, the legacy RPCs answer', async () => {
  const seen: string[] = [];
  const r = await run('facets', 0, 4, builtRoute(seen));
  assertEquals(seen.length, 0);
  assert(r.names.includes('discover_v2_facets'));
});

for (const n of [0, 2, 4, 6, 8, 9]) {
  Deno.test(`H-2 facets case ${n}: from the city snapshot at the exact place, no shared RPC, same response`, async () => {
    const legacy = await run('facets', 100, n, json(503, { error: 'not_ready' }));
    const seen: string[] = [];
    const served = await run('facets', 100, n, builtRoute(seen));
    assertEquals(seen.length, 1);
    assertEquals(new URL(seen[0]).search, '?country=US&name=T4943+City', 'one URL per city, no coordinates');
    assertEquals(served.names.filter((x) => SHARED.includes(x)), []);
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  });
}

Deno.test('H-3 page: from the city snapshot at the exact place, no shared RPC, same response', async () => {
  for (const n of [0, 3, 7]) {
    const legacy = await run('page', 100, n, json(503, { error: 'not_ready' }));
    const served = await run('page', 100, n, builtRoute());
    assertEquals(served.names.filter((x) => SHARED.includes(x)), []);
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  }
});

Deno.test('H-4 not a Discover city (404) or not built (503): the legacy answer to the exact question, nothing registered', async () => {
  const legacy = await run('facets', 100, 4, json(503, { error: 'not_ready' }));
  for (const route of [json(404, { error: 'not_a_discover_city' }), json(503, { error: 'not_ready', state: 'unbuilt' })]) {
    const served = await run('facets', 100, 4, route);
    assert(served.names.includes('discover_v2_facets'));
    assertEquals(served.names.filter((x) => x.startsWith('issue_4943')), [], 'no registration call');
    const ctx = served.client.calls.find((x) => x.name === 'discover_v2_city_context');
    assertEquals([ctx?.args?.p_lat, ctx?.args?.p_lng], [place.lat, place.lng], 'the legacy fallback answers the exact place');
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  }
});

Deno.test('H-5 route error, unreadable body or a hung route: the legacy answer', async () => {
  const legacy = await run('facets', 100, 4, json(503, { error: 'not_ready' }));
  const hang = (_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(new Response('{}')), 2000);
    init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('timed out', 'TimeoutError')); });
  });
  for (const f of [json(502, { error: 'x' }), () => Promise.resolve(new Response('<html>')), hang,
    json(200, { contract: 1, state: 'built', validUntil: '2099-01-01T00:00:00Z', snapshot: fixture.snapshot })]) {
    const t0 = Date.now();
    const served = await run('facets', 100, 4, f, 'events', 100);
    assert(Date.now() - t0 < 1500);
    assert(served.names.includes('discover_v2_facets'));
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  }
});

Deno.test('H-6 an expired snapshot is not used: the legacy answer', async () => {
  const served = await run('facets', 100, 4, json(200, { ...builtBody(fixture.snapshot, fixture.now), validUntil: '2000-01-01T00:00:00Z' }));
  assert(served.names.includes('discover_v2_facets'));
  assertEquals(served.names.filter((x) => x.startsWith('issue_4943')), []);
});

Deno.test('H-7 a place beyond the city\'s reach is answered by the legacy RPCs', async () => {
  const far = { ...anchor, lat: 36.3, lng: -78.65 };
  const served = await run('facets', 100, 4, builtRoute(), 'events', undefined, far);
  assert(served.names.includes('discover_v2_facets'));
  const ctx = served.client.calls.find((x) => x.name === 'discover_v2_city_context');
  assertEquals([ctx?.args?.p_lat, ctx?.args?.p_lng], [36.3, -78.65]);
});

async function runKind(op: 'facets' | 'page', pct: number, c: any, fetch?: (url: string, init?: RequestInit) => Promise<Response>) {
  resetTicketmasterPoolForTests();
  const client = fakeClient(pct, c);
  const jsonError = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const request = { contract: 2, op, anchor, deviceTz: 'Europe/London', size: 20, filters: { kind: c.kind, f: userFilters(c.filters) } };
  const res = await handleDiscoverV2(request as never, client as never, jsonError, { fetch, now: () => NOW });
  const body = await res.json();
  delete body.generatedAt;
  return { body, names: client.calls.map((x) => x.name) };
}

Deno.test('H-8 experiences and trips: facets and pages from the snapshot, no shared RPC, same response; 503 falls back', async () => {
  for (const c of place.kindCases) {
    for (const op of ['facets', 'page'] as const) {
      const legacy = await runKind(op, 100, c, json(503, { error: 'not_ready' }));
      const served = await runKind(op, 100, c, builtRoute());
      assertEquals(served.names.filter((x) => SHARED.includes(x)), [], `${c.kind} ${op}`);
      assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body), `${c.kind} ${op} ${JSON.stringify(c.filters)}`);
    }
    const fallback = await runKind('facets', 100, c, json(503, { error: 'not_ready' }));
    assert(fallback.names.includes('discover_v2_facets'));
  }
});

for (const [label, file, kind] of [['H-9 venues', 'issue_4943_discover_venues_parity.json', 'venues'], ['H-10 stays', 'issue_4943_discover_stays_parity.json', 'stays']]) {
Deno.test(`${label}: facets and pages from the city snapshot at an off-grid place, no shared RPC, same response`, async () => {
  const vf = JSON.parse(await Deno.readTextFile(new URL(`./fixtures/${file}`, import.meta.url)));
  const vPlace = vf.places.find((p: any) => p.lat === 6.4512);
  const vNow = new Date(vf.now);
  const vAnchor = { name: 'W6 City', stateCode: null, countryCode: 'NG', lat: vPlace.lat, lng: vPlace.lng, radiusKm: 50 };
  const route = () => json(200, builtBody(vf.snapshot, vf.now))();
  for (const c of vPlace.cases) {
    for (const op of ['facets', 'page'] as const) {
      if (op === 'page' && !c.page2) c.page2 = c.page;
      const go = async (pct: number, fetch?: (url: string) => Promise<Response>) => {
        resetTicketmasterPoolForTests();
        const client = fakeClient(pct, c, vPlace.context, vf.windows);
        const jsonError = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
        const request = { contract: 2, op, anchor: vAnchor, deviceTz: 'Europe/London', size: 20, filters: { kind, f: userFilters(c.filters) } };
        const res = await handleDiscoverV2(request as never, client as never, jsonError, { fetch, now: () => vNow });
        const body = await res.json();
        delete body.generatedAt;
        return { body, names: client.calls.map((x) => x.name) };
      };
      const legacy = await go(100, json(503, { error: 'not_ready' }));
      const served = await go(100, route);
      assertEquals(served.names.filter((x) => SHARED.includes(x)), [], `${kind} ${op}`);
      assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body), `${kind} ${op} ${JSON.stringify(c.filters)}`);
    }
  }
});
}
