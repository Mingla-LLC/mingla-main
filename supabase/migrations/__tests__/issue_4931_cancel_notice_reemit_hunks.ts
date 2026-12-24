/**
 * issue #4931 (guests are told when an event or a date is cancelled) — the ONLY
 * authorised hunks for every function 20290317004931 re-emits.
 * issue_4931_cancel_notice_reemit_hunks.structural.test.ts proves each body
 * equals its latest earlier definition with exactly these replacements
 * applied, so nothing else in the edit-notice rail moves silently. Edit the
 * hunks here and the migration together.
 */
import type { Reemit } from "./issue_3645_reemit_hunks.ts";

export const TARGET =
  "supabase/migrations/20290317004931_issue_4931_cancelled_event_guest_notices.sql";

/** Functions this migration defines for the first time. */
export const CANCEL_NOTICE_NEW_FUNCTIONS = [
  "event_cancel_notice_brand_live",
  "event_cancel_notice_people",
  "event_cancel_notice_record",
  "event_cancel_notice_event_trg",
  "event_cancel_notice_date_trg",
  "event_cancel_notice_fanout",
  "event_cancel_notice_send_check",
  "event_cancel_notice_list_failures",
  "event_cancel_notice_mark_failures_reported",
];

const RAIL =
  "supabase/migrations/20271014103827_issue_3827_live_edit_buyer_email.sql";

export const CANCEL_NOTICE_REEMITS: Reemit[] = [
  {
    fn: "business_event_record_edit_notice",
    source: RAIL,
    target: TARGET,
    hunks: [
      {
        name: "only a waiting EDIT notice is merged into the next edit",
        old: "     WHERE n.event_id = p_event_id AND n.state = 'scheduled'\n",
        new:
          "     WHERE n.event_id = p_event_id AND n.state = 'scheduled'\n" +
          "       AND n.kind = 'edit' -- issue #4931: a cancellation is never merged\n",
      },
      {
        name: "only an EDIT email spaces out the next edit email",
        old:
          "         WHERE n.event_id = p_event_id AND n.state = 'fanned_out';\n",
        new:
          "         WHERE n.event_id = p_event_id AND n.state = 'fanned_out'\n" +
          "           AND n.kind = 'edit'; -- issue #4931\n",
      },
    ],
  },
  {
    fn: "event_edit_notice_fanout",
    source:
      "supabase/migrations/20271218054063_issue_4063_message_payloads.sql",
    target: TARGET,
    hunks: [
      {
        name: "cancellations have their own fan-out",
        old: "     WHERE notice.state = 'scheduled'\n",
        new:
          "     WHERE notice.state = 'scheduled'\n" +
          "       AND notice.kind = 'edit' -- issue #4931: event_cancel_notice_fanout\n",
      },
    ],
  },
  {
    fn: "business_event_buyer_notice_status",
    source: RAIL,
    target: TARGET,
    hunks: [
      {
        name: "the last EDIT email is what the live editor reports",
        old:
          "   WHERE n.event_id = p_event_id AND n.state IN ('scheduled', 'fanned_out', 'held')\n",
        new:
          "   WHERE n.event_id = p_event_id AND n.state IN ('scheduled', 'fanned_out', 'held')\n" +
          "     AND n.kind = 'edit' -- issue #4931\n",
      },
      {
        name: "whether guests are told when this brand cancels",
        old:
          "    'live', public.event_edit_notice_brand_live(v_brand_id),\n",
        new:
          "    'live', public.event_edit_notice_brand_live(v_brand_id),\n" +
          "    -- issue #4931: the cancel screens promise guests a message only on true.\n" +
          "    'cancelLive', public.event_cancel_notice_brand_live(v_brand_id),\n",
      },
    ],
  },
];
