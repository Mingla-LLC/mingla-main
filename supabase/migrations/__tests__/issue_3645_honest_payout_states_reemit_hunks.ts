/**
 * issue #3645 honest payout states — the ONLY authorised hunks for every
 * function 20281208013645 re-emits from its latest earlier definition.
 * issue_3645_honest_payout_states_reemit_hunks.structural.test.ts proves each
 * re-emitted body equals its source body with exactly these replacements
 * applied, so nothing else in these money readers can move silently.
 * Edit the hunks here and the migration together.
 */
import type { Hunk, Reemit } from "./issue_3645_reemit_hunks.ts";

export const TARGET =
  "supabase/migrations/20281208013645_issue_3645_honest_payout_states.sql";

const PAYOUT_SCREEN_READS =
  "supabase/migrations/20271213033645_issue_3645_payout_screen_reads.sql";
const HOME_PULSE =
  "supabase/migrations/20280106004037_issue_4037_home_pulse_lifetime_sales.sql";
const MINGLA_MONEY = "supabase/migrations/20280111004130_issue_4130_mingla_money.sql";
const TRAFFIC = "supabase/migrations/20271210004037_issue_4037_host_traffic_analytics.sql";

/** Functions this migration defines for the first time (not re-emits). */
export const HONEST_PAYOUT_NEW_FUNCTIONS = [
  "issue_3645_clear_provider_available_on",
  "payout_release_stripe_clear_date_inputs",
  "record_stripe_provider_available_on",
  "sync_brand_payout_late_episodes",
  "claim_brand_payout_late_notices",
  "complete_brand_payout_late_notices",
];

/** Every caller passes the release's provider clear date to the classifier. */
const passClearDate = (name: string, old: string): Hunk => ({
  name,
  old,
  new: old.replace(
    "now())",
    "now(),\n        p_provider_available_on => r.provider_available_on)",
  ),
});

export const HONEST_PAYOUT_REEMITS: Reemit[] = [
  {
    fn: "payout_screen_host_state",
    source: PAYOUT_SCREEN_READS,
    target: TARGET,
    hunks: [
      {
        name: "take the provider clear date as a new last argument",
        old: "  p_as_of timestamptz DEFAULT now()\n)",
        new:
          "  p_as_of timestamptz DEFAULT now(),\n  p_provider_available_on timestamptz DEFAULT NULL\n)",
      },
      {
        name: "classify held payouts by why they are held (spec 3.2 rows 9-12)",
        old:
          "    WHEN p_releasable_at > p_as_of THEN 'scheduled'\n    WHEN p_releasable_at + interval '8 hours' <= p_as_of THEN 'late_on_us'\n",
        new: "    WHEN p_releasable_at > p_as_of THEN 'scheduled'\n" +
          "    -- issue #3645: the provider is still clearing a new account's funds.\n" +
          "    -- It reads on_its_way until clear date + 2 days (due + 7 days when the\n" +
          "    -- date is unknown), then late_on_us.\n" +
          "    WHEN p_status = 'blocked_balance'\n" +
          "      AND p_error_message = 'stripe_available_balance_below_ledger_release' THEN\n" +
          "      CASE\n" +
          "        WHEN (p_provider_available_on IS NOT NULL\n" +
          "              AND p_as_of >= p_provider_available_on + interval '2 days')\n" +
          "          OR (p_provider_available_on IS NULL\n" +
          "              AND p_as_of >= p_releasable_at + interval '7 days')\n" +
          "        THEN 'late_on_us'\n" +
          "        ELSE 'on_its_way'\n" +
          "      END\n" +
          "    -- issue #3645: every other hold is on Mingla's side once it is due.\n" +
          "    WHEN p_status IN ('blocked_balance', 'blocked_otp', 'blocked_over_cap',\n" +
          "      'fee_unreconciled', 'blocked_anchor', 'reanchored') THEN 'late_on_us'\n" +
          "    WHEN p_status = 'pending' AND btrim(COALESCE(p_error_message, '')) <> '' THEN 'late_on_us'\n" +
          "    -- Only a plain pending payout with no error keeps the 8-hour window.\n" +
          "    WHEN p_releasable_at + interval '8 hours' <= p_as_of THEN 'late_on_us'\n",
      },
    ],
  },
  {
    fn: "brand_get_payout_screen",
    source: HOME_PULSE,
    target: TARGET,
    hunks: [
      {
        name: "pass the clear date to the classifier",
        old:
          "      public.payout_screen_host_state(r.status,r.error_message,r.releasable_at,v_paused,now()) host_state,\n",
        new:
          "      public.payout_screen_host_state(r.status,r.error_message,r.releasable_at,v_paused,now(),\n        p_provider_available_on=>r.provider_available_on) host_state,\n",
      },
      {
        name: "expose the provider clear date as clears_at",
        old: "    'bank_mask',bank_mask,",
        new: "    'bank_mask',bank_mask,'clears_at',provider_available_on,",
      },
    ],
  },
  {
    fn: "mingla_money_lines",
    source: MINGLA_MONEY,
    target: TARGET,
    hunks: [
      passClearDate(
        "held money uses the clear date",
        "      public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,\n        h.brand_id IS NOT NULL, now()) AS host_state\n",
      ),
    ],
  },
  {
    fn: "admin_mingla_money_summary",
    source: MINGLA_MONEY,
    target: TARGET,
    hunks: [
      passClearDate(
        "the late exception uses the clear date",
        "      AND public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,\n            h.brand_id IS NOT NULL, now()) = 'late_on_us'\n",
      ),
    ],
  },
  {
    fn: "admin_list_brand_payment_readiness",
    source: MINGLA_MONEY,
    target: TARGET,
    hunks: [
      passClearDate(
        "held states use the clear date",
        "            EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = r.brand_id),\n            now()) AS host_state\n        FROM public.brand_payout_releases r\n        WHERE r.brand_id = b.id",
      ),
    ],
  },
  {
    fn: "admin_list_orders",
    source: MINGLA_MONEY,
    target: TARGET,
    hunks: [
      passClearDate(
        "order payout state uses the clear date",
        "          EXISTS (SELECT 1 FROM public.brand_payout_admin_holds h WHERE h.brand_id = r.brand_id),\n          now()) AS host_state\n      FROM public.payout_release_items i\n",
      ),
    ],
  },
  {
    fn: "admin_list_payouts",
    source: MINGLA_MONEY,
    target: TARGET,
    hunks: [
      {
        name: "row status uses the clear date",
        old: "        h.brand_id IS NOT NULL, now()\n      ) AS status,\n",
        new:
          "        h.brand_id IS NOT NULL, now(),\n        p_provider_available_on => r.provider_available_on\n      ) AS status,\n",
      },
      {
        name: "why names a provider hold and its clear date",
        old:
          "        WHEN r.status = 'blocked_balance' THEN 'The connected balance is short. Mingla must cover the shortfall before sending.'\n",
        new: "        -- issue #3645: a provider still clearing a new account's funds.\n" +
          "        WHEN r.status = 'blocked_balance'\n" +
          "          AND r.error_message = 'stripe_available_balance_below_ledger_release'\n" +
          "          THEN 'Stripe is holding this new account''s funds until ' || COALESCE(\n" +
          "            to_char(r.provider_available_on AT TIME ZONE 'UTC', 'DD Mon')\n" +
          "              || '. The sweep pays it automatically.',\n" +
          "            'they clear.')\n" +
          "        WHEN r.status = 'blocked_balance' THEN 'The connected balance is short. Mingla must cover the shortfall before sending.'\n",
      },
      passClearDate(
        "summary counts use the clear date",
        "      public.payout_screen_host_state(r.status, r.error_message, r.releasable_at,\n        h.brand_id IS NOT NULL, now()) AS host_state\n    FROM public.brand_payout_releases r\n",
      ),
    ],
  },
  {
    fn: "offering_traffic_period",
    source: TRAFFIC,
    target: TARGET,
    hunks: [
      {
        name: "replace the existing function",
        old: "CREATE FUNCTION public.offering_traffic_period(",
        new: "CREATE OR REPLACE FUNCTION public.offering_traffic_period(",
      },
      {
        name: "paid bookings and free claims beside bookings",
        old: "      'bookings', (SELECT count(*)::bigint FROM spine),\n",
        new: "      'bookings', (SELECT count(*)::bigint FROM spine),\n" +
          "      -- issue #3645: paid sales (after refunds) and free claims (zero-value\n" +
          "      -- orders plus going/approved RSVPs). Unpaid venue reservations are in neither.\n" +
          "      'paid_bookings', (SELECT count(*)::bigint FROM spine WHERE value_cents > 0),\n" +
          "      'free_claims', (SELECT count(*)::bigint FROM spine\n" +
          "        WHERE entity_type <> 'venue' AND value_cents = 0),\n",
      },
    ],
  },
  {
    fn: "offering_traffic_rollup_envelope",
    source: TRAFFIC,
    target: TARGET,
    hunks: [
      {
        name: "replace the existing function",
        old: "CREATE FUNCTION public.offering_traffic_rollup_envelope(",
        new: "CREATE OR REPLACE FUNCTION public.offering_traffic_rollup_envelope(",
      },
      {
        name: "empty totals carry the two new counts",
        old: "    'bookings', 0, 'customers', 0, 'mingla_customers', 0, 'mingla_visitors', 0,\n",
        new:
          "    'bookings', 0, 'paid_bookings', 0, 'free_claims', 0,\n    'customers', 0, 'mingla_customers', 0, 'mingla_visitors', 0,\n",
      },
    ],
  },
];
