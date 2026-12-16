// #4847 E2 call-recording-fetch — see handler.ts. verify_jwt = true: the scheduled caller (service
// role) fetches; a signed-in person may only ask for Play, which the database checks as them.
import { audioMimeType } from "../_shared/audioMime.ts";
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { OUTREACH_CORS, withCors } from "../_shared/outreachHttp.ts";
import { handleRecordingFetch } from "./handler.ts";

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
    await handleRecordingFetch(req, {
      isCron: (a) => isAuthorizedCronCaller(a),
      apiKey: () => outreachKey("pressone_api_key"),
      accountId: async () => {
        const { data } = await service.from("ops_settings").select("value").eq(
          "key",
          "pressone",
        ).maybeSingle();
        const id = (data?.value as { account_id?: string } | null)?.account_id;
        return typeof id === "string" && id ? id : null;
      },
      rpc: async (name, args) => await service.rpc(name, args),
      userRpc: (authorization) => {
        const as = createClient(url, anon, {
          global: { headers: { Authorization: authorization } },
          auth: { autoRefreshToken: false, persistSession: false },
        });
        return async (name, args) => await as.rpc(name, args);
      },
      upload: async (path, bytes) => {
        const { error } = await service.storage.from("call-recordings").upload(
          path,
          bytes,
          { contentType: audioMimeType(bytes), upsert: false },
        );
        return { error: error ? error.message : null };
      },
      sign: async (bucket, path, seconds) => {
        const { data, error } = await service.storage.from(bucket)
          .createSignedUrl(path, seconds);
        return error ? null : data?.signedUrl ?? null;
      },
    }),
  );
}

if (import.meta.main) serve(handler);
