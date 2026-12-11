// #4847 outreach-runner — see runner.ts. verify_jwt = true at the gateway;
// the bearer must be the scheduled caller's (cronCallerAuth.ts). No new secret.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { runRunner } from "./runner.ts";
import { sendQualifiedLeads } from "./qualifiedLeads.ts";
import { fireHostFunnelConversion } from "../_shared/hostFunnelConversion.ts";

export async function handler(req: Request): Promise<Response> {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  return await runRunner(req, {
    authorized: (authorization) => isAuthorizedCronCaller(authorization),
    runStep: async (step) => {
      if (step === "qualified_leads") {
        // #4847 E11: claim (off until the runner is switched on), fire, finish.
        const out = await sendQualifiedLeads({
          claim: async (limit) => await supabase.rpc("crm_qualified_leads_claim", { p_limit: limit }),
          finish: async (eventId, status, reason) =>
            await supabase.rpc("crm_qualified_lead_finish", { p_event_id: eventId, p_status: status, p_reason: reason }),
          fire: (hostEvent) => fireHostFunnelConversion(supabase, hostEvent),
        });
        return { data: out, error: null };
      }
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
