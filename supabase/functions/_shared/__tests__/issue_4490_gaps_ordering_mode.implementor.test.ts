// #4490 07-D: the venue's ordering mode applied to a guest order.
// Fails-on-revert: deleting the routing branch in routeGuestOrder (so a
// scanned spot always orders to the table) fails the counter and pickup cases.
import { assertEquals } from "jsr:@std/assert@1";

import {
  guestOrderServed,
  type OrderContext,
  resolveOrderContext,
  routeGuestOrder,
} from "../venueOrderCore.ts";

function ctx(table: boolean, counter: boolean, spot = true): OrderContext {
  return {
    spotId: spot ? "spot-6" : null,
    spotLabel: spot ? "Table 6" : null,
    venueTableId: spot ? "table-6" : null,
    stayUnitId: null,
    zone: spot ? "Terrace" : null,
    servingVenueId: "venue-1",
    servingMenuId: spot ? "menu-drinks" : null,
    brandId: "brand-1",
    venueName: "Palm & Pepper",
    settings: {
      ordering_enabled: true,
      paused_at: null,
      service_charge_bps: 0,
      service_charge_label: "Service charge",
      tips_enabled: false,
      counter_pickup_enabled: counter,
      table_service_enabled: table,
      staff_tabs_enabled: false,
    },
  };
}

Deno.test("07-D at the table: a scanned spot orders to the table", () => {
  const r = routeGuestOrder(ctx(true, false), false);
  assertEquals(r.ok && r.context.spotId, "spot-6");
  assertEquals(r.ok && r.routedToCounter, false);
});

Deno.test("07-D at the table: pickup is refused (only allowed in Both)", () => {
  const r = routeGuestOrder(ctx(true, false), true);
  assertEquals(r.ok, false);
  assertEquals(!r.ok && r.code, "counter_pickup_unavailable");
});

Deno.test("07-D counter: a scanned table becomes exactly a counter order", () => {
  const r = routeGuestOrder(ctx(false, true), false);
  if (!r.ok) throw new Error("expected ok");
  assertEquals(r.routedToCounter, true);
  assertEquals(r.context.spotId, null);
  assertEquals(r.context.venueTableId, null);
  assertEquals(r.context.spotLabel, null);
  assertEquals(r.context.zone, null);
  assertEquals(r.context.servingMenuId, null);
  assertEquals(r.context.servingVenueId, "venue-1");
});

Deno.test("07-D both: table by default, counter when the guest picks pickup", () => {
  const table = routeGuestOrder(ctx(true, true), false);
  assertEquals(table.ok && table.context.spotId, "spot-6");
  const pickup = routeGuestOrder(ctx(true, true), true);
  assertEquals(pickup.ok && pickup.context.spotId, null);
  assertEquals(pickup.ok && pickup.routedToCounter, true);
});

Deno.test("07-D no spot: the counter order is untouched", () => {
  const c = ctx(true, true, false);
  const r = routeGuestOrder(c, false);
  assertEquals(r.ok && r.context, c);
  assertEquals(r.ok && r.routedToCounter, false);
});

Deno.test("07-D a row from before the column (undefined) keeps table service", () => {
  const c = ctx(true, false);
  const legacy = { ...c, settings: { ...c.settings, table_service_enabled: undefined as unknown as boolean } };
  const r = routeGuestOrder(legacy, false);
  assertEquals(r.ok && r.context.spotId, "spot-6");
});

// #4691: the spot kind decides which feature serves a guest order. The edge
// asks the one SQL rule (issue_4691_guest_ordering_serves) with the SCANNED
// spot's kind and venue; no spot sends nulls; an RPC error fails closed.
// Fails-on-revert: dropping the kind from the spot read, or the arguments,
// fails the first two cases.
function rpcClient(answer: boolean | null, fail = false) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const spotRow = {
    id: "spot-204",
    brand_id: "brand-1",
    venue_id: "hotel-1",
    kind: "room_unit",
    label: "Room 204",
    zone: null,
    venue_table_id: null,
    stay_unit_id: "unit-204",
    serving_venue_id: "hotel-1",
    serving_menu_id: null,
    is_active: true,
  };
  const rows: Record<string, unknown> = {
    qr_spots: spotRow,
    venue_listings: { id: "hotel-1", brand_id: "brand-1", name: "Lagoon Hotel", claim_status: "verified" },
    venue_ordering_settings: { ...ctx(true, false).settings },
  };
  const client = {
    from(table: string) {
      const self = {
        select: () => self,
        eq: () => self,
        maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }),
      };
      return self;
    },
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return Promise.resolve(
        fail ? { data: null, error: { message: "boom" } } : { data: answer, error: null },
      );
    },
  };
  return { client, calls };
}

Deno.test("#4691 a scanned room spot is judged as a room of its own hotel", async () => {
  const { client, calls } = rpcClient(true);
  const resolved = await resolveOrderContext(client, { spotCode: "abc", venueId: null });
  assertEquals(resolved.ok, true);
  if (!resolved.ok) return;
  assertEquals(resolved.context.spotKind, "room_unit");
  assertEquals(resolved.context.spotVenueId, "hotel-1");
  assertEquals(await guestOrderServed(client, resolved.context), true);
  assertEquals(calls, [{
    fn: "issue_4691_guest_ordering_serves",
    args: { p_serving_venue_id: "hotel-1", p_spot_kind: "room_unit", p_spot_venue_id: "hotel-1" },
  }]);
});

Deno.test("#4691 a request the venue does not serve is refused (false answer)", async () => {
  const { client, calls } = rpcClient(false);
  const c = { ...ctx(true, false), spotKind: "table", spotVenueId: "venue-1" };
  assertEquals(await guestOrderServed(client, c), false);
  assertEquals(calls[0].args, { p_serving_venue_id: "venue-1", p_spot_kind: "table", p_spot_venue_id: "venue-1" });
});

Deno.test("#4691 no spot (counter / venue page) sends a null kind", async () => {
  const { client, calls } = rpcClient(false);
  assertEquals(await guestOrderServed(client, ctx(true, true, false)), false);
  assertEquals(calls[0].args, { p_serving_venue_id: "venue-1", p_spot_kind: null, p_spot_venue_id: null });
});

Deno.test("#4691 an RPC error fails closed (throws)", async () => {
  const { client } = rpcClient(true, true);
  let threw = false;
  try {
    await guestOrderServed(client, ctx(true, false));
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});
