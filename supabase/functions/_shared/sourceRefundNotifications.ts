import { toldRefundStuck } from "./hostMoments.ts";
import {
  deriveSourceRefundAttentionToken,
  hashSourceRefundAttentionToken,
  readSourceRefundAttentionKeyRing,
} from "./sourceRefundAttentionToken.ts";
import {
  normalizeSourceRefundRecipient,
  readSourceRefundRecipientKeys,
  sourceRefundRecipientFingerprint,
} from "./sourceRefundNotificationRecipient.ts";

type Channel = "inapp" | "push" | "email" | "sms";
type Audience = "buyer" | "brand" | "ops";
export const SOURCE_REFUND_TEMPLATE_REVISION = 1;
export const SOURCE_REFUND_SENDER_PROFILE_KEY = "transactional_system_v1";

export interface SourceRefundOutboxRow {
  category_key: string;
  idempotency_key: string;
  brand_id: string;
  payload: Record<string, unknown>;
  user_id: string | null;
  contact: null;
  channel: Channel;
  notification_group_key: string;
  contract_version: 9;
  attention_generation: number;
  source_refund_event_id: number;
  status: "pending";
  next_attempt_at: string;
  brand_name_snapshot: string;
  recipient?: string | null;
  audience: Audience;
}

function cleanContact(
  channel: "email" | "sms",
  value?: string | null,
): string | null {
  if (!value) return null;
  try {
    return normalizeSourceRefundRecipient(channel, value);
  } catch {
    return null;
  }
}

export function buildSourceRefundRecipientRows(input: {
  categoryKey: string;
  idempotencyPrefix: string;
  brandId: string;
  payload: Record<string, unknown>;
  userId?: string | null;
  email?: string | null;
  phone?: string | null;
  audience: Audience;
  generation: number;
  eventId: number;
  brandName: string;
}): SourceRefundOutboxRow[] {
  const email = cleanContact("email", input.email);
  const phone = cleanContact("sms", input.phone);
  const group = `source_refund:${
    String(input.payload.source_refund_id)
  }:${input.generation}`;
  const common = {
    category_key: input.categoryKey,
    brand_id: input.brandId,
    payload: { ...input.payload, audience: input.audience },
    contact: null as null,
    notification_group_key: group,
    contract_version: 9 as const,
    attention_generation: input.generation,
    source_refund_event_id: input.eventId,
    status: "pending" as const,
    next_attempt_at: new Date().toISOString(),
    brand_name_snapshot: input.brandName,
    audience: input.audience,
  };
  return [
    ...(input.userId
      ? (["inapp", "push"] as const).map((channel) => ({
        ...common,
        channel,
        user_id: input.userId!,
        recipient: null,
        idempotency_key:
          `${input.idempotencyPrefix}:${input.audience}:${channel}:${input.userId}`,
      }))
      : []),
    ...(email
      ? [{
        ...common,
        channel: "email" as const,
        user_id: null,
        recipient: email,
        idempotency_key:
          `${input.idempotencyPrefix}:${input.audience}:email:contact`,
      }]
      : []),
    ...(phone
      ? [{
        ...common,
        channel: "sms" as const,
        user_id: null,
        recipient: phone,
        idempotency_key:
          `${input.idempotencyPrefix}:${input.audience}:sms:contact`,
      }]
      : []),
  ];
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function jcs(value: unknown): string {
  if (
    value === null || typeof value === "boolean" || typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("source_refund_payload_not_canonical");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => jcs(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${
      Object.keys(record).sort().map((key) => {
        if (record[key] === undefined) {
          throw new Error("source_refund_payload_not_canonical");
        }
        return `${JSON.stringify(key)}:${jcs(record[key])}`;
      }).join(",")
    }}`;
  }
  throw new Error("source_refund_payload_not_canonical");
}

export async function sourceRefundPayloadFingerprint(input: {
  payload: Record<string, unknown>;
  category: string;
  audience: Audience;
  channel: Channel;
  serializerVersion: number;
}): Promise<string> {
  return await sha256Hex(jcs({
    audience: input.audience,
    category: input.category,
    channel: input.channel,
    payload: input.payload,
    senderProfileKey: SOURCE_REFUND_SENDER_PROFILE_KEY,
    serializerVersion: input.serializerVersion,
    templateRevision: SOURCE_REFUND_TEMPLATE_REVISION,
  }));
}

// What the buyer and the brand are told about a refund in a given state.
//
// A ticket checkout refunded because the ticket could not be confirmed (the
// `late_payment_no_value` kind) gets its own wording: the buyer paid, got no
// ticket, and the generic "Your refund has been processed" never says why. It
// only says "in full" when the refund really is the whole charge.
export function sourceRefundNoticeCopy(input: {
  state: string;
  amountLabel: string;
  sourceLabel: string;
  sourceType?: string | null;
  refundKind?: string | null;
  fullRefund?: boolean;
  noticeCode?: string | null;
}): { buyer: string; brand: string } {
  const amount = input.amountLabel;
  if (
    input.sourceType === "venue_menu_order" &&
    input.refundKind === "late_payment_no_value" &&
    (input.state === "processed" || input.state === "queued" ||
      input.state === "provider_pending")
  ) {
    // #4490: the tab was settled at the venue before the phone payment
    // landed, so the payment bought nothing and is refunded in full.
    const done = input.state === "processed";
    // #5022: or the order, or a round on the bill, was cancelled before then.
    const cancelled = input.noticeCode === "order_cancelled"
      ? { buyer: "Your order was", brand: "An order was" }
      : input.noticeCode === "bill_changed"
      ? { buyer: "A round on your bill was", brand: "A round on a tab's bill was" }
      : null;
    if (cancelled) {
      return {
        buyer: `${cancelled.buyer} cancelled before your payment arrived, so ${
          done
            ? `your ${amount} has been refunded in full.`
            : `we're refunding your ${amount} in full.`
        }`,
        brand: `${input.sourceLabel}: ${cancelled.brand} cancelled before the guest's payment arrived, so their ${amount} ${
          done ? "has been" : "is being"
        } refunded in full.`,
      };
    }
    return {
      buyer: done
        ? `Your tab was already settled at the venue, so your phone payment of ${amount} has been refunded in full.`
        : `Your tab was already settled at the venue, so we're refunding your phone payment of ${amount} in full.`,
      brand: `${input.sourceLabel}: ${
        done
          ? `A tab was already settled at the venue when the guest's phone payment arrived, so their ${amount} has been refunded in full.`
          : `A tab was already settled at the venue when the guest's phone payment arrived, so their ${amount} is being refunded in full.`
      }`,
    };
  }
  if (
    input.sourceType === "ticket_checkout_session" &&
    input.refundKind === "late_payment_no_value" &&
    input.noticeCode === "sale_unavailable" &&
    (input.state === "processed" || input.state === "queued" ||
      input.state === "provider_pending")
  ) {
    // The payment was confirmed, but by then the tickets could no longer be
    // sold (sold out, or the sale closed or changed), so the refund stands.
    const full = input.fullRefund === true;
    const buyerPayment = full
      ? `your payment of ${amount}`
      : `${amount} of your payment`;
    const brandPayment = full
      ? `the buyer's payment of ${amount}`
      : `${amount} of the buyer's payment`;
    const inFull = full ? " in full" : "";
    const done = input.state === "processed";
    return {
      buyer: done
        ? `Tickets were no longer available by the time we confirmed your payment, so ${buyerPayment} has been refunded${inFull}.`
        : `Tickets were no longer available by the time we confirmed your payment, so we're refunding ${buyerPayment}${inFull}.`,
      brand: `${input.sourceLabel}: ${
        done
          ? `Tickets were no longer available when a payment was confirmed, so ${brandPayment} has been refunded${inFull}.`
          : `Tickets were no longer available when a payment was confirmed, so ${brandPayment} is being refunded${inFull}.`
      }`,
    };
  }
  if (
    input.sourceType === "ticket_checkout_session" &&
    input.refundKind === "late_payment_no_value"
  ) {
    const full = input.fullRefund === true;
    const buyerPayment = full
      ? `your payment of ${amount}`
      : `${amount} of your payment`;
    const brandPayment = full
      ? `the buyer's payment of ${amount}`
      : `${amount} of the buyer's payment`;
    const inFull = full ? " in full" : "";
    let buyer: string;
    let brand: string;
    switch (input.state) {
      case "processed":
        buyer =
          `We couldn't confirm your ticket, so ${buyerPayment} has been refunded${inFull}.`;
        brand =
          `A ticket couldn't be confirmed, so ${brandPayment} has been refunded${inFull}.`;
        break;
      case "needs_attention":
        buyer =
          `We couldn't confirm your ticket. Action is needed to continue your ${amount} refund.`;
        brand =
          `A ticket couldn't be confirmed. Action is needed to continue the buyer's ${amount} refund.`;
        break;
      case "failed_retryable":
        buyer =
          `We couldn't confirm your ticket. Your ${amount} refund is delayed. We're retrying it.`;
        brand =
          `A ticket couldn't be confirmed. The buyer's ${amount} refund is delayed and is being retried.`;
        break;
      case "failed_terminal":
        buyer =
          `We couldn't confirm your ticket. Your ${amount} refund needs support review.`;
        brand =
          `A ticket couldn't be confirmed. The buyer's ${amount} refund needs support review.`;
        break;
      default:
        buyer =
          `We couldn't confirm your ticket, so we're refunding ${buyerPayment}${inFull}.`;
        brand =
          `A ticket couldn't be confirmed, so ${brandPayment} is being refunded${inFull}.`;
    }
    return { buyer, brand: `${input.sourceLabel}: ${brand}` };
  }
  const stateCopy: Record<string, string> = {
    provider_pending: `Your ${amount} refund is processing.`,
    needs_attention: `Action is needed to continue your ${amount} refund.`,
    processed: `Your ${amount} refund has been processed.`,
    failed_retryable: `Your ${amount} refund is delayed. We’re retrying it.`,
    failed_terminal: `Your ${amount} refund needs support review.`,
  };
  const buyer = stateCopy[input.state] ??
    `Your ${amount} refund is processing.`;
  return { buyer, brand: `${input.sourceLabel}: ${buyer}` };
}

// deno-lint-ignore no-explicit-any
export async function enqueueSourceRefundNotifications(client: any, input: {
  refundId: string;
  state: string;
  eventId: number;
  attentionGeneration: number;
  buyerUserId?: string | null;
  buyerEmail?: string | null;
  buyerPhone?: string | null;
  brandId: string;
  amountLabel: string;
  sourceLabel: string;
  sourceType?: string | null;
  refundKind?: string | null;
  fullRefund?: boolean;
  noticeCode?: string | null;
}): Promise<void> {
  if (!Number.isSafeInteger(input.eventId) || input.eventId < 1) {
    throw new Error("source_refund_notification_event_missing");
  }
  const copy = sourceRefundNoticeCopy(input);
  const { data: brand } = await client.from("brands")
    .select("name,contact_email,contact_phone")
    .eq("id", input.brandId).maybeSingle();
  const brandName = typeof brand?.name === "string" && brand.name.trim()
    ? brand.name.trim()
    : "Mingla";

  if (input.state === "needs_attention") {
    const tokenKeys = readSourceRefundAttentionKeyRing();
    const rawToken = await deriveSourceRefundAttentionToken({
      refundId: input.refundId,
      generation: input.attentionGeneration,
      key: tokenKeys.current,
    });
    const tokenHash = await hashSourceRefundAttentionToken(rawToken);
    const { data: prepared, error } = await client.rpc(
      "prepare_source_refund_attention_delivery",
      {
        p_refund_id: input.refundId,
        p_attention_generation: input.attentionGeneration,
        p_attention_token_hash: tokenHash,
        p_now: new Date().toISOString(),
      },
    );
    if (error || prepared?.deliverable !== true) {
      throw new Error("source_refund_attention_prepare_failed");
    }
  }

  const buyerPayload = {
    message: copy.buyer,
    amount: input.amountLabel,
    state: input.state,
    source_refund_id: input.refundId,
  };
  const prefix =
    `source_refund:${input.refundId}:${input.attentionGeneration}:${input.eventId}`;
  const rows = buildSourceRefundRecipientRows({
    categoryKey: "source_refund_buyer_state",
    idempotencyPrefix: prefix,
    brandId: input.brandId,
    payload: buyerPayload,
    userId: input.buyerUserId,
    email: input.buyerEmail,
    phone: input.buyerPhone,
    audience: "buyer",
    generation: input.attentionGeneration,
    eventId: input.eventId,
    brandName,
  });

  // #5022: only the guest can answer this. The venue hears if it does not go through.
  const guestOnly = input.sourceType === "venue_menu_order" &&
    input.state === "needs_attention";
  const { data: teamRows, error: teamError } = guestOnly ? { data: [], error: null } : await client
    .from("brand_team_members")
    .select("user_id,role")
    .eq("brand_id", input.brandId)
    .is("removed_at", null)
    .not("accepted_at", "is", null)
    .in("role", ["brand_owner", "brand_admin", "finance_manager"]);
  if (teamError) throw new Error("source_refund_brand_team_lookup_failed");
  const brandPayload = {
    message: copy.brand,
    operation_id: input.refundId,
    source_refund_id: input.refundId,
    amount: input.amountLabel,
    state: input.state,
  };
  const teamIds = Array.from(
    new Set(
      // deno-lint-ignore no-explicit-any
      (teamRows ?? []).map((row: any) => String(row.user_id)).filter(Boolean),
    ),
  ) as string[];
  for (const userId of teamIds) {
    if (await toldRefundStuck(client, input, userId)) continue;
    rows.push(...buildSourceRefundRecipientRows({
      categoryKey: "source_refund_brand_state",
      idempotencyPrefix: prefix,
      brandId: input.brandId,
      payload: brandPayload,
      userId,
      audience: "brand",
      generation: input.attentionGeneration,
      eventId: input.eventId,
      brandName,
    }));
  }
  if (!guestOnly) rows.push(...buildSourceRefundRecipientRows({
    categoryKey: "source_refund_brand_state",
    idempotencyPrefix: prefix,
    brandId: input.brandId,
    payload: brandPayload,
    email: brand?.contact_email ?? null,
    phone: brand?.contact_phone ?? null,
    audience: "brand",
    generation: input.attentionGeneration,
    eventId: input.eventId,
    brandName,
  }));

  const recipientKeys = readSourceRefundRecipientKeys();
  for (const row of rows) {
    const { recipient, audience, ...persisted } = row;
    const { data: outbox, error: outboxError } = await client
      .from("notification_outbox")
      .upsert(persisted, {
        onConflict: "idempotency_key",
        ignoreDuplicates: false,
      })
      .select("id")
      .single();
    if (outboxError || !outbox?.id) {
      throw new Error("source_refund_notification_enqueue_failed");
    }
    const recipientFingerprint = recipient &&
        (row.channel === "email" || row.channel === "sms")
      ? await sourceRefundRecipientFingerprint({
        key: recipientKeys.current,
        channel: row.channel,
        recipient,
      })
      : null;
    const payloadFingerprint = await sourceRefundPayloadFingerprint({
      payload: persisted.payload,
      category: persisted.category_key,
      audience,
      channel: persisted.channel,
      serializerVersion: 9,
    });
    const { error: deliveryError } = await client.from(
      "source_refund_notification_deliveries",
    ).upsert({
      refund_id: input.refundId,
      source_refund_event_id: input.eventId,
      outbox_id: outbox.id,
      attention_generation: input.attentionGeneration,
      audience,
      channel: row.channel,
      recipient_revision: 0,
      recipient_key_id: recipientFingerprint ? recipientKeys.current.kid : null,
      recipient_fingerprint: recipientFingerprint,
      payload_fingerprint: payloadFingerprint,
      serializer_version: 9,
      idempotency_key: row.idempotency_key,
      status: "queued",
      next_attempt_at: new Date().toISOString(),
    }, { onConflict: "outbox_id", ignoreDuplicates: true });
    if (deliveryError) {
      throw new Error("source_refund_notification_delivery_enqueue_failed");
    }
  }
}
