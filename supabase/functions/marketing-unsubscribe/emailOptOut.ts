// #4809 — the email unsubscribe. Kept out of index.ts so it can be exercised
// with a fake service client (same shape as smsOptOut.ts).
//
// Supabase serves an edge function's GET response as text/plain, so the HTML
// confirmation page built here used to show as raw code. The page now lives in
// mingla-marketing at usemingla.com/unsubscribe/email/<token>. This function:
//   - GET:  redirects to that page. It never opts out on GET: mail scanners
//           and link previews fetch links.
//   - POST: does the opt-out and answers JSON. A POST comes from the page's
//           one button, or from a mail client's RFC 8058 one-click
//           (`List-Unsubscribe=One-Click` form body), which opts out at brand
//           scope. Global scope only with `?scope=global` or a JSON body
//           {"scope":"global"}.
import { ticketCorsHeaders } from "../_shared/ticketCheckout.ts";
import { verifyUnsubscribeToken } from "../_shared/marketingTokens.ts";

/** Where the human page for an email unsubscribe token lives. */
export const EMAIL_OPT_OUT_PAGE = "https://usemingla.com/unsubscribe/email";

const MESSAGE_ALL_PREFIX = "unfinished-message:";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** #4962 — the ledger id of a host "Message all" token's campaign ("unfinished-message:<id>"), else null. */
export function messageAllLedgerId(campaignId: string): string | null {
  if (!campaignId.startsWith(MESSAGE_ALL_PREFIX)) return null;
  const id = campaignId.slice(MESSAGE_ALL_PREFIX.length);
  return UUID_RE.test(id) ? id : null;
}

export type EmailOptOutResult =
  | { ok: true; scope: "brand" | "global"; brandName: string | null }
  | { ok: false; error: "link_invalid" | "server" | "unavailable" };

function isUniqueViolation(err: { code?: string; message?: string }): boolean {
  if (err.code === "23505") return true;
  const m = err.message ?? "";
  return m.includes("duplicate key") || m.includes("unique constraint");
}

function json(body: EmailOptOutResult, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...ticketCorsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

// In-process 5-min brand-name cache. Module-scope so it survives across
// requests within the same edge-function isolate. Cold-start clears it.
const BRAND_NAME_CACHE = new Map<string, { name: string; expiresAt: number }>();
const BRAND_NAME_TTL_MS = 5 * 60 * 1000;

async function readScope(req: Request): Promise<"brand" | "global"> {
  if (new URL(req.url).searchParams.get("scope") === "global") return "global";
  try {
    const raw = await req.text();
    // A mail client's one-click body is `List-Unsubscribe=One-Click`: not JSON,
    // so it stays brand scope.
    const parsed = JSON.parse(raw) as { scope?: unknown } | null;
    if (parsed !== null && typeof parsed === "object" && parsed.scope === "global") {
      return "global";
    }
  } catch (_err) {
    // empty or non-JSON body: brand scope
  }
  return "brand";
}

export async function handleEmailOptOut(
  req: Request,
  // deno-lint-ignore no-explicit-any
  admin: any,
  token: string,
  now: () => number = Date.now,
): Promise<Response> {
  if (req.method !== "POST") {
    return new Response(null, {
      status: 302,
      headers: {
        Location: `${EMAIL_OPT_OUT_PAGE}/${encodeURIComponent(token)}`,
        "Cache-Control": "no-store",
      },
    });
  }

  let payload: Awaited<ReturnType<typeof verifyUnsubscribeToken>>;
  try {
    payload = await verifyUnsubscribeToken(token);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (reason.startsWith("unsubscribe_token_secret_missing") ||
        reason.startsWith("marketing_token_secret_missing_or_weak")) {
      console.error("[marketing-unsubscribe]", reason);
      return json({ ok: false, error: "unavailable" }, 503);
    }
    return json({ ok: false, error: "link_invalid" }, 400);
  }

  // #4452: a platform token (Mingla's own form follow-ups, brand_id null) is
  // honoured by self-serve-unsubscribe, never here: this endpoint writes
  // brand-scoped rows, so it accepts only a token bound to a brand.
  if (payload.brand_id === null) {
    return json({ ok: false, error: "link_invalid" }, 400);
  }
  const brandId = payload.brand_id;
  const scope = await readScope(req);

  const insertRow: Record<string, unknown> = {
    contact_email: payload.recipient_email,
    channel: "email",
    scope,
    reason: "one_click_unsubscribe_link",
  };
  if (scope === "brand") insertRow.brand_id = brandId;

  // The partial unique index cannot be targeted by upsert(), so INSERT and
  // tolerate the conflict (23505): a second tap is idempotent.
  const { error: insertErr } = await admin
    .from("marketing_unsubscribes")
    .insert(insertRow);
  if (insertErr && !isUniqueViolation(insertErr)) {
    console.error("[marketing-unsubscribe] insert failed", insertErr.message);
    return json({ ok: false, error: "server" }, 500);
  }

  // Only the campaign+recipient pair from the signed payload; never widen.
  const messageAllLedger = messageAllLedgerId(payload.campaign_id);
  if (messageAllLedger !== null) {
    // #4962 — a host "Message all" email: its row holds no contact (D6-B), so it is found through
    // the signed ledger id. The opt-out above already stands; this only marks the row so the
    // brand's unsubscribe rate counts it. A failure is logged, never shown to the guest.
    const { error: rowErr } = await admin.rpc("mkt_unfinished_message_unsubscribed_v1", {
      p_ledger_id: messageAllLedger,
    });
    if (rowErr) console.error("[marketing-unsubscribe] message-all row update failed", rowErr.message);
  } else {
    await admin
      .from("marketing_messages")
      .update({ status: "unsubscribed" })
      .eq("campaign_id", payload.campaign_id)
      .eq("recipient_email", payload.recipient_email);
  }

  let brandName: string | null = null;
  if (scope === "brand") {
    const cached = BRAND_NAME_CACHE.get(brandId);
    const t = now();
    if (cached !== undefined && cached.expiresAt > t) {
      brandName = cached.name;
    } else {
      const { data: brandRow } = await admin
        .from("brands")
        .select("name")
        .eq("id", brandId)
        .maybeSingle();
      const name = (brandRow as { name?: string } | null)?.name;
      if (typeof name === "string" && name.trim() !== "") {
        brandName = name;
        BRAND_NAME_CACHE.set(brandId, { name, expiresAt: t + BRAND_NAME_TTL_MS });
      }
    }
  }
  return json({ ok: true, scope, brandName }, 200);
}
