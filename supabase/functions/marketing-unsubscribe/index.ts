// ORCH-0815-B — Public one-click unsubscribe for marketing emails.
//
// Mounted at `/unsubscribe/{signed_token}` (proxied by mingla-marketing).
// #4809: Supabase serves edge-function GET responses as text/plain, so this
// function never renders HTML. GET redirects to the page at
// usemingla.com/unsubscribe/email/<token> (no write); POST opts out and
// answers JSON (see emailOptOut.ts). An SMS opt-out token goes to smsOptOut.ts.
//
// verify_jwt: false — public, anonymous, authenticated by the HS256
// signature on the token payload (server-side secret).
//
// Cross-references:
//   - Token signing: supabase/functions/_shared/marketingTokens.ts
//   - Phase A schema: supabase/migrations/20260602000003_orch_0815_marketing_hub_phase_a.sql

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { serviceClient, ticketCorsHeaders } from "../_shared/ticketCheckout.ts";
import { verifySmsUnsubscribeToken } from "../_shared/marketingTokens.ts";
import { handleSmsOptOut } from "./smsOptOut.ts";
import { handleEmailOptOut } from "./emailOptOut.ts";

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: {
      ...ticketCorsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: ticketCorsHeaders });
  }
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
    return jsonError("method_not_allowed", 405);
  }

  const url = new URL(req.url);
  const segments = url.pathname.split("/").filter((s) => s.length > 0);
  const token = segments[segments.length - 1] ?? "";
  if (token.length === 0) return jsonError("link_invalid", 400);

  // #4273 — an SMS opt-out link (a text whose sender cannot take a "STOP"
  // reply). Its token names the message, never the number.
  let smsPayload: Awaited<ReturnType<typeof verifySmsUnsubscribeToken>> = null;
  try {
    smsPayload = await verifySmsUnsubscribeToken(token);
  } catch (_err) {
    smsPayload = null; // not an SMS token, or invalid: the email path decides
  }
  if (smsPayload !== null) {
    return await handleSmsOptOut(req, smsPayload, serviceClient(), token);
  }

  // GET redirects without touching the database; only a POST needs the client.
  return await handleEmailOptOut(
    req,
    req.method === "POST" ? serviceClient() : null,
    token,
  );
});
