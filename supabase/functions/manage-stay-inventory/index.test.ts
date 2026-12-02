import {
  assertEquals,
  assertObjectMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleManageStayInventory } from "./index.ts";

const venueId = "00000000-1387-4000-8000-000000000004";
Deno.env.set("SUPABASE_URL", "http://127.0.0.1:54321");
Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");

Deno.test("requires a bearer token before creating a client", async () => {
  let created = false;
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      body: JSON.stringify({ action: "get", venueId }),
    }),
    {
      createRpcClient: () => {
        created = true;
        throw new Error("must not create");
      },
    },
  );
  assertEquals(response.status, 401);
  assertEquals(created, false);
});

Deno.test("forwards the canonical action envelope to the single RPC", async () => {
  let call: { name: string; params: Record<string, unknown> } | null = null;
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "x-request-id": "00000000-1387-4000-8000-000000000099",
      },
      body: JSON.stringify({
        action: "bulk_create",
        venueId,
        payload: {
          idempotencyKey: "bulk-1",
          items: [{ kind: "room", name: "Suite" }],
        },
      }),
    }),
    {
      createRpcClient: () => ({
        rpc: (name, params) => {
          call = { name, params };
          return Promise.resolve({
            data: { job: { status: "completed" } },
            error: null,
          });
        },
      }),
    },
  );
  assertEquals(response.status, 200);
  assertObjectMatch(call ?? {}, {
    name: "biz_manage_stay_inventory",
    params: {
      p_action: "bulk_create",
      p_venue_id: venueId,
      p_expected_version: null,
      p_request_id: "00000000-1387-4000-8000-000000000099",
    },
  });
  assertObjectMatch(await response.json(), { kind: "success" });
});

Deno.test("maps optimistic conflicts without leaking database details", async () => {
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify({
        action: "update_offering",
        venueId,
        expectedVersion: 2,
        payload: {
          offeringId: "00000000-1387-4000-8000-000000000005",
          name: "Suite",
        },
      }),
    }),
    {
      createRpcClient: () => ({
        rpc: () =>
          Promise.resolve({
            data: null,
            error: {
              code: "40001",
              message: "stay_version_conflict sensitive detail",
            },
          }),
      }),
    },
  );
  const body = await response.json();
  assertEquals(response.status, 409);
  assertEquals(body.code, "stay_version_conflict");
  assertEquals(JSON.stringify(body).includes("sensitive detail"), false);
});

Deno.test("routes property settings through the v2 authoring RPC", async () => {
  let call: { name: string; params: Record<string, unknown> } | null = null;
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify({
        action: "save_settings",
        venueId,
        expectedVersion: 3,
        payload: {
          propertyKind: "resort",
          summary: "A complete waterfront Stay property summary.",
          timezone: "Africa/Lagos",
          defaultBookingMode: "request",
          checkInTime: "15:00",
          checkOutTime: "11:00",
          amenities: ["Pool"],
        },
      }),
    }),
    {
      createRpcClient: () => ({
        rpc: (name, params) => {
          call = { name, params };
          return Promise.resolve({
            data: { inventory: { settings: { version: 4 } } },
            error: null,
          });
        },
      }),
    },
  );
  assertEquals(response.status, 200);
  assertObjectMatch(call ?? {}, {
    name: "biz_save_stay_settings_v2",
    params: {
      p_venue_id: venueId,
      p_expected_version: 3,
    },
  });
});

Deno.test("routes publish through its guarded RPC and never the generic action", async () => {
  let call: { name: string; params: Record<string, unknown> } | null = null;
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: {
        authorization: "Bearer test-token",
        "x-request-id": "00000000-1424-4000-8000-000000000099",
      },
      body: JSON.stringify({
        action: "publish_stay",
        venueId,
        expectedVersion: 7,
      }),
    }),
    {
      createRpcClient: () => ({
        rpc: (name, params) => {
          call = { name, params };
          return Promise.resolve({
            data: { inventory: { settings: { version: 8 } } },
            error: null,
          });
        },
      }),
    },
  );
  assertEquals(response.status, 200);
  assertObjectMatch(call ?? {}, {
    name: "biz_publish_stay",
    params: {
      p_venue_id: venueId,
      p_expected_version: 7,
      p_request_id: "00000000-1424-4000-8000-000000000099",
    },
  });
});

Deno.test("publish requires a positive optimistic version before any RPC", async () => {
  let created = false;
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify({
        action: "publish_stay",
        venueId,
        expectedVersion: 0,
      }),
    }),
    {
      createRpcClient: () => {
        created = true;
        throw new Error("must not create");
      },
    },
  );
  assertEquals(response.status, 422);
  assertEquals(created, false);
});

Deno.test("#4490: an unreadable row id is a plain invalid-input refusal, not a server error", async () => {
  const response = await handleManageStayInventory(
    new Request("http://local/manage-stay-inventory", {
      method: "POST",
      headers: { authorization: "Bearer test-token" },
      body: JSON.stringify({
        action: "update_offering",
        venueId,
        expectedVersion: 2,
        payload: { offeringId: " not-a-uuid ", name: "Suite" },
      }),
    }),
    {
      createRpcClient: () => ({
        rpc: () =>
          Promise.resolve({
            data: null,
            error: { code: "22023", message: "stay_invalid_payload" },
          }),
      }),
    },
  );
  const body = await response.json();
  assertEquals(response.status, 422);
  assertEquals(body.code, "stay_invalid_payload");
});

Deno.test("#4490 R4J-N21: a list field sent as an object, string or null is a plain 422 before any RPC", async () => {
  const cases: Record<string, unknown>[] = [
    { windows: { windowId: "x" } },
    { windows: "x" },
    { windows: null },
    { nights: { date: "2030-01-01" } },
    { fees: "none" },
    { units: 3 },
    { mediaIds: "not-a-list" },
    { items: [{ name: "Suite", fees: { a: 1 } }] },
    { windows: ["not-an-object"] },
  ];
  for (const payload of cases) {
    let created = false;
    const response = await handleManageStayInventory(
      new Request("http://local/manage-stay-inventory", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
        body: JSON.stringify({
          action: "upsert_place_windows",
          venueId,
          payload,
        }),
      }),
      {
        createRpcClient: () => {
          created = true;
          throw new Error("must not create");
        },
      },
    );
    const body = await response.json();
    assertEquals(response.status, 422, JSON.stringify(payload));
    assertEquals(body.code, "stay_invalid_payload");
    assertEquals(body.message, "stay invalid payload");
    assertEquals(created, false);
  }
  // Lists (and no payload at all) still reach the RPC.
  let calls = 0;
  for (
    const payload of [
      { windows: [] },
      { windows: [{ windowId: venueId }] },
      undefined,
    ]
  ) {
    const response = await handleManageStayInventory(
      new Request("http://local/manage-stay-inventory", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
        body: JSON.stringify({
          action: "upsert_place_windows",
          venueId,
          payload,
        }),
      }),
      {
        createRpcClient: () => ({
          rpc: () => {
            calls += 1;
            return Promise.resolve({ data: { ok: true }, error: null });
          },
        }),
      },
    );
    assertEquals(response.status, 200);
  }
  assertEquals(calls, 3);
});

// #4691 — the shape-change guard's refusals reach the Host editor as their
// own codes (422), never as a generic 500 the editor cannot explain.
for (
  const code of [
    "stay_inventory_has_bookings",
    "stay_room_count_below_bookings",
  ]
) {
  Deno.test(`#4691 maps ${code} to a 422 the editor can explain`, async () => {
    const response = await handleManageStayInventory(
      new Request("http://local/manage-stay-inventory", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
        body: JSON.stringify({
          action: "update_offering",
          venueId,
          expectedVersion: 3,
          payload: {
            offeringId: "00000000-4691-4000-8000-000000000011",
            inventoryBasis: "exclusive_units",
            unitNamingMode: "named",
            quantity: 20,
          },
        }),
      }),
      {
        createRpcClient: () => ({
          rpc: () =>
            Promise.resolve({
              data: null,
              error: { message: code, code: "55000" },
            }),
        }),
      },
    );
    assertEquals(response.status, 422);
    assertObjectMatch(await response.json(), { kind: "error", code });
  });
}

// #4691 room lifecycle — replace_units, room_action and free_units reach their
// own RPCs with the same envelope; the new refusals keep their codes.
for (
  const route of [
    {
      action: "replace_units",
      rpc: "issue_4691_set_room_names",
      expectedVersion: 7,
      payload: {
        offeringId: "00000000-4691-4000-8000-000000000011",
        units: [{ name: "Room 101" }, { name: "Room 102" }],
      },
    },
    {
      action: "room_action",
      rpc: "issue_4691_stay_room_action",
      expectedVersion: 8,
      payload: {
        unitId: "00000000-4691-4000-8000-000000000021",
        op: "out_of_service",
      },
    },
    {
      action: "free_units",
      rpc: "issue_4691_stay_free_units",
      expectedVersion: undefined,
      payload: { checkIn: "2026-12-10", checkOut: "2026-12-12" },
    },
  ]
) {
  Deno.test(`#4691 routes ${route.action} to ${route.rpc}`, async () => {
    let call: { name: string; params: Record<string, unknown> } | null = null;
    const response = await handleManageStayInventory(
      new Request("http://local/manage-stay-inventory", {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "x-request-id": "00000000-4691-4000-8000-000000000099",
        },
        body: JSON.stringify({
          action: route.action,
          venueId,
          expectedVersion: route.expectedVersion,
          payload: route.payload,
        }),
      }),
      {
        createRpcClient: () => ({
          rpc: (name, params) => {
            call = { name, params };
            return Promise.resolve({ data: { units: [] }, error: null });
          },
        }),
      },
    );
    assertEquals(response.status, 200);
    const expectedParams: Record<string, unknown> = {
      p_venue_id: venueId,
      p_payload: route.payload,
    };
    if (route.action !== "free_units") {
      expectedParams.p_expected_version = route.expectedVersion;
      expectedParams.p_request_id = "00000000-4691-4000-8000-000000000099";
    }
    assertEquals(call, { name: route.rpc, params: expectedParams });
    assertObjectMatch(await response.json(), {
      kind: "success",
      data: { units: [] },
      requestId: "00000000-4691-4000-8000-000000000099",
    });
  });
}

for (
  const code of [
    "stay_room_booked",
    "stay_room_last_room",
    "stay_room_name_taken",
  ]
) {
  Deno.test(`#4691 maps ${code} to a 422 the room editor can explain`, async () => {
    const response = await handleManageStayInventory(
      new Request("http://local/manage-stay-inventory", {
        method: "POST",
        headers: { authorization: "Bearer test-token" },
        body: JSON.stringify({
          action: "room_action",
          venueId,
          expectedVersion: 4,
          payload: {
            unitId: "00000000-4691-4000-8000-000000000021",
            op: "remove",
          },
        }),
      }),
      {
        createRpcClient: () => ({
          rpc: () =>
            Promise.resolve({
              data: null,
              error: { message: code, code: "55000" },
            }),
        }),
      },
    );
    assertEquals(response.status, 422);
    assertObjectMatch(await response.json(), { kind: "error", code });
  });
}
