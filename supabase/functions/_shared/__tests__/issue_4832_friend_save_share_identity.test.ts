// Issue #4832 — sharing a card from a friend's saves failed with bad_identity.
//
// The server rule is RIGHT and this suite pins it, so the fix stays on the
// client: a source scope is only an identity together with the record it
// scopes, a solo record is checked against the VIEWER's own saves (a friend's
// record id is "gone" to the viewer, never served), and a plain place identity
// for a servable place succeeds — which is how the client now shares a
// friend's save.
//
//   (a) {sourceScope:'solo', placePoolId}            -> validation
//   (b) solo sourceRecordId saved by another profile -> gone
//   (c) {placePoolId} for a servable place           -> shared, place:<id>
//
// FAILS-ON-REVERT: drop the "scope without a record" refusal or the
// `.eq("profile_id", userId)` ownership pin in loadAuthoritativeContentShare.
import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { loadAuthoritativeContentShare } from "../contentShare.ts";

type Row = Record<string, unknown>;

/** In-memory stand-in for the Supabase query builder (eq / in / limit / maybeSingle). */
function fakeDb(tables: Record<string, Row[]>) {
  const reads: string[] = [];
  const builder = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    const run = () => (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
    const chain: Record<string, unknown> = {
      select: () => chain,
      limit: () => chain,
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return chain;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return chain;
      },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown) => resolve({ data: run(), error: null }),
    };
    return chain;
  };
  return {
    reads,
    from(table: string) {
      reads.push(table);
      return builder(table);
    },
    rpc() {
      throw new Error("no rpc expected");
    },
  };
}

const VIEWER = "11111111-1111-4111-8111-111111111111";
const FRIEND = "22222222-2222-4222-8222-222222222222";
const POOL_ID = "33333333-3333-4333-8333-333333333333";
const FRIEND_SAVE_ID = "44444444-4444-4444-8444-444444444444";

const servablePlace: Row = {
  id: POOL_ID,
  google_place_id: "ChIJ-lantern",
  name: "Lantern Room",
  address: "1 Harmattan Way",
  city: "Lagos",
  country_code: "NG",
  primary_type_display_name: "Bar",
  primary_type: "bar",
  is_active: true,
  is_servable: true,
  serving_hold: false,
};

const tables = () => ({
  place_pool: [servablePlace],
  saved_card: [{
    id: FRIEND_SAVE_ID,
    profile_id: FRIEND,
    experience_id: "ChIJ-lantern",
    title: "Lantern Room",
    category: "drinks",
    image_url: null,
    card_data: { id: "ChIJ-lantern", placeId: "ChIJ-lantern", placePoolId: POOL_ID, source: "solo" },
  }],
});

Deno.test("#4832 (a) a scope with no record id is refused as validation", async () => {
  const db = fakeDb(tables());
  await assertRejects(
    () => loadAuthoritativeContentShare(db, VIEWER, "place", { sourceScope: "solo", placePoolId: POOL_ID }),
    Error,
    "validation",
  );
});

Deno.test("#4832 (b) a friend's solo record is gone to the viewer (never served as theirs)", async () => {
  const db = fakeDb(tables());
  await assertRejects(
    () => loadAuthoritativeContentShare(db, VIEWER, "place", {
      sourceScope: "solo",
      sourceRecordId: FRIEND_SAVE_ID,
      placePoolId: POOL_ID,
    }),
    Error,
    "gone",
  );
  // The friend, who owns the row, is not refused by the ownership check.
  const own = await loadAuthoritativeContentShare(fakeDb(tables()), FRIEND, "place", {
    sourceScope: "solo",
    sourceRecordId: FRIEND_SAVE_ID,
    placePoolId: POOL_ID,
  });
  assertEquals(own.sourceKey, `place:solo:${FRIEND_SAVE_ID}`);
});

Deno.test("#4832 (c) {placePoolId} for a servable place shares the place", async () => {
  const db = fakeDb(tables());
  const shared = await loadAuthoritativeContentShare(db, VIEWER, "place", { placePoolId: POOL_ID });
  assertEquals(shared.sourceKey, `place:${POOL_ID}`);
  assertEquals(shared.sourceReference, { placePoolId: POOL_ID });
  assertEquals(db.reads.includes("saved_card"), false);
});
