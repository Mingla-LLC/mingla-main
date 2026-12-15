// Issue #4904: Explorer birthday and holiday reminders never sent, because each
// embedded `profiles` through a foreign key that points at auth.users
// (PGRST200).
// MINGLA-INVARIANT: I-REMINDERS-NO-PROFILES-EMBED-VIA-AUTH-FK | issue #4904 | reminder functions load profiles by id, never embed profiles through an auth.users foreign key
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { loadProfilesById, PROFILE_ID_CHUNK, type ProfilesReader } from "../_shared/loadProfilesById.ts";

const here = new URL(".", import.meta.url);
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, here));

// Foreign keys that reference auth.users in the baseline schema; a `profiles!<fk>`
// embed through any of them has no relationship for PostgREST to follow.
const AUTH_USER_FKS = [
  "pairings_user_a_id_fkey",
  "pairings_user_b_id_fkey",
  "custom_holidays_user_id_fkey",
  "custom_holidays_paired_user_id_fkey",
];

for (const fn of ["notify-birthday-reminder", "notify-holiday-reminder"]) {
  Deno.test(`#4904 ${fn} embeds no profiles through an auth.users foreign key`, () => {
    const src = read(`../${fn}/index.ts`);
    for (const fk of AUTH_USER_FKS) {
      assert(!src.includes(`profiles!${fk}`), `${fn} embeds profiles!${fk}, which fails with PGRST200`);
    }
    assert(src.includes("loadProfilesById("), `${fn} must load profiles by id`);
  });
}

function fakeClient(rows: Record<string, unknown>[], fail = false) {
  const calls: { table: string; columns: string; column: string; values: string[] }[] = [];
  const client: ProfilesReader = {
    from(table) {
      return {
        select(columns) {
          return {
            in(column, values) {
              calls.push({ table, columns, column, values });
              return Promise.resolve(
                fail
                  ? { data: null, error: { message: "boom" } }
                  : { data: rows.filter((r) => values.includes(r.id as string)), error: null },
              );
            },
          };
        },
      };
    },
  };
  return { client, calls };
}

Deno.test("#4904 loadProfilesById maps ids to rows, skips blanks and repeats", async () => {
  const { client, calls } = fakeClient([
    { id: "a", timezone: "Africa/Lagos" },
    { id: "b", timezone: "Europe/London" },
  ]);
  const map = await loadProfilesById(client, ["a", "b", "a", null, "", undefined, "missing"], "id, timezone");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].table, "profiles");
  assertEquals(calls[0].column, "id");
  assertEquals(calls[0].values, ["a", "b", "missing"]);
  assertEquals(map.get("a")?.timezone, "Africa/Lagos");
  assertEquals(map.get("b")?.timezone, "Europe/London");
  assertEquals(map.has("missing"), false);
});

Deno.test("#4904 loadProfilesById queries in chunks", async () => {
  const ids = Array.from({ length: PROFILE_ID_CHUNK * 2 + 1 }, (_, i) => `u${i}`);
  const { client, calls } = fakeClient(ids.map((id) => ({ id })));
  const map = await loadProfilesById(client, ids, "id");
  assertEquals(calls.length, 3);
  assertEquals(map.size, ids.length);
});

Deno.test("#4904 loadProfilesById makes no query for no ids", async () => {
  const { client, calls } = fakeClient([]);
  const map = await loadProfilesById(client, [], "id");
  assertEquals(calls.length, 0);
  assertEquals(map.size, 0);
});

Deno.test("#4904 loadProfilesById throws when the query fails", async () => {
  const { client } = fakeClient([], true);
  await assertRejects(() => loadProfilesById(client, ["a"], "id"), Error, "profiles query failed");
});
