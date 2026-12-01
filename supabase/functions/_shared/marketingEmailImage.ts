/**
 * #4656 — photos in an email Blast, server side.
 *
 * The composer stores a photo as `{{image:<public URL>}}` on its own line
 * (mingla-business/src/services/marketing/emailImageToken.ts). Here the token
 * becomes an email-safe `<img>`. Only a photo the composer uploaded renders:
 * an https URL on THIS project's Supabase host, in the public `brand_covers`
 * bucket, inside a brand's `marketing-email/` folder, with a generated file
 * name. Any other image token is removed, never rendered. Without a known
 * project host every image is removed (fail closed).
 */
import { escapeHtml } from "./email/escape.ts";

export const EMAIL_IMAGE_TOKEN_RE = /\{\{image:(https:\/\/[^\s"'<>{}]+)\}\}/g;

const EMAIL_IMAGE_PATH_RE =
  /^\/storage\/v1\/object\/public\/brand_covers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/marketing-email\/[a-z0-9]+\.(?:jpg|png|gif)$/;

/** True when `url` is a composer-uploaded photo on `projectUrl`'s host. Pure. */
export function isAllowedEmailImageUrl(url: string, projectUrl: string | null): boolean {
  if (projectUrl === null || projectUrl.trim().length === 0) return false;
  let project: URL;
  let candidate: URL;
  try {
    project = new URL(projectUrl);
    candidate = new URL(url);
  } catch {
    return false;
  }
  if (candidate.protocol !== "https:") return false;
  if (candidate.host !== project.host) return false;
  if (candidate.search.length > 0 || candidate.hash.length > 0) return false;
  return EMAIL_IMAGE_PATH_RE.test(candidate.pathname);
}

/** The `<img>` an inbox shows: full width of the 600px shell, rounded. */
export function renderEmailImageHtml(url: string): string {
  return `<img src="${escapeHtml(url)}" alt="" width="544" style="display:block;width:100%;max-width:544px;height:auto;border:0;outline:none;text-decoration:none;border-radius:12px;margin:12px 0;" />`;
}

/** Replace every photo token: allowed → `<img>`, anything else → removed. */
export function renderEmailImageTokens(body: string, projectUrl: string | null): string {
  return body.replace(EMAIL_IMAGE_TOKEN_RE, (_match, url: string) =>
    isAllowedEmailImageUrl(url, projectUrl) ? renderEmailImageHtml(url) : ""
  );
}

/** A block that is only a photo token renders as an image, not inside `<p>`. */
export function imageBlockIsStandalone(block: string): boolean {
  return /^\{\{image:https:\/\/[^\s"'<>{}]+\}\}$/.test(block.trim());
}
