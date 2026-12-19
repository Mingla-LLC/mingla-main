// #4847 E5 gmail-sync — see handler.ts. verify_jwt = false (function-policy.json): Pub/Sub pushes
// carry a Google OIDC token that the function checks; renew and backfill need the scheduled caller.
import "../_shared/sendGuardInstall.ts"; // #4847 test send lock (no effect unless MINGLA_SEND_ALLOWLIST is set)
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { isAuthorizedCronCaller } from "../_shared/cronCallerAuth.ts";
import { parseDriveCredentialBundle } from "../brand-group-files/drive.ts";
import { fetchWithTimeout } from "../_shared/outreachHttp.ts";
import { delegatedToken, GOOGLE_CERTS, handleGmail } from "./handler.ts";

let certs: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null =
  null;
const tokens = new Map<string, { at: number; token: string }>();
const SETTINGS_TTL_MS = 60_000;
const edgeRuntime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
const waitUntil = typeof edgeRuntime?.waitUntil === "function" ? edgeRuntime.waitUntil.bind(edgeRuntime) : null;
let settingsCache: { at: number; value: Record<string, string | null> } | null = null;

export async function handler(req: Request): Promise<Response> {
  const service = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    {
      auth: { autoRefreshToken: false, persistSession: false },
    },
  );
  return await handleGmail(req, {
    isCron: (a) => isAuthorizedCronCaller(a),
    // #4943: ops_settings.gmail is read at most once a minute per isolate, and a failed read throws (the handler
    // answers 503 settings_unavailable) instead of looking like "not set up". Only a successful read is cached.
    settings: async () => {
      if (settingsCache && Date.now() - settingsCache.at < SETTINGS_TTL_MS) return settingsCache.value;
      const { data, error } = await service.from("ops_settings").select("value").eq(
        "key",
        "gmail",
      ).maybeSingle();
      if (error) throw new Error(`ops_settings: ${String(error.message ?? "").slice(0, 120)}`);
      const value = (data?.value ?? {}) as Record<string, string | null>;
      settingsCache = { at: Date.now(), value };
      return value;
    },
    jwks: async () => {
      if (!certs || Date.now() - certs.at > 3_600_000) {
        const res = await fetchWithTimeout(fetch, GOOGLE_CERTS);
        certs = {
          at: Date.now(),
          keys:
            ((await res.json()) as { keys: (JsonWebKey & { kid?: string })[] })
              .keys,
        };
      }
      return { keys: certs.keys };
    },
    rpc: async (name, args) => await service.rpc(name, args),
    // #4943: Pub/Sub's acknowledgement deadline is short; on the edge runtime the pass continues after the 200.
    background: waitUntil ? (p) => waitUntil(p) : undefined,
    // #4847 B2: a reply attachment on a card with an open setup request goes into the host library (To sort).
    putObject: async (bucket, path, bytes, mime) => {
      const { error } = await service.storage.from(bucket).upload(path, bytes, { contentType: mime, upsert: false });
      return !error;
    },
    // #4847 P7 (Seth, via the conductor): Gmail reuses the GOOGLE_CALENDAR_KEYS drive_storage service account
    // (its domain-wide delegation has gmail.readonly), read through the existing Drive reader. It signs with
    // sub = each mailbox, one at a time. Missing or unreadable: null, and the handler answers 503.
    token: async (mailbox) => {
      let sa: { client_email: string; private_key: string; token_uri?: string };
      try {
        sa = parseDriveCredentialBundle(Deno.env.get("GOOGLE_CALENDAR_KEYS") ?? "");
      } catch {
        return null;
      }
      if (!sa.client_email || !sa.private_key) return null;
      const hit = tokens.get(mailbox);
      if (hit && Date.now() - hit.at < 50 * 60_000) return hit.token;
      const token = await delegatedToken(
        JSON.stringify({ client_email: sa.client_email, private_key: sa.private_key, token_uri: sa.token_uri }),
        mailbox,
      );
      tokens.set(mailbox, { at: Date.now(), token });
      return token;
    },
  });
}

if (import.meta.main) serve(handler);
