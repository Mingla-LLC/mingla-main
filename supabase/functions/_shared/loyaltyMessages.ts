// #5022: loyalty messages in the normal notification route.
//
// The database writes them (loyalty_messages) and hands each one to the notification queue once, in
// the same save (loyalty_messages_queue). This is the one place the queue's reader, the dispatcher and
// the templates learn about them. No env reads. The words are the database's own.

import { APP_CTA_LABEL, MINGLA_APP_LINK_URL } from "./email/appLink.ts";
import { escapeHtml } from "./email/escape.ts";
import type { SenderIdentity } from "./email/senders.ts";
import { renderHeadline, renderPrimaryButton, renderShell } from "./email/shell.ts";
import { FALLBACK_FROM, FALLBACK_REPLY_TO } from "./formsSenders.ts";
import { signUnsubscribeToken } from "./marketingTokens.ts";

type Row = Record<string, unknown>;
// deno-lint-ignore no-explicit-any
type Admin = { rpc(name: string, args: Row): PromiseLike<{ data: unknown; error: any }> };

export const LOYALTY_GUEST_CATEGORIES = [
  "loyalty_stamp_added",
  "loyalty_points_added",
  "loyalty_reward_ready",
  "loyalty_reward_ending",
  "loyalty_cant_give",
  "loyalty_request_answered",
  "loyalty_points_taken_back",
  "loyalty_deal_worse",
  "loyalty_deal_worse_soon",
  "loyalty_closing",
  "loyalty_closing_30_days",
  "loyalty_closing_7_days",
  "loyalty_closing_cancelled",
  "loyalty_quiet_warning",
  "loyalty_paused",
  "loyalty_host_left",
] as const;
export const LOYALTY_HOST_CATEGORIES = [
  "business.loyalty_question",
  "business.loyalty_stopped_for_refusals",
  "business.loyalty_owed_nothing_on",
  "business.loyalty_brand_delete_waits",
] as const;
export const LOYALTY_CATEGORIES: readonly string[] = [...LOYALTY_GUEST_CATEGORIES, ...LOYALTY_HOST_CATEGORIES];
export const isLoyaltyCategory = (category: string): boolean => LOYALTY_CATEGORIES.includes(category);

/** A reminder to use a reward follows the rules for promotions. The rest are about something of theirs. */
export const LOYALTY_PROMO_CATEGORY = "loyalty_reward_ending";

/** About three hours of tries, so a mail or push provider that is down for a while loses nothing. */
export const LOYALTY_TRIES = 12;

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const GUEST_LINK = new RegExp(`^mingla://profile\\?loyalty=(${ID})$`);
const HOST_LINK = new RegExp(`^mingla-business://brand/(${ID})/loyalty$`);

/** Only the guest's own card, or the host's loyalty page, and the one the message names. */
export function loyaltyDeepLinkValid(category: string, link: string | null | undefined, payload: Row): boolean {
  const host = category.startsWith("business.");
  const id = (host ? HOST_LINK : GUEST_LINK).exec(link ?? "")?.[1];
  return !!id && id === payload[host ? "brand_id" : "card_id"];
}

/** Ids only. The words stay with Mingla. */
export const LOYALTY_SAFE_KEYS = ["cardId", "brandId", "rewardId"];

/** Kept for sending, never in the saved notification. */
export const LOYALTY_SENDING_KEYS = ["private_body", "hide_host_name", "also_email", "push", "loyalty_message_id", "written_at", "deep_link"];

/** The host's loyalty page, or the app. */
export function loyaltyEmailCta(category: string, payload: Row): { label: string; url: string; note: string } | null {
  if (!isLoyaltyCategory(category)) return null;
  return {
    label: APP_CTA_LABEL,
    url: category.startsWith("business.") ? `https://host.usemingla.com/brand/${payload.brand_id}/loyalty` : MINGLA_APP_LINK_URL,
    note: "",
  };
}

/** Puts what is due in the queue. Never throws: other messages don't wait for this. */
export async function queueLoyaltyMessages(admin: Admin): Promise<void> {
  try {
    const { error } = await admin.rpc("loyalty_messages_queue", {});
    // Before 20290415000000 there is nothing to queue.
    if (error && error.code !== "PGRST202") throw new Error(String(error.code ?? "failed"));
  } catch (error) {
    console.error("[loyaltyMessages] not queued", error instanceof Error ? error.message : "threw");
  }
}

/** Asked before every try. Throws when it can't be read, so nothing goes on a guess. */
export async function loyaltyMessageCheck(admin: Admin, row: Row): Promise<"yes" | "private" | "no"> {
  if (!isLoyaltyCategory(String(row.category_key))) return "yes";
  const { data, error } = await admin.rpc("loyalty_message_check", {
    p_message_id: (row.payload as Row | null)?.loyalty_message_id ?? null,
    p_user_id: row.user_id ?? null,
  });
  if (error || (data !== "yes" && data !== "private" && data !== "no")) throw new Error("loyalty_message_unreadable");
  return data;
}

const SITE = "https://usemingla.com";
const NINETY_DAYS_S = 90 * 24 * 60 * 60;

/** The unsubscribe link's token for a promotion's email, the same at every try. */
export function loyaltyUnsubscribeToken(row: Row, email: string | null): Promise<string> | null {
  if (row.category_key !== LOYALTY_PROMO_CATEGORY || !email) return null;
  const written = Number((row.payload as Row | null)?.written_at);
  if (!Number.isSafeInteger(written)) throw new Error("loyalty_message_undated");
  return signUnsubscribeToken({ campaign_id: "form:loyalty-reward-ending", recipient_email: email, brand_id: null, exp: written + NINETY_DAYS_S });
}

/** A promotion's email: Mingla's frame, one button, and a way to stop them. */
export function loyaltyPromoEmail(title: string, body: string, token: string): {
  rendered: { subject: string; html: string; text: string; from: SenderIdentity };
  replyTo: string;
  headers: Record<string, string>;
} {
  const unsubscribeUrl = `${SITE}/unsubscribe?token=${encodeURIComponent(token)}`;
  const html = renderShell({
    preheader: body.slice(0, 140),
    bodyHtml: [
      renderHeadline(title),
      `<p style="margin:0 0 16px 0;font-family:Geist,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.55;color:#3F3D39;">${escapeHtml(body)}</p>`,
      `<p style="margin:24px 0 0 0;">${renderPrimaryButton(APP_CTA_LABEL, MINGLA_APP_LINK_URL)}</p>`,
    ].join(""),
    supportEmail: "support@usemingla.com",
    footerAddress: "700 Corporate Center Dr, Raleigh, NC 27607, USA", // as followByEmailBodies.ts
    unsubscribeUrl,
  });
  return {
    rendered: {
      subject: title,
      html,
      text: [body, `${APP_CTA_LABEL}: ${MINGLA_APP_LINK_URL}`, `Unsubscribe: ${unsubscribeUrl}`].join("\n\n"),
      from: { name: "Mingla", address: FALLBACK_FROM },
    },
    replyTo: FALLBACK_REPLY_TO,
    headers: {
      "List-Unsubscribe": `<${SITE}/api/unsubscribe/one-click?token=${encodeURIComponent(token)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
