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
      if (step === "setup_reminders") {
        // #4847 B2: only when the runner is switched on (ops_settings.outreach_runner.on), like every other step.
        const { data: on } = await supabase.from("ops_settings").select("value").eq("key", "outreach_runner").maybeSingle();
        if ((on?.value as { on?: boolean } | null)?.on !== true) return { data: { done: 0, skipped: "off" }, error: null };
        const res = await fetch(`${Deno.env.get("SUPABASE_URL") ?? ""}/functions/v1/setup-request`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "sweep" }),
        });
        const out = await res.json().catch(() => ({})) as { sent?: number };
        return res.ok ? { data: { done: out.sent ?? 0 }, error: null } : { data: null, error: { message: `setup sweep ${res.status}` } };
      }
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
