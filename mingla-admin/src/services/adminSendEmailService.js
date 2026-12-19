// The admin-send-email Edge Function client: signed-in headers (refreshed near
// expiry), one refresh + retry on 401, then a SessionExpiredError the page
// turns into "Sign in again". Moved out of pages/EmailPage.jsx by #4383 so the
// Communications Overview can cancel a scheduled email through the same path.
import { supabase, SESSION_EXPIRED_MESSAGE } from "../lib/supabase";

export class SessionExpiredError extends Error {
  constructor(message = SESSION_EXPIRED_MESSAGE) {
    super(message);
    this.name = "SessionExpiredError";
    this.status = 401;
  }
}

const SUPABASE_BASE = import.meta.env.VITE_SUPABASE_URL || "";
const EDGE_FUNCTION_URL = SUPABASE_BASE ? `${SUPABASE_BASE}/functions/v1/admin-send-email` : "";

async function getAuthHeaders() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new SessionExpiredError();
  // #3720 / #3512 — pre-refresh near expiry (same buffer as invokeWithRefresh).
  if (session.expires_at) {
    const timeLeft = session.expires_at * 1000 - Date.now();
    if (timeLeft < 60_000) {
      try {
        await supabase.auth.refreshSession();
      } catch {
        // Fall through; the request may still succeed with the current token.
      }
      const { data: { session: refreshed } } = await supabase.auth.getSession();
      if (!refreshed?.access_token) throw new SessionExpiredError();
      return {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${refreshed.access_token}`,
      };
    }
  }
  return {
    "Content-Type": "application/json",
    "Authorization": `Bearer ${session.access_token}`,
  };
}

export async function callEdgeFunction(payload, { retried = false } = {}) {
  const headers = await getAuthHeaders();
  const response = await fetch(EDGE_FUNCTION_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Server error (HTTP ${response.status})`);
  }
  if (!response.ok) {
    if (result.code === "NO_PROVIDER") return { _noProvider: true };
    // #3720 bug 10 — one refresh + retry on 401, then force re-sign-in.
    if (response.status === 401 && !retried) {
      try {
        await supabase.auth.refreshSession();
      } catch {
        throw new SessionExpiredError();
      }
      return callEdgeFunction(payload, { retried: true });
    }
    if (response.status === 401) throw new SessionExpiredError();
    // #4383: keep the server's code so the screen can say what it means.
    const error = new Error(result.error || `HTTP ${response.status}`);
    if (typeof result.code === "string") error.code = result.code;
    // #4847 E6: the server's own sentence for the person, when it sends one.
    if (typeof result.message === "string") error.words = result.message;
    error.status = response.status;
    throw error;
  }
  return result;
}

// #4419 — the Emails tab, one email's page, and a test to yourself. Thin
// wrappers so the screens keep the 401 refresh and SessionExpiredError.
export function listCampaigns({ filter = "all", query = "", page = 0 } = {}) {
  return callEdgeFunction({ action: "list_campaigns", filter, query, page });
}

// #4959 Admin texts: the Emails tab with its All · Email · Text filter, one text's page, and the Text opt-outs.
export function listMessages({ filter = "all", query = "", page = 0, channel = "all" } = {}) {
  return callEdgeFunction({ action: "list_messages", filter, query, page, channel });
}

export function getTextCampaignDetail(campaignId) {
  return callEdgeFunction({ action: "text_campaign_detail", campaignId });
}

export function listTextOptOuts({ page = 0, query = "" } = {}) {
  return callEdgeFunction({ action: "text_optouts", page, query });
}

export function getCampaignDetail(campaignId) {
  return callEdgeFunction({ action: "get_campaign_detail", campaignId });
}

export function sendCampaignTest(campaignId) {
  return callEdgeFunction({ action: "send_test", campaignId });
}

/** #4847 E6: an email from a card, through Mingla and tracked on the card (admin-send-email card_send). */
// #4847 M38: `signature` is an address the person may send from or "none" (null: the From's own); `replyTo` is the
// email on the card being answered (the reply goes in its thread, with its subject).
// #4847 M44: brandId is the brand this email is about (one of the person's brands; null: their main one).
export function sendCardEmail({ recordId, pipeline = null, subject, document, from = null, sendKey = null, signature = null, replyTo = null, brandId = null }) {
  return callEdgeFunction({ action: "card_send", record_id: recordId, pipeline, subject, document, from, send_key: sendKey, signature, reply_to: replyTo, brand_id: brandId });
}

/** #4847: exactly the email card_send would send (From, To, subject, body, Gmail signature), blanks marked, untracked. */
export function previewCardEmail({ recordId, pipeline = null, subject, document, from = null, signature = null, replyTo = null, brandId = null }) {
  return callEdgeFunction({ action: "card_preview", record_id: recordId, pipeline, subject, document, from, signature, reply_to: replyTo, brand_id: brandId });
}

/** #4847 M38: the signatures this person may put under an email (each shown, none or unavailable). */
export function listCardSignatures() {
  return callEdgeFunction({ action: "card_signatures" });
}

/**
 * #4847 M39: one card email's real HTML, fetched from Gmail on demand (an email logged before its HTML was kept) and
 * kept on the card. Staff only (the server checks the team); answers { html, html_state, files }.
 */
export function fetchCardEmailHtml(emailId) {
  return callEdgeFunction({ action: "card_email_html", email_id: emailId });
}
