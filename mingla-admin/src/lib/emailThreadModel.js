// Issue #4847 M38: email threads on the host card and the signature picker. Pure, so the node tests read it.
import { withoutRawIds } from "./channelsModel.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A History email row's own email id ("email:<uuid>" → the uuid), or "" when it is not an email row. */
export function historyEmailId(h) {
  if (h?.kind !== "email") return "";
  const id = String(h?.id || "");
  const uuid = id.startsWith("email:") ? id.slice(6) : "";
  return UUID.test(uuid) ? uuid.toLowerCase() : "";
}

/** "Email · we wrote: <subject>" / "Email · they replied: <subject>" for a History email row. */
export function emailRowWhat(h) {
  const dir = h?.direction === "inbound" ? "they replied" : "we wrote";
  const subject = String(h?.what || "").replace(/^(inbound|outbound) email:\s*/i, "").trim();
  return `Email · ${dir}${subject ? `: ${withoutRawIds(subject)}` : ""}`;
}

/**
 * A reply that came in through Gmail is two History rows at the same moment: the email itself and the touch
 * that stops sequences ("Email · they replied"). Keep the email (it opens the thread) and drop its touch twin.
 */
export function withoutEmailTouchTwins(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const emailAt = new Set(list.filter((h) => h?.kind === "email" && h.direction === "inbound").map((h) => String(h.at)));
  return list.filter((h) => !(h?.kind === "touch" && h.channel === "email" && h.direction === "inbound" && h.via === "system" && emailAt.has(String(h.at))));
}

/** A thread's state in words, and whether it is new for this person. */
export function threadStateWords(state) {
  switch (state) {
    case "new_reply": return { label: "New reply", strong: true };
    case "needs_reply": return { label: "Needs a reply", strong: false };
    case "replied": return { label: "Replied", strong: false };
    default: return { label: "Sent", strong: false };
  }
}

/** "Emails · 3" and "· 1 new" for the card's Emails chip. */
export function emailsChipWords(threads) {
  const list = Array.isArray(threads) ? threads : [];
  const fresh = list.filter((t) => t?.state === "new_reply").length;
  return { count: list.length, label: `Emails · ${list.length}`, fresh: fresh ? `${fresh} new` : "" };
}

/** Who wrote a message in the thread panel: "Kemi (Mingla) from info@usemingla.com" or their address. */
export function messageFromWords(m) {
  if (!m) return "";
  if (m.direction === "inbound") return String(m.from || "");
  const by = m.sent_by || m.who || "";
  const box = m.mailbox || m.from || "";
  return by && box && !String(by).includes("@") ? `${by} · from ${box}` : String(box || by);
}

/** The signature line under one of our messages. */
export function messageSignatureWords(m) {
  if (!m || m.direction === "inbound") return "";
  if (m.signature === "none") return "No signature";
  if (m.signature) return `Signature: ${m.signature}`;
  return "";
}

/** "To a@b, c@d" (and Cc). */
export function recipientsWords(m) {
  const to = (m?.to || []).filter(Boolean);
  const cc = (m?.cc || []).filter(Boolean);
  return [to.length ? `To ${to.join(", ")}` : "", cc.length ? `Cc ${cc.join(", ")}` : ""].filter(Boolean).join(" · ");
}

/** An email's words with no raw ids, its line breaks kept (withoutRawIds alone folds them into one line). */
export function bodyWithoutRawIds(text) {
  return String(text || "").replace(/\r\n/g, "\n").split("\n").map((l) => withoutRawIds(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** "Re: <subject>" once, as the server sends it (the sheet shows the same). */
export function replySubject(subject) {
  const s = String(subject || "").replace(/[\r\n]+/g, " ").trim();
  if (!s) return "Re: (no subject)";
  return /^re:/i.test(s) ? s.slice(0, 200) : `Re: ${s}`.slice(0, 200);
}

// ─────────────── the signature picker ───────────────

/** "auto" follows From; otherwise an address or "none" the person picked by hand. */
export const SIGNATURE_AUTO = "auto";
export const SIGNATURE_NONE = "none";

/** The signature that goes: the picked one, or the From's own when the person has not picked (it follows From). */
export function effectiveSignature(picked, from) {
  if (!picked || picked === SIGNATURE_AUTO) return from || "";
  return picked;
}

/** What the server is sent: nothing while it follows From (the server uses the From's own), else the choice. */
export function signatureParam(picked) {
  return !picked || picked === SIGNATURE_AUTO ? null : picked;
}

/**
 * The picker's options: each address the person may send from, labelled by name and address, with
 * "unavailable" when Gmail can't read it, and "no signature set" when it has none; then No signature.
 * `list` is card_signatures' answer; while it loads, `fromOptions` names the addresses.
 */
export function signatureOptions(list, fromOptions = []) {
  const known = Array.isArray(list) && list.length ? list : (fromOptions || []).map((o) => ({ address: o.address, name: "", state: null }));
  const out = known.filter((s) => s?.address).map((s) => {
    const who = s.name ? `${s.name} <${s.address}>` : s.address;
    const note = s.state === "unavailable" ? " · Signature unavailable" : s.state === "none" ? " · no signature set" : "";
    return { value: s.address, label: `${who}${note}`, state: s.state || null };
  });
  out.push({ value: SIGNATURE_NONE, label: "No signature", state: "off" });
  return out;
}

/** The preview's words for the signature as it will go. */
export function signaturePreviewWords(state, address) {
  switch (state) {
    case "shown": return address ? `Signature: ${address}` : "";
    case "none": return `${address || "This address"} has no Gmail signature, so none is added.`;
    case "unavailable": return "Signature unavailable: it couldn’t be read from Gmail, so the email goes without one.";
    case "off": return "No signature: you picked none.";
    default: return "";
  }
}
