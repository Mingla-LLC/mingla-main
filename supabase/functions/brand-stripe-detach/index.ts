import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { stripeDetach, STRIPE_API_VERSION } from "../_shared/stripe.ts";
import { generateIdempotencyKey } from "../_shared/idempotency.ts";
import { writeAudit } from "../_shared/audit.ts";
import { PARTNER_DELETED_AUDIT_ACTION } from "../_shared/partnerAccountDeletion.ts";
import {
  corsHeaders,
  dispatchNotification,
  getBrandPaymentManagerUserIds,
  isValidUuid,
  jsonResponse,
  requirePaymentsManager,
  requireUserId,
  serviceRoleClient,
} from "../_shared/stripeEdgeAuth.ts";

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);

  const userIdOrResponse = await requireUserId(req);
  if (userIdOrResponse instanceof Response) return userIdOrResponse;
  const userId = userIdOrResponse;

  let body: { brand_id?: string; brandId?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "validation_error", detail: "invalid_json" }, 400);
  }
  const brandId = body.brand_id ?? body.brandId;
  if (!isValidUuid(brandId)) {
    return jsonResponse({ error: "validation_error", detail: "brand_id_invalid_uuid" }, 400);
  }

  const supabase = serviceRoleClient();
  const forbidden = await requirePaymentsManager(supabase, brandId, userId);
  if (forbidden) return forbidden;

  const { data: row, error: readError } = await supabase
    .from("stripe_connect_accounts")
    .select("id, stripe_account_id, detached_at")
    .eq("brand_id", brandId)
    .maybeSingle();
  if (readError) {
    console.error("[brand-stripe-detach] read failed:", readError);
    return jsonResponse({ error: "internal_error" }, 500);
  }
  if (!row) {
    // ORCH-1140: every 200 body MUST carry detached_at (client guard) +
    // stripe_delete_status (honest Stripe outcome). Do not remove.
    return jsonResponse({
      ok: true,
      status: "not_connected",
      detached_at: new Date().toISOString(),
      stripe_delete_status: "skipped",
      rejection_reason: null,
    });
  }

  const stripeAccountId = row.stripe_account_id as string;
  // ORCH-1140: capture whether the Stripe-delete block runs BEFORE the UPDATE
  // re-stamps detached_at, so the derived status is revert-proof.
  const attemptedStripeDelete = !row.detached_at;
  let stripeDeleteError: string | null = null;
  // #4736 rework 5 — true only when the partner itself answered deleted:true.
  let partnerConfirmedDeleted = false;
  if (!row.detached_at) {
    try {
      const stripe = stripeDetach();
      // @ts-ignore — Stripe SDK accounts namespace is runtime-provided.
      const deleted = await stripe.accounts.del(stripeAccountId, {
        apiVersion: STRIPE_API_VERSION,
        idempotencyKey: generateIdempotencyKey(brandId, "detach_account"),
      });
      partnerConfirmedDeleted = (deleted as { deleted?: unknown } | null)?.deleted === true;
    } catch (err) {
      stripeDeleteError = err instanceof Error ? err.message : String(err);
      console.warn("[brand-stripe-detach] Stripe account delete rejected:", stripeDeleteError);
    }
  }

  const detachedAt = new Date().toISOString();
  const { error: updateError } = await supabase
    .from("stripe_connect_accounts")
    .update({ detached_at: detachedAt, updated_at: detachedAt })
    .eq("brand_id", brandId);
  if (updateError) {
    console.error("[brand-stripe-detach] soft detach failed:", updateError);
    return jsonResponse({ error: "internal_error", detail: "local_detach_failed" }, 500);
  }

  // #4736 rework 5 — a delete the partner CONFIRMED is recorded locally
  // (partner_deleted_at + audit), so a same-country reconnect creates a new
  // account instead of reviving a deleted one. A refused delete records
  // nothing: that account is still live and is revived on reconnect.
  if (partnerConfirmedDeleted) {
    await writeAudit(supabase as never, {
      user_id: userId,
      brand_id: brandId,
      action: PARTNER_DELETED_AUDIT_ACTION,
      target_type: "stripe_connect_account",
      target_id: stripeAccountId,
      before: {},
      after: { deleted_at_partner: true, via: "detach" },
    });
    const { error: recordError } = await supabase.rpc("issue_4736_record_partner_account_deleted", {
      p_brand_id: brandId,
      p_stripe_account_id: stripeAccountId,
    });
    if (recordError) {
      console.error("[brand-stripe-detach] recording the partner delete failed (the audit entry stands):", recordError);
    }
  }

  const action = stripeDeleteError
    ? "stripe_connect.detach_local_success_stripe_rejected"
    : "stripe_connect.detach_completed";
  await writeAudit(supabase, {
    user_id: userId,
    brand_id: brandId,
    action,
    target_type: "stripe_connect_account",
    target_id: stripeAccountId,
    before: { detached_at: row.detached_at ?? null },
    after: { detached_at: detachedAt, stripe_delete_error: stripeDeleteError },
  });

  const userIds = await getBrandPaymentManagerUserIds(supabase, brandId);
  for (const managerId of userIds) {
    await dispatchNotification({
      userId: managerId,
      brandId,
      type: "stripe.detach_completed",
      title: "Stripe disconnected",
      body: "Stripe payouts have been disconnected for this brand.",
      relatedId: stripeAccountId,
      relatedType: "stripe_connect_account",
      idempotencyKey: `stripe.detach_completed:${stripeAccountId}:${managerId}`,
      deepLink: `mingla-business://brand/${brandId}/payments`,
    });
  }

  // ORCH-1140: derive the honest Stripe-side outcome for the client.
  // skipped  → the Stripe-delete block never ran (already detached / idempotent retry).
  // rejected → the block ran and threw (stripeDeleteError holds the message).
  // succeeded→ the block ran and the delete succeeded.
  const stripeDeleteStatus: "succeeded" | "rejected" | "skipped" =
    !attemptedStripeDelete
      ? "skipped"
      : stripeDeleteError
      ? "rejected"
      : "succeeded";
  const rejectionReason =
    stripeDeleteStatus === "rejected" ? stripeDeleteError : null;

  // ORCH-1140: every 200 body MUST carry detached_at (client guard) +
  // stripe_delete_status (honest Stripe outcome). Do not remove.
  return jsonResponse({
    ok: true,
    status: "detached",
    detached_at: detachedAt,
    stripe_delete_status: stripeDeleteStatus,
    rejection_reason: rejectionReason,
  });
});
