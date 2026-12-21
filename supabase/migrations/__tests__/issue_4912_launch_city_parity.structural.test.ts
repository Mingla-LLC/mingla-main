/**
 * issue #4912 — one rule for "which live city holds this point".
 *
 * Explorer asks check-launch-city (resolveLaunchCity, TypeScript). The Admin
 * city report asks public.explorer_live_city_for_point (SQL,
 * 20290310004912_issue_4912_city_event_report.sql). They must give the same
 * answer, or a person Explorer places in one city is reported in another.
 *
 * The pg17 suite (issue_4912_city_event_report.implementor.pg17.test.sql, P-1)
 * holds a JSON block of cities and points and asserts the SQL function on
 * each. This suite reads that same block and asserts resolveLaunchCity on each,
 * given the live cities only (the handler selects is_live_for_consumers rows).
 *
 *   (a) the block exists, is plain JSON, and covers every branch of the rule:
 *       one city, an overlap decided by the nearest centre in latitude and in
 *       longitude, an exact tie decided by the lower id, the bounds
 *       themselves, a miss on each side, and a city that is not live;
 *   (b) resolveLaunchCity gives the block's answer for every point.
 *
 * FAILS-ON-REVERT: change either implementation's bounds, distance or
 * tie-break and one of the two suites fails on the shared points; delete the
 * block and (a) fails.
 */
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { resolveLaunchCity } from "../../functions/check-launch-city/index.ts";

const SQL_TEST = "supabase/migrations/__tests__/issue_4912_city_event_report.implementor.pg17.test.sql";

interface VectorCity {
  id: string;
  name: string;
  live: boolean;
  center_lat: number;
  center_lng: number;
  bbox_sw_lat: number;
  bbox_sw_lng: number;
  bbox_ne_lat: number;
  bbox_ne_lng: number;
}
interface VectorPoint {
  why: string;
  lat: number;
  lng: number;
  want: string | null;
}

function vectors(): { cities: VectorCity[]; points: VectorPoint[] } {
  const text = Deno.readTextFileSync(SQL_TEST);
  const parts = text.split("$vectors$");
  assertEquals(parts.length, 3, "the pg17 suite holds exactly one $vectors$ block");
  return JSON.parse(parts[1]);
}

Deno.test("#4912 (a) the shared vectors cover every branch of the city rule", () => {
  const v = vectors();
  assert(v.cities.length >= 6 && v.points.length >= 12);
  assert(v.cities.some((c) => !c.live), "a city that is not live");
  const whys = v.points.map((p) => p.why).join(" | ");
  for (const branch of ["nearer the first centre", "nearer the second centre", "the lower id", "corner", "east of the bounds",
    "west of the bounds", "north of the bounds", "by longitude", "not live", "nowhere"]) {
    assert(whys.includes(branch), `a point for: ${branch}`);
  }
  assert(v.points.some((p) => p.want === null) && v.points.some((p) => p.want !== null));
  const ids = new Set(v.cities.map((c) => c.id));
  for (const p of v.points) assert(p.want === null || ids.has(p.want), `${p.why}: the wanted city is in the block`);
});

Deno.test("#4912 (b) check-launch-city's resolveLaunchCity gives the same city as the SQL rule, point by point", () => {
  const v = vectors();
  // The handler reads only live cities; the row shape is the one it selects.
  const live = v.cities.filter((c) => c.live).map(({ live: _live, ...row }) => row);
  for (const p of v.points) {
    // deno-lint-ignore no-explicit-any
    const got = resolveLaunchCity(p.lat, p.lng, live as any).matchedCity?.id ?? null;
    assertEquals(got, p.want, `${p.why} (${p.lat}, ${p.lng})`);
  }
});
