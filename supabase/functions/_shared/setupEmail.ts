// #4847 B2: the setup request email and its reminder, in the house frame (spec Part 2 M; the email standard: logo-only
// header, serif headline, one solid dark button, shared footer). The words come from the setup pack version (Work ›
// Settings › Setup packs); the tokens from the card. One renderer for the sheet's preview, the send and the reminders,
// so the preview is exactly what goes.
//
// Tokens: {first_name} {name} {business} {city} {owner_name} {owner_first_name} {setup_link}. A token with no value is
// a blank: the preview marks it and a send is refused (never sent with a gap). {setup_link} is the request's own link
// (a placeholder in the preview, before the link exists).
// #4847 M44: the card tokens are the shared ones (_shared/mergeTokens.ts): {business_name}, {brand_name},
// {sender_first_name}, {sender_name} too, the old names still work, and {token|words} reads the words when blank.
import { escapeHtml } from "./email/escape.ts";
import { blankTokens, CARD_TOKEN_KEYS, fillTokens } from "./mergeTokens.ts";
import { renderHeadline, renderShell } from "./email/shell.ts";
import { renderDocumentHtml } from "./email/genericBody.ts";
import type { EmailContentBlock } from "./email/types.ts";

export const SETUP_TOKENS = [
  "first_name",
  "name",
  "business",
  "city",
  "owner_name",
  "owner_first_name",
  "setup_link",
  "business_name",
  "brand_name",
  "sender_first_name",
  "sender_name",
] as const;
/** Every name the setup words may use, canonical (the old ones resolve to these). */
const SETUP_KNOWN: readonly string[] = [...CARD_TOKEN_KEYS, "setup_link"];
export const PREVIEW_LINK = "https://host.usemingla.com/s/xxxxxxxxxxxx";

export interface SetupWords {
  subject: string;
  headline: string;
  before: Array<Record<string, unknown>>;
  button: string;
  after: Array<Record<string, unknown>>;
}
export type SetupTokenValues = Partial<
  Record<(typeof SETUP_TOKENS)[number], string>
>;
export interface SummaryLine {
  label: string;
  count: number;
}
export interface RenderedSetupEmail {
  subject: string;
  html: string;
  text: string;
  blanks: string[];
}

const INK = "#111110";

function textOfWords(w: SetupWords): string {
  const docs = [...(w.before ?? []), ...(w.after ?? [])].map((b) =>
    typeof b.html === "string" ? b.html : ""
  );
  return [w.subject, w.headline, w.button, ...docs].join("\n");
}

/**
 * Every token the words use that has no value and no fallback words (unknown tokens count as blanks too). #4847
 * M44: named as the token now (an old {business} blank is "business_name").
 */
export function setupBlanks(w: SetupWords, values: SetupTokenValues): string[] {
  return blankTokens(
    [textOfWords(w)],
    values as Record<string, string | undefined>,
    SETUP_KNOWN,
  );
}

function merge(
  text: string,
  values: Record<string, string>,
  escape: boolean,
  blank: (t: string) => string,
): string {
  return fillTokens(text, values, {
    ...(escape ? { escape: escapeHtml } : {}),
    blank,
  });
}

/** "Your page · 8 things" lines, as a quiet list. */
export function summaryHtml(lines: SummaryLine[]): string {
  if (!lines.length) return "";
  const rows = lines.map((l) =>
    `<tr><td style="padding:8px 0;border-top:1px solid #E7E3DA;font-size:15px;color:${INK};">${
      escapeHtml(l.label)
    }</td><td align="right" style="padding:8px 0;border-top:1px solid #E7E3DA;font-size:14px;color:#6B675F;">${l.count} ${
      l.count === 1 ? "thing" : "things"
    }</td></tr>`
  ).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 4px 0;">${rows}</table>`;
}

/** #4847 M38: the Gmail signature under the words, as Gmail lays it out ("-- " then the signature). */
export function signatureBlock(signatureHtml: string): string {
  return `<div class="gmail_signature" style="margin-top:18px;color:#444444;font-size:14px;line-height:1.5;">-- <br>${signatureHtml}</div>`;
}

/** The signature as plain text, for the text part. */
export function signatureText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One solid dark button (no ring), as the email standard asks. */
export function inkButton(text: string, href: string): string {
  return `<p style="margin:22px 0 18px 0;"><a href="${
    escapeHtml(href)
  }" style="display:inline-block;padding:14px 24px;border-radius:999px;background:${INK};color:#FFFFFF;font-weight:600;font-size:16px;text-decoration:none;">${
    escapeHtml(text)
  }</a></p>`;
}

export function renderSetupEmail(input: {
  words: SetupWords;
  values: SetupTokenValues;
  link: string | null;
  summary: SummaryLine[];
  markBlanks: boolean;
  /** #4847 M38: the chosen Gmail signature (already cleaned by gmailSend.cleanSignature), under the words. */
  signatureHtml?: string | null;
}): RenderedSetupEmail {
  const link = input.link ?? PREVIEW_LINK;
  const values: Record<string, string> = {
    ...(input.values as Record<string, string>),
    setup_link: link,
  };
  const blanks = setupBlanks(input.words, values);
  // A blank goes through the sanitizer as a marker and becomes a highlighted name after (preview only).
  const mark = (t: string) => (input.markBlanks ? `\u27e6${t}\u27e7` : "");
  const unmark = (html: string) =>
    html.replace(
      /\u27e6([a-z_]+)\u27e7/g,
      (_m, t: string) =>
        `<mark data-blank="${
          escapeHtml(t)
        }" style="background:#fde68a;color:${INK};border-radius:3px;padding:0 3px;">${
          escapeHtml(t.replace(/_/g, " "))
        }</mark>`,
    );
  const markText = (
    t: string,
  ) => (input.markBlanks ? `[${t.replace(/_/g, " ")}]` : "");
  const doc = (blocks: Array<Record<string, unknown>>) =>
    (blocks ?? []).map((b) =>
      typeof b.html === "string"
        ? { ...b, html: merge(b.html, values, true, mark) }
        : b
    ) as unknown as EmailContentBlock[];
  const before = renderDocumentHtml(doc(input.words.before));
  const after = renderDocumentHtml(doc(input.words.after));
  const headline = merge(input.words.headline, values, false, markText);
  const subject = merge(input.words.subject, values, false, markText);
  const button = merge(input.words.button, values, false, markText);
  // The headline goes through renderHeadline (escaped); a blank there shows as [name] in the preview.
  const sig = (input.signatureHtml ?? "").trim();
  const bodyHtml = renderHeadline(headline) + before.html +
    summaryHtml(input.summary) + inkButton(button, link) + after.html +
    (sig ? signatureBlock(sig) : "");
  const html = unmark(renderShell({
    preheader: `${headline}. It takes about 15 minutes and saves as you go.`,
    bodyHtml,
    supportEmail: "support@usemingla.com",
    footerAddress: "Mingla, Raleigh NC",
  }));
  const text = [
    headline,
    before.text,
    input.summary.map((l) => `${l.label} · ${l.count}`).join("\n"),
    `${button}: ${link}`,
    after.text,
    sig ? `-- \n${signatureText(sig)}` : "",
  ].filter((p) => p && p.trim()).join("\n\n").replace(
    /\u27e6([a-z_]+)\u27e7/g,
    (_m, t: string) => `[${t.replace(/_/g, " ")}]`,
  );
  return { subject, html, text, blanks };
}

/** The WhatsApp words: the approved template's body with the person and the business, then the link. */
export function setupWhatsAppText(
  kind: "request" | "reminder",
  values: SetupTokenValues,
  link: string | null,
): string {
  const first = (values.first_name ?? "").trim() || "there";
  const business = (values.business_name ?? values.business ?? "").trim() ||
    "your business";
  const body = kind === "request"
    ? `Hi ${first}, here's your Mingla setup page for ${business}. It takes about 15 minutes and saves as you go. You can also reply here with photos or files.`
    : `Hi ${first}, your Mingla setup page for ${business} is still open. It saves as you go, so you can pick up where you left off.`;
  return `${body}\n\nOpen setup page: ${link ?? PREVIEW_LINK}`;
}

/** wa.me with the words written in (a person presses send in their own WhatsApp). */
export function waMeUrl(e164: string, text: string): string {
  return `https://wa.me/${e164.replace(/[^0-9]/g, "")}?text=${
    encodeURIComponent(text)
  }`;
}
