/**
 * #4764 F11 — where app/_layout.tsx sends a signed-out web visit. It remembers
 * whether this tab has had a signed-in user since it loaded; once it has, a
 * later sign-out never resumes the page as `next` (the next person to sign in
 * here must not land on the previous person's page). See
 * signedOutRedirectTarget in utils/nextRoute.ts.
 */
import { useCallback, useEffect, useRef } from "react";

import { signedOutRedirectTarget } from "../utils/nextRoute";

export function useSignedOutRedirect(user: unknown): (pathname: string | null | undefined) => string {
  const tabHadUser = useRef(false);
  useEffect(() => {
    if (user) tabHadUser.current = true;
  }, [user]);
  return useCallback(
    (pathname: string | null | undefined) => signedOutRedirectTarget(pathname, tabHadUser.current),
    [],
  );
}
