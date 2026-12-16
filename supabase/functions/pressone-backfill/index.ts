// #4847 E4 pressone-backfill — see handler.ts. verify_jwt = true; admins only (checked as the caller),
// and the hourly cron for action contacts (M50).
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { OUTREACH_CORS, withCors } from "../_shared/outreachHttp.ts";
import { handleBackfill } from "./handler.ts";

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: OUTREACH_CORS });
  }
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const service = createClient(
    url,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  return withCors(
    await handleBackfill(req, {
      apiKey: () => outreachKey("pressone_api_key"),
      isCron: (a) => isAuthorizedCronCaller(a),
      userRpc: (authorization) => {
        const as = createClient(url, anon, {
          global: { headers: { Authorization: authorization } },
          auth: { autoRefreshToken: false, persistSession: false },
        });
        return async (name, args) => await as.rpc(name, args);
      },
      rpc: async (name, args) => await service.rpc(name, args),
      settings: async () => {
        const { data } = await service.from("ops_settings").select("value").eq(
          "key",
          "pressone",
        ).maybeSingle();
        return (data?.value ?? {}) as Record<string, unknown>;
      },
    }),
  );
}

if (import.meta.main) serve(handler);
