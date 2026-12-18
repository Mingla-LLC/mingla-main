-- #4943: issue_4943_discover_point calls the shared address-privacy gate
-- (issue_2489_address_withheld), so it is a gate carrier and must be declared
-- in public.issue_2489_gate_carriers (#2489 SC-25 / #3081). Lanes that skip
-- #2489 have no carriers table; there this is a no-op.
BEGIN;

DO $register$
BEGIN
  IF to_regclass('public.issue_2489_gate_carriers') IS NOT NULL THEN
    INSERT INTO public.issue_2489_gate_carriers (object_name, object_kind) VALUES
      ('issue_4943_discover_point', 'function')
    ON CONFLICT (object_name) DO NOTHING;
  END IF;
END
$register$;

COMMIT;
