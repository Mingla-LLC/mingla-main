// #4847 E7 whatsapp-webhook — see handler.ts. verify_jwt = false (function-policy.json): Meta signs
// each POST with the app secret; the function checks it before anything is stored.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { fetchWithTimeout } from "../_shared/outreachHttp.ts";
import { handleWhatsAppWebhook } from "./handler.ts";
import { twilioCreds } from "../_shared/twilioWhatsApp.ts";

const GRAPH = "https://graph.facebook.com/v21.0";

export async function handler(req: Request): Promise<Response> {
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  return await handleWhatsAppWebhook(req, {
    appSecret: () => outreachKey("whatsapp_app_secret"),
    verifyToken: async () => {
      const { data } = await supabase.from("ops_settings").select("value").eq(
        "key",
        "whatsapp",
      ).maybeSingle();
      const t = (data?.value as { verify_token?: string } | null)?.verify_token;
      return typeof t === "string" && t.length >= 16 ? t : null;
    },
    rpc: async (name, args) => await supabase.rpc(name, args),
    twilio: () => twilioCreds(),
    // Twilio signs the public address; inside the edge runtime req.url is the internal one.
    publicUrl: (req) => {
      const u = new URL(req.url);
      return `${Deno.env.get("SUPABASE_URL") ?? ""}/functions/v1/whatsapp-webhook${u.search}`;
    },
    saveMedia: async (mediaId, messageId) => {
      // Twilio route: the media id is Twilio's media URL, fetched with the account's keys.
      if (mediaId.startsWith("https://api.twilio.com/")) {
        const creds = twilioCreds();
        if (!creds) return null;
        const file = await fetchWithTimeout(fetch, mediaId, {
          headers: { authorization: "Basic " + btoa(`${creds.sid}:${creds.token}`) },
        }, 30_000);
        if (!file.ok) throw new Error(`media download ${file.status}`);
        const bytes = await file.arrayBuffer();
        if (bytes.byteLength > 25 * 1024 * 1024) return null;
        const now = new Date();
        const path = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${messageId}`;
        const { error } = await supabase.storage.from("whatsapp-media").upload(path, bytes, {
          contentType: file.headers.get("content-type") ?? "application/octet-stream",
          upsert: false,
        });
        if (error) throw new Error(error.message);
        return path;
      }
      const token = outreachKey("whatsapp_system_user_token");
      if (!token) return null;
      const meta = await fetchWithTimeout(
        fetch,
        `${GRAPH}/${encodeURIComponent(mediaId)}`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      if (!meta.ok) throw new Error(`media lookup ${meta.status}`);
      const info = await meta.json() as {
        url?: string;
        mime_type?: string;
        file_size?: number;
      };
      if (!info.url || (info.file_size ?? 0) > 25 * 1024 * 1024) return null;
      const file = await fetchWithTimeout(fetch, info.url, {
        headers: { authorization: `Bearer ${token}` },
      }, 30_000);
      if (!file.ok) throw new Error(`media download ${file.status}`);
      const now = new Date();
      const path = `${now.getUTCFullYear()}/${
        String(now.getUTCMonth() + 1).padStart(2, "0")
      }/${messageId}`;
      const { error } = await supabase.storage.from("whatsapp-media").upload(
        path,
        await file.arrayBuffer(),
        {
          contentType: info.mime_type ?? "application/octet-stream",
          upsert: false,
        },
      );
      if (error) throw new Error(error.message);
      return path;
    },
    // #4847 B2: a reply photo for a card with an open setup request is copied into the host library (To sort).
    copyObject: async (fromBucket, fromPath, toBucket, toPath) => {
      const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      const res = await fetch(
        `${Deno.env.get("SUPABASE_URL") ?? ""}/storage/v1/object/copy`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            apikey: key,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            bucketId: fromBucket,
            sourceKey: fromPath,
            destinationBucket: toBucket,
            destinationKey: toPath,
          }),
        },
      );
      await res.body?.cancel();
      return res.ok;
    },
  });
}

if (import.meta.main) serve(handler);
