// MINGLA-INVARIANT: I-4764-SIGN-IN-FULL-WINDOW | issue #4764 | On a native tablet the sign-in routes "/" and "/auth" get the full window (no 720 column) while every other Host screen keeps the centred column, and web is never columned.
/**
 * #4764 Phase 1 — sign-in picks its own tablet layout (video beside or above a
 * panel), so `nativeTabletColumnWidth` must not squeeze it into the #4490 720
 * column. Everything else on a native tablet keeps the column.
 *
 * fails-on-revert: drop the sign-in exemption (sign-in squeezed to 720 again),
 * widen it to a prefix (`/brand/1` or `/authx` losing the column), or column
 * the web.
 */
import { describe, expect, test } from "@jest/globals";

import { suiteFormMaxWidth } from "../../constants/designSystem";
import { isSignInLayoutRoute, nativeTabletColumnWidth } from "../deviceOrientation";

describe("#4764 isSignInLayoutRoute", () => {
  test.each([
    ["/", true],
    ["/auth", true],
    ["/auth/", false],
    ["/auth/callback", false],
    ["/authx", false],
    ["/brand/1", false],
    ["", false],
    [null, false],
    [undefined, false],
  ] as [string | null | undefined, boolean][])("%p -> %s", (pathname, expected) => {
    expect(isSignInLayoutRoute(pathname)).toBe(expected);
  });
});

describe("#4764 native tablet column on sign-in", () => {
  test("the column is 720 wide", () => {
    expect(suiteFormMaxWidth).toBe(720);
  });

  const TABLETS: [number, number][] = [
    [1366, 1024],
    [820, 1180],
  ];

  test.each(
    TABLETS.flatMap(([width, height]) =>
      ["ios", "android"].flatMap((platform) =>
        ["/", "/auth"].map((pathname) => [platform, width, height, pathname] as const),
      ),
    ),
  )("%s %i x %i %s -> full window (null)", (platform, width, height, pathname) => {
    expect(nativeTabletColumnWidth({ platform, window: { width, height }, pathname })).toBeNull();
  });

  test.each(
    TABLETS.flatMap(([width, height]) =>
      ["ios", "android"].map((platform) => [platform, width, height] as const),
    ),
  )("%s %i x %i /brand/1 -> still 720", (platform, width, height) => {
    expect(nativeTabletColumnWidth({ platform, window: { width, height }, pathname: "/brand/1" })).toBe(720);
  });

  test.each(TABLETS)("%i x %i /authx -> still 720 (exact match only)", (width, height) => {
    expect(nativeTabletColumnWidth({ platform: "ios", window: { width, height }, pathname: "/authx" })).toBe(720);
  });

  test.each(
    TABLETS.flatMap(([width, height]) =>
      ["/", "/auth", "/brand/1"].map((pathname) => [width, height, pathname] as const),
    ),
  )("web %i x %i %s -> null", (width, height, pathname) => {
    expect(nativeTabletColumnWidth({ platform: "web", window: { width, height }, pathname })).toBeNull();
  });
});
