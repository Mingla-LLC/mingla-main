// #4943 step 1: Discover Events list, filter counts and city context from the per-city snapshot.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-KINDS-PARITY | issue #4943 | for Experiences (7 combinations of windows, good-for and price) and Trips (6 combinations of destination, leaving-from and month), discoverKindFacets / discoverKindItems over the snapshot return the discover_v2_facets answer and both discover_v2_items pages byte for byte, against pg17 answers captured with the snapshot build.
// MINGLA-INVARIANT: I-4943-DISCOVER-A1-PARITY | issue #4943 | for 12 filter combinations (windows, party/vibe/music tags, price options and bands, alone and combined, one with no supply) the snapshot engine returns the discover_v2_facets answer, both discover_v2_items pages and the discover_v2_city_context answer byte for byte, against answers captured from pg17 in the same transaction as the snapshot build.
//
// FAILS-ON-REVERT: every test fails without _shared/discoverSnapshot.ts; D-1..D-3 fail if any
// counting, window, tag, price or ordering rule drifts from the legacy SQL; D-5 fails if an event
// with more dates than the snapshot holds is answered instead of falling back.
//
// The fixture (fixtures/issue_4943_discover_parity.json) is produced by running the fixture block
// of supabase/migrations/__tests__/issue_4943_serving_discover.implementor.pg17.test.sql followed
// by the capture in the same transaction on a pg17 replay of every migration through 20290212004943.
//
// Run: deno test --allow-read supabase/functions/discover-merged-events/__tests__/issue_4943_discover_snapshot_parity.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  type DiscoverSnapshot,
  discoverContext,
  discoverEventsFacets,
  discoverEventsItems,
  discoverKindFacets,
  discoverKindItems,
  EVENT_FACET_GROUPS,
  jsonbOrder,
  SnapshotCannotAnswer,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const snap = fixture.snapshot as DiscoverSnapshot;

Deno.test('D-0 the fixture is not vacuous', () => {
  assertEquals(fixture.cases.length, 12);
  assert(snap.events.length >= 30, `${snap.events.length} events`);
  const nonZero = fixture.cases.filter((c: any) => c.facets.selected.total > 0).length;
  assert(nonZero >= 8, `${nonZero} cases with results`);
  assert(fixture.cases.some((c: any) => c.facets.groups.some((g: any) => g.id === 'price')), 'price group exercised');
  assert(snap.events.some((e) => e.more), 'a series longer than the snapshot is present');
});

Deno.test('D-1 facets: byte-identical to discover_v2_facets for every case', () => {
  for (const c of fixture.cases) {
    const got = discoverEventsFacets(snap, { filters: c.filters, now, windows: fixture.windows, currency: 'USD' });
    assertEquals(JSON.stringify(got), JSON.stringify(c.facets), JSON.stringify(c.filters));
  }
});

Deno.test('D-2 pages: byte-identical to discover_v2_items (first page and an offset page)', () => {
  for (const c of fixture.cases) {
    const p1 = discoverEventsItems(snap, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 });
    assertEquals(JSON.stringify(p1), JSON.stringify(c.page), JSON.stringify(c.filters));
    const p2 = discoverEventsItems(snap, { filters: c.filters, now, windows: fixture.windows, offset: 5, limit: 3 });
    assertEquals(JSON.stringify(p2), JSON.stringify(c.page2), JSON.stringify(c.filters));
  }
});

Deno.test('D-3 city context and the no-supply city: byte-identical', () => {
  assertEquals(JSON.stringify(discoverContext(snap, 'Europe/London')), JSON.stringify(fixture.context.device));
  const empty = fixture.emptySnapshot as DiscoverSnapshot;
  assertEquals(JSON.stringify(discoverContext(empty, 'Europe/London')), JSON.stringify(fixture.context.empty));
  assertEquals(JSON.stringify(discoverContext(empty, null)), JSON.stringify(fixture.context.emptyNoDevice));
  const facets = discoverEventsFacets(empty, { filters: fixture.cases[0].filters, now, windows: fixture.windowsUtc, currency: 'USD' });
  assertEquals(JSON.stringify(facets), JSON.stringify(fixture.emptyFacets), 'all kinds empty: nearest city offered');
});

Deno.test('D-4 the facet groups are the legacy candidate lists', () => {
  assertEquals(EVENT_FACET_GROUPS.map((g) => g.id), ['when', 'partyType', 'vibe', 'music']);
  assertEquals(EVENT_FACET_GROUPS[1].candidates.length, 26);
});

Deno.test('D-5 a window past the stored dates of a long series is not guessed: the request falls back', () => {
  const series = snap.events.find((e) => e.more && e.coveredUntil !== null)!;
  // Inside the covered span the answer is definitive (no throw), past it the request falls back.
  discoverEventsItems({ ...snap, events: [series] }, { filters: {}, now, windows: fixture.windows, offset: 0, limit: 20 });
  const far = { tm_horizon_120: fixture.windows.tm_horizon_120, tomorrow: fixture.windows.tomorrow,
    weekend: '["2099-01-02 23:00:00+00","2099-01-05 05:00:00+00")' };
  assertThrows(() => discoverEventsItems({ ...snap, events: [series] }, {
    filters: { when: 'weekend' }, now, windows: far, offset: 0, limit: 20,
  }), SnapshotCannotAnswer);
});

Deno.test('D-6 time moves on: a card date that has started drops to the next one, as in SQL', () => {
  const ev = snap.events.find((e) => e.dates.length >= 2)!;
  const later = new Date(Date.parse(ev.dates[0][0]) + 1000);
  const windows = { ...fixture.windows, tm_horizon_120: `["${later.toISOString()}","2099-01-01 00:00:00+00")` };
  const page = discoverEventsItems({ ...snap, events: [ev] }, { filters: {}, now: later, windows, offset: 0, limit: 5 }) as any;
  assertEquals(page.items[0].startsAtUtc, ev.dates[1][0]);
});

Deno.test('D-7 jsonb key order: shorter keys first, then bytewise', () => {
  assertEquals(Object.keys(jsonbOrder({ options: 1, multi: 2, id: 3, count: 4 })), ['id', 'count', 'multi', 'options']);
});

Deno.test('K-0 the kinds fixture is not vacuous', () => {
  assertEquals(fixture.kindCases.length, 13);
  assert((snap.experiences ?? []).length >= 10 && (snap.trips ?? []).length >= 4);
  assert(fixture.kindCases.filter((c: any) => c.facets.selected.total > 0).length >= 10);
});

Deno.test('K-1 experiences and trips facets: byte-identical to discover_v2_facets', () => {
  for (const c of fixture.kindCases) {
    const got = discoverKindFacets(snap, c.kind, { filters: c.filters, now, windows: fixture.windows, currency: 'USD' });
    assertEquals(JSON.stringify(got), JSON.stringify(c.facets), `${c.kind} ${JSON.stringify(c.filters)}`);
  }
});

Deno.test('K-2 experiences and trips pages: byte-identical to discover_v2_items', () => {
  for (const c of fixture.kindCases) {
    const p1 = discoverKindItems(snap, c.kind, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 });
    assertEquals(JSON.stringify(p1), JSON.stringify(c.page), `${c.kind} ${JSON.stringify(c.filters)}`);
    const p2 = discoverKindItems(snap, c.kind, { filters: c.filters, now, windows: fixture.windows, offset: 2, limit: 2 });
    assertEquals(JSON.stringify(p2), JSON.stringify(c.page2), `${c.kind} page 2 ${JSON.stringify(c.filters)}`);
  }
});

Deno.test('K-3 a trip past its booking deadline or end is not listed (time at request)', () => {
  const t = (snap.trips ?? [])[0];
  const later = new Date(Date.parse(t.endsAtUtc) + 1000);
  const p = discoverKindItems({ ...snap, trips: [t] }, 'trips', { filters: {}, now: later, windows: fixture.windows, offset: 0, limit: 5 }) as any;
  assertEquals(p.total, 0);
});

Deno.test('D-8 a currency missing from the price catalog falls into band_1, as discover_v2_price_option does', async () => {
  const { priceOption } = await import('../../_shared/discoverSnapshot.ts');
  assertEquals(priceOption('events', 'event', 'USD', 2000, false, { events: { NGN: [1000000] } }), 'band_1');
  assertEquals(priceOption('events', 'event', 'USD', 2000, false, {}), 'band_1');
  assertEquals(priceOption('events', 'event', 'USD', 2000, false, { events: { USD: null } }), null);
  assertEquals(priceOption('events', 'event', 'USD', 6000, false, { events: { USD: [2500, 5000] } }), 'band_3');
});
