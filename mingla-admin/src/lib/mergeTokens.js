// Issue #4847 M44: the email short codes (merge tokens) in one list, the same as the server's
// supabase/functions/_shared/mergeTokens.ts (issue4847_merge_tokens test checks they agree), and the chips the
// editors show them as.
//
//   - A token is stored as text: {first_name}, or {first_name|there} with words to use when it is blank.
//   - In an editor it is a chip (one unit: Backspace or its x removes it, cut and paste moves it, a click sets the
//     words used when it is blank). Chips live only on screen; the saved words are always the {token} text.
//   - Old names keep working and show as the token they mean now: {card_name} and {business} are Business name,
//     {owner_first_name} and {owner_name} are the sender.

/** Every card token: its name, a plain label, what it reads, and a sample for editors that have no card. */
export const CARD_TOKEN_DEFS = Object.freeze([
  { key: "first_name", label: "First name", help: "Their first name. Blank when the card has no real name (a city or a label).", example: "Ada" },
  { key: "name", label: "Full name", help: "Their full name. Blank when the card has no real name.", example: "Ada Okafor" },
  { key: "business_name", label: "Business name", help: "The brand this email is about (their main brand unless you pick another), else their place, else the business typed on the card. Never their own name.", example: "Harmattan Club" },
  { key: "brand_name", label: "Brand name", help: "The Mingla brand this email is about (their main brand unless you pick another). Blank when no brand is linked.", example: "Harmattan Club" },
  { key: "city", label: "City", help: "The card's city.", example: "Lagos" },
  { key: "sender_first_name", label: "Your first name", help: "Whoever the email is from: you on a card email; the card's owner in an automation.", example: "Kunle" },
  { key: "sender_name", label: "Your full name", help: "Whoever the email is from, in full.", example: "Kunle Adebayo" },
]);

/** Old names and the token they mean now. */
export const TOKEN_ALIASES = Object.freeze({
  card_name: "business_name",
  business: "business_name",
  owner_first_name: "sender_first_name",
  owner_name: "sender_name",
});

export const SETUP_LINK_DEF = Object.freeze({ key: "setup_link", label: "Setup link", help: "Their own setup page.", example: "host.usemingla.com/s/…" });

/** {token} or {token|words}; a token may have one dotted part ({answers.city}, forms). Same as the server's. */
export const TOKEN_PATTERN = /\{([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?)(?:\|([^{}|<>\n]{1,40}))?\}/g;
export const FALLBACK_MAX = 40;

export function canonicalToken(name) {
  return TOKEN_ALIASES[name] || name;
}

/** The menu entries an editor offers ({ value, label, example, help }), the shape EmailBodyEditor takes. */
export function tokenMenu(defs = CARD_TOKEN_DEFS, values = null) {
  return defs.map((d) => {
    const v = values ? String(values[d.key] ?? "").trim() : null;
    return {
      value: `{${d.key}}`,
      label: d.label,
      help: d.help,
      example: values ? v : d.example,
      blank: values ? v === "" : false,
    };
  });
}

export const CARD_TOKEN_MENU = Object.freeze(tokenMenu());
export const SETUP_TOKEN_MENU = Object.freeze(tokenMenu([...CARD_TOKEN_DEFS, SETUP_LINK_DEF]));

/** Clean fallback words: one line, no braces, bars or angle brackets, 40 characters at most. */
export function cleanFallback(words) {
  return String(words ?? "").replace(/[\n\r]+/g, " ").replace(/[{}|<>]/g, "").replace(/\s+/g, " ").trim().slice(0, FALLBACK_MAX).trim();
}

/** The {token} text for a token name and its fallback words. */
export function tokenText(name, fallback = "") {
  const fb = cleanFallback(fallback);
  return fb ? `{${name}|${fb}}` : `{${name}}`;
}

/** Its label from the menu the editor was given (an old name shows as the token it means now). */
export function tokenLabel(name, menu = CARD_TOKEN_MENU) {
  const now = canonicalToken(name);
  const hit = (menu || []).find((t) => t.value === `{${now}}` || t.value === `{${name}}`);
  return hit ? hit.label : null;
}

function escapeAttr(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function unescapeHtml(v) {
  return String(v).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

const CHIP_CLASS = "mingla-token-chip";

/** One chip's HTML: not editable, removable with its x, the token kept in data-token / data-fallback. */
export function chipHtml(name, fallback = "", menu = CARD_TOKEN_MENU) {
  const label = tokenLabel(name, menu);
  const fb = cleanFallback(fallback);
  const shown = `${label || `{${name}}`}${fb ? ` · or “${fb}”` : ""}`;
  const title = label
    ? `${label}${fb ? `. When it's blank: “${fb}”.` : ". When it's blank the email waits."} Click to change; Backspace or x removes it.`
    : "Not a short code this email can fill. Remove it.";
  return `<span class="${CHIP_CLASS}${label ? "" : ` ${CHIP_CLASS}--unknown`}" contenteditable="false" data-token="${escapeAttr(name)}"${fb ? ` data-fallback="${escapeAttr(fb)}"` : ""} title="${escapeAttr(title)}">${escapeAttr(shown)}<span data-token-x="" aria-label="Remove" role="button">×</span></span>`;
}

const CHIP_RE = /<span\b[^>]*\bdata-token="([^"]*)"[^>]*>[\s\S]*?<span\b[^>]*data-token-x[^>]*>[\s\S]*?<\/span>\s*<\/span>/g;

/** Saved HTML (with {token} text) → the HTML an editor shows (chips). Tokens inside a tag's attributes are left alone. */
export function tokensToChips(html, menu = CARD_TOKEN_MENU) {
  return String(html ?? "").split(/(<[^>]*>)/).map((part) => (part.startsWith("<")
    ? part
    : part.replace(new RegExp(TOKEN_PATTERN.source, "g"), (_m, name, fb) => chipHtml(name, unescapeHtml(fb || ""), menu)))).join("");
}

/** An editor's HTML (chips) → the HTML to save ({token} text). */
export function chipsToTokens(html) {
  return String(html ?? "").replace(/\u200b/g, "").replace(CHIP_RE, (whole, name) => {
    const fb = /\bdata-fallback="([^"]*)"/.exec(whole)?.[1];
    return escapeAttr(tokenText(unescapeHtml(name), fb ? unescapeHtml(fb) : ""));
  });
}

/** Plain text (a subject line) → chips HTML. */
export function textToChips(text, menu = CARD_TOKEN_MENU) {
  return tokensToChips(escapeAttr(String(text ?? "")), menu);
}

/** A one-line editor's HTML (chips) → plain text with {token} text. */
export function chipsToText(html) {
  return unescapeHtml(chipsToTokens(String(html ?? "")).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "")).replace(/ /g, " ").replace(/[\r\n]+/g, " ");
}

/** Every token used in some text, canonical, with its fallback. */
export function tokenUses(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(new RegExp(TOKEN_PATTERN.source, "g"))) {
    out.push({ token: canonicalToken(m[1]), fallback: (m[2] || "").trim() || null });
  }
  return out;
}

/** The names a list of token texts uses that the menu does not offer (an editor marks them). */
export function unknownTokens(texts, menu) {
  const known = new Set((menu || []).map((t) => t.value.slice(1, -1)));
  const out = new Set();
  for (const t of texts) for (const u of tokenUses(t)) if (!known.has(u.token)) out.add(u.token);
  return [...out].sort();
}

/** A {token} line for reading (a step's title, a list): "Mingla Host for [Business name]". */
export function tokenWords(text, menu = CARD_TOKEN_MENU) {
  return String(text ?? "").replace(new RegExp(TOKEN_PATTERN.source, "g"), (_m, name) => `[${tokenLabel(name, menu) || name}]`);
}
