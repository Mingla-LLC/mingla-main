// #4943 step 1: Discover Events served from the per-city snapshot, end to end through handleDiscoverV2.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-F1-KINDS | issue #4943 | Experiences and Trips requests in the snapshot cohort make no discover_v2_city_context / discover_v2_facets / discover_v2_items call and return the legacy response; a snapshot that cannot be used falls back to the legacy RPCs; Stays and Venues never touch the snapshot.
// MINGLA-INVARIANT: I-4943-DISCOVER-F1 | issue #4943 | with issue_4943_discover_snapshot_pct on, an Events facets or page request for a city with a built snapshot makes no discover_v2_city_context / discover_v2_facets / discover_v2_items call and returns the legacy response; a route error, timeout, unreadable body, unbuilt or expired snapshot (or a question the snapshot cannot answer) returns the legacy response from the legacy RPCs, and an unbuilt or expired one asks the builder for the city; other kinds and pct 0 never touch the snapshot.
//
// FAILS-ON-REVERT: H-2/H-3 fail on the pre-#4943 handler (it always calls the shared RPCs);
// H-4..H-6 fail if a snapshot failure is not answered from the legacy RPCs.
//
// Run: deno test --allow-read --allow-env supabase/functions/discover-merged-events/__tests__/issue_4943_discover_snapshot_serving.test.ts

import { assert, assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { handleDiscoverV2 } from '../_v2_handler.ts';
import { resetTicketmasterPoolForTests } from '../_v2_tm_pool.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_parity.json', import.meta.url)));
const NOW = new Date(fixture.now);
const anchor = { name: 'T4943 City', stateCode: null, countryCode: 'US', lat: 35.7796, lng: -78.6382, radiusKm: 50 };
const caseOf = (n: number) => fixture.cases[n];
const userFilters = (filters: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(filters).filter(([k]) => !k.startsWith('_')));

function fakeClient(pct: number, c: any) {
  const calls: Array<{ name: string; args?: Record<string, unknown> }> = [];
  const client = {
    calls,
    rpc(name: string, args?: Record<string, unknown>) {
      calls.push({ name, args });
      switch (name) {
        case 'discover_v2_city_context':
          return Promise.resolve({ data: { tz: 'America/New_York', tzSource: 'supply', majorityCurrency: 'USD' }, error: null });
        case 'issue_2009_event_discovery_generation':
          return Promise.resolve({ data: 7, error: null });
        case 'discover_v2_window':
          return Promise.resolve({ data: fixture.windows[String(args?.p_when)] ?? null, error: null });
        case 'discover_v2_facets':
          return Promise.resolve({ data: structuredClone(c.facets), error: null });
        case 'discover_v2_items':
          return Promise.resolve({ data: structuredClone(Number(args?.p_offset) === 0 ? c.page : c.page2), error: null });
        case 'issue_4943_discover_request':
          return Promise.resolve({ data: 'queued', error: null });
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
const builtRoute = (seen: string[] = []) => (url: string) => {
  seen.push(url);
  return json(200, { contract: 1, state: 'built', version: 1, builtAt: fixture.now, validUntil: '2099-01-01T00:00:00Z', snapshot: fixture.snapshot })();
};

async function run(op: 'facets' | 'page', pct: number, caseN: number, fetch?: (url: string, init?: RequestInit) => Promise<Response>, kind = 'events', timeoutMs?: number) {
  resetTicketmasterPoolForTests();
  const c = caseOf(caseN);
  const client = fakeClient(pct, c);
  const jsonError = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const request = { contract: 2, op, anchor, deviceTz: 'Europe/London', size: 20,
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
  Deno.test(`H-2 facets case ${n}: from the snapshot, no shared RPC, same response`, async () => {
    const legacy = await run('facets', 0, n);
    const seen: string[] = [];
    const served = await run('facets', 100, n, builtRoute(seen));
    assertEquals(seen.length, 1);
    assertEquals(served.names.filter((x) => SHARED.includes(x)), []);
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  });
}

Deno.test('H-3 page: from the snapshot, no shared RPC, same response', async () => {
  for (const n of [0, 3, 7]) {
    const legacy = await run('page', 0, n);
    const served = await run('page', 100, n, builtRoute());
    assertEquals(served.names.filter((x) => SHARED.includes(x)), []);
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  }
});

Deno.test('H-4 not built yet (503): the legacy answer, and the city is queued for a build', async () => {
  const legacy = await run('facets', 0, 4);
  const served = await run('facets', 100, 4, json(503, { error: 'not_ready', state: 'unbuilt' }));
  assert(served.names.includes('discover_v2_facets'));
  const reg = served.client.calls.find((x) => x.name === 'issue_4943_discover_request');
  assertEquals(reg?.args, { p_name: 'T4943 City', p_country: 'US', p_lat: 35.7796, p_lng: -78.6382 });
  assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
});

Deno.test('H-5 route error, unreadable body or a hung route: the legacy answer, nothing queued', async () => {
  const legacy = await run('facets', 0, 4);
  const hang = (_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    const t = setTimeout(() => resolve(new Response('{}')), 2000);
    init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('timed out', 'TimeoutError')); });
  });
  for (const f of [json(502, { error: 'x' }), () => Promise.resolve(new Response('<html>')), hang]) {
    const t0 = Date.now();
    const served = await run('facets', 100, 4, f, 'events', 100);
    assert(Date.now() - t0 < 1500);
    assert(served.names.includes('discover_v2_facets'));
    assertEquals(served.names.includes('issue_4943_discover_request'), false);
    assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body));
  }
});

Deno.test('H-6 an expired snapshot is not used: the legacy answer, and the city is queued', async () => {
  const served = await run('facets', 100, 4, json(200, { contract: 1, state: 'built', validUntil: '2000-01-01T00:00:00Z', snapshot: fixture.snapshot }));
  assert(served.names.includes('discover_v2_facets'));
  assert(served.names.includes('issue_4943_discover_request'));
});

Deno.test('H-7 stays never touch the snapshot', async () => {
  for (const kind of ['stays']) {
    const seen: string[] = [];
    await run('page', 100, 0, builtRoute(seen), kind);
    assertEquals(seen.length, 0, kind);
  }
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
  for (const c of fixture.kindCases) {
    for (const op of ['facets', 'page'] as const) {
      const legacy = await runKind(op, 0, c);
      const served = await runKind(op, 100, c, builtRoute());
      assertEquals(served.names.filter((x) => SHARED.includes(x)), [], `${c.kind} ${op}`);
      assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body), `${c.kind} ${op} ${JSON.stringify(c.filters)}`);
    }
    const fallback = await runKind('facets', 100, c, json(503, { error: 'not_ready' }));
    assert(fallback.names.includes('discover_v2_facets'));
    assert(fallback.names.includes('issue_4943_discover_request'));
  }
});

Deno.test('H-9 venues: facets and pages from the snapshot, no shared RPC, same response; 503 falls back', async () => {
  const vf = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_venues_parity.json', import.meta.url)));
  const vNow = new Date(vf.now);
  const vAnchor = { name: 'W6 City', stateCode: null, countryCode: 'NG', lat: 6.45, lng: 3.4, radiusKm: 50 };
  const route = (url: string) => {
    void url;
    return json(200, { contract: 1, state: 'built', version: 1, builtAt: vf.now, validUntil: '2099-01-01T00:00:00Z', snapshot: vf.snapshot })();
  };
  for (const c of vf.cases) {
    for (const op of ['facets', 'page'] as const) {
      const go = async (pct: number, fetch?: (url: string) => Promise<Response>) => {
        resetTicketmasterPoolForTests();
        const client = fakeClient(pct, c);
        client.rpc = ((orig) => (name: string, args?: Record<string, unknown>) => {
          if (name === 'discover_v2_city_context') { client.calls.push({ name, args }); return Promise.resolve({ data: vf.context, error: null }); }
          if (name === 'discover_v2_window') { client.calls.push({ name, args }); return Promise.resolve({ data: vf.windows[String(args?.p_when)] ?? null, error: null }); }
          return orig(name, args);
        })(client.rpc.bind(client));
        const jsonError = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
        const request = { contract: 2, op, anchor: vAnchor, deviceTz: 'Europe/London', size: 20, filters: { kind: 'venues', f: userFilters(c.filters) } };
        const res = await handleDiscoverV2(request as never, client as never, jsonError, { fetch, now: () => vNow });
        const body = await res.json();
        delete body.generatedAt;
        return { body, names: client.calls.map((x) => x.name) };
      };
      const legacy = await go(0);
      const served = await go(100, route);
      assertEquals(served.names.filter((x) => SHARED.includes(x)), [], `venues ${op}`);
      assertEquals(JSON.stringify(served.body), JSON.stringify(legacy.body), `venues ${op} ${JSON.stringify(c.filters)}`);
    }
  }
});
