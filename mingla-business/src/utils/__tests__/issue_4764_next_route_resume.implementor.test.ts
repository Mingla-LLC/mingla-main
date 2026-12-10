// MINGLA-INVARIANT: I-4764-NEXT-ROUTE-RESUME | issue #4764 | A sign-in may resume to /stay/<group> or /join/referral/<token> with exactly one non-empty segment (never /stay/pay/...), and the web gate's resume target is /auth?next=<encoded page> only for an allowlisted page.
/**
 * #4764 Phase 1 (F11) — two routes that already sent `/auth?next=` were being
 * dropped by `sanitizeNextRoute`; they are now accepted with exactly one
 * segment after the head. `signInResumeTarget` is what the web auth gate in
 * app/_layout.tsx redirects to.
 *
 * fails-on-revert: drop the one-segment rule (`/stay/abc` rejected again),
 * widen it to a prefix (`/stay/pay/x` or `/stay/a/b` accepted), forget the
 * `pay` reservation, or change the resume URL shape.
 */
import { describe, expect, test } from "@jest/globals";

import { NEXT_ROUTE_ALLOWLIST, sanitizeNextRoute, signInResumeTarget } from "../nextRoute";

describe("#4764 F11 one-segment resume routes", () => {
  test.each([
    ["/stay/abc", "/stay/abc"],
    ["/stay/abc/", "/stay/abc/"],
    ["/stay/9f1c2d3e-0000-4000-8000-000000000001", "/stay/9f1c2d3e-0000-4000-8000-000000000001"],
    ["/stay/abc?tab=guests", "/stay/abc?tab=guests"],
    ["/join/referral/tok123", "/join/referral/tok123"],
    ["/join/referral/tok123/", "/join/referral/tok123/"],
  ])("accepts %s", (raw, expected) => {
    expect(sanitizeNextRoute(raw)).toBe(expected);
  });

  test.each([
    "/stay",
    "/stay/",
    "/stay/pay",
    "/stay/pay/",
    "/stay/pay/x",
    "/stay/a/b",
    "/stayx/a",
    "/stay-evil/a",
    "/stay-abc",
    "/stayabc",
    "/stay//",
    "/stay//abc",
    "/join",
    "/join/",
    "/join/referral",
    "/join/referral/",
    "/join/referral/a/b",
    "/join/referralx/a",
    "/join/referraltok123",
    "/join/referral//",
    "/join/other/a",
    "/stay%2Fpay%2Fx",
    "/stay/pay%2Fx",
    "/stay/abc%2Fdef",
    "/stay/../brand/1",
    "/stay/%2e%2e/brand/1",
    "/stay/.",
    "/stay/..",
    "/join/referral/..",
    "//stay/abc",
  ])("rejects %s", (raw) => {
    expect(sanitizeNextRoute(raw)).toBeNull();
  });

  test("the exported static allowlist is unchanged (5 entries)", () => {
    expect(NEXT_ROUTE_ALLOWLIST).toHaveLength(5);
    expect(NEXT_ROUTE_ALLOWLIST).not.toContain("/stay");
    expect(NEXT_ROUTE_ALLOWLIST).not.toContain("/join/referral");
  });
});

describe("#4764 F11 signInResumeTarget", () => {
  test.each([
    ["/brand/123", "/auth?next=%2Fbrand%2F123"],
    ["/stay/abc", "/auth?next=%2Fstay%2Fabc"],
    ["/join/referral/tok123", "/auth?next=%2Fjoin%2Freferral%2Ftok123"],
    ["/event/create", "/auth?next=%2Fevent%2Fcreate"],
  ])("%s -> %s", (pathname, target) => {
    expect(signInResumeTarget(pathname)).toBe(target);
  });

  test.each([["/settings"], ["/"], ["/auth"], ["/stay/pay/x"], ["//evil.com"], [""], [null], [undefined]])(
    "%p -> null (the gate keeps sending to /)",
    (pathname) => {
      expect(signInResumeTarget(pathname as string | null | undefined)).toBeNull();
    },
  );

  test("the target is itself a sign-in route, so it can never loop", () => {
    const target = signInResumeTarget("/brand/123");
    expect(target!.startsWith("/auth?")).toBe(true);
    const next = new URLSearchParams(target!.slice("/auth?".length)).get("next");
    expect(sanitizeNextRoute(next)).toBe("/brand/123");
  });
});
