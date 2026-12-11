// #4847 E9 whatsapp-import — see handler.ts. verify_jwt = true: a signed-in teammate.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { OUTREACH_CORS, withCors } from "../_shared/outreachHttp.ts";
import { handleImport } from "./handler.ts";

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
    await handleImport(req, {
      rpc: async (name, args) => await service.rpc(name, args),
      userRpc: (authorization) => {
        const as = createClient(url, anon, {
          global: { headers: { Authorization: authorization } },
          auth: { autoRefreshToken: false, persistSession: false },
        });
        return async (name, args) => await as.rpc(name, args);
      },
      ourNames: async () => {
        const { data } = await service.from("ops_settings").select("value").eq(
          "key",
          "whatsapp",
        ).maybeSingle();
        const names = (data?.value as { export_our_names?: string[] } | null)
          ?.export_our_names;
        return Array.isArray(names) && names.length ? names : ["Mingla"];
      },
    }),
  );
}

if (import.meta.main) serve(handler);
