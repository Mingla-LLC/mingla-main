// #4847 B2 setup-request — see handler.ts. verify_jwt = true: a signed-in teammate, or the scheduled caller for sweep.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { outreachKey } from "../_shared/outreachKeys.ts";
import { isContentSid, twilioCreds, twilioSend, whatsappConfig } from "../_shared/twilioWhatsApp.ts";
import {
  fetchWithTimeout,
  json,
  OUTREACH_CORS,
  withCors,
} from "../_shared/outreachHttp.ts";
import { makeGmailApi } from "../admin-send-email/gmailSend.ts";
import { parseDriveCredentialBundle } from "../brand-group-files/drive.ts";
import { handleSetupRequest, type SetupDeps } from "./handler.ts";

const GRAPH = "https://graph.facebook.com/v21.0";

// Gmail as the Workspace service account (GOOGLE_CALENDAR_KEYS drive_storage), the card email's account.
const gmail = makeGmailApi({
  credentials: () => {
    try {
      const sa = parseDriveCredentialBundle(
        Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "",
      );
      return sa.client_email && sa.private_key
        ? {
          client_email: sa.client_email,
          private_key: sa.private_key,
          token_uri: sa.token_uri,
        }
        : null;
    } catch {
      return null;
    }
  },
});

export function setupDeps(): SetupDeps {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const service = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return {
    rpc: async (name, args) => await service.rpc(name, args),
    userRpc: (authorization) => {
      const as = createClient(url, anon, {
        global: { headers: { Authorization: authorization } },
        auth: { autoRefreshToken: false, persistSession: false },
      });
      return async (name, args) => await as.rpc(name, args);
    },
    gmail,
    waTemplate: async (e164, template, language, params, code) => {
      const token = outreachKey("whatsapp_system_user_token");
      const { data } = await service.from("ops_settings").select("value").eq(
        "key",
        "whatsapp",
      ).maybeSingle();
      // #4847 Twilio route: the template is a Twilio Content SID; params fill {{1}}… and the link
      // code is the last variable.
      const cfg = whatsappConfig(data?.value);
      if (cfg.provider === "twilio") {
        const creds = twilioCreds();
        if (!creds || !cfg.from_e164) return { ok: false, reason: "WhatsApp isn't set up" };
        if (!isContentSid(template)) return { ok: false, reason: "The setup template isn't a Twilio template yet" };
        const tw = await twilioSend({
          creds,
          from: cfg.from_e164,
          to: e164,
          contentSid: template,
          variables: [...params.map((p) => p.slice(0, 200)), code],
          statusCallback: `${url}/functions/v1/whatsapp-webhook?provider=twilio`,
        });
        return tw.ok ? { ok: true } : { ok: false, reason: tw.reason ?? "Twilio refused it" };
      }
      const phoneId = (data?.value as { phone_number_id?: string } | null)
        ?.phone_number_id;
      if (!token || !phoneId) {
        return { ok: false, reason: "WhatsApp isn't set up" };
      }
      const res = await fetchWithTimeout(
        fetch,
        `${GRAPH}/${phoneId}/messages`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: e164.replace(/[^0-9]/g, ""),
            type: "template",
            template: {
              name: template,
              language: { code: language },
              components: [
                {
                  type: "body",
                  parameters: params.map((p) => ({
                    type: "text",
                    text: p.slice(0, 200),
                  })),
                },
                {
                  type: "button",
                  sub_type: "url",
                  index: "0",
                  parameters: [{ type: "text", text: code }],
                },
              ],
            },
          }),
        },
      );
      const out = await res.json().catch(() => ({})) as {
        error?: { message?: string };
      };
      return res.ok && !out.error
        ? { ok: true }
        : { ok: false, reason: out.error?.message ?? `Meta ${res.status}` };
    },
    copyObject: async (fromBucket, fromPath, toBucket, toPath) => {
      const res = await fetch(`${url}/storage/v1/object/copy`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${serviceKey}`,
          apikey: serviceKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          bucketId: fromBucket,
          sourceKey: fromPath,
          destinationBucket: toBucket,
          destinationKey: toPath,
        }),
      });
      await res.body?.cancel();
      return res.ok;
    },
    publicUrl: (bucket, path) =>
      `${url}/storage/v1/object/public/${bucket}/${path}`,
    isCron: (authorization) => isAuthorizedCronCaller(authorization),
    newId: () => crypto.randomUUID(),
  };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: OUTREACH_CORS });
  }
  const r = await handleSetupRequest(req, setupDeps());
  return withCors(json(r.status, r.json));
}

if (import.meta.main) serve(handler);
