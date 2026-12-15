// Issue #4904: load public.profiles rows by user id in plain queries.
//
// pairings.user_a_id / user_b_id and custom_holidays.user_id reference
// auth.users, not public.profiles, so a PostgREST embed such as
// `profiles!pairings_user_a_id_fkey(...)` has no relationship to follow and
// fails with PGRST200. That error stopped the birthday and holiday reminder
// crons before they sent anything. Callers read their own rows first, then
// call this with the user ids and join in code.
//
// Invariant I-REMINDERS-NO-PROFILES-EMBED-VIA-AUTH-FK (#4904): the reminder
// functions never embed `profiles` through a foreign key that points at
// auth.users | supabase/functions/__tests__/issue_4904_reminder_profiles.test.ts

/** The smallest client surface this helper needs (keeps the test fake honest). */
export interface ProfilesReader {
  from(table: string): {
    select(columns: string): {
      in(column: string, values: string[]): PromiseLike<{
        data: Record<string, unknown>[] | null;
        error: { message: string } | null;
      }>;
    };
  };
}

/** Ids per query, well inside PostgREST's URL length limit. */
export const PROFILE_ID_CHUNK = 200;

/**
 * Returns a map of profile id to row, for every id that has a profile.
 * `columns` must include `id`. Blank and repeated ids are ignored.
 * Throws when a query fails, so the caller reports the run as failed.
 */
export async function loadProfilesById(
  client: ProfilesReader,
  ids: Iterable<string | null | undefined>,
  columns: string,
): Promise<Map<string, Record<string, unknown>>> {
  const unique = [...new Set([...ids].filter((v): v is string => typeof v === "string" && v.length > 0))];
  const byId = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < unique.length; i += PROFILE_ID_CHUNK) {
    const chunk = unique.slice(i, i + PROFILE_ID_CHUNK);
    const { data, error } = await client.from("profiles").select(columns).in("id", chunk);
    if (error) throw new Error(`profiles query failed: ${error.message}`);
    for (const row of data ?? []) {
      if (typeof row.id === "string") byId.set(row.id, row);
    }
  }
  return byId;
}
