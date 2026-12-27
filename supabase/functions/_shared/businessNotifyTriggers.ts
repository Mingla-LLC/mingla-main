// supabase/functions/_shared/businessNotifyTriggers.ts
//
// META-ORCH-1074 Sub-A [Business notification triggers].
//
// Shared, reusable trigger logic for the order-finalize-derived business
// notifications (order_paid, event_sold_out, low_inventory). Both the
// slow-path edge (ticket-checkout-confirm) and the webhook race-winner
// (stripeWebhookRouter handleTicketCheckoutPaymentIntent) call
// fireOrderFinalizeNotifications() after the finalize RPC reports an order.
// Idempotency keys (per §3.A.4) collapse the unavoidable double-fire (confirm
// vs webhook) to exactly ONE notifications row per recipient per event — so we
// do NOT need the RPC to tell us which side created the order.
//
// Copy strings are the LOCKED Sub-D §3 templates. Money slots are formatted
// currency-aware via formatMoneyCents (no hardcoded £/$, no GBP fallback —
// ORCH-1034). All business.* types route to the business OneSignal app
// automatically via notify-dispatch's resolveOneSignalApp (the `business.`
// prefix). — https://documentation.onesignal.com/docs/keys-and-ids

// @ts-ignore — Deno ESM import (pin matches stripeEdgeAuth.ts for type parity)
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  dispatchNotification,
  formatMoneyCents,
  getBrandTeamUserIdsByRoles,
} from "./stripeEdgeAuth.ts";
import { type Said, type SaidWords, say } from "./push/words.ts";

// LOCKED per-type recipient role-sets (§3.A.3 — using the live post-ORCH-1047
// `brand_owner` strings; the spec's owner-role label maps to schema `brand_owner`).
export const ROLES_ORDER_PAID = ["brand_owner", "brand_admin", "finance_manager"];
export const ROLES_SOLD_OUT = ["brand_owner", "brand_admin"];
export const ROLES_LOW_INVENTORY = ["brand_owner", "brand_admin"];

// Low-inventory threshold (operator-locked 2026-06-04): fire once when
// remaining crosses ≤10% of capacity AND is still > 0.
export const LOW_INVENTORY_PCT = 0.1;

/**
 * Resolve the host amount only from stored checkout evidence. There is no
 * percentage fallback: older orders can carry a different fee schedule.
 */
export function storedHostNetCents(
  totalCents: number,
  pricingBreakdown: unknown,
  applicationFeeCents: unknown,
): number | null {
  const storedFee = Number(applicationFeeCents);
  if (applicationFeeCents !== null && applicationFeeCents !== undefined && Number.isSafeInteger(storedFee) && storedFee >= 0) {
    return Math.max(0, totalCents - storedFee);
  }
  const pricing = pricingBreakdown as
    | { connected_account_payout_cents?: unknown }
    | null
    | undefined;
  const rawNet = pricing?.connected_account_payout_cents;
  const storedNet = Number(rawNet);
  if (rawNet !== null && rawNet !== undefined && Number.isSafeInteger(storedNet) && storedNet >= 0) return storedNet;
  return null;
}

export function newSaleHostWords(
  eventTitle: string,
  hostNetCents: number | null | undefined,
  currency: string | null,
): Said {
  if (!Number.isSafeInteger(hostNetCents) || (hostNetCents ?? -1) < 0) {
    return say("business.order_paid", "plain", { event: eventTitle });
  }
  return say("business.order_paid", "net", {
    event: eventTitle,
    amount: formatMoneyCents(hostNetCents as number, currency),
  });
}

/**
 * Fan out a business.* notification to every brand_team_member in `roles`.
 * One dispatchNotification per recipient, with a per-user idempotency suffix
 * (`${idempotencyKey}:${userId}`) so notify-dispatch's idempotency check
 * collapses webhook replays + confirm/webhook races to one row per recipient.
 */
export async function notifyBrandRoles(
  supabase: SupabaseClient,
  input: {
    brandId: string;
    roles: readonly string[];
    type: string;
    title: string;
    body: string;
    words?: SaidWords;
    data?: Record<string, unknown>;
    relatedId?: string | null;
    relatedType?: string | null;
    idempotencyKey: string;
    deepLink?: string | null;
    /**
     * Issue #1791 — passed straight through to notify-dispatch's existing
     * `pushOverrides` reader. The venue-order ladder sets `collapseId` so a
     * re-push REPLACES the previous alert for that order instead of stacking a
     * new one (SPEC #1788 P-55).
     */
    pushOverrides?: {
      collapseId?: string;
      threadId?: string;
      buttons?: Array<{ id: string; text: string }>;
    };
  },
): Promise<void> {
  const userIds = await getBrandTeamUserIdsByRoles(
    supabase,
    input.brandId,
    input.roles,
  );
  for (const userId of userIds) {
    await dispatchNotification({
      userId,
      brandId: input.brandId,
      type: input.type,
      title: input.title,
      body: input.body,
      words: input.words,
      data: input.data,
      relatedId: input.relatedId,
      relatedType: input.relatedType,
      idempotencyKey: `${input.idempotencyKey}:${userId}`,
      deepLink: input.deepLink,
      pushOverrides: input.pushOverrides,
    });
  }
}

/**
 * META-ORCH-1161 Sub-C §7.1 — buyer purchase-confirmation PUSH+in-app leg.
 *
 * The buyer already gets the EMAIL (with the ticket PDF + .ics) via
 * ticket-confirmation-dispatch — that stays the SOLE email owner for this moment.
 * This adds the NET-NEW free push + durable in-app row through notify-dispatch v2
 * (category `buyer_purchase_confirmation`, channels {inapp,push,email} per seed).
 *
 * Double-email avoidance: we dispatch with contact=null, so the v2 dispatcher's
 * email channel records `skipped` (no_contact) and NEVER sends — push+inapp only.
 * (buyer_purchase_confirmation is a NO-SMS category per DEC-185, so no SMS leg
 * exists regardless.)
 *
 * Idempotent per `buyer_purchase_confirmation:{orderId}` (notify-dispatch v2 +
 * the notifications UNIQUE backstop collapse the confirm/webhook double-fire).
 * Never throws — best-effort relative to the order finalize.
 */
export async function fireBuyerPurchaseConfirmationPush(
  supabase: SupabaseClient,
  input: {
    orderId: string;
    eventId: string;
    brandId: string | null;
    eventTitle: string;
    startAtIso?: string | null;
  },
): Promise<void> {
  try {
    // Resolve the buyer (push targets buyer_user_id; no contact → email skipped).
    const { data: order } = await supabase
      .from("orders")
      .select(
        "buyer_user_id, event_date_id, event_dates!orders_event_date_id_fkey(start_at, timezone), events(timezone)",
      )
      .eq("id", input.orderId)
      .maybeSingle();
    const buyerUserId = order?.buyer_user_id as string | null | undefined;
    if (!buyerUserId) {
      // Anon/guest buyer has no account → no push/in-app row. The email
      // (ticket-confirmation-dispatch) still reaches them. No silent gap: nothing
      // to deliver on the push+inapp channels for a no-account buyer.
      return;
    }

    const eventDatesJoin = order?.event_dates as
      | { start_at?: string | null; timezone?: string | null }
      | Array<{ start_at?: string | null; timezone?: string | null }>
      | null
      | undefined;
    const eventDateRow = Array.isArray(eventDatesJoin)
      ? eventDatesJoin[0] ?? null
      : eventDatesJoin ?? null;
    const eventsJoin = order?.events as
      | { timezone?: string | null }
      | Array<{ timezone?: string | null }>
      | null
      | undefined;
    const eventRow = Array.isArray(eventsJoin)
      ? eventsJoin[0] ?? null
      : eventsJoin ?? null;

    let brandName = "Mingla";
    if (input.brandId) {
      const { data: brand } = await supabase
        .from("brands")
        .select("name")
        .eq("id", input.brandId)
        .maybeSingle();
      if (brand?.name && typeof brand.name === "string") brandName = brand.name;
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!SUPABASE_URL || !SERVICE_KEY) {
      console.warn("[businessNotifyTriggers] purchase-confirmation push skipped: env missing");
      return;
    }

    const res = await fetch(`${SUPABASE_URL}/functions/v1/notify-dispatch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SERVICE_KEY}`,
      },
      body: JSON.stringify({
        category_key: "buyer_purchase_confirmation",
        user_id: buyerUserId,
        // contact=null → email channel records `skipped` (no double-email; the
        // email is owned by ticket-confirmation-dispatch).
        contact: null,
        payload: {
          order_id: input.orderId,
          event_id: input.eventId,
          event_title: input.eventTitle,
          brand_name: brandName,
          reserved_for: eventDateRow?.start_at ?? input.startAtIso ?? null,
          timezone: eventDateRow?.timezone ?? eventRow?.timezone ?? null,
          event_date_id: (order?.event_date_id as string | null) ?? null,
        },
        idempotency_key: `buyer_purchase_confirmation:${input.orderId}`,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      console.warn(
        "[businessNotifyTriggers] purchase-confirmation push dispatch non-ok:",
        res.status,
        text,
      );
    }
  } catch (err) {
    console.warn(
      "[businessNotifyTriggers] fireBuyerPurchaseConfirmationPush failed (non-fatal):",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * META-ORCH-1161 Sub-C §7.x — buyer refund-issued / order-cancelled PUSH+in-app
 * (+SMS per the seed) via notify-dispatch v2.
 *
 * The buyer EMAIL for these moments is owned by ticket-confirmation-dispatch
 * (template_key buyer_refund_issued / buyer_order_cancelled) — to avoid a
 * double-email we dispatch with contact = buyer_phone_e164 (phone ONLY). The v2
 * dispatcher's email channel then records `skipped` (no_contact) while push,
 * in-app, and SMS fire (buyer_refund_issued / buyer_order_cancelled are
 * {inapp,push,email,sms} per the seed). If the buyer has no phone, only push +
 * in-app reach them (still no double-email).
 *
 * Idempotent per the caller-supplied idempotency_key. Never throws.
 */
export async function fireBuyerOrderNotify(
  supabase: SupabaseClient,
  input: {
    categoryKey:
      | "buyer_refund_issued"
      | "buyer_order_cancelled"
      | "buyer_refund_failed";
    orderId: string;
    idempotencyKey: string;
    extraPayload?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const { data: order } = await supabase
      .from("orders")
      .select(
        "buyer_user_id, buyer_phone_e164, event_id, event_date_id, booked_start_at, currency, event_dates!orders_event_date_id_fkey(start_at, timezone), events(title, brand_id, timezone, brands(name))",
      )
      .eq("id", input.orderId)
      .maybeSingle();
    if (!order) {
      console.warn("[businessNotifyTriggers] order not found for buyer notify", input.orderId);
      return;
    }
    const buyerUserId = (order.buyer_user_id as string | null) ?? null;
    const buyerPhone = (order.buyer_phone_e164 as string | null) ?? null;
    // No account AND no phone → nothing on push/in-app/sms to deliver (email is
    // the email-owner's job). No silent gap — there is genuinely no recipient here.
    if (!buyerUserId && !buyerPhone) return;

    const eventsJoin = order.events as
      | { title?: string | null; brand_id?: string | null; timezone?: string | null; brands?: { name?: string | null } | Array<{ name?: string | null }> | null }
      | Array<{ title?: string | null; brand_id?: string | null; timezone?: string | null; brands?: { name?: string | null } | Array<{ name?: string | null }> | null }>
      | null
      | undefined;
    const eventRow = Array.isArray(eventsJoin) ? eventsJoin[0] ?? null : eventsJoin ?? null;
    const brandsJoin = eventRow?.brands ?? null;
    const brandRow = Array.isArray(brandsJoin) ? brandsJoin[0] ?? null : brandsJoin ?? null;
    const brandName = (brandRow?.name as string | null) ?? "Mingla";
    const eventTitle = (eventRow?.title as string | null) ?? "your order";
    const eventDatesJoin = order.event_dates as
      | { start_at?: string | null; timezone?: string | null }
      | Array<{ start_at?: string | null; timezone?: string | null }>
      | null
      | undefined;
    const eventDateRow = Array.isArray(eventDatesJoin)
      ? eventDatesJoin[0] ?? null
      : eventDatesJoin ?? null;
    const eventDate = (order.booked_start_at as string | null) ??
      eventDateRow?.start_at ?? null;
    const timezone = eventDateRow?.timezone ??
      (eventRow?.timezone as string | null) ?? null;

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!SUPABASE_URL || !SERVICE_KEY) {
      console.warn("[businessNotifyTriggers] buyer notify skipped: env missing");
      return;
    }

    const res = await fetch(`${SUPABASE_URL}/functions/v1/notify-dispatch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${SERVICE_KEY}`,
      },
      body: JSON.stringify({
        category_key: input.categoryKey,
        user_id: buyerUserId,
        // phone ONLY → email channel skips (no double-email); push/inapp/sms fire.
        contact: buyerPhone,
        payload: {
          order_id: input.orderId,
          event_id: (order.event_id as string | null) ?? null,
          event_title: eventTitle,
          brand_name: brandName,
          currency: (order.currency as string | null) ?? null,
          event_date: eventDate,
          timezone,
          claimed: buyerUserId !== null,
          ...(input.extraPayload ?? {}),
        },
        idempotency_key: input.idempotencyKey,
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      console.warn(
        "[businessNotifyTriggers] buyer notify dispatch non-ok:",
        input.categoryKey,
        res.status,
        text,
      );
    }
  } catch (err) {
    console.warn(
      "[businessNotifyTriggers] fireBuyerOrderNotify failed (non-fatal):",
      err instanceof Error ? err.message : String(err),
    );
  }
}

interface EventCapacity {
  title: string;
  /** #4931 F-5: events.event_type (event | experience | trip | rsvp). */
  kind: string | null;
  /** total published capacity across all ticket types; null if any is unlimited. */
  capacity: number | null;
  /** remaining bookable across all ticket types; null if any is unlimited. */
  remaining: number | null;
}

/**
 * Resolve the event title + post-finalize remaining/total capacity using the
 * canonical sales-consistent RPC (pg_public_ticket_types_remaining — sold
 * formula matches the checkout capacity gate). Summed across ticket types. If
 * any ticket type is unlimited (remaining=null), event-level capacity is
 * treated as unlimited (null) and sold_out/low_inventory never fire.
 */
async function resolveEventCapacity(
  supabase: SupabaseClient,
  eventId: string,
): Promise<EventCapacity | null> {
  const { data: eventRow, error: eventErr } = await supabase
    .from("events")
    .select("title, event_type")
    .eq("id", eventId)
    .maybeSingle();
  if (eventErr || !eventRow) return null;
  const kind = typeof eventRow.event_type === "string" ? eventRow.event_type : null;

  // issue #2117 §4.5 — repointed to the privileged sibling. This consumer runs
  // against offerings of ANY visibility including drafts. Against the narrowed
  // public reader it would receive ZERO ROWS rather than an error, so the
  // error branch below is never taken: the accumulation loop no-ops, capacity
  // and remaining both compute to 0, both are non-null so the unlimited-skip
  // guard passes, and a sold-out notification fires for an offering that has
  // sold nothing — permanently consuming a UNIQUE per-offering, per-recipient
  // idempotency key and suppressing the organiser's real notification forever.
  const { data: rows, error: rpcErr } = await supabase.rpc(
    "pg_privileged_ticket_types_remaining",
    { p_event_id: eventId },
  );
  if (rpcErr || !Array.isArray(rows)) {
    return { title: String(eventRow.title ?? ""), kind, capacity: null, remaining: null };
  }

  let totalRemaining = 0;
  let totalSold = 0;
  let anyUnlimited = false;
  for (const r of rows as Array<{ sold: number | null; remaining: number | null }>) {
    const remaining = r.remaining;
    if (remaining === null || remaining === undefined) {
      anyUnlimited = true;
    } else {
      totalRemaining += Number(remaining);
    }
    totalSold += Number(r.sold ?? 0);
  }
  if (anyUnlimited) {
    return { title: String(eventRow.title ?? ""), kind, capacity: null, remaining: null };
  }
  return {
    title: String(eventRow.title ?? ""),
    kind,
    capacity: totalSold + totalRemaining,
    remaining: totalRemaining,
  };
}

/**
 * Fire the order-finalize-derived business notifications for a newly-paid
 * order. Safe to call from BOTH ticket-checkout-confirm (slow path) and the
 * webhook finalize branch — idempotency keys collapse the double-fire.
 *
 *  1. business.order_paid  — always, keyed on orderId.
 *  2. business.event_sold_out — when remaining hits 0, keyed on eventId.
 *  3. business.low_inventory — when remaining crosses ≤10% of capacity and >0,
 *     keyed on eventId:thresholdBucket (so it fires at most once per band).
 *
 * Never throws — notifications are best-effort relative to the order itself.
 */
export async function fireOrderFinalizeNotifications(
  supabase: SupabaseClient,
  input: {
    brandId: string | null;
    eventId: string;
    orderId: string;
    totalCents: number;
    /** Stored host net from the order; production call sites always provide it when evidence exists. */
    hostNetCents?: number;
    currency: string | null;
    qty: number;
  },
): Promise<void> {
  if (!input.brandId) return;
  const brandId = input.brandId;
  try {
    const cap = await resolveEventCapacity(supabase, input.eventId);
    const eventTitle = cap?.title && cap.title.length > 0 ? cap.title : "your listing";
    // #4931 F-5: the notice opens the dashboard for the listing's kind.
    const eventKind = cap?.kind ?? null;
    const deepLink = hostListingDeepLink(eventKind, input.eventId);
    const hostNetCents = Number.isSafeInteger(input.hostNetCents) && (input.hostNetCents ?? -1) >= 0
      ? input.hostNetCents as number
      : null;

    // 1. order_paid — always.
    await notifyBrandRoles(supabase, {
      brandId,
      roles: ROLES_ORDER_PAID,
      type: "business.order_paid",
      ...newSaleHostWords(eventTitle, hostNetCents, input.currency),
      data: {
        orderId: input.orderId,
        eventId: input.eventId,
        eventTitle,
        totalCents: input.totalCents,
        ...(hostNetCents === null ? {} : { hostNetCents }),
        currency: input.currency,
        qty: input.qty,
        eventKind,
      },
      relatedId: input.orderId,
      relatedType: "order",
      idempotencyKey: `business.order_paid:${input.orderId}`,
      deepLink,
    });

    // META-ORCH-1161 §7.1 — buyer purchase-confirmation PUSH+in-app (NET-NEW).
    // Email stays owned by ticket-confirmation-dispatch (no double-email). Resolve
    // the master/earliest date for the copy; null-safe.
    let startAtIso: string | null = null;
    try {
      const { data: masterDate } = await supabase
        .from("event_dates")
        .select("start_at")
        .eq("event_id", input.eventId)
        .order("is_master", { ascending: false })
        .order("start_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (masterDate?.start_at && typeof masterDate.start_at === "string") {
        startAtIso = masterDate.start_at;
      }
    } catch (dateError) {
      // Date enrichment is optional. It must never suppress the host's order,
      // low-inventory, or sold-out notifications when the lookup is unavailable.
      console.warn(
        "[businessNotifyTriggers] event date lookup failed (non-fatal):",
        dateError instanceof Error ? dateError.message : String(dateError),
      );
    }
    await fireBuyerPurchaseConfirmationPush(supabase, {
      orderId: input.orderId,
      eventId: input.eventId,
      brandId,
      eventTitle,
      startAtIso,
    });

    // 2 + 3 derive from remaining capacity (skip when unlimited).
    if (cap && cap.capacity !== null && cap.remaining !== null) {
      const { capacity, remaining } = cap;
      if (remaining <= 0) {
        await notifyBrandRoles(supabase, {
          brandId,
          roles: ROLES_SOLD_OUT,
          type: "business.event_sold_out",
          ...say("business.event_sold_out", "all", { event: eventTitle }),
          data: { eventId: input.eventId, eventTitle, capacity, eventKind },
          relatedId: input.eventId,
          relatedType: "event",
          idempotencyKey: `business.event_sold_out:${input.eventId}`,
          deepLink,
        });
      } else if (
        capacity > 0 &&
        remaining / capacity <= LOW_INVENTORY_PCT
      ) {
        // thresholdBucket = the integer % band (always 10 for the 10% rule, but
        // computed so a future multi-band threshold fires once per band).
        const pct = Math.round((remaining / capacity) * 100);
        const bucket = Math.ceil((LOW_INVENTORY_PCT * 100));
        await notifyBrandRoles(supabase, {
          brandId,
          roles: ROLES_LOW_INVENTORY,
          type: "business.low_inventory",
          ...say("business.low_inventory", "all", { event: eventTitle, left: String(remaining) }),
          data: {
            eventId: input.eventId,
            eventTitle,
            remaining,
            capacity,
            pct,
            eventKind,
          },
          relatedId: input.eventId,
          relatedType: "event",
          idempotencyKey: `business.low_inventory:${input.eventId}:${bucket}`,
          deepLink,
        });
      }
    }
  } catch (err) {
    console.warn(
      "[businessNotifyTriggers] fireOrderFinalizeNotifications failed (non-fatal):",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * #4931 F-5: the Host dashboard for a listing, by its kind. An experience or a
 * trip never opens the ticketed event screen; an RSVP opens its own dashboard.
 */
export function hostListingDeepLink(kind: string | null | undefined, eventId: string): string {
  switch (kind) {
    case "experience":
      return `mingla-business://experience/${eventId}`;
    case "trip":
      return `mingla-business://trip/${eventId}`;
    case "rsvp":
      return `mingla-business://rsvp/${eventId}`;
    default:
      return `mingla-business://event/${eventId}`;
  }
}

/** Roles told about a processed refund (unchanged from the Stripe webhook). */
export const ROLES_REFUND_PROCESSED = ["brand_owner", "finance_manager"];

/**
 * #4931 F-3: "Refund processed" for the brand's owner and finance, for Stripe
 * and Paystack alike. The copy, roles and key are today's Stripe ones
 * (`business.refund_processed:<refundId>`), so a replay adds no row. Never
 * throws.
 */
export async function fireRefundProcessedNotification(
  supabase: SupabaseClient,
  input: {
    brandId: string | null;
    orderId: string;
    refundId: string;
    amountCents: number;
    currency: string | null;
    /** Paystack: the brand comes from the order's listing (no session row). */
    brandFromOrder?: boolean;
  },
  deps: { notify: typeof notifyBrandRoles } = { notify: notifyBrandRoles },
): Promise<void> {
  if ((!input.brandId && !input.brandFromOrder) || !input.refundId) return;
  try {
    const { data: refundOrder } = await supabase
      .from("orders")
      .select("event_id, currency, events(title, event_type, brand_id)")
      .eq("id", input.orderId)
      .maybeSingle();
    const eventId = (refundOrder?.event_id as string | null) ?? null;
    const eventsJoin = refundOrder?.events as
      | { title?: string; event_type?: string; brand_id?: string | null }
      | Array<{ title?: string; event_type?: string; brand_id?: string | null }>
      | null
      | undefined;
    const eventRow = Array.isArray(eventsJoin) ? eventsJoin[0] : eventsJoin;
    const brandId = input.brandId ?? (input.brandFromOrder ? eventRow?.brand_id ?? null : null);
    if (!brandId) return;
    const eventTitle = eventRow?.title ?? "a recent order";
    const eventKind = eventRow?.event_type ?? null;
    const refundCurrency = (refundOrder?.currency as string | null) ?? input.currency;
    await deps.notify(supabase, {
      brandId,
      roles: ROLES_REFUND_PROCESSED,
      type: "business.refund_processed",
      ...say("business.refund_processed", "all", {
        amount: formatMoneyCents(input.amountCents, refundCurrency),
        event: eventTitle,
      }),
      data: {
        orderId: input.orderId,
        refundId: input.refundId,
        amountCents: input.amountCents,
        currency: refundCurrency,
        eventId,
        eventKind,
      },
      relatedId: input.orderId,
      relatedType: "order",
      idempotencyKey: `business.refund_processed:${input.refundId}`,
      deepLink: eventId ? hostListingDeepLink(eventKind, eventId) : `mingla-business://payments`,
    });
  } catch (err) {
    console.warn(
      "[businessNotifyTriggers] fireRefundProcessedNotification failed (non-fatal):",
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * #4931 F-3 / F-9: the host's sale notices for an order, read from the order
 * itself (brand, listing, totals, stored host net, ticket count). Used where
 * only the order id is known: Paystack, the reconcile cron and its 10-minute
 * backstop. A door sale (O2) and a free order notify nothing here. Never
 * throws; the idempotency keys make repeats harmless.
 */
export async function fireOrderNoticesForOrder(
  supabase: SupabaseClient,
  orderId: string,
  deps: { fire: typeof fireOrderFinalizeNotifications } = { fire: fireOrderFinalizeNotifications },
): Promise<boolean> {
  try {
    const { data: order, error } = await supabase
      .from("orders")
      .select(
        "id, event_id, total_cents, currency, pricing_breakdown, stripe_application_fee_amount_cents, door_payment_method, is_door_sale, events(brand_id)",
      )
      .eq("id", orderId)
      .maybeSingle();
    if (error || !order) {
      console.warn("[businessNotifyTriggers] order notices: order not found", orderId);
      return false;
    }
    if (order.door_payment_method !== null && order.door_payment_method !== undefined) return false;
    if (order.is_door_sale === true) return false;
    const totalCents = Number(order.total_cents ?? 0);
    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return false;
    const eventsJoin = order.events as
      | { brand_id?: string | null }
      | Array<{ brand_id?: string | null }>
      | null
      | undefined;
    const brandId = (Array.isArray(eventsJoin) ? eventsJoin[0]?.brand_id : eventsJoin?.brand_id) ?? null;
    if (!brandId || typeof order.event_id !== "string") return false;
    const { count: ticketCount } = await supabase
      .from("tickets")
      .select("id", { count: "exact", head: true })
      .eq("order_id", orderId);
    await deps.fire(supabase, {
      brandId,
      eventId: order.event_id,
      orderId,
      totalCents,
      hostNetCents: storedHostNetCents(
        totalCents,
        order.pricing_breakdown,
        order.stripe_application_fee_amount_cents,
      ) ?? undefined,
      currency: (order.currency as string | null) ?? null,
      qty: ticketCount ?? 0,
    });
    return true;
  } catch (err) {
    console.warn(
      "[businessNotifyTriggers] fireOrderNoticesForOrder failed (non-fatal):",
      err instanceof Error ? err.message : String(err),
    );
    return false;
  }
}
