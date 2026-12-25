// #4931 — a host's page link (`mingla://b/<slug>`) from a push or a list row
// opens Explorer's host page, never Home. The web form keeps being opened by
// the router alone, once.
import { assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import {
  executeDeepLink,
  parseDeepLink,
  shellSkipsRouterLink,
} from "../deepLinkService.ts";

const PAGE = { kind: "route", path: "/b/lantern-room" } as const;

Deno.test("#4931 the link lands on the host's page", () => {
  const dest = parseDeepLink("mingla://b/lantern-room");
  assertEquals(dest, PAGE);
  let opened: string | null = null;
  let page: string | null = null;
  executeDeepLink(dest, {
    openRouterPath: (path: string) => { opened = path; },
    setCurrentPage: (next: string) => { page = next; },
  });
  assertEquals(opened, "/b/lantern-room");
  assertEquals(page, null);
});

Deno.test("#4931 the web link is left to the router, which already opened it", () => {
  for (const link of ["https://usemingla.com/b/lantern-room", "https://usemingla.com/b/lantern-room?ms=abc"]) {
    assertEquals(parseDeepLink(link), PAGE);
    assertEquals(shellSkipsRouterLink(parseDeepLink(link), true), true);
  }
});

Deno.test("#4931 only a brand page shape is taken", () => {
  for (const link of ["mingla://b", "mingla://b/", "mingla://b/..", "mingla://b/a/v/the-bar"]) {
    assertEquals(parseDeepLink(link), null, link);
  }
});
