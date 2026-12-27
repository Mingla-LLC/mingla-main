// ORCH-1050 [Brand team invite + accept + ownership transfer] — accept endpoint.
//
// AUTHENTICATED edge function (verify_jwt=true in config.toml). The Business
// app POSTs the raw token from /accept-brand-invitation?token=…. The function:
//   1. extracts auth.uid() from the JWT,
//   2. resolves auth.uid() → creator_accounts.id (RPC needs the account id),
//   3. computes SHA-256(token),
//   4. calls accept_invite_and_transfer_brand_ownership(token_hash, account_id).
//      The RPC performs the atomic accept + (when role=brand_owner) ownership
//      transfer in a single SQL transaction with FOR UPDATE locking on the
//      invitation row so concurrent accepts cannot double-spend the token.
//   5. maps RPC ERRCODEs (P0001..P0005) to clean HTTP responses.
//
// HTTP contract:
//   POST { token }
//   → 200 { brand_id, role, transferred, previous_owner_account_id,
//           new_owner_account_id }
//   → 400 { error:'validation' }
//   → 401 { error:'unauthenticated' }
//   → 403 { error:'invite_email_mismatch', invited_email? } (token path names it)
//   → 404 { error:'invite_not_found' }
//   → 409 { error:'invite_currency_mismatch', reason, brand_currency, partner_currencies }
//   → 409 { error:'invite_membership_conflict' } (#4283: 23505 on the team row)
//   → 410 { error:'invite_already_used' | 'invite_expired' | 'invite_revoked' }
//   → 500 { error:'server' }
//
// ORCH-1052: P0006 invite_currency_mismatch surfaces when the accepting
// account is a flagged Mingla partner whose partner Stripe Connect account
// either isn't connected or can't settle in the brand's default_currency. The
// RPC carries the partner-gate payload in the exception DETAIL (JSON); we
// parse it and surface to the client.

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
// META-ORCH-1074 Sub-A: notify the EXISTING owner/admins that a teammate
// joined (excluding the just-joined member). business.* routes to the business
// OneSignal app automatically via notify-dispatch.
import {
  dispatchNotification,
  getBrandTeamUserIdsByRoles,
} from "../_shared/stripeEdgeAuth.ts";
// ORCH-1111 loop-back fix — OAuth users can have auth.users.email = NULL; the
// verified email lives only on auth.identities. Resolve a TRUSTED caller email
// (users.email → verified OAuth identity) for the email-match check. NEVER
// trust user_metadata.
import {
  makeAuthIdentitiesFetcher,
  resolveTrustedCallerEmail,
} from "../_shared/trustedCallerEmail.ts";
// ORCH-1205 — use the shared CORS allow-list (it includes x-client-info, which
// supabase-js sends on EVERY request) so the browser preflight is not rejected.
// The shared object already uses "POST, OPTIONS", matching this function's
// methods, so behavior is unchanged except the widened allow-headers.
import { corsHeaders } from "../_shared/cors.ts";
import { say } from "../_shared/push/words.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ORCH-1111 — uuid shape for the email-trusted tokenless accept branch.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// META-ORCH-1074 Sub-A (Sub-D §3.11): humanize the brand role for copy.
// Falls back to "a teammate" for unknown/missing roles.
export function humanizeRole(role: string | null | undefined): string {
  switch (role) {
    case "brand_owner":
      return "owner";
    case "brand_admin":
      return "admin";
    case "finance_manager":
      return "finance manager";
    case "event_manager":
      return "event manager";
    case "marketing_manager":
      return "marketing manager";
    case "scanner":
      return "scanner";
    case "venue_staff":
      return "venue staff";
    default:
      return "a teammate";
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// The invite error names the accept RPC raises as its exception MESSAGE.
const RPC_MESSAGE_ERRORS: ReadonlyArray<{ error: string; status: number }> = [
  { error: "invite_currency_mismatch", status: 409 },
  { error: "invite_not_found", status: 404 },
  { error: "invite_already_used", status: 410 },
  { error: "invite_expired", status: 410 },
  { error: "invite_email_mismatch", status: 403 },
  { error: "invite_revoked", status: 410 },
  { error: "invite_declined", status: 410 },
];

// Maps the RPC's exception MESSAGE → HTTP envelope (pgrest sometimes surfaces
// the message without a usable code).
export function mapRpcMessage(message: string | undefined): {
  status: number;
  error: string;
} | null {
  if (typeof message !== "string" || message.length === 0) return null;
  const hit = RPC_MESSAGE_ERRORS.find((e) => message.includes(e.error));
  return hit ? { status: hit.status, error: hit.error } : null;
}

// Maps Postgres ERRCODE → HTTP envelope.
export function mapRpcError(code: string | undefined, message?: string): {
  status: number;
  error: string;
} | null {
  switch (code) {
    case "P0001": {
      // #3259 — P0001 is also Postgres's DEFAULT code for any RAISE EXCEPTION,
      // so the code alone does not prove "not found". The RPC raised the email
      // mismatch as P0001 and a rightful invitee on the wrong account was told
      // the invitation did not exist. A named message wins; an unrelated raise
      // (a trigger refusal) is not reported as not-found.
      const named = mapRpcMessage(message);
      if (named) return named;
      if (typeof message === "string" && message.length > 0) return null;
      return { status: 404, error: "invite_not_found" };
    }
    case "P0002":
      return { status: 410, error: "invite_already_used" };
    case "P0003":
      return { status: 410, error: "invite_expired" };
    case "P0004":
      return { status: 403, error: "invite_email_mismatch" };
    case "P0005":
      return { status: 410, error: "invite_revoked" };
    case "P0006":
      return { status: 409, error: "invite_currency_mismatch" };
    case "P0007":
      // ORCH-1111 — a declined invite is terminal (the RPC refuses it even on
      // the raw token / web path so a stale email link can't resurrect it).
      return { status: 410, error: "invite_declined" };
    case "23505":
      // #4283 — a unique-key clash while writing the acceptor's team row (the
      // one-active-row-per-brand index). The RPC now keeps one row, so this is
      // a residual conflict; name it instead of a generic 500 `server`, which
      // the app showed as "Couldn't reach Mingla".
      return { status: 409, error: "invite_membership_conflict" };
    default:
      return null;
  }
}

// ORCH-1052: parse the partner-gate payload that the RPC packs into the
// EXCEPTION DETAIL. Falls back to a minimal object when DETAIL is missing /
// not JSON so the client always gets a stable envelope.
export function parsePartnerGateDetail(
  detail: string | undefined,
): Record<string, unknown> | null {
  if (typeof detail !== "string" || detail.length === 0) return null;
  try {
    const parsed = JSON.parse(detail);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // not JSON — fall through.
  }
  return null;
}

interface AcceptBrandEnrichment {
  brandSlug: string | null;
  newOwnerFirstName: string | null;
  countryCode: string | null;
  paymentProvider: "stripe" | "paystack" | null;
  stripeChargesEnabled: boolean;
  stripePayoutsEnabled: boolean;
  paystackSubaccountCode: string | null;
}

/**
 * #948 W1 — the additive accept-response contract. Keeping the envelope in a
 * pure builder makes both accept entry points share one fail-safe response.
 */
export function buildAcceptResponse(
  rpcResult: Record<string, unknown> | null,
  enrichment: AcceptBrandEnrichment,
): Record<string, unknown> {
  return {
    ...(rpcResult ?? {}),
    brand_slug: enrichment.brandSlug,
    new_owner_first_name: enrichment.newOwnerFirstName,
    country_code: enrichment.countryCode,
    payment_provider: enrichment.paymentProvider,
    stripe_charges_enabled: enrichment.stripeChargesEnabled,
    stripe_payouts_enabled: enrichment.stripePayoutsEnabled,
    paystack_subaccount_code: enrichment.paystackSubaccountCode,
  };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json({ error: "unauthenticated" }, 401);
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json({ error: "validation" }, 400);
  }
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  // ORCH-1111 — accept EITHER { token } (web path, unchanged) OR
  // { invitationId } (new in-app, email-trusted, tokenless path). The token
  // branch is preferred when present so the existing web flow is byte-identical.
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const invitationId = typeof body.invitationId === "string"
    ? body.invitationId.trim()
    : "";
  // #3660 Phase 4 — leave|stay is stored on brand_invitations by the outgoing
  // owner at invite time; acceptance must not take an invitee override.
  const hasToken = token.length >= 16 && token.length <= 256;
  const hasInvitationId = UUID_RE.test(invitationId);
  if (!hasToken && !hasInvitationId) {
    return json({ error: "validation" }, 400);
  }

  try {
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
    const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    const callerClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: userResult, error: userErr } = await callerClient.auth
      .getUser();
    if (userErr || !userResult?.user) {
      return json({ error: "unauthenticated" }, 401);
    }
    const userId = userResult.user.id;

    const service = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // ORCH-1111 loop-back fix — resolve the caller email ONCE from the TRUSTED
    // chain (auth.users.email → verified auth.identities OAuth email). Google
    // OAuth users have a NULL users.email; without this the email-match below
    // 403'd. user_metadata is user-writable → NEVER consulted.
    const trustedCallerEmail = await resolveTrustedCallerEmail(
      userResult.user,
      makeAuthIdentitiesFetcher(service),
    );

    // Resolve creator_accounts.id for this auth user.
    const { data: account, error: accountErr } = await service
      .from("creator_accounts")
      .select("id")
      .eq("id", userId)
      .maybeSingle();
    if (accountErr) {
      console.error(
        "[accept-brand-invitation] account lookup failed",
        accountErr.message,
      );
      return json({ error: "server" }, 500);
    }
    if (!account) {
      // No creator_accounts row → can't be the rightful invitee.
      return json({ error: "invite_email_mismatch" }, 403);
    }

    // ORCH-1111 — resolve the token_hash to pass to the RPC. Two paths:
    //   (web)    { token } → SHA-256(token) directly (unchanged).
    //   (in-app) { invitationId } → look the invite up by id, prove identity by
    //            JWT email == stored email, refuse any non-pending invite
    //            (declined included) BEFORE the RPC, then reuse its stored
    //            token_hash so the SINGLE accept RPC runs verbatim. The invitee
    //            never sees the one-way-hashed raw token.
    let tokenHash: string;
    if (hasToken) {
      tokenHash = await sha256Hex(token);
    } else {
      const { data: inviteRow, error: inviteLookupErr } = await service
        .from("brand_invitations")
        .select("token_hash, email, status")
        .eq("id", invitationId)
        .maybeSingle();
      if (inviteLookupErr) {
        console.error(
          "[accept-brand-invitation] invite lookup failed",
          inviteLookupErr.message,
        );
        return json({ error: "server" }, 500);
      }
      if (!inviteRow) {
        return json({ error: "invite_not_found" }, 404);
      }
      const callerEmail = trustedCallerEmail;
      const storedEmail = (inviteRow as { email?: unknown }).email ?? "";
      if (
        callerEmail.length === 0 ||
        (typeof storedEmail === "string" &&
          storedEmail.trim().toLowerCase() !== callerEmail)
      ) {
        // The login email IS the identity proof (locked access model).
        return json({ error: "invite_email_mismatch" }, 403);
      }
      if ((inviteRow as { status?: unknown }).status !== "pending") {
        // Refuse any non-pending invite (declined/accepted/revoked/expired)
        // BEFORE the RPC — terminal-state guard for the in-app path.
        return json({ error: "invite_not_actionable" }, 410);
      }
      const resolvedHash = (inviteRow as { token_hash?: unknown }).token_hash;
      if (typeof resolvedHash !== "string" || resolvedHash.length === 0) {
        return json({ error: "invite_not_found" }, 404);
      }
      tokenHash = resolvedHash;
    }

    const { data: rpcResult, error: rpcErr } = await service.rpc(
      "accept_invite_and_transfer_brand_ownership",
      {
        p_token_hash: tokenHash,
        p_accepting_account_id: account.id,
      },
    );

    if (rpcErr) {
      // Code first; the message decides a P0001 and is the fallback when
      // pgrest surfaces the message instead of the code.
      const mapped = mapRpcError(rpcErr.code, rpcErr.message) ??
        mapRpcMessage(rpcErr.message);
      if (mapped) {
        if (mapped.error === "invite_membership_conflict") {
          // #4283 — a 23505 is a server-side fault, not an expected refusal.
          // Keep the log line that proved the bug in production.
          console.error(
            "[accept-brand-invitation] rpc failed",
            rpcErr.code,
            rpcErr.message,
          );
        }
        if (mapped.error === "invite_currency_mismatch") {
          // ORCH-1052: surface the partner-gate payload (brand_currency,
          // partner_currencies, reason) so the client can render a useful
          // money-gate message and link out to partner-Stripe onboarding.
          const partnerGate = parsePartnerGateDetail(
            (rpcErr as { details?: string }).details ??
              (rpcErr as { detail?: string }).detail,
          );
          return json(
            { error: mapped.error, partner_gate: partnerGate },
            mapped.status,
          );
        }
        if (mapped.error === "invite_email_mismatch" && hasToken) {
          // #3259 — name the invited address so the wrong-account screen can
          // say which account to switch to. Token path ONLY: the caller holds
          // the secret link, and knowing the address does not let them accept
          // (they must still sign in as it). The tokenless { invitationId }
          // path answers before the RPC and never discloses it. Best-effort.
          let invitedEmail: string | null = null;
          try {
            const { data: invitedRow } = await service
              .from("brand_invitations")
              .select("email")
              .eq("token_hash", tokenHash)
              .maybeSingle();
            const email = (invitedRow as { email?: unknown } | null)?.email;
            if (typeof email === "string" && email.trim().length > 0) {
              invitedEmail = email.trim().toLowerCase();
            }
          } catch {
            // The 403 stands without the address.
          }
          return json(
            { error: mapped.error, invited_email: invitedEmail },
            mapped.status,
          );
        }
        return json({ error: mapped.error }, mapped.status);
      }
      console.error(
        "[accept-brand-invitation] rpc failed",
        rpcErr.code,
        rpcErr.message,
      );
      return json({ error: "server" }, 500);
    }

    // META-ORCH-1074 Sub-A: business.team_member_joined — notify the existing
    // owner + admins (EXCLUDING the member who just joined). Idempotent on
    // brandId:memberUserId. Best-effort: a notify failure never fails the
    // accept (the invitation is already committed by the RPC above).
    //
    // ORCH-1081 — surface brand_slug + new_owner_first_name to the client so
    // the post-accept celebration page can render the right copy. Also fire
    // business.partner_transfer_completed to the partner who set up the brand
    // (when partner_brand_links has a matching row).
    let resolvedBrandSlug: string | null = null;
    let resolvedNewOwnerFirstName: string | null = null;
    // #948 W1 — routing hints are best-effort. A failed/malformed enrichment
    // must never fabricate a connected bank or choose a payment rail.
    let resolvedCountryCode: string | null = null;
    let resolvedPaymentProvider: "stripe" | "paystack" | null = null;
    let resolvedStripeChargesEnabled = false;
    let resolvedStripePayoutsEnabled = false;
    let resolvedPaystackSubaccountCode: string | null = null;
    try {
      const result = (rpcResult ?? {}) as Record<string, unknown>;
      const brandId = typeof result.brand_id === "string"
        ? result.brand_id
        : null;
      const memberRole = typeof result.role === "string" ? result.role : null;
      if (brandId) {
        // Resolve the joining member's display name (nicer copy; falls back to
        // the anonymous form when unavailable per Sub-D F1).
        let memberName: string | null = null;
        const { data: nameRow } = await service
          .from("creator_accounts")
          .select("display_name, business_name")
          .eq("id", account.id)
          .maybeSingle();
        memberName = (nameRow?.display_name as string | null) ??
          (nameRow?.business_name as string | null) ?? null;

        // ORCH-1081 — also pull slug + partner_setup so the celebration
        // screen redirect can use the slug and we know whether to fire the
        // partner-transfer notification.
        const { data: brandRow } = await service
          .from("brands")
          .select(
            "name, slug, partner_setup, country_code, payment_provider, stripe_charges_enabled, stripe_payouts_enabled, paystack_subaccount_code, stripe_connect_id",
          )
          .eq("id", brandId)
          .maybeSingle();
        const brandName = (brandRow?.name as string | null) ?? "your brand";
        resolvedBrandSlug = (brandRow?.slug as string | null) ?? null;
        resolvedCountryCode = typeof brandRow?.country_code === "string"
          ? brandRow.country_code
          : null;
        resolvedPaymentProvider = brandRow?.payment_provider === "stripe" ||
            brandRow?.payment_provider === "paystack"
          ? brandRow.payment_provider
          : null;
        resolvedStripeChargesEnabled =
          brandRow?.stripe_charges_enabled === true;
        resolvedStripePayoutsEnabled =
          brandRow?.stripe_payouts_enabled === true;
        resolvedPaystackSubaccountCode =
          typeof brandRow?.paystack_subaccount_code === "string"
            ? brandRow.paystack_subaccount_code
            : null;
        resolvedNewOwnerFirstName = memberName
          ? memberName.split(/\s+/)[0]
          : null;
        const roleLabel = humanizeRole(memberRole);

        const recipients = await getBrandTeamUserIdsByRoles(
          service as never,
          brandId,
          ["brand_owner", "brand_admin"],
        );
        const namePart = memberName ?? "A new teammate";
        const said = memberName
          ? say("business.team_member_joined", "named", { name: memberName, brand: brandName, role: roleLabel })
          : say("business.team_member_joined", "plain", { brand: brandName, role: roleLabel });
        for (const recipientId of recipients) {
          if (recipientId === account.id) continue; // exclude the just-joined member
          await dispatchNotification({
            userId: recipientId,
            brandId,
            type: "business.team_member_joined",
            ...said,
            data: {
              memberUserId: account.id,
              memberRole,
              memberName: memberName ?? undefined,
              brandName,
            },
            relatedId: account.id,
            relatedType: "team_member",
            idempotencyKey:
              `business.team_member_joined:${brandId}:${account.id}:${recipientId}`,
            deepLink: `mingla-business://brand/${brandId}/team`,
          });
        }
        // namePart kept for parity with Sub-D fallback copy intent.
        void namePart;

        // ORCH-1081 — business.partner_transfer_completed: notify the partner
        // who set up the brand. Idempotent on brandId:partner_account_id.
        // We resolve the partner from partner_brand_links (matched by brand_id
        // + invitee email = invitation.email). The accept-RPC already stamped
        // accepted_at; the partner row exists.
        try {
          // The invitation's email is the canonical match key. Pull it off
          // brand_invitations via the rpc payload's brand_id + accepted_by
          // chain, but the simpler path: read the most recent accepted partner
          // link for this brand whose invited_owner_email matches the joining
          // member's email.
          const { data: memberEmailRow } = await service
            .from("creator_accounts")
            .select("id")
            .eq("id", account.id)
            .maybeSingle();
          // Auth-user email lookup is needed because creator_accounts doesn't
          // carry email; the JWT does. ORCH-1111 loop-back — use the TRUSTED
          // resolution (handles Google null-email users) so the partner-link
          // match works for OAuth owners too.
          const memberEmail = trustedCallerEmail;
          if (memberEmail.length > 0) {
            const { data: linkRow } = await service
              .from("partner_brand_links")
              .select("partner_account_id, accepted_at, cancelled_at")
              .eq("brand_id", brandId)
              .eq("invited_owner_email", memberEmail)
              .is("cancelled_at", null)
              .maybeSingle();
            const partnerAccountId =
              (linkRow?.partner_account_id as string | null) ??
                null;
            if (partnerAccountId && partnerAccountId !== account.id) {
              const newOwnerLabel = memberName ?? "The owner";
              await dispatchNotification({
                userId: partnerAccountId,
                brandId,
                type: "business.partner_transfer_completed",
                ...say("business.partner_transfer_completed", "all", {
                  brand: brandName,
                  "new owner": newOwnerLabel,
                }),
                data: {
                  brandName,
                  newOwnerUserId: account.id,
                  newOwnerName: memberName ?? undefined,
                },
                relatedId: brandId,
                relatedType: "brand",
                idempotencyKey:
                  `business.partner_transfer_completed:${brandId}:${partnerAccountId}`,
                deepLink: `mingla-business://partner/brands`,
              });
            }
          }
          void memberEmailRow;
        } catch (partnerNotifyErr) {
          console.warn(
            "[accept-brand-invitation] partner_transfer_completed notify threw (non-fatal):",
            partnerNotifyErr instanceof Error
              ? partnerNotifyErr.message
              : String(partnerNotifyErr),
          );
        }
      }
    } catch (teamNotifyErr) {
      console.warn(
        "[accept-brand-invitation] team_member_joined notify threw (non-fatal):",
        teamNotifyErr instanceof Error
          ? teamNotifyErr.message
          : String(teamNotifyErr),
      );
    }

    // ORCH-1081 — extend response with the slug + first name so the celebration
    // page can render without an extra round-trip. partner_setup already flows
    // back from the RPC (added in the migration); we pass it through.
    const responseBody = buildAcceptResponse(
      rpcResult as Record<string, unknown> | null,
      {
        brandSlug: resolvedBrandSlug,
        newOwnerFirstName: resolvedNewOwnerFirstName,
        countryCode: resolvedCountryCode,
        paymentProvider: resolvedPaymentProvider,
        stripeChargesEnabled: resolvedStripeChargesEnabled,
        stripePayoutsEnabled: resolvedStripePayoutsEnabled,
        paystackSubaccountCode: resolvedPaystackSubaccountCode,
      },
    );
    return json(responseBody, 200);
  } catch (err) {
    console.error(
      "[accept-brand-invitation] unexpected error",
      err instanceof Error ? err.message : String(err),
    );
    return json({ error: "server" }, 500);
  }
}

if (import.meta.main) {
  serve(handler);
}
