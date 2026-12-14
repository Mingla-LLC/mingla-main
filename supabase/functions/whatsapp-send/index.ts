// #4847 E8 whatsapp-send — see handler.ts. verify_jwt = true: a signed-in teammate.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { OUTREACH_CORS, withCors } from "../_shared/outreachHttp.ts";
import { handleWhatsAppSend } from "./handler.ts";
import { twilioCreds, whatsappConfig } from "../_shared/twilioWhatsApp.ts";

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
    await handleWhatsAppSend(req, {
      token: () => outreachKey("whatsapp_system_user_token"),
      config: async () => {
        const { data } = await service.from("ops_settings").select("value").eq("key", "whatsapp").maybeSingle();
        return whatsappConfig(data?.value);
      },
      twilio: () => twilioCreds(),
      statusCallback: `${url}/functions/v1/whatsapp-webhook?provider=twilio`,
      phoneNumberId: async () => {
        const { data } = await service.from("ops_settings").select("value").eq(
          "key",
          "whatsapp",
        ).maybeSingle();
        const id = (data?.value as { phone_number_id?: string } | null)
          ?.phone_number_id;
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
      sign: async (bucket, path, seconds) => {
        const { data, error } = await service.storage.from(bucket)
          .createSignedUrl(path, seconds);
        return error ? null : data?.signedUrl ?? null;
      },
    }),
  );
}

if (import.meta.main) serve(handler);
