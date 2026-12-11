/**
 * #4764 F6 — why a web Google/Apple sign-in came back without a session.
 *
 * The static return page (public/auth/callback.html) writes `cancelled` or
 * `failed` to sessionStorage before it sends the browser back to sign-in; the
 * sign-in screen takes it once. It never goes in the URL: React Navigation
 * keeps a route's original path when its params change, so a URL param could
 * not be taken off again, and a refresh would show the note twice.
 */
export const OAUTH_RETURN_KEY = "mingla.biz.auth.return";
export const OAUTH_RETURN_VALUES = ["cancelled", "failed"] as const;
export type OAuthReturn = (typeof OAUTH_RETURN_VALUES)[number];

export const parseOAuthReturn = (value: unknown): OAuthReturn | null =>
  (OAUTH_RETURN_VALUES as readonly unknown[]).includes(value) ? (value as OAuthReturn) : null;

// Handed out once. React's dev double mount reads it twice in the same tick,
// so the answer is kept until the current task ends, then forgotten: a later
// mount in this page load (sign out, / <-> /auth) shows no stale note.
let taken: { value: OAuthReturn | null } | null = null;

export function takeOAuthReturn(): OAuthReturn | null {
  if (taken) return taken.value;
  let value: OAuthReturn | null = null;
  try {
    const storage = typeof window !== "undefined" ? window.sessionStorage : undefined;
    if (storage) {
      value = parseOAuthReturn(storage.getItem(OAUTH_RETURN_KEY));
      storage.removeItem(OAUTH_RETURN_KEY);
    }
  } catch {
    value = null;
  }
  if (value === null) return null;
  taken = { value };
  setTimeout(() => {
    taken = { value: null };
  }, 0);
  return value;
}

/** Tests only: forget the answer handed out in this page load. */
export function resetOAuthReturnForTests(): void {
  taken = null;
}
