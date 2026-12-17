// #4943 step 1: Discover Venues from the per-city snapshot.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-VENUES-PARITY | issue #4943 | for the W6a venue fixture (restaurants, clubs one with an event live tonight, a paused play venue, stays, an internal brand and a far venue), discoverVenuesFacets / discoverVenuesItems over the snapshot return the discover_v2_facets('venues') answer and both discover_v2_items('venues') pages byte for byte for 5 venue-type filters, and the Events facets in that city (whose kinds block counts venues) match too; card facts are the ones built with the snapshot, whose clock-dependent moments bound its validity.
//
// FAILS-ON-REVERT: V-1..V-3 fail without the venues engine or if the type filter, chip order,
// ordering (live now, on-today start, newest) or card shape drifts from the legacy SQL.
//
// The fixture (fixtures/issue_4943_discover_venues_parity.json) is captured on a pg17 replay through
// 20290215004943 from the W6a venue fixture (issue_4490_explorer_w6a_discover_venues.implementor.pg17.test.sql
// setup) in the same transaction as the snapshot build.
//
// Run: deno test --allow-read supabase/functions/discover-merged-events/__tests__/issue_4943_discover_venues_parity.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  type DiscoverSnapshot,
  discoverEventsFacets,
  discoverVenuesFacets,
  discoverVenuesItems,
  SnapshotCannotAnswer,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_venues_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const snap = fixture.snapshot as DiscoverSnapshot;

Deno.test('V-0 the fixture is not vacuous', () => {
  assert(snap.venuesKind === true);
  assert((snap.venues ?? []).length >= 4);
  assert((snap.venues ?? []).some((v) => (v.facts as any)?.onTodayStartsAt || (v.facts as any)?.onTodayLive), 'an on-today venue');
  assertEquals(fixture.cases.length, 5);
});

Deno.test('V-1 venues facets: byte-identical to discover_v2_facets', () => {
  for (const c of fixture.cases) {
    const got = discoverVenuesFacets(snap, { filters: c.filters, now, windows: fixture.windows, currency: 'NGN' });
    assertEquals(JSON.stringify(got), JSON.stringify(c.facets), JSON.stringify(c.filters));
  }
});

Deno.test('V-2 venues pages: byte-identical to discover_v2_items (first page and an offset page)', () => {
  for (const c of fixture.cases) {
    const p1 = discoverVenuesItems(snap, { filters: c.filters, offset: 0, limit: 20 });
    assertEquals(JSON.stringify(p1), JSON.stringify(c.page), JSON.stringify(c.filters));
    const p2 = discoverVenuesItems(snap, { filters: c.filters, offset: 1, limit: 2 });
    assertEquals(JSON.stringify(p2), JSON.stringify(c.page2), JSON.stringify(c.filters));
  }
});

Deno.test('V-3 the Events facets in a venue city count venues in their kinds block exactly', () => {
  const f = { _countryCode: 'NG', _priceCatalog: { events: { NGN: [1000000, 2500000, 5000000] } } };
  const got = discoverEventsFacets(snap, { filters: f, now, windows: fixture.windows, currency: 'NGN' });
  assertEquals(JSON.stringify(got), JSON.stringify(fixture.eventsFacets));
});

Deno.test('V-4 a type outside the chip keys is not answered (the legacy function rejects it)', () => {
  assertThrows(() => discoverVenuesItems(snap, { filters: { venueTypes: ['stay'] }, offset: 0, limit: 5 }), SnapshotCannotAnswer);
});
