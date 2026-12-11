// #4847 E1 pressone-events — see handler.ts. verify_jwt = false (function-policy.json): PressOne
// signs each delivery; the function checks it before anything is stored.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { handlePressOne } from "./handler.ts";

export async function handler(req: Request): Promise<Response> {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  return await handlePressOne(req, {
    secret: () => outreachKey("pressone_webhook_secret"),
    rpc: async (name, args) => await supabase.rpc(name, args),
    mode: async () => {
      const { data } = await supabase.from("ops_settings").select("value").eq(
        "key",
        "pressone",
      ).maybeSingle();
      return (data?.value as { mode?: string } | null)?.mode === "process"
        ? "process"
        : "capture";
    },
  });
}

if (import.meta.main) serve(handler);
