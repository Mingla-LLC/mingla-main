/**
 * #4656 — photos in an email Blast.
 *
 * The composer stores the email body as a token string (see
 * `tenTapTokenBridge`), never raw HTML. A photo is stored the same way an event
 * card is: `{{image:<public URL>}}` on its own line. The send path
 * (`supabase/functions/_shared/marketingEmailRender.ts`) turns the token into an
 * email-safe `<img>`; the preview draws it; plain-text uses (SMS / push
 * prefill) drop it.
 *
 * Only a photo the composer uploaded is allowed: an https URL in the public
 * `brand_covers` bucket, inside a brand's `marketing-email/` folder, with a
 * generated file name. Anything else in a token is dropped, never rendered.
 * The server mirrors this rule and also pins the Supabase host.
 */

/** `{{image:https://…}}` — group 1 is the URL. No quotes, spaces or braces. */
export const EMAIL_IMAGE_TOKEN_SOURCE = String.raw`\{\{image:(https:\/\/[^\s"'<>{}]+)\}\}`;

const EMAIL_IMAGE_PATH_RE =
  /\/storage\/v1\/object\/public\/brand_covers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/marketing-email\/[a-z0-9]+\.(?:jpg|png|gif)$/;

/** True for a photo URL the composer itself produced. Pure. */
export function isMarketingEmailImageUrl(url: string): boolean {
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?\//i.test(url)) return false;
  if (/[\s"'<>{}]/.test(url)) return false;
  const pathStart = url.indexOf("/", "https://".length);
  return EMAIL_IMAGE_PATH_RE.test(url.slice(pathStart));
}

/** The stored token for a photo URL, or null when the URL is not allowed. */
export function emailImageToken(url: string): string | null {
  return isMarketingEmailImageUrl(url) ? `{{image:${url}}}` : null;
}

/** Remove every photo token (for plain-text uses of the body). Pure. */
export function stripEmailImageTokens(text: string): string {
  return text.replace(new RegExp(EMAIL_IMAGE_TOKEN_SOURCE, "g"), " ");
}
