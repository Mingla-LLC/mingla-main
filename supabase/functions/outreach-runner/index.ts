// #4847 outreach-runner — see runner.ts. verify_jwt = true at the gateway;
// the bearer must be the scheduled caller's (cronCallerAuth.ts). No new secret.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { runRunner } from "./runner.ts";

export async function handler(req: Request): Promise<Response> {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  return await runRunner(req, {
    authorized: (authorization) => isAuthorizedCronCaller(authorization),
    runStep: async (step) => {
      const { data, error } = await supabase.rpc("outreach_runner_step", {
        p_step: step,
      });
      return { data, error };
    },
  });
}

if (import.meta.main) {
  serve(handler);
}
