-- MINGLA-INVARIANT: I-ARI-SHADOW-CAP-ATOMIC | issue #4599 | The Ergo shadow claim check gets at most its cap of slots (20) from ari_claim_shadow_slot, one atomic UPDATE per claim; past the cap or for an unknown key it returns NULL, and only service_role can claim.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_slot integer;
  v_claimed integer := 0;
BEGIN
  IF (SELECT cap FROM public.ari_shadow_slots WHERE shadow_key = 'claim_check_ergo') IS DISTINCT FROM 20 THEN
    RAISE EXCEPTION 'the Ergo shadow cap must be seeded at 20';
  END IF;
  UPDATE public.ari_shadow_slots SET used = 0 WHERE shadow_key = 'claim_check_ergo';
  FOR i IN 1..25 LOOP
    v_slot := public.ari_claim_shadow_slot('claim_check_ergo');
    IF v_slot IS NOT NULL THEN
      v_claimed := v_claimed + 1;
      IF v_slot <> v_claimed THEN
        RAISE EXCEPTION 'slot % out of order (expected %)', v_slot, v_claimed;
      END IF;
    END IF;
  END LOOP;
  IF v_claimed <> 20 THEN
    RAISE EXCEPTION 'claimed % slots, expected exactly 20', v_claimed;
  END IF;
  IF public.ari_claim_shadow_slot('no_such_shadow') IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown shadow key must get no slot';
  END IF;
  IF has_function_privilege('authenticated', 'public.ari_claim_shadow_slot(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.ari_claim_shadow_slot(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'only service_role may claim a shadow slot';
  END IF;
  IF NOT has_function_privilege('service_role', 'public.ari_claim_shadow_slot(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role must be able to claim a shadow slot';
  END IF;
  BEGIN
    UPDATE public.ari_shadow_slots SET used = 21 WHERE shadow_key = 'claim_check_ergo';
    RAISE EXCEPTION 'used past the cap must be refused';
  EXCEPTION WHEN check_violation THEN
    NULL;
  END;
END $test$;

ROLLBACK;
