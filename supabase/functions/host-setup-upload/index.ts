// #4847 E12 host-setup-upload — see handler.ts. verify_jwt = false (function-policy.json): the
// token in the link is the only key, checked by hash in the database.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { handleUpload } from "./handler.ts";

export async function handler(req: Request): Promise<Response> {
  const service = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  return await handleUpload(req, {
    rpc: async (name, args) => await service.rpc(name, args),
    signUpload: async (bucket, path) => {
      const { data, error } = await service.storage.from(bucket)
        .createSignedUploadUrl(path);
      return error || !data ? null : { url: data.signedUrl, token: data.token };
    },
    signRead: async (bucket, path) => {
      const { data, error } = await service.storage.from(bucket)
        .createSignedUrl(path, 300);
      return error || !data ? null : data.signedUrl;
    },
  });
}

if (import.meta.main) serve(handler);
