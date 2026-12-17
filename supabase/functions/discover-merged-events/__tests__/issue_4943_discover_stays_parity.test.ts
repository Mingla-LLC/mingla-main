// #4943 step 1: Discover Stays computed in the edge function from snapshot inputs.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-STAYS-PARITY | issue #4943 | from the published stay answers (per room row: bookable yes/no for 1-8 guests with no check-in, tonight, tomorrow and the weekend, computed by discover_v2_stay_room_available at build), discoverStaysFacets / discoverStaysItems return discover_v2_facets('stays') and both discover_v2_items('stays') pages byte for byte for 9 guest / check-in / property-kind cases across two venue time zones (Africa/Lagos, Pacific/Auckland); a snapshot built while a hold blocks rooms answers as the legacy did then, and the snapshot rebuilt after the hold expired answers as the legacy does after.
//
// FAILS-ON-REVERT: S-1..S-3 fail without the stays engine or if the guest, property-kind, price,
// cover or ordering rules drift; S-4 fails if the engine reads anything but the published answers.
//
// The fixture (fixtures/issue_4943_discover_stays_parity.json) is captured on a pg17 replay through
// 20290217004943 from the W6a venue fixture plus stay additions (tonight's night, a stop-sell night,
// a two-night minimum, a 3-minute hold on all rooms tomorrow, a commitment, a second stay in
// Pacific/Auckland): 'snapshot' + 'cases' while the hold is live, 'snapshotAfter' + 'afterExpiry'
// once it has expired.
//
// Run: deno test --allow-read supabase/functions/discover-merged-events/__tests__/issue_4943_discover_stays_parity.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  type DiscoverSnapshot,
  discoverStaysFacets,
  discoverContext,
  discoverStaysItems,
  localizeDiscoverSnapshot,
  SnapshotCannotAnswer,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_stays_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const afterHold = new Date(fixture.nowAfter);
const centre = { name: 'W6 City', lat: 6.45, lng: 3.40 };
const snap = localizeDiscoverSnapshot(fixture.snapshot as DiscoverSnapshot, centre);
const snapAfter = localizeDiscoverSnapshot(fixture.snapshotAfter as DiscoverSnapshot, centre);

Deno.test('S-0 the fixture is not vacuous: two stays, two time zones, the hold changes answers', () => {
  assertEquals((snap.stays ?? []).length, 2);
  assertEquals(new Set((snap.stays ?? []).map((s) => s.timezone)).size, 2);
  assert(fixture.cases.some((c: any, i: number) => c.facets.selected.total !== fixture.afterExpiry[i].facets.selected.total),
    'the hold changes at least one answer');
});

Deno.test('S-1 stays facets: byte-identical to discover_v2_facets while the hold is live', () => {
  for (const c of fixture.cases) {
    const got = discoverStaysFacets(snap, { filters: c.filters, now, windows: fixture.windows, currency: 'NGN' });
    assertEquals(JSON.stringify(got), JSON.stringify(c.facets), JSON.stringify(c.filters));
  }
});

Deno.test('S-2 stays pages: byte-identical to discover_v2_items (first page and an offset page)', () => {
  for (const c of fixture.cases) {
    assertEquals(JSON.stringify(discoverStaysItems(snap, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 })),
      JSON.stringify(c.page), JSON.stringify(c.filters));
    assertEquals(JSON.stringify(discoverStaysItems(snap, { filters: c.filters, now, windows: fixture.windows, offset: 1, limit: 2 })),
      JSON.stringify(c.page2), JSON.stringify(c.filters));
  }
});

Deno.test('S-3 holds expiring: the snapshot rebuilt after the hold expired gives the legacy after-expiry answers', () => {
  for (const c of fixture.afterExpiry) {
    const facets = discoverStaysFacets(snapAfter, { filters: c.filters, now: afterHold, windows: fixture.windows, currency: 'NGN' });
    assertEquals(JSON.stringify(facets), JSON.stringify(c.facets), JSON.stringify(c.filters));
    const page = discoverStaysItems(snapAfter, { filters: c.filters, now: afterHold, windows: fixture.windows, offset: 0, limit: 20 });
    assertEquals(JSON.stringify(page), JSON.stringify(c.page), JSON.stringify(c.filters));
  }
});

Deno.test('S-4 the engine reads only the published answers (no inventory needed), and refuses what they do not cover', () => {
  const row = snap.stays![0] as unknown as Record<string, unknown>;
  for (const k of ['nights', 'quantity', 'holds', 'checkInTime', 'minNoticeMinutes']) assertEquals(k in row, false, k);
  assertThrows(() => discoverStaysItems(snap, { filters: { guests: 9 }, now, windows: fixture.windows, offset: 0, limit: 5 }), SnapshotCannotAnswer);
  const broken = { ...snap, stays: [{ ...snap.stays![0], available: {} }] };
  assertThrows(() => discoverStaysItems(broken, { filters: {}, now, windows: fixture.windows, offset: 0, limit: 5 }), SnapshotCannotAnswer);
});

Deno.test('S-5 stays answers and the city context at other places in reach: byte-identical', () => {
  assertEquals(fixture.places.length, 3);
  for (const p of fixture.places) {
    const view = localizeDiscoverSnapshot(fixture.snapshot as DiscoverSnapshot, p);
    assertEquals(JSON.stringify(discoverContext(view, 'Europe/London')), JSON.stringify(p.context), `${p.lat},${p.lng} context`);
    for (const c of p.cases) {
      assertEquals(JSON.stringify(discoverStaysFacets(view, { filters: c.filters, now, windows: fixture.windows, currency: 'NGN' })),
        JSON.stringify(c.facets), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
      assertEquals(JSON.stringify(discoverStaysItems(view, { filters: c.filters, now, windows: fixture.windows, offset: 0, limit: 20 })),
        JSON.stringify(c.page), `${p.lat},${p.lng} ${JSON.stringify(c.filters)}`);
    }
  }
});
