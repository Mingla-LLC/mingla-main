// #4943 step 1: Discover Venues from the per-city snapshot, narrowed to the person's place.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-VENUES-PARITY | issue #4943 | for the W6a venue fixture (restaurants, clubs one with an event live tonight, a paused play venue, stays, an internal brand, a club 40 km out and a far venue), discoverVenuesFacets / discoverVenuesItems over localizeDiscoverSnapshot(city snapshot, place) return the discover_v2_facets('venues') answer and both discover_v2_items('venues') pages byte for byte for 5 venue-type filters at four places (centre, off-grid, 33 km north, 39 km south), the Events facets there (whose kinds block counts venues) and the city context match too; a stay venue the person's Stays list is left out as issue_4490_discover_venue_candidates does.
//
// FAILS-ON-REVERT: V-1..V-3 fail without the venues engine or localizeDiscoverSnapshot, or if the
// type filter, chip order, ordering (live now, on-today start, newest), place scope or card shape
// drifts from the legacy SQL.
//
// The fixture (fixtures/issue_4943_discover_venues_parity.json) is captured on a pg17 replay through
// 20290217004943 from the W6a venue fixture (issue_4490_explorer_w6a_discover_venues.implementor.pg17.test.sql
// setup) in the same transaction as the snapshot build.
//
// Run: deno test --allow-read supabase/functions/discover-merged-events/__tests__/issue_4943_discover_venues_parity.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  type DiscoverSnapshot,
  discoverEventsFacets,
  discoverVenuesFacets,
  discoverContext,
  discoverVenuesItems,
  localizeDiscoverSnapshot,
  SnapshotCannotAnswer,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_venues_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const city = fixture.snapshot as DiscoverSnapshot;
const places = fixture.places as Array<{ name: string; lat: number; lng: number; context: unknown; cases: any[]; eventsFacets: unknown }>;
const at = (p: { name: string; lat: number; lng: number }) => localizeDiscoverSnapshot(city, p);
const snap = at(places[0]);

Deno.test('V-0 the fixture is not vacuous', () => {
  assert(snap.venuesKind === true);
  assert((snap.venues ?? []).length >= 4);
  assert((snap.venues ?? []).some((v) => (v.facts as any)?.onTodayStartsAt || (v.facts as any)?.onTodayLive), 'an on-today venue');
  assertEquals(places.length, 4);
  assertEquals(places[0].cases.length, 5);
  assert((at(places[2]).venues ?? []).length > (at(places[3]).venues ?? []).length, 'the 50 km edge is exercised');
  assert((city.venues ?? []).some((v) => v.stayLive), 'a stay venue the Stays list can hide');
});

Deno.test('V-1 venues facets: byte-identical to discover_v2_facets at every place', () => {
  for (const p of places) {
    const view = at(p);
    for (const c of p.cases) {
      const got = discoverVenuesFacets(view, { filters: c.filters, now, windows: fixture.windows, currency: 'NGN' });
      assertEquals(JSON.stringify(got), JSON.stringify(c.facets), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
    }
  }
});

Deno.test('V-2 venues pages: byte-identical to discover_v2_items (first page and an offset page) at every place', () => {
  for (const p of places) {
    const view = at(p);
    for (const c of p.cases) {
      const p1 = discoverVenuesItems(view, { filters: c.filters, offset: 0, limit: 20 });
      assertEquals(JSON.stringify(p1), JSON.stringify(c.page), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
      const p2 = discoverVenuesItems(view, { filters: c.filters, offset: 1, limit: 2 });
      assertEquals(JSON.stringify(p2), JSON.stringify(c.page2), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
    }
  }
});

Deno.test('V-3 the Events facets (kinds block counts venues) and the city context at every place', () => {
  const f = { _countryCode: 'NG', _priceCatalog: { events: { NGN: [1000000, 2500000, 5000000] } } };
  for (const p of places) {
    const view = at(p);
    const got = discoverEventsFacets(view, { filters: f, now, windows: fixture.windows, currency: 'NGN' });
    assertEquals(JSON.stringify(got), JSON.stringify(p.eventsFacets), `${p.lat},${p.lng}`);
    assertEquals(JSON.stringify(discoverContext(view, 'Europe/London')), JSON.stringify(p.context), `${p.lat},${p.lng} context`);
  }
});

Deno.test('V-4 a type outside the chip keys is not answered (the legacy function rejects it)', () => {
  assertThrows(() => discoverVenuesItems(snap, { filters: { venueTypes: ['stay'] }, offset: 0, limit: 5 }), SnapshotCannotAnswer);
});
