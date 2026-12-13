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

// ─────────────── #4847 M39: the thread as their mailbox shows it ───────────────

/** Who wrote a message, as a mail app shows it: a name and an address (ours: the teammate and the From mailbox). */
export function senderOf(m) {
  if (!m) return { name: "", address: "" };
  if (m.direction === "inbound") {
    const address = String(m.from || "");
    return { name: String(m.from_name || "").trim() || address, address: m.from_name ? address : "" };
  }
  // The From header's own name when Gmail had one ("Kemi Growth"), else the teammate who sent it.
  const name = String(m.from_name || m.sent_by || m.who || "").trim();
  const address = String(m.from || m.mailbox || "");
  return name && !name.includes("@") ? { name, address } : { name: address || name, address: "" };
}

/** The letter on a sender's round avatar. */
export function initialOf(name) {
  const c = String(name || "").trim().replace(/^["'(<]+/, "")[0] || "?";
  return c.toUpperCase();
}

/** "to tola@example.com, cc ana@example.com" under the sender. */
export function toWords(m) {
  const to = (m?.to || []).filter(Boolean);
  const cc = (m?.cc || []).filter(Boolean);
  return [to.length ? `to ${to.join(", ")}` : "", cc.length ? `cc ${cc.join(", ")}` : ""].filter(Boolean).join(", ");
}

const QUOTE_HEAD = /^(On .{3,200}wrote:|-{2,}\s*Original Message\s*-{2,}|-{2,}\s*Forwarded message\s*-{2,}|From: .+)$/;

/** Plain words split where the quoted older email starts ("On … wrote:", "> …" lines, Original Message). */
export function splitQuotedText(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const two = `${line} ${(lines[i + 1] || "").trim()}`.trim();
    const quoteHead = QUOTE_HEAD.test(line) || (/^On /.test(line) && !/wrote:$/.test(line) && /^On .{3,200}wrote:$/.test(two));
    const quotedRun = /^>/.test(line) && lines.slice(i).every((l) => !l.trim() || /^>/.test(l.trim()));
    if ((quoteHead || quotedRun) && i > 0) {
      return { main: lines.slice(0, i).join("\n").trim(), quoted: lines.slice(i).join("\n").trim() };
    }
  }
  return { main: String(text || "").trim(), quoted: "" };
}

/** A collapsed message's one line: its own words (not the quoted email), from the plain text, no raw ids. */
export function snippetOf(m, max = 140) {
  const words = bodyWithoutRawIds(splitQuotedText(m?.body || "").main).replace(/\s+/g, " ").trim();
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
}

/** 1536 → "1.5 KB". */
export function formatBytes(n) {
  const b = Number(n);
  if (!Number.isFinite(b) || b < 0) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

/** A message's attachments as chips: name and size (size only when known). Old rows: names only. */
export function attachmentChips(m) {
  const files = Array.isArray(m?.files) && m.files.length ? m.files : (m?.attachments || []).map((name) => ({ name }));
  return files.filter((f) => f && f.name).map((f) => ({ name: String(f.name), size: formatBytes(f.size) }));
}

/** Gmail-style date: the time today, "12 Dec" this year, "12 Dec 2025" before; `full` for the title. */
export function emailDate(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { short: "", full: "" };
  const full = d.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (sameDay) return { short: time, full };
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
  return { short: d.getFullYear() === now.getFullYear() ? `${day}, ${time}` : day, full };
}

/** Why a message shows as text, in words ("" when the email itself was plain text). */
export function htmlStateWords(state, fetchError = "") {
  if (state === "too_large") return "Shown as text: this email is very large.";
  if (state === "gone") return "Shown as text: Gmail no longer has this email.";
  if (fetchError) return `Shown as text: ${fetchError}`;
  return "";
}

/**
 * Which messages show open, Gmail-style: the newest always; older ones collapsed to a line; with more than four
 * older ones, the first stays as a line, the middle folds into "N older messages", the last two stay as lines.
 * `open` is the set of ids the person opened; `unfolded` shows every line.
 */
export function threadLayout(messages, open = new Set(), unfolded = false) {
  const list = Array.isArray(messages) ? messages : [];
  const last = list.length - 1;
  const rows = list.map((m, i) => ({ kind: i === last || open.has(m.id) ? "open" : "line", message: m }));
  if (unfolded || rows.length <= 5) return rows;
  const middle = rows.slice(1, last - 2);
  if (middle.some((r) => r.kind === "open")) return rows;
  return [rows[0], { kind: "fold", count: middle.length }, ...rows.slice(last - 2)];
}

// Our own open pixel and tracked links (forms-track): opening the thread must never count as an open or a click.
const OUR_PIXEL = /<img\b[^>]*\bsrc\s*=\s*["']?[^"'>\s]*\/forms-track\?o=[^>]*>/gi;
const OUR_LINK = /(\bhref\s*=\s*)(["'])([^"']*\/forms-track\?[^"']*)\2/gi;

/** HTML with our tracking pixel taken out and our tracked links pointing straight at their target. */
export function withoutOurTracking(html) {
  return String(html || "").replace(OUR_PIXEL, "").replace(OUR_LINK, (all, pre, q, url) => {
    try {
      const u = new URL(url.replace(/&amp;/g, "&")).searchParams.get("u");
      return u && /^https?:\/\//i.test(u) ? `${pre}${q}${u.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}${q}` : all;
    } catch {
      return all;
    }
  });
}

/** The iframe's whole document: no scripts at all (CSP), links open in a new tab, the email's own look. */
export const EMAIL_FRAME_CSP = "default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; font-src https: data:; form-action 'none'; base-uri 'none'";
export const EMAIL_FRAME_RESET = "html{color-scheme:light}body{margin:0;padding:16px 18px;font:14px/1.5 Arial,Helvetica,sans-serif;color:CanvasText;background:Canvas;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}[data-mingla-cid]{display:inline-block;padding:2px 6px;border:1px dashed GrayText;color:GrayText;font-size:12px}";
export function frameDocument({ styles = "", body = "", bodyAttrs = "" } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EMAIL_FRAME_CSP}"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${EMAIL_FRAME_RESET}</style>${styles}</head><body${bodyAttrs ? ` ${bodyAttrs}` : ""}>${body}</body></html>`;
}
