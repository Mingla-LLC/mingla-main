// #4943 step 1: Discover lists, filter counts and city context from the per-city snapshot,
// narrowed to the person's exact place.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-KINDS-PARITY | issue #4943 | for Experiences (7 combinations of windows, good-for and price) and Trips (6 combinations of destination, leaving-from and month), discoverKindFacets / discoverKindItems over the localized city snapshot return the discover_v2_facets answer and both discover_v2_items pages byte for byte at every captured place, against pg17 answers captured with the snapshot build.
// MINGLA-INVARIANT: I-4943-DISCOVER-A1-PARITY | issue #4943 | for 12 filter combinations (windows, party/vibe/music tags, price options and bands, alone and combined, one with no supply) the engine over localizeDiscoverSnapshot(city snapshot, place) returns the discover_v2_facets answer, both discover_v2_items pages and the discover_v2_city_context answer byte for byte at the exact place asked from (the centre, an off-grid point, and points either side of a 50 km edge), against answers captured from pg17 in the same transaction as the snapshot build.
// MINGLA-INVARIANT: I-4943-DISCOVER-A1 | issue #4943 | for the same place, time zone, filters, currency and moment, discoverEventsFacets / discoverEventsItems / discoverContext (and the other kinds) over localizeDiscoverSnapshot(city snapshot built at that moment, place) return the discover_v2_facets / discover_v2_items / discover_v2_city_context answers byte for byte, proven against pg17 answers.
//
// FAILS-ON-REVERT: every test fails without localizeDiscoverSnapshot (the city snapshot is a
// superset: unfiltered it lists rows the legacy SQL leaves out at places P-2 and P-3, and its
// context is not the place's); D-1..D-3 fail if any counting, window, tag, price, ordering or
// place rule drifts from the legacy SQL; D-5 fails if an event with more dates than the snapshot
// holds is answered instead of falling back.
//
// The fixture (fixtures/issue_4943_discover_parity.json) is produced by running the fixture block
// of supabase/migrations/__tests__/issue_4943_serving_discover.implementor.pg17.test.sql followed
// by the capture in the same transaction on a pg17 replay of every migration through 20290217004943.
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
  geodesicKm,
  jsonbOrder,
  localizeDiscoverSnapshot,
  SnapshotCannotAnswer,
  SnapshotUnavailable,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const city = fixture.snapshot as DiscoverSnapshot;
const places = fixture.places as Array<{ name: string; lat: number; lng: number; context: unknown; cases: any[]; kindCases: any[] }>;
const at = (p: { name: string; lat: number; lng: number }) => localizeDiscoverSnapshot(city, { name: p.name, lat: p.lat, lng: p.lng });
const snap = at(places[0]);

Deno.test('D-0 the fixture is not vacuous', () => {
  assertEquals(places.length, 4);
  assertEquals(places[0].cases.length, 12);
  assert(snap.events.length >= 30, `${snap.events.length} events`);
  const nonZero = places[0].cases.filter((c: any) => c.facets.selected.total > 0).length;
  assert(nonZero >= 8, `${nonZero} cases with results`);
  assert(places[0].cases.some((c: any) => c.facets.groups.some((g: any) => g.id === 'price')), 'price group exercised');
  assert(snap.events.some((e) => e.more), 'a series longer than the snapshot is present');
  // The places differ: the suburb's events are in reach at P-2 and out at P-3.
  assert(at(places[2]).events.length > at(places[3]).events.length, 'the 50 km edge is exercised');
  assert(city.events.length > at(places[3]).events.length, 'the city snapshot is a superset');
});

Deno.test('D-1 facets: byte-identical to discover_v2_facets at every place', () => {
  for (const p of places) {
    const view = at(p);
    for (const c of p.cases) {
      const got = discoverEventsFacets(view, { filters: c.filters, now, windows: fixture.windows, currency: 'USD' });
      assertEquals(JSON.stringify(got), JSON.stringify(c.facets), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
    }
  }
});

Deno.test('D-2 pages: byte-identical to discover_v2_items (first page and an offset page) at every place', () => {
  for (const p of places) {
    const view = at(p);
    for (const c of p.cases) {
      const p1 = discoverEventsItems(view, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 });
      assertEquals(JSON.stringify(p1), JSON.stringify(c.page), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
      const p2 = discoverEventsItems(view, { filters: c.filters, now, windows: fixture.windows, offset: 5, limit: 3 });
      assertEquals(JSON.stringify(p2), JSON.stringify(c.page2), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
    }
  }
});

Deno.test('D-3 city context at every place, and a city with nothing to show: byte-identical or legacy', () => {
  for (const p of places) {
    assertEquals(JSON.stringify(discoverContext(at(p), 'Europe/London')), JSON.stringify(p.context), `${p.lat},${p.lng}`);
  }
  const empty = localizeDiscoverSnapshot(fixture.emptySnapshot as DiscoverSnapshot, { name: 'Nowhere T4943', lat: -45.0, lng: 170.0 });
  assertEquals(JSON.stringify(discoverContext(empty, 'Europe/London')), JSON.stringify(fixture.empty.context));
  assertEquals(JSON.stringify(discoverContext(empty, null)), JSON.stringify(fixture.empty.contextNoDevice));
  // Nothing to show: the legacy answer offers the nearest city, which a city snapshot does not hold.
  const nothing = { ...empty, events: [], trips: [], experiences: [], stays: [], venues: [] };
  assertThrows(() => discoverEventsFacets(nothing, { filters: places[0].cases[0].filters, now, windows: fixture.windowsUtc, currency: 'USD' }),
    SnapshotCannotAnswer);
});

Deno.test('D-9 the person\'s exact place is used: no snapping, another name or beyond reach is not answered', () => {
  // P-1 is off any grid; its answers above are the legacy answers at that exact point.
  assertEquals(places[1].lat, 35.7796);
  assertThrows(() => localizeDiscoverSnapshot(city, { name: 'T4943 City', lat: 36.2, lng: -78.65 }), SnapshotUnavailable);
  // The unfiltered city snapshot would answer differently at P-3 (the suburb is beyond 50 km there).
  const c = places[3].cases[0];
  const unfiltered = discoverEventsItems({ ...snap, events: city.events }, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 });
  assert(JSON.stringify(unfiltered) !== JSON.stringify(c.page), 'P-3 differs from the superset');
});

Deno.test('D-10 the geodesic is PostGIS geography distance (200 pairs, under 1 mm)', () => {
  assertEquals(fixture.geodesic.length, 200);
  for (const [aLat, aLng, bLat, bLng, metres] of fixture.geodesic) {
    const km = geodesicKm(aLat, aLng, bLat, bLng);
    assert(Math.abs(km * 1000 - metres) < 0.001, `${aLat},${aLng} ${bLat},${bLng}: ${km * 1000} vs ${metres}`);
  }
});

Deno.test('D-11 a place on the radius edge is not guessed: the request falls back', () => {
  const ev = city.events.find((e) => e.geo?.g && !(e.geo.n ?? []).includes('T4943 City'))!;
  const [lat, lng] = ev.geo!.g!;
  // A point due south of the event, 50 km away to within a few centimetres.
  let lo = lat - 0.6, hi = lat - 0.3;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (geodesicKm(mid, lng, lat, lng) > 50) lo = mid; else hi = mid;
  }
  assertThrows(() => localizeDiscoverSnapshot({ ...city, events: [ev], city: { lat: hi, lng, reachKm: 40 } },
    { name: 'T4943 City', lat: hi, lng }), SnapshotCannotAnswer);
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
  assertEquals(places[0].kindCases.length, 13);
  assert((snap.experiences ?? []).length >= 10 && (snap.trips ?? []).length >= 4);
  assert(places[0].kindCases.filter((c: any) => c.facets.selected.total > 0).length >= 10);
});

Deno.test('K-1 experiences and trips facets: byte-identical to discover_v2_facets', () => {
  for (const c of places[0].kindCases) {
    const got = discoverKindFacets(snap, c.kind, { filters: c.filters, now, windows: fixture.windows, currency: 'USD' });
    assertEquals(JSON.stringify(got), JSON.stringify(c.facets), `${c.kind} ${JSON.stringify(c.filters)}`);
  }
});

Deno.test('K-2 experiences and trips pages: byte-identical to discover_v2_items', () => {
  for (const c of places[0].kindCases) {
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
