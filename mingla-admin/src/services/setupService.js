// #4847 B2: setup packs and setup requests (M32, M33; the setup-request function). Every read and write is a SECURITY
// DEFINER function that checks the person has the crm area; sending, previewing and applying go through the
// setup-request function as the person (it renders the email, sends through Gmail, copies a logo or cover).
import { supabase } from "../lib/supabase";
import { parseServerError } from "../lib/crmModel";
import { CrmError } from "./crmService";

async function call(run) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  let result;
  try {
    result = await run();
  } catch (err) {
    console.error("[setup] request failed:", err?.message || err);
    throw new CrmError(parseServerError(err));
  }
  if (result?.error) throw new CrmError(parseServerError(result.error));
  return result?.data;
}

const BASE = import.meta.env.VITE_SUPABASE_URL || "";

/** The setup-request function as the signed-in person. Errors carry the server's words (CrmError). */
async function fn(payload) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new CrmError({ token: "network", message: "" });
  const { data: { session } } = await supabase.auth.getSession();
  let res;
  try {
    res = await fetch(`${BASE}/functions/v1/setup-request`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session?.access_token || ""}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || "" },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new CrmError({ token: "network", message: "" });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new CrmError({ token: body.error || "failed", message: body.message || "Something went wrong on our side. Try again." });
    e.body = body;
    throw e;
  }
  return body;
}

// Packs (Work › Settings › Setup packs)
export const listSetupPacks = () => call(() => supabase.rpc("setup_packs_list"));
export const getSetupPack = (id) => call(() => supabase.rpc("setup_pack_get", { p_pack: id }));
export const saveSetupPack = (id, { items, email, reminder, whatsapp, reminders }) =>
  call(() => supabase.rpc("setup_pack_save", { p_pack: id, p_items: items, p_email: email, p_reminder: reminder, p_whatsapp: whatsapp, p_reminders: reminders }));
export const publishSetupPack = (id, note) => call(() => supabase.rpc("setup_pack_publish", { p_pack: id, p_note: note || null }));
export const setTemplateState = (name, state) => call(() => supabase.rpc("setup_template_set_state", { p_name: name, p_state: state }));

// The card
export const getSetupStrip = (recordId) => call(() => supabase.rpc("setup_strip", { p_record: recordId }));
export const renewSetupLink = (recordId) => call(() => supabase.rpc("setup_link_renew", { p_record: recordId }));
export const sortSetupFile = (fileId, itemKey) => call(() => supabase.rpc("setup_sort_file", { p_file: fileId, p_item: itemKey }));
export const getSetupReview = (recordId) => call(() => supabase.rpc("setup_review_get", { p_record: recordId }));
export const undoSetupApply = (applyId) => call(() => supabase.rpc("setup_apply_undo", { p_apply: applyId }));

// The function
// #4847 M38: `signature` is an address the person may send from or "none" (null: the From's own).
// #4847 M40: `words` are the person's own subject, headline and words before and after the link ({} or null: the pack's).
export const previewSetupRequest = ({ recordId, packId, off = [], on = [], from = null, signature = null, words = null }) =>
  fn({ action: "preview", record_id: recordId, pack_id: packId || null, off, on, from, signature, ...(words || {}) });
export const sendSetupRequest = ({ recordId, packId, off = [], on = [], channels, from = null, signature = null, sendKey, words = null }) =>
  fn({ action: "send", record_id: recordId, pack_id: packId, off, on, channels, from, signature, send_key: sendKey, ...(words || {}) });
export const applySetup = (recordId, changes) => fn({ action: "apply", record_id: recordId, changes });
export const runSetupSweep = () => fn({ action: "sweep" });

/** Opens the Send setup request sheet on a host card from anywhere (⋯, Next up, the card email's templates). */
export const OPEN_SETUP_SEND = "mingla:open-setup-send";
export function askSetupSend(recordId) {
  try { sessionStorage.setItem(`setup-send:${recordId}`, String(Date.now())); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(OPEN_SETUP_SEND, { detail: { recordId } }));
}
export function takeSetupSendAsk(recordId) {
  try {
    const at = Number(sessionStorage.getItem(`setup-send:${recordId}`) || 0);
    sessionStorage.removeItem(`setup-send:${recordId}`);
    return at > Date.now() - 30_000;
  } catch { return false; }
}
export const SETUP_CHANGED = "mingla:setup-changed";
export const announceSetupChange = (recordId) => window.dispatchEvent(new CustomEvent(SETUP_CHANGED, { detail: { recordId } }));
export const previewSetupPack = (words, summary, kind = "request") => fn({ action: "pack_preview", words, summary, kind });
