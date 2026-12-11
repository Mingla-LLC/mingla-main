-- Issue #4599 rework (final gate P3): the Ergo shadow claim check is capped
-- at exactly 20 attempts, safely under concurrency. The edge function claims
-- a slot with one atomic UPDATE before it calls Ergo; no slot, no call. A
-- failed claim (or a missing row) stops the shadow (fail closed). This
-- replaces counting api_health_observations rows and then calling, which
-- in-flight attempts and failed health inserts could overshoot.

CREATE TABLE IF NOT EXISTS public.ari_shadow_slots (
  shadow_key text PRIMARY KEY,
  cap integer NOT NULL CHECK (cap >= 0 AND cap <= 1000),
  used integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ari_shadow_slots_used_within_cap CHECK (used <= cap)
);

ALTER TABLE public.ari_shadow_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ari_shadow_slots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ari_shadow_slots TO service_role;

INSERT INTO public.ari_shadow_slots (shadow_key, cap)
VALUES ('claim_check_ergo', 20)
ON CONFLICT (shadow_key) DO NOTHING;

-- Returns the claimed slot number (1..cap), or NULL when the cap is reached
-- or the key is unknown. The row lock serializes concurrent claims, so the
-- cap is never exceeded.
CREATE OR REPLACE FUNCTION public.ari_claim_shadow_slot(p_shadow_key text)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=public,pg_temp AS $fn$
  UPDATE public.ari_shadow_slots
     SET used = used + 1, updated_at = now()
   WHERE shadow_key = p_shadow_key AND used < cap
  RETURNING used;
$fn$;

REVOKE ALL ON FUNCTION public.ari_claim_shadow_slot(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ari_claim_shadow_slot(text) TO service_role;
