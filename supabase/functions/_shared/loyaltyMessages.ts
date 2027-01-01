// #5022: loyalty messages in the normal notification route.
//
// The database writes them (loyalty_messages) and hands each one to the notification queue once, in
// the same save (loyalty_messages_queue). They are sent by a run of their own, never in the other messages'
// queue. This is the one place the queue's reader, the dispatcher and the templates learn about them. No
// env reads. The words are the database's own.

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

/** Written on the email's delivery when the provider won't take it. loyalty_messages_watch counts these. */
export const LOYALTY_EMAIL_REFUSED = "loyalty_email_refused";

/** A reminder to use a reward follows the rules for promotions. The rest are about something of theirs. */
export const LOYALTY_PROMO_CATEGORY = "loyalty_reward_ending";

/** Two minutes after the first failed try, then twice as long each time, up to an hour. It is tried until the
 *  database gives it up, two days after it was due, so a provider that is down for hours loses nothing. */
export const loyaltyRetryMs = (attempts: number): number => Math.min(60 * 60_000, 60_000 * 2 ** attempts);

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

/** Loyalty messages that are due, taken by this run, and whether more are. With a limit of 0 none are taken. */
export async function takeLoyaltyMessages(admin: Admin, limit: number): Promise<{ rows: Row[]; more: boolean }> {
  const { data, error } = await admin.rpc("loyalty_messages_queue", { p_limit: limit });
  // Before 20290415000000 there is nothing to take.
  if (error?.code === "PGRST202") return { rows: [], more: false };
  const taken = data as { rows?: unknown; more?: unknown } | null;
  if (error || !Array.isArray(taken?.rows)) throw new Error(`loyalty_messages_unreadable ${error?.code ?? ""}`.trim());
  return { rows: taken.rows as Row[], more: taken.more === true };
}

/** Asked before every try: whether it may still go, and what it says today. Throws when that can't be read, so nothing goes on a guess. */
export async function loyaltyMessageCheck(admin: Admin, row: Row): Promise<{ body?: string; hide_host_name?: true } | null> {
  if (!isLoyaltyCategory(String(row.category_key))) return {};
  const { data, error } = await admin.rpc("loyalty_message_check", {
    p_message_id: (row.payload as Row | null)?.loyalty_message_id ?? null,
    p_user_id: row.user_id ?? null,
  });
  const now = data as { go?: unknown; private?: unknown; body?: unknown } | null;
  if (!error && now?.go === false) return null;
  if (error || now?.go !== true || typeof now.body !== "string" || !now.body || typeof now.private !== "boolean") throw new Error("loyalty_message_unreadable");
  return { body: now.body, ...(now.private ? { hide_host_name: true } : {}) };
}

const SITE = "https://usemingla.com";
const NINETY_DAYS_S = 90 * 24 * 60 * 60;

/** The unsubscribe link's token for a promotion's email, the same at every try. Without one the email is not
 *  sent and waits for the next try; the bell and the push don't need it. */
export async function loyaltyUnsubscribeToken(row: Row, email: string | null): Promise<string | null> {
  if (row.category_key !== LOYALTY_PROMO_CATEGORY || !email) return null;
  try {
    const written = Number((row.payload as Row | null)?.written_at);
    if (!Number.isSafeInteger(written)) throw new Error("loyalty_message_undated");
    return await signUnsubscribeToken({ campaign_id: "form:loyalty-reward-ending", recipient_email: email, brand_id: null, exp: written + NINETY_DAYS_S });
  } catch (error) {
    console.error("[loyaltyMessages] no unsubscribe link, so no email yet", error instanceof Error ? error.message : "threw");
    return null;
  }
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
