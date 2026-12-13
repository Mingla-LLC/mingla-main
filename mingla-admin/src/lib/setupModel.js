// Issue #4847 B2: the setup strip, sheet, review and packs editor's pure rules (no React, no Supabase), shared with
// the node tests.

export const SETUP_TOKENS = Object.freeze([
  { value: "{first_name}", label: "First name", example: "Ada" },
  { value: "{business}", label: "Business", example: "Lantern Room" },
  { value: "{setup_link}", label: "Setup link", example: "host.usemingla.com/s/…" },
  { value: "{owner_first_name}", label: "Owner's first name", example: "Sam" },
  { value: "{owner_name}", label: "Owner's name", example: "Sam Demo" },
  { value: "{city}", label: "City", example: "Lagos" },
]);

export const STATE_WORDS = Object.freeze({
  not_sent: "Not sent", sent: "Sent", opened: "Opened", expired: "Expired", revoked: "Replaced", done: "Done",
});

export const KIND_WORDS = Object.freeze({
  file: "file", files: "files", text: "text", long_text: "long text", choice: "choice", multi: "multi choice", date: "date",
  datetime: "date and time", hours: "hours", rows: "rows", money: "money", address: "address", number: "number", pointer: "pointer",
});
/** Types a custom item can be (Payouts stays a pointer only). */
export const CUSTOM_KINDS = Object.freeze(["text", "long_text", "file", "files", "choice", "multi", "date", "datetime", "hours", "rows", "money", "address", "number"]);
export const SECTION_WORDS = Object.freeze({ page: "Your page", offering: "First offering", team: "Team", payouts: "Payouts" });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayWords(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function viaWords(sentVia) {
  const v = sentVia || [];
  const parts = [];
  if (v.includes("email")) parts.push("email");
  if (v.includes("whatsapp")) parts.push("WhatsApp");
  if (v.includes("whatsapp_manual")) parts.push("WhatsApp (sent by hand)");
  if (!parts.length && v.includes("link")) parts.push("a copied link");
  return parts.join(" and ");
}

/** The link line under the strip ("Sent by email 3 Dec · not opened yet · expires in 29 days"). */
export function linkLine(req) {
  if (!req) return "No link yet. It works 30 days, no sign-in.";
  const left = req.days_left === 1 ? "1 day" : `${req.days_left} days`;
  switch (req.state) {
    case "sent": return `Sent by ${viaWords(req.sent_via) || "link"} ${dayWords(req.sent_at)} · not opened yet · expires in ${left}`;
    case "opened": return `Opened ${dayWords(req.first_opened_at)}${req.last_activity_at ? ` · last change ${dayWords(req.last_activity_at)}` : ""} · expires in ${left}`;
    case "expired": return `The link expired on ${dayWords(req.expires_at)}. A new link stops the old one.`;
    case "revoked": return "This link was replaced. Make a new link to send again.";
    case "done": return `Finished ${dayWords(req.finished_at)}${req.counts?.skipped ? ` · ${req.counts.skipped} optional skipped` : ""}`;
    default: return "";
  }
}

/** "Reminder 1 sent 6 Dec · next 9 Dec" */
export function reminderLine(req) {
  if (!req || req.state === "done" || req.state === "revoked" || req.state === "expired") return "";
  const bits = [];
  if (req.reminders_sent > 0 && req.last_reminder_at) bits.push(`Reminder ${req.reminders_sent} sent ${dayWords(req.last_reminder_at)}`);
  if (req.next_reminder_at) bits.push(`${bits.length ? "next" : "Reminder"} ${dayWords(req.next_reminder_at)}`);
  return bits.join(" · ");
}

/** What an item's tick says: "On Mingla", "From link · 4 Dec", "WhatsApp reply", "Waiting", "Skipped". */
export function itemSource(item) {
  if (item.skipped && !item.done) return "Skipped";
  if (!item.done) return item.asked === false ? "Not asked" : "Waiting";
  if (item.source === "link") return `From link${item.at ? ` · ${dayWords(item.at)}` : ""}`;
  return item.source_words || "Done";
}

/** The pack's file items a To sort file can be filed as ("It's the…"). */
export function sortTargets(req) {
  return (req?.items || []).filter((i) => i.file_target).map((i) => ({ key: i.key, label: i.label }));
}

/** The channels the sheet offers, each with whether it can be picked and why not. */
export function channelChoices(channels) {
  const e = channels?.email || {};
  const w = channels?.whatsapp || {};
  return {
    email: { can: !!e.ok, why: e.ok ? "" : e.why || "Email can't go to this card." },
    whatsapp: { can: !!(w.ok || w.manual), manual: !w.ok && !!w.manual, why: w.why || (w.ok || w.manual ? "" : "WhatsApp can't go to this card.") },
  };
}

/** Send is allowed: a live pack, a channel, no blank in the email, a From for email. */
export function canSend({ pack, channels, picked, blanks, from }) {
  if (!pack || pack.draft_only) return false;
  if (!picked?.length) return false;
  const c = channelChoices(channels);
  if (picked.includes("email") && (!c.email.can || !from || (blanks || []).length)) return false;
  if (picked.includes("whatsapp") && !c.whatsapp.can) return false;
  return true;
}

/** The review's starting ticks: on when the brand field is empty, off when it would overwrite. */
export function startTicks(changes) {
  return Object.fromEntries((changes || []).map((c) => [c.field, !!c.tick && !c.overwrites]));
}

/** The changes to send for Apply: only ticked ones, with edited words. */
export function applyPayload(changes, ticks, edits) {
  return (changes || []).filter((c) => ticks[c.field]).map((c) => {
    if (c.field === "logo" || c.field === "cover") return { field: c.field, file_id: c.file_id };
    if (Object.hasOwn(edits || {}, c.field)) return { field: c.field, value: edits[c.field] };
    if (c.field === "address") return { field: c.field, value: c.value?.text ?? c.new };
    return { field: c.field, value: c.value ?? c.new };
  });
}

/** The build brief as plain lines (Copy brief). */
export function briefText(name, brief) {
  return [`Build brief: ${name}`, ...(brief || []).map((b) => `- ${b.label}: ${b.text || (b.files ? `${b.files} file${b.files === 1 ? "" : "s"} in the Library` : "")}`)].join("\n");
}

/** A pack editor row from the library (standard) or a custom item. */
export function newCustomItem(label, kind, section = "offering") {
  const slug = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "item";
  return { key: `custom_${slug}`, custom: true, section, label: String(label || "").trim(), kind, required: false, off: false,
    options: kind === "choice" || kind === "multi" ? { choices: ["Yes", "No"] } : {} };
}

/** Moves an item up or down within its section. */
export function moveItem(items, key, dir) {
  const list = [...items];
  const i = list.findIndex((x) => x.key === key);
  if (i < 0) return list;
  let j = i + dir;
  while (j >= 0 && j < list.length && list[j].section !== list[i].section) j += dir;
  if (j < 0 || j >= list.length) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list;
}

/** Items as the save RPC takes them. */
export function itemsForSave(items) {
  return items.map((i) => (i.custom
    ? { key: i.key, custom: true, section: i.section, label: i.label, hint: i.hint || null, example: i.example || null, kind: i.kind, options: i.options || {}, required: !!i.required, off: !!i.off }
    : { key: i.key, required: !!i.required, off: !!i.off }));
}

export const TEMPLATE_STATE_WORDS = Object.freeze({ not_submitted: "Not submitted", pending: "Pending", approved: "Approved", rejected: "Rejected" });

/**
 * The card email's templates ("Template"), listed after "None, write it yourself". #4847 M40: choosing one loads its
 * words into the same composer, editable; `kind: "setup"` goes through setup-request (its own link and checklist).
 */
export const CARD_EMAIL_TEMPLATES = Object.freeze([
  { id: "setup_request", kind: "setup", label: "Setup request", help: "The setup pack's email with their own setup link and checklist. Edit any of the words." },
]);

/** #4847 M40: reminders keep the pack's own reminder words (only the first email takes the person's edits). */
export function reminderHelp(reminders) {
  const days = reminders?.days || [];
  return `${days.length ? `The reminders on day ${days.join(" and day ")}` : "The reminders"} use the pack's own reminder words.`;
}
