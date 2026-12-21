// Issue #4226, #4452, #4959 — the Email audience words that outlive the old builder. Pure module: no React, no
// Supabase; a node test runs it.
//
// #4959 replaced the preset tabs and the segment grid with one Audience row (lib/audienceModel.js). What stays
// here: the Leads hand-off (#4452), the words for audiences stored on older campaigns (history), and the
// Everyone breakdown by group.

export const APP_STATUS_OPTIONS = Object.freeze([
  Object.freeze({ value: "explorer", label: "Explorer" }),
  Object.freeze({ value: "host", label: "Host" }),
  Object.freeze({ value: "both", label: "Host and Explorer" }),
  Object.freeze({ value: "incomplete", label: "Didn't finish sign-up" }),
  Object.freeze({ value: "ticket_buyer_no_app", label: "Ticket buyer, no app" }),
  Object.freeze({ value: "host_contact_no_app", label: "Host contact, no app" }),
  // #4959: a lead with no account (a form, flow, booking, tool, beta or an uploaded list).
  Object.freeze({ value: "lead_no_app", label: "Lead, no app" }),
]);

/** #4226: the Source filter — how someone came to Mingla's list. */
export const SOURCE_OPTIONS = Object.freeze([
  Object.freeze({ value: "ticket_buyer", label: "Ticket buyer" }),
  Object.freeze({ value: "host_contact", label: "Host contact" }),
]);

/** #4226: the Everyone breakdown, one line per group, in this order. */
export const EVERYONE_GROUPS = Object.freeze([
  Object.freeze({ key: "explorer", label: "Explorers" }),
  Object.freeze({ key: "host", label: "Hosts" }),
  Object.freeze({ key: "both", label: "Host and Explorer" }),
  Object.freeze({ key: "incomplete", label: "Didn't finish sign-up" }),
  Object.freeze({ key: "ticket_buyer_no_app", label: "Ticket buyers, no app" }),
  Object.freeze({ key: "host_contact_no_app", label: "Host contacts, no app" }),
  Object.freeze({ key: "lead_no_app", label: "Leads, no app" }),
]);

/** A chosen person: an account (profile_id) or a ticket buyer with no account (email). */
export function isRecipientChosen(recipient) {
  return Boolean(recipient?.profile_id || recipient?.email);
}

/**
 * #4452 A1.5: the Leads audience the edge function receives (a Leads list selection, or a one-to-one reply).
 * Every other audience is built by lib/audienceModel.js (audienceRequest).
 */
export function audienceFor(mode, _selectedRecipient, _filters, leadTarget = null) {
  if (mode === "leads") return { mode, selectionId: leadTarget?.selectionId || "" };
  if (mode === "lead_reply") return { mode, leadId: leadTarget?.leadId || "" };
  return null;
}

const n = (value) => Number(value) || 0;

/** Everyone the estimate leaves out, by reason, in plain words. Zeros are hidden. */
export function exclusionReasons(estimate) {
  if (!estimate) return [];
  return [
    { key: "opted_out", label: "unsubscribed", count: n(estimate.opted_out) },
    // #4959: a card marked Do not contact or Warm intro only, or a past permanent bounce or spam complaint.
    { key: "blocked", label: "do not contact or bounced", count: n(estimate.blocked) },
    { key: "no_consent", label: "didn't agree to marketing email", count: n(estimate.no_consent) },
    { key: "internal", label: "staff and test", count: n(estimate.internal) },
    { key: "no_contact", label: "no valid email", count: n(estimate.no_contact) },
    { key: "duplicate", label: "duplicate email", count: n(estimate.duplicate) },
  ].filter((reason) => reason.count > 0);
}

/**
 * Who will receive, by group (estimate.groups from admin-send-email). Every
 * group is listed, zeros included, so a group that went missing shows as 0.
 */
export function groupBreakdown(estimate) {
  if (!estimate || !estimate.groups || typeof estimate.groups !== "object") return [];
  return EVERYONE_GROUPS.map((group) => ({ ...group, count: n(estimate.groups[group.key]) }));
}

/** The audience in a few words, for the send button and the review. */
export function audienceSummary(audienceMode, filters, estimate, selectedRecipient, leadTarget = null) {
  // #4452 A1.5: "<n> leads" and "Reply to <name>".
  if (audienceMode === "leads") return `${estimate?.will_receive ?? "—"} leads`;
  if (audienceMode === "lead_reply") return `Reply to ${leadTarget?.name || "this lead"}`;
  if (audienceMode === "everyone") {
    return estimate?.will_receive != null ? `Everyone (${estimate.will_receive})` : "Everyone";
  }
  if (audienceMode === "person") return selectedRecipient?.display_name || "One person";
  const count = estimate?.will_receive ?? "—";
  if (audienceMode === "people" || audienceMode === "audience") return `${count} people`;
  if (filters?.userType === "host") return `${count} Hosts`;
  if (filters?.userType === "explorer") return `${count} Explorer users`;
  if (filters?.userType === "ticket_buyers") return `${count} ticket buyers`;
  if (filters?.userType === "host_contacts") return `${count} host contacts`;
  return `${count} matching people`;
}

/** Campaign history: the active filters of a stored segment audience. */
export function audienceFilterWords(filters) {
  const f = filters || {};
  const status = APP_STATUS_OPTIONS.find((o) => o.value === f.appStatus);
  const source = SOURCE_OPTIONS.find((o) => o.value === f.source);
  const userTypeWords = { ticket_buyers: "ticket buyers", host_contacts: "host contacts" };
  return [
    Object.hasOwn(userTypeWords, f.userType || "") ? userTypeWords[f.userType] : f.userType && f.userType !== "all" ? f.userType : null,
    status ? status.label : null,
    source ? `source: ${source.label.toLowerCase()}` : null,
    f.city && f.city !== "all" ? `event city ${f.city}` : null,
    f.boughtTickets === "yes" ? "bought tickets" : f.boughtTickets === "no" ? "no tickets" : null,
    f.brandId && f.brandId !== "all" ? "one brand" : null,
    f.country && f.country !== "all" ? f.country : null,
    f.onboarding && f.onboarding !== "all" ? f.onboarding : null,
    f.accountStatus && f.accountStatus !== "all" ? f.accountStatus : null,
    f.emailStatus && f.emailStatus !== "all" ? f.emailStatus : null,
    f.language && f.language !== "all" ? f.language : null,
    f.beta && f.beta !== "all" ? f.beta : null,
    f.joinedFrom || f.joinedTo ? "joined date" : null,
  ].filter(Boolean);
}

const LEAD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * #4452 A1.5 — the Leads hand-off in the address: `#/email?leads=<selection>`
 * opens a Leads list send, `#/email?lead=<lead>` a one-to-one reply. Leads are
 * reached only from the Leads list (never from the audience picker), and a
 * restored draft never pre-selects one (lib/emailDraftAudience.js).
 */
export function leadTargetFromHash(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const at = raw.indexOf("?");
  if (at < 0) return null;
  const p = new URLSearchParams(raw.slice(at + 1));
  const selectionId = p.get("leads");
  if (selectionId && LEAD_UUID.test(selectionId)) return { mode: "leads", selectionId: selectionId.toLowerCase() };
  const leadId = p.get("lead");
  if (leadId && LEAD_UUID.test(leadId)) return { mode: "lead_reply", leadId: leadId.toLowerCase() };
  return null;
}

/** The composer's words for the leads send errors (admin-send-email). */
export const LEADS_SEND_ERRORS = Object.freeze({
  lead_selection_expired: "This selection expired. Go back to Leads and select again.",
  leads_send_limit: "You've sent 5 emails to leads today. Ask an admin to send more.",
  lead_reply_limit: "You've sent 60 replies this hour. Try again later.",
  leads_audience_too_large: "That's more than 5,000 people. Narrow the selection in Leads.",
  lead_reply_blocked: "This person asked not to be emailed at all.",
  leads_access_denied: "You don't have access to Leads. Ask an admin.",
});

export function leadsSendError(error) {
  const text = `${error?.message || ""} ${error?.error || ""}`;
  const key = Object.keys(LEADS_SEND_ERRORS).find((k) => text.includes(k));
  return key ? { key, message: LEADS_SEND_ERRORS[key] } : null;
}
