// Issue #4847: the card email's pure rules, shared by CardEmailSheet and its tests.

/** The card's tokens (the renderer fills them from the card; a blank one stops the send). */
export const CARD_EMAIL_TOKENS = Object.freeze([
  { value: "{first_name}", label: "First name", example: "Ada" },
  { value: "{card_name}", label: "Card name", example: "Harmattan Club" },
  { value: "{city}", label: "City", example: "Lagos" },
  { value: "{owner_first_name}", label: "Owner's first name", example: "Kunle" },
]);

/**
 * The From addresses this person may use (outreach_email_senders): their own when the server allows it
 * (usemingla.com only), then the shared ones switched on. The server checks the choice again on send.
 */
export function fromOptions(senders) {
  const out = [];
  const own = senders?.own;
  if (own?.allowed && own.address) out.push({ address: own.address, label: `${own.name || own.address} <${own.address}> · you` });
  for (const s of senders?.shared || []) {
    if (!s?.enabled || !s.address || out.some((o) => o.address === s.address)) continue;
    out.push({ address: s.address, label: `${s.label || "Mingla"} <${s.address}>` });
  }
  return out;
}

/** Does the document hold any words (or an image)? */
export function hasWords(doc) {
  return (doc || []).some((b) => (b?.type === "rich_text" && String(b.html || "").replace(/<[^>]*>|&nbsp;/g, "").trim() !== "") || b?.type === "image");
}

/** Phone mail apps shrink wide parts (a Gmail signature table, a big image) to the screen; the phone preview does too. */
const PHONE_FIT = "<style>img{max-width:100%!important;height:auto!important}table{max-width:100%!important}td{word-break:break-word}</style>";
export function phoneHtml(html) {
  const h = String(html || "");
  return /<\/head>/i.test(h) ? h.replace(/<\/head>/i, `${PHONE_FIT}</head>`) : PHONE_FIT + h;
}
