// #4943 step 1: Discover Stays computed in the edge function from snapshot inputs.
//
// MINGLA-INVARIANT: I-4943-DISCOVER-STAYS-PARITY | issue #4943 | from the per-offering inputs in the snapshot (room nights over a 12-day window with stop-sell, minimum nights, commitments, reconciling holds and each active hold's expiry; guests, quantity, advance and notice limits; prices and covers), discoverStaysFacets / discoverStaysItems return discover_v2_facets('stays') and both discover_v2_items('stays') pages byte for byte for 9 guest / check-in / property-kind cases across two venue time zones (Africa/Lagos, Pacific/Auckland), both at build time and after an active hold has expired (rooms freed at the expiry instant), and a stay needing a night past the window falls back.
//
// FAILS-ON-REVERT: S-1..S-3 fail without the stays engine or if any availability, guest, price,
// cover, check-in or hold rule drifts from discover_v2_items / discover_v2_stay_room_available.
//
// The fixture (fixtures/issue_4943_discover_stays_parity.json) is captured on a pg17 replay through
// 20290216004943 from the W6a venue fixture plus stay additions (tonight's night, a stop-sell night,
// a two-night minimum, a 3-minute hold on all rooms tomorrow, a commitment, a second stay in
// Pacific/Auckland); 'afterExpiry' is the legacy answer once that hold has expired.
//
// Run: deno test --allow-read supabase/functions/discover-merged-events/__tests__/issue_4943_discover_stays_parity.test.ts

import { assert, assertEquals, assertThrows } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import {
  checkInDates,
  type DiscoverSnapshot,
  discoverStaysFacets,
  discoverStaysItems,
  SnapshotCannotAnswer,
  zonedInstant,
} from '../../_shared/discoverSnapshot.ts';

const fixture = JSON.parse(await Deno.readTextFile(new URL('./fixtures/issue_4943_discover_stays_parity.json', import.meta.url)));
const now = new Date(fixture.now);
const afterHold = new Date(Date.parse(fixture.holdExpiresAt) + 1000);
const snap = fixture.snapshot as DiscoverSnapshot;

Deno.test('S-0 the fixture is not vacuous: two stays, two time zones, a live hold', () => {
  assertEquals((snap.stays ?? []).length, 2);
  assertEquals(new Set((snap.stays ?? []).map((s) => s.timezone)).size, 2);
  assert((snap.stays ?? []).some((s) => s.nights.some((n) => n.holds.length > 0)));
  assert(fixture.cases.some((c: any, i: number) => c.facets.selected.total !== fixture.afterExpiry[i].facets.selected.total),
    'the hold changes at least one answer');
});

Deno.test('S-1 stays facets: byte-identical to discover_v2_facets at build time', () => {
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

Deno.test('S-3 holds expiring: the same snapshot, asked after the hold expires, gives the legacy after-expiry answers', () => {
  for (const c of fixture.afterExpiry) {
    const facets = discoverStaysFacets(snap, { filters: c.filters, now: afterHold, windows: fixture.windows, currency: 'NGN' });
    assertEquals(JSON.stringify(facets), JSON.stringify(c.facets), JSON.stringify(c.filters));
    const page = discoverStaysItems(snap, { filters: c.filters, now: afterHold, windows: fixture.windows, offset: 0, limit: 20 });
    assertEquals(JSON.stringify(page), JSON.stringify(c.page), JSON.stringify(c.filters));
  }
});

Deno.test('S-4 a stay needing a night past the snapshot window falls back', () => {
  const r = snap.stays![0];
  const late = new Date(Date.parse(`${r.windowStart}T12:00:00Z`) + 11 * 86_400_000);
  assertThrows(() => discoverStaysItems({ ...snap, stays: [{ ...r, horizonDays: 365, sellableAfter: true }] },
    { filters: { checkIn: 'tomorrow' }, now: late, windows: fixture.windows, offset: 0, limit: 5 }), SnapshotCannotAnswer);
});

Deno.test('S-5 local dates and check-in instants follow each venue time zone', () => {
  const t = Date.parse('2026-12-18T20:00:00Z'); // Friday 21:00 Lagos, Saturday 09:00 Auckland
  assertEquals(checkInDates('weekend', 'Africa/Lagos', t), { checkIn: '2026-12-18', checkOut: '2026-12-20' });
  assertEquals(checkInDates('weekend', 'Pacific/Auckland', t), { checkIn: '2026-12-19', checkOut: '2026-12-20' });
  assertEquals(new Date(zonedInstant('2026-12-19', '15:00:00', 'Africa/Lagos')).toISOString(), '2026-12-19T14:00:00.000Z');
  assertEquals(new Date(zonedInstant('2026-12-19', '23:30:00', 'Pacific/Auckland')).toISOString(), '2026-12-19T10:30:00.000Z');
});
