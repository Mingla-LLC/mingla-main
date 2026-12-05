/*
 * #4607 rework 1 — the publish projection's venue reads (venueExtras.ts):
 * a failed rooms read leaves the Rooms block out and says why, never failing
 * the publish; table ordering is "on" only when the venue's feature says so.
 */
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { readTableOrdering, readVenueSpaces, type ExtrasClient } from "./venueExtras.ts";

const SITE = "46070000-0000-4000-8000-0000000000d1";
const VENUE = "46070000-0000-4000-8000-0000000000c1";

function client(opts: { rpc?: () => Promise<{ data: unknown; error: unknown }>; feature?: { data: unknown; error: unknown } | "throw"; seen?: string[] }): ExtrasClient {
  return {
    rpc: (fn, args) => {
      opts.seen?.push(`${fn}:${String(args.p_site_id)}`);
      return opts.rpc ? opts.rpc() : Promise.resolve({ data: null, error: null });
    },
    from: (table) => ({
      select: () => ({
        eq: (column: string, value: unknown) => ({
          eq: (column2: string, value2: unknown) => ({
            maybeSingle: () => {
              opts.seen?.push(`${table}:${column}=${String(value)}:${column2}=${String(value2)}`);
              if (opts.feature === "throw") throw new Error("boom");
              return Promise.resolve(opts.feature ?? { data: null, error: null });
            },
          }),
        }),
      }),
    }),
  };
}

Deno.test("#4607 a failed rooms read never fails the publish: no rooms, and the reason", async () => {
  assertEquals(await readVenueSpaces(client({ rpc: () => Promise.resolve({ data: null, error: { message: "timeout" } }) }), SITE), { venue_spaces: null, venue_spaces_unavailable: true });
  assertEquals(await readVenueSpaces(client({ rpc: () => Promise.reject(new Error("network")) }), SITE), { venue_spaces: null, venue_spaces_unavailable: true });
});

Deno.test("#4607 the rooms read passes Core's projection through for this site", async () => {
  const seen: string[] = [];
  const projection = { venue_id: VENUE, spaces: [] };
  assertEquals(await readVenueSpaces(client({ rpc: () => Promise.resolve({ data: projection, error: null }), seen }), SITE), { venue_spaces: projection });
  assertEquals(seen, [`brand_site_venue_spaces_projection:${SITE}`]);
  assertEquals(await readVenueSpaces(client({}), SITE), { venue_spaces: null });
});

Deno.test("#4607 table ordering is on only when the venue's table_ordering feature is enabled", async () => {
  const seen: string[] = [];
  assertEquals(await readTableOrdering(client({ feature: { data: { enabled: true }, error: null }, seen }), VENUE), true);
  assertEquals(seen, [`venue_features:venue_id=${VENUE}:feature_key=table_ordering`]);
  assertEquals(await readTableOrdering(client({ feature: { data: { enabled: false }, error: null } }), VENUE), false);
  assertEquals(await readTableOrdering(client({ feature: { data: null, error: null } }), VENUE), false);
  assertEquals(await readTableOrdering(client({ feature: { data: null, error: { message: "x" } } }), VENUE), false);
  assertEquals(await readTableOrdering(client({ feature: "throw" }), VENUE), false);
  assertEquals(await readTableOrdering(client({ feature: { data: { enabled: true }, error: null } }), null), false);
});
