// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
// #4814 (RC-4b) — `https://usemingla.com/s/<code>` parses to the /s/ route.
// Before, parseDeepLink had no `s` case, so a link saved while signed out was
// replayed as null and dropped, and the shell pushed a second copy of a link
// expo-router had already opened.
// FAILS-ON-REVERT: delete `case 's'` in deepLinkService.ts and every
// assertion that expects a route fails (parseDeepLink returns null).
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { executeDeepLink, parseDeepLink, shellSkipsRouterLink } from "../deepLinkService.ts";

const CODE = "Aa0Bb1Cc2Dd3Ee4F";

Deno.test("#4814 an https /s/ link parses to the /s/ route", () => {
  assertEquals(parseDeepLink(`https://usemingla.com/s/${CODE}`), { kind: "route", path: `/s/${CODE}` });
  assertEquals(parseDeepLink(`https://host.usemingla.com/s/${CODE}?ms=x`), { kind: "route", path: `/s/${CODE}` });
  assertEquals(parseDeepLink(`mingla://s/${CODE}`), { kind: "route", path: `/s/${CODE}` });
});

Deno.test("#4814 a malformed share code is rejected", () => {
  assertEquals(parseDeepLink("https://usemingla.com/s/short"), null);
  assertEquals(parseDeepLink("https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4F5"), null);
  assertEquals(parseDeepLink("https://usemingla.com/s/Aa0Bb1Cc2Dd3Ee4!"), null);
  assertEquals(parseDeepLink("https://usemingla.com/s"), null);
});

Deno.test("#4814 an OS link expo-router opened is not pushed twice", () => {
  const dest = parseDeepLink(`https://usemingla.com/s/${CODE}`);
  assertEquals(shellSkipsRouterLink(dest, true), true);
  assertEquals(shellSkipsRouterLink(dest, false), false);
});

Deno.test("#4814 a saved https /s/ link replays through openRouterPath", () => {
  const pushed: string[] = [];
  executeDeepLink(parseDeepLink(`https://usemingla.com/s/${CODE}`), {
    setCurrentPage: () => {},
    openRouterPath: (path: string) => pushed.push(path),
  });
  assertEquals(pushed, [`/s/${CODE}`]);
});
