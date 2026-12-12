/**
 * #4764 F11 — where app/_layout.tsx sends a signed-out web visit. It remembers
 * whether this tab has had a signed-in user since it loaded; once it has, a
 * later sign-out never resumes the page as `next` (the next person to sign in
 * here must not land on the previous person's page). See
 * signedOutRedirectTarget in utils/nextRoute.ts.
 */
import { useCallback, useEffect, useRef } from "react";

import { signedOutRedirectTarget } from "../utils/nextRoute";

type LocationLike = { pathname: string; search: string; hash: string };

/**
 * The page to resume, with its query and fragment: expo-router's pathname
 * drops them, and some allowlisted pages need them (the bank-setup return
 * `/brand/new?resume_brand=<id>`, the Ari draft `/ari?draft=<id>`). Only used
 * when the browser is on that same path, so a stale location never wins.
 */
export const resumablePage = (
  pathname: string | null | undefined,
  location: LocationLike | null | undefined,
): string | null | undefined => {
  if (location == null || pathname == null || location.pathname !== pathname) return pathname;
  return `${location.pathname}${location.search}${location.hash}`;
};

const browserLocation = (): LocationLike | null =>
  typeof window === "undefined" || window.location == null ? null : window.location;

export function useSignedOutRedirect(user: unknown): (pathname: string | null | undefined) => string {
  const tabHadUser = useRef(false);
  useEffect(() => {
    if (user) tabHadUser.current = true;
  }, [user]);
  return useCallback(
    (pathname: string | null | undefined) =>
      signedOutRedirectTarget(resumablePage(pathname, browserLocation()), tabHadUser.current),
    [],
  );
}
