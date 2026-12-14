/**
 * issue #3281 (cancelled nights on the server) — the ONLY authorised hunks for
 * every function 20290119003281 re-emits.
 * issue_3281_cancelled_nights_reemit_hunks.structural.test.ts proves each body
 * equals its latest earlier definition with exactly these replacements applied,
 * so nothing else in these functions moves silently. Edit the hunks here and
 * the migration together.
 */
import type { Reemit } from "./issue_3645_reemit_hunks.ts";

export const TARGET =
  "supabase/migrations/20290119003281_issue_3281_cancelled_nights_server.sql";

/** Functions this migration defines for the first time. */
export const CANCELLED_NIGHTS_NEW_FUNCTIONS = [
  "issue_3281_copy_entry_is_date",
  "issue_3281_sync_cancelled_flags",
  "issue_3281_backfill_cancelled_flags",
];

export const CANCELLED_NIGHTS_REEMITS: Reemit[] = [
  {
    fn: "issue_3281_when_snapshot_from_dates",
    source:
      "supabase/migrations/20290107003281_issue_3281_when_save_single_owner.sql",
    target: TARGET,
    hunks: [
      {
        name: "a flag the saved entry carries never survives the rebuild",
        old:
          "               (SELECT g.value FROM jsonb_array_elements(v_given) g\n",
        new:
          "               (SELECT g.value - 'cancelled' FROM jsonb_array_elements(v_given) g\n",
      },
      {
        name: "a cancelled row's entry says so (only cancelled entries carry the key)",
        old:
          "                  'endTime', to_char(d.end_at AT TIME ZONE d.timezone, 'HH24:MI'))\n",
        new:
          "                  'endTime', to_char(d.end_at AT TIME ZONE d.timezone, 'HH24:MI'))\n" +
          "             -- issue #3281: readers of this copy (the web brand page) skip a\n" +
          "             -- cancelled night. Host's type is `cancelled?: true`.\n" +
          "             || CASE WHEN d.status = 'cancelled'\n" +
          "                     THEN jsonb_build_object('cancelled', true) ELSE '{}'::jsonb END\n",
      },
    ],
  },
  {
    fn: "issue_3426_offering_schedule",
    source:
      "supabase/migrations/20270707003426_issue_3426_brand_offering_sections.sql",
    target: TARGET,
    hunks: [
      {
        name: "sections are decided on the nights that are not cancelled",
        old: "  WITH occurrences AS (\n" +
          "    SELECT d.start_at AS o_start, d.end_at AS o_end\n" +
          "    FROM public.event_dates d\n" +
          "    WHERE d.event_id = p_event_id\n" +
          "  ),\n",
        new: "  WITH all_rows AS (\n" +
          "    SELECT d.start_at, d.end_at, d.status\n" +
          "    FROM public.event_dates d\n" +
          "    WHERE d.event_id = p_event_id\n" +
          "  ),\n" +
          "  -- issue #3281: a cancelled night is never happening now, never the next\n" +
          "  -- night and never the last one.\n" +
          "  occurrences AS (\n" +
          "    SELECT r.start_at AS o_start, r.end_at AS o_end\n" +
          "    FROM all_rows r\n" +
          "    WHERE r.status IS DISTINCT FROM 'cancelled'\n" +
          "  ),\n",
      },
      {
        name: "dates that exist but are all cancelled are not replaced by the stored date",
        old: "        WHEN s.n_total = 0 AND st.stored_next > now() THEN 'upcoming'\n",
        new:
          "        -- issue #3281: an experience whose dates are all cancelled does not\n" +
          "        -- fall back to its publish-time next date.\n" +
          "        WHEN s.n_total = 0 AND st.stored_next > now()\n" +
          "         AND NOT EXISTS (SELECT 1 FROM all_rows) THEN 'upcoming'\n",
      },
    ],
  },
  {
    fn: "business_cancel_event_date",
    source:
      "supabase/migrations/20280428003645_issue_3645_sell_publish_integrity.sql",
    target: TARGET,
    hunks: [
      {
        name: "the organiser's When copy marks the night cancelled",
        old: "  PERFORM public.issue_1930_revoke_event_checkout_admissions(\n" +
          "    p_event_id, 'inventory_changed');\n",
        new: "  PERFORM public.issue_1930_revoke_event_checkout_admissions(\n" +
          "    p_event_id, 'inventory_changed');\n" +
          "\n" +
          "  -- issue #3281: the organiser's When copy marks this night cancelled, so\n" +
          "  -- the public brand page stops leading with it.\n" +
          "  PERFORM public.issue_3281_sync_cancelled_flags(p_event_id);\n",
      },
    ],
  },
];
