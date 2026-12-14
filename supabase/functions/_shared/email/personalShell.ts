// #4847: the plain, personal email layout a teammate's card email uses (no brand frame), kept with the other
// email shells so there is one home for email HTML.
import { escapeHtml } from "./escape.ts";

/** #4847: a plain email page: the words, then "-- " and the signature, as Gmail lays it out. */
export function personalShell(
  subject: string,
  bodyHtml: string,
  signatureHtml: string,
  unsubscribeUrl: string | null,
): string {
  const sig = signatureHtml
    ? `<div class="gmail_signature" style="margin-top:18px;color:#444444;">-- <br>${signatureHtml}</div>`
    : "";
  const unsub = unsubscribeUrl
    ? `<p style="margin:24px 0 0 0;font-size:12px;color:#777777;"><a href="${
      escapeHtml(unsubscribeUrl)
    }" style="color:#777777;">Unsubscribe</a></p>`
    : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${
    escapeHtml(subject)
  }</title></head><body style="margin:0;padding:16px;background:#FFFFFF;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222;"><div style="max-width:640px;">${bodyHtml}${sig}${unsub}</div></body></html>`;
}
