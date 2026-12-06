/**
 * #4734 SC-5..SC-8 — the Host chat kit's link rule (hostChatLinks.ts) and
 * opener (openHostChatLink.ts). Moved here from the #4420 link tests in wave 2
 * (gap 1): the brand thread keeps the older utils/messageLinks rule until
 * wave 3, so the kit's rule lives in the kit chunk and is tested on its own.
 *
 * FAILS ON REVERT: drop bare domains, mingla-business:// or the TLD list,
 * widen the opener past http(s) / mingla-business://, let a look-alike host
 * open in the app, or swallow a failed open, and a case below fails.
 */
import { describe, expect, jest, test } from "@jest/globals";

import { classifyMessageLink, isOpenableMessageLink, linkifyMessageText, messageLinkHref } from "../hostChatLinks";

const links = (text: string): string[] =>
  linkifyMessageText(text).flatMap((token) => (token.type === "link" ? [token.url] : []));

describe("#4734 SC-5 / SC-6 more things are links, and each knows where it opens", () => {
  test("https, www. and the #4420 trimming rules still hold", () => {
    expect(links("see https://x.com/a. and (https://y.com)")).toEqual(["https://x.com/a", "https://y.com"]);
    expect(links("www.y.com")).toEqual(["https://www.y.com"]);
    expect(isOpenableMessageLink("https://x.com")).toBe(true);
    expect(isOpenableMessageLink("ftp://x.com")).toBe(false);
  });

  test("bare domains on the fixed list, usemingla.com paths and mingla-business:// are links", () => {
    expect(links("go to usemingla.com/e/harmattan-friday now")).toEqual(["https://usemingla.com/e/harmattan-friday"]);
    expect(links("host.usemingla.com/events works")).toEqual(["https://host.usemingla.com/events"]);
    expect(links("open mingla-business://event/abc-123 please")).toEqual(["mingla-business://event/abc-123"]);
    expect(links("see usemingla.com.")).toEqual(["https://usemingla.com"]);
    expect(links("(usemingla.com/x)")).toEqual(["https://usemingla.com/x"]);
    expect(links("try mingla.ng and tickets.events")).toEqual(["https://mingla.ng", "https://tickets.events"]);
    expect(messageLinkHref("usemingla.com/x")).toBe("https://usemingla.com/x");
    expect(messageLinkHref("mingla-business://event/1")).toBe("mingla-business://event/1");
  });

  test("a link does not start mid-word, and a TLD off the list is plain text", () => {
    expect(links("foo.www.bar")).toEqual([]);
    expect(links("foo.www.bar.com")).toEqual(["https://foo.www.bar.com"]);
    expect(links("see notes.txt and report.pdf and app.exe and my.zip")).toEqual([]);
    expect(links("evil.com.attacker.xyz")).toEqual([]);
  });

  test("classification: app screen, store, browser, refused", () => {
    expect(classifyMessageLink("https://host.usemingla.com/events?x=1")).toEqual({ kind: "host_web", path: "/events?x=1" });
    expect(classifyMessageLink("https://host.usemingla.com")).toEqual({ kind: "host_web", path: "/" });
    expect(classifyMessageLink("mingla-business://event/1")).toEqual({ kind: "mingla_deep_link", url: "mingla-business://event/1", webPath: "/event/1" });
    expect(classifyMessageLink("https://apps.apple.com/app/id1")).toEqual({ kind: "store", url: "https://apps.apple.com/app/id1" });
    expect(classifyMessageLink("https://play.google.com/store/apps/details?id=x")).toMatchObject({ kind: "store" });
    // D9: usemingla.com is a browser link, never the Explorer app.
    expect(classifyMessageLink("https://usemingla.com/e/x")).toEqual({ kind: "browser", url: "https://usemingla.com/e/x" });
    expect(classifyMessageLink("javascript:alert(1)")).toEqual({ kind: "refused" });
    expect(classifyMessageLink("mingla-business://")).toEqual({ kind: "refused" });
  });
});

describe("#4734 SC-8 strings that must stay plain text (adversarial)", () => {
  test.each([
    "javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "a@b.com",
    "1.2.3",
    "e.g.",
    "file.txt",
    "foo.www.bar",
    "mail me at sam@usemingla.com",
    "version 2.4.1 shipped",
  ])("%j has no link", (input) => {
    expect(links(input)).toEqual([]);
  });

  test("the host cannot be spoofed: a look-alike host is a browser link, not the app", () => {
    expect(classifyMessageLink("https://host.usemingla.com.evil.io/x")).toMatchObject({ kind: "browser" });
    expect(classifyMessageLink("https://host.usemingla.com@evil.io/x")).toMatchObject({ kind: "browser" });
    expect(classifyMessageLink("https://apps.apple.com.evil.io/x")).toMatchObject({ kind: "browser" });
  });

  test.each([
    ["bare domain labels", "a.".repeat(50_000)],
    ["bare domain hyphens", "a-".repeat(50_000) + ".com"],
    ["many short bare domains", "a.io ".repeat(20_000)],
    ["no link", "a".repeat(100_000)],
  ])("a 100k-char pathological input (%s) linkifies in under 500 ms", (_label, input) => {
    const started = Date.now();
    linkifyMessageText(input);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe("#4734 SC-6 / SC-7 the opener", () => {
  const platform = { OS: "ios" };
  const openBrowserAsync = jest.fn<(url: string) => Promise<void>>();
  const openURL = jest.fn<(url: string) => Promise<void>>();
  const openExternal = jest.fn<(url: string) => void>();
  const parse = jest.fn<(url: string) => string | null>();

  jest.mock("react-native", () => ({ Platform: platform }));
  jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => openBrowserAsync(url) }));
  jest.mock("expo-linking", () => ({ openURL: (url: string) => openURL(url) }));
  jest.mock("../../../services/guestFunnelLink", () => ({ openExternal: (url: string) => openExternal(url) }));
  jest.mock("../../../services/businessNotificationRouting", () => ({ parseBusinessDeepLink: (url: string) => parse(url) }));

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { openHostChatLink } = require("../openHostChatLink") as typeof import("../openHostChatLink");

  const reset = (os: string): void => {
    platform.OS = os;
    openBrowserAsync.mockReset().mockResolvedValue(undefined);
    openURL.mockReset().mockResolvedValue(undefined);
    openExternal.mockReset();
    parse.mockReset();
  };

  test("a mappable Mingla link and a host.usemingla.com page push the in-app screen", async () => {
    reset("ios");
    const push = jest.fn<(path: string) => void>();
    parse.mockReturnValue("/event/abc");
    await openHostChatLink("mingla-business://event/abc", { push });
    await openHostChatLink("https://host.usemingla.com/events?x=1", { push });
    expect(push.mock.calls).toEqual([["/event/abc"], ["/events?x=1"]]);
    expect(openBrowserAsync).not.toHaveBeenCalled();
  });

  test("an unmappable Mingla link opens the same path on the web app", async () => {
    reset("ios");
    parse.mockReturnValue(null);
    await openHostChatLink("mingla-business://zzz/9", { push: jest.fn() });
    expect(openBrowserAsync).toHaveBeenCalledWith("https://host.usemingla.com/zzz/9");
  });

  test("a store link opens the store on phones and a new tab on web; other links the browser or a tab", async () => {
    reset("ios");
    await openHostChatLink("https://apps.apple.com/app/id1");
    expect(openURL).toHaveBeenCalledWith("https://apps.apple.com/app/id1");
    await openHostChatLink("https://usemingla.com/e/x");
    expect(openBrowserAsync).toHaveBeenCalledWith("https://usemingla.com/e/x");
    reset("web");
    await openHostChatLink("https://play.google.com/store/apps/details?id=x");
    await openHostChatLink("https://usemingla.com/e/x");
    expect(openExternal.mock.calls).toEqual([["https://play.google.com/store/apps/details?id=x"], ["https://usemingla.com/e/x"]]);
    expect(openURL).not.toHaveBeenCalled();
  });

  test("a refused scheme and a failing open both reject, so the screen can say so", async () => {
    reset("ios");
    await expect(openHostChatLink("javascript:alert(1)")).rejects.toThrow("unsafe_link");
    openBrowserAsync.mockRejectedValue(new Error("no browser"));
    await expect(openHostChatLink("https://usemingla.com")).rejects.toThrow("no browser");
  });
});
