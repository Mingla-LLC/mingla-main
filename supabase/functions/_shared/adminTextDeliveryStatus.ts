// #4959 Admin texts (spec §6.4) — a provider's delivery report, applied to admin_text_recipient_deliveries.
//
// twilio-message-status and termii-delivery-status call this after their own updates (additive; nothing they did
// before changes). Matched by provider_message_id. Only a real "delivered" report makes a row delivered: Termii's
// "Message Sent" is not a delivery, so a Nigerian text with no final report stays accepted and Admin shows it as
// "Not confirmed" (R4). A late report never un-delivers a row, and a failure never overwrites a delivery.

// deno-lint-ignore no-explicit-any
type Db = any;

export interface AdminTextReport {
  providerMessageId: string;
  /** The provider said the handset has it. */
  delivered: boolean;
  /** The provider said it will never arrive. */
  failed: boolean;
  /** The reason written on a failed row (e.g. twilio_30007, termii_DND Active). */
  reason?: string | null;
  /** The recipient opted out at the network (Twilio 21610): the row reads recipient_opted_out. */
  optedOut?: boolean;
}

export async function applyAdminTextReport(db: Db, report: AdminTextReport): Promise<number> {
  // Additive to the webhooks: a failure here is logged and never changes what the webhook answers.
  try {
    return await applyReport(db, report);
  } catch (error) {
    console.warn("[admin-text-report] reconcile skipped:", error instanceof Error ? error.message : String(error));
    return 0;
  }
}

async function applyReport(db: Db, report: AdminTextReport): Promise<number> {
  const id = report.providerMessageId.trim();
  if (!id || (!report.delivered && !report.failed)) return 0;
  const now = new Date().toISOString();
  const patch = report.delivered
    ? { status: "delivered", delivered_at: now, failed_reason: null, updated_at: now }
    : {
      status: "failed",
      failed_reason: report.optedOut ? "recipient_opted_out" : String(report.reason ?? "provider_failed").slice(0, 300),
      updated_at: now,
    };
  const { data, error } = await db.from("admin_text_recipient_deliveries")
    .update(patch)
    .eq("provider_message_id", id)
    .eq("status", "accepted")
    .select("id,recipient_phone");
  if (error) {
    console.warn("[admin-text-report] admin_text_recipient_deliveries reconcile note:", error.message);
    return 0;
  }
  const rows = (data ?? []) as Array<{ recipient_phone?: string | null }>;
  if (report.optedOut) {
    for (const row of rows) {
      const phone = row.recipient_phone;
      if (!phone) continue;
      const { data: existing } = await db.from("channel_suppressions")
        .select("id").eq("contact", phone).eq("channel", "sms").eq("scope", "marketing").is("brand_id", null).maybeSingle();
      if (existing) continue;
      const { error: suppressError } = await db.from("channel_suppressions").insert({
        contact: phone,
        channel: "sms",
        scope: "marketing",
        reason: "stop_keyword",
      });
      if (suppressError) console.warn("[admin-text-report] suppression note:", suppressError.message);
    }
  }
  return rows.length;
}

/** Termii's report → our ledger: only DELIVERED is a delivery; Message Sent / Sent is not (R4). */
export function termiiAdminTextReport(messageId: string, statusRaw: string): AdminTextReport {
  const s = statusRaw.trim().toLowerCase();
  const delivered = s === "delivered";
  const suppress = s.includes("dnd") || s.includes("reject") || s.includes("blacklist") || s.includes("opt out") || s.includes("opt-out");
  const failed = !delivered && (suppress || ["expired", "failed", "undelivered", "undeliverable"].includes(s));
  // A DND / opt-out report reads recipient_opted_out; termii-delivery-status itself writes the suppression.
  return { providerMessageId: messageId, delivered, failed, reason: suppress ? "recipient_opted_out" : `termii_${statusRaw.trim()}`, optedOut: false };
}

/** Twilio's status callback → our ledger. 21610 means the person replied STOP. */
export function twilioAdminTextReport(messageSid: string, status: string, errorCode: string, errorMessage: string | null): AdminTextReport {
  const delivered = status === "delivered";
  const failed = status === "failed" || status === "undelivered";
  return {
    providerMessageId: messageSid,
    delivered,
    failed,
    reason: errorCode ? `twilio_${errorCode}` : errorMessage ?? status,
    optedOut: failed && errorCode === "21610",
  };
}
