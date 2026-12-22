-- #4995: fetch_user_going_rsvps now calls the shared address-privacy gate
-- (issue_2489_address_withheld) to keep a withheld address from guests the host
-- has not approved, so it is a gate carrier and must be declared in
-- public.issue_2489_gate_carriers (#2489 SC-25 / #3081). Lanes that skip #2489
-- have no carriers table; there this is a no-op. Same pattern as
-- 20290217104943_issue_4943_register_discover_point_gate_carrier.sql.
BEGIN;
DO $register$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind) VALUES
      ('fetch_user_going_rsvps', 'function')
    ON CONFLICT (object_name) DO NOTHING;
  END IF;
END
$register$;
COMMIT;
