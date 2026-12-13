// MINGLA-INVARIANT: I-4764-SIGNED-OUT-REDIRECT | issue #4764 | A cold signed-out web visit to an allowlisted page goes to /auth?next=<page> only while this tab has never had a user; anything else, and any visit after a sign-out, goes to "/".
/**
 * #4764 Phase 1 (F11) — signedOutRedirectTarget (utils/nextRoute.ts), which
 * app/_layout.tsx's `redirectToSignIn` branch returns as its Redirect.
 *
 * fails-on-revert: resume after a sign-out (the next person lands on the
 * previous person's page), never resume, resume a page off the allowlist, or
 * hand the page over unencoded.
 */
import { describe, expect, test } from "@jest/globals";

import { signedOutRedirectTarget } from "../nextRoute";

describe("#4764 F11 signedOutRedirectTarget", () => {
  test.each([
    ["/brand/123", "/auth?next=%2Fbrand%2F123"],
    ["/stay/abc", "/auth?next=%2Fstay%2Fabc"],
    ["/join/referral/tok123", "/auth?next=%2Fjoin%2Freferral%2Ftok123"],
    ["/event/create", "/auth?next=%2Fevent%2Fcreate"],
  ])("a cold visit to %s resumes there: %s", (pathname, href) => {
    expect(signedOutRedirectTarget(pathname, false)).toBe(href);
  });

  test.each([["/settings"], ["/account"], ["/stay/pay/x"], ["/stay/pay"], ["//evil.example"], [""], [null], [undefined]])(
    "a page off the allowlist (%p) goes to /",
    (pathname) => {
      expect(signedOutRedirectTarget(pathname, false)).toBe("/");
    },
  );

  test.each([["/brand/123"], ["/stay/abc"], ["/join/referral/tok123"], ["/settings"]])(
    "after this tab had a user, %s goes to / (never the previous person's page)",
    (pathname) => {
      expect(signedOutRedirectTarget(pathname, true)).toBe("/");
    },
  );
});
