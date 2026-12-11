// #4847 E3 call-transcribe — see handler.ts. verify_jwt = true; the scheduled caller only.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { handleTranscribe } from "./handler.ts";

export async function handler(req: Request): Promise<Response> {
  const service = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  return await handleTranscribe(req, {
    isCron: (a) => isAuthorizedCronCaller(a),
    geminiKey: () => Deno.env.get("GEMINI_API_KEY") ?? null,
    rpc: async (name, args) => await service.rpc(name, args),
    download: async (path) => {
      const { data, error } = await service.storage.from("call-recordings")
        .download(path);
      return error || !data ? null : new Uint8Array(await data.arrayBuffer());
    },
  });
}

if (import.meta.main) serve(handler);
