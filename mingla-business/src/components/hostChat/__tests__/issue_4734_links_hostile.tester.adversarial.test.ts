/**
 * #4734 tester adversarial (no-device leg) — the one Host chat link rule under
 * hostile input, and where each link is sent.
 *
 * Different angle from issue_4734_host_chat_links.test.ts: time-bounded
 * pathological shapes (not just length), mixed-case and smuggled schemes,
 * userinfo / port / backslash host tricks, RTL and zero-width characters,
 * links next to @mentions, and the opener's refusal and fallbacks with the
 * native modules stubbed.
 */
import { performance } from "node:perf_hooks";

const mockOpenBrowser = jest.fn(async (_url: string) => undefined);
const mockOpenURL = jest.fn(async (_url: string) => undefined);
const mockOpenExternal = jest.fn((_url: string) => undefined);
const mockPlatform = { OS: "ios" };
jest.mock("react-native", () => ({ Platform: mockPlatform }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));
jest.mock("expo-linking", () => ({ openURL: (url: string) => mockOpenURL(url) }));
jest.mock("../../../services/guestFunnelLink", () => ({ openExternal: (url: string) => mockOpenExternal(url) }));
jest.mock("../../../services/businessNotificationRouting", () => ({
  parseBusinessDeepLink: (link: string) => (link.startsWith("mingla-business://event/") ? `/event/${link.split("/").pop()}` : null),
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { linkifyMessageText, classifyMessageLink, isOpenableMessageLink } = require("../hostChatLinks") as typeof import("../hostChatLinks");
const { segmentChatText } = require("../hostChatSegments") as typeof import("../hostChatSegments");
const { openHostChatLink } = require("../openHostChatLink") as typeof import("../openHostChatLink");
/* eslint-enable @typescript-eslint/no-require-imports */

const links = (text: string): string[] => linkifyMessageText(text).filter((t) => t.type === "link").map((t) => (t as { url: string }).url);
const linkTexts = (text: string): string[] => linkifyMessageText(text).filter((t) => t.type === "link").map((t) => t.text);

describe("L1 SC-8 and smuggled schemes stay plain text", () => {
  test.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  JAVASCRIPT:alert(document.cookie)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "DATA:text/html,<b>x</b>",
    "file:///etc/passwd",
    "vbscript:msgbox(1)",
    "a@b.com",
    "first.last@mingla.co",
    "1.2.3",
    "10.0.0.1",
    "e.g.",
    "i.e. this",
    "file.txt",
    "report.pdf",
    "foo.www.bar",
    "example.xyz",
    "example.museum/path",
    "intent://scan/#Intent;scheme=zxing;end",
    "mailto:a@b.com",
    "tel:+2348000000000",
  ])("%j has no link", (text) => {
    expect(links(text)).toEqual([]);
  });

  test("a scheme hidden in front of a www. address opens only the https address", () => {
    // ":" before www. is not a word character, so the www. part is a link, but as https.
    for (const url of links("javascript:www.evil.com")) expect(url).toMatch(/^https:\/\/www\.evil\.com$/);
    expect(links("JaVaScRiPt://www.evil.com")).toEqual([]);
  });

  test("every url linkify hands out is openable and http(s) or mingla-business only", () => {
    const sample = "see HTTPS://Mingla.co/x, www.a.io. b.ng/c? (c.com) [d.events] mingla-business://event/1! x.uk/a_(b)";
    for (const url of links(sample)) {
      expect(isOpenableMessageLink(url)).toBe(true);
      expect(url).toMatch(/^(https?:\/\/|mingla-business:\/\/)/i);
    }
    expect(linkTexts(sample)).toEqual(["HTTPS://Mingla.co/x", "www.a.io", "b.ng/c", "c.com", "d.events", "mingla-business://event/1", "x.uk/a_(b)"]);
  });
});

describe("L2 trailing punctuation and brackets", () => {
  test.each([
    ["Go to https://x.com/a.", "https://x.com/a"],
    ["Is it https://x.com/a?", "https://x.com/a"],
    ["(see https://x.com/a)", "https://x.com/a"],
    ["\"https://x.com/a\"", "https://x.com/a"],
    ["https://x.com/a...!!!", "https://x.com/a"],
    ["usemingla.com/e/x;", "https://usemingla.com/e/x"],
    ["https://en.wikipedia.org/wiki/A_(b)", "https://en.wikipedia.org/wiki/A_(b)"],
  ])("%j -> %j", (text, url) => {
    expect(links(text)).toEqual([url]);
  });
});

describe("L3 pathological input finishes fast (no catastrophic backtracking)", () => {
  const budgetMs = 250;
  const shapes: [string, string][] = [
    ["one 200k label", "a".repeat(200_000)],
    ["200k hyphen run", `a${"-".repeat(200_000)}`],
    ["label-dot chain with no tld", `${"a.".repeat(60_000)}x`],
    ["hyphen labels with no tld", `${"a-a.".repeat(40_000)}zz`],
    ["many bare words", "word.com ".repeat(20_000)],
    ["www run", "www.".repeat(50_000)],
    ["explicit url with 100k brackets", `https://x.com/${")".repeat(100_000)}`],
    ["explicit url with 100k dots", `https://x.com/${".".repeat(100_000)}`],
    ["open brackets then domain", `${"(".repeat(100_000)}x.com`],
    ["near-tld tails", `${"a.co".repeat(50_000)}m-`],
  ];
  test.each(shapes)("%s", (_label, text) => {
    const start = performance.now();
    linkifyMessageText(text);
    expect(performance.now() - start).toBeLessThan(budgetMs);
  });
});

describe("L4 look-alike hosts never open in the app", () => {
  test.each([
    "https://host.usemingla.com@evil.io/team",
    "https://host.usemingla.com:443@evil.io/team",
    "https://host.usemingla.com.evil.io/team",
    "https://evil.io/host.usemingla.com/team",
    "https://host.usemingla.com\\@evil.io",
    "https://xhost.usemingla.com/team",
  ])("%j is a plain browser link", (url) => {
    expect(classifyMessageLink(url).kind).toBe("browser");
  });

  test("upper-case Mingla host still maps in the app (case-insensitive host)", () => {
    expect(classifyMessageLink("https://HOST.UseMingla.com/team?tab=support")).toEqual({ kind: "host_web", path: "/team?tab=support" });
  });

  test("an unmappable mingla-business link can only ever reach the web app's own origin", () => {
    for (const raw of ["mingla-business:////evil.com", "mingla-business://@evil.com", "mingla-business://javascript:alert(1)"]) {
      const target = classifyMessageLink(raw);
      expect(target.kind).toBe("mingla_deep_link");
      expect(`https://host.usemingla.com${(target as { webPath: string }).webPath}`).toMatch(/^https:\/\/host\.usemingla\.com\/[^/]/);
    }
  });
});

describe("L5 unicode tricks", () => {
  // [#4734 rework 1, P3-f] changed with the product: a link holding a
  // bidirectional mark or override is no longer drawn as a link at all (it can
  // read as another address), instead of being kept with the mark in its text.
  test("a link holding a bidirectional override or mark is plain text, never a link", () => {
    for (const mark of ["\u202E", "\u202D", "\u2066", "\u2067", "\u2069", "\u200E", "\u200F", "\u061C"]) {
      const text = `see https://evil.com/${mark}moc.elgoog now`;
      expect(linkifyMessageText(text).filter((t) => t.type === "link")).toEqual([]);
      expect(linkifyMessageText(text).map((t) => t.text).join("")).toBe(text);
    }
    expect(linkifyMessageText("https://evil.com/moc.elgoog").filter((t) => t.type === "link")).toHaveLength(1);
  });

  test("a zero-width space does not let a bare look-alike reach the in-app route", () => {
    for (const url of links("https://host.usemingla.com​.evil.io/x")) expect(classifyMessageLink(url).kind).toBe("browser");
  });
});

describe("L6 links and @mentions", () => {
  test("a mention right before a link keeps both", () => {
    const tokens = segmentChatText("@Ada https://x.com/a", ["Ada"]);
    expect(tokens.map((t) => t.type)).toEqual(["mention", "text", "link"]);
  });

  test("a link inside a mention name stays a mention (never a link)", () => {
    const tokens = segmentChatText("hi @www.evil.com there", ["www.evil.com"]);
    expect(tokens.filter((t) => t.type === "link")).toEqual([]);
  });

  // P3 finding (tester leg 1): mentions are split first, so a teammate's name
  // that appears inside a URL path cuts the link short. The tapped link opens
  // https://x.com/u/ instead of https://x.com/u/@Ada.
  test("a URL whose path contains @Name stays one whole link", () => {
    const tokens = segmentChatText("profile https://x.com/u/@Ada ok", ["Ada"]);
    expect(tokens.filter((t) => t.type === "link").map((t) => (t as { url: string }).url)).toEqual(["https://x.com/u/@Ada"]);
  });
});

describe("L7 the opener: refusal and fallbacks (phones and web)", () => {
  beforeEach(() => {
    mockOpenBrowser.mockClear();
    mockOpenURL.mockClear();
    mockOpenExternal.mockClear();
    mockPlatform.OS = "ios";
  });

  test.each(["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "", "ftp://x.com"])("%j is refused with an error the caller can show", async (url) => {
    await expect(openHostChatLink(url, { push: jest.fn() })).rejects.toThrow("unsafe_link");
    expect(mockOpenBrowser).not.toHaveBeenCalled();
    expect(mockOpenURL).not.toHaveBeenCalled();
  });

  test("an in-app link with no router falls back to the browser, never throws", async () => {
    await openHostChatLink("https://host.usemingla.com/team");
    expect(mockOpenBrowser).toHaveBeenCalledWith("https://host.usemingla.com/team");
  });

  test("a mappable mingla-business link pushes the mapped route; an unmappable one opens the web app", async () => {
    const push = jest.fn();
    await openHostChatLink("mingla-business://event/e1", { push });
    expect(push).toHaveBeenCalledWith("/event/e1");
    await openHostChatLink("mingla-business://nowhere/x", { push });
    expect(mockOpenBrowser).toHaveBeenCalledWith("https://host.usemingla.com/nowhere/x");
  });

  test("store links: the store on phones, a new tab on web", async () => {
    await openHostChatLink("https://apps.apple.com/app/id1");
    expect(mockOpenURL).toHaveBeenCalledWith("https://apps.apple.com/app/id1");
    mockPlatform.OS = "web";
    await openHostChatLink("https://play.google.com/store/apps/details?id=x");
    expect(mockOpenExternal).toHaveBeenCalledWith("https://play.google.com/store/apps/details?id=x");
    expect(mockOpenURL).toHaveBeenCalledTimes(1);
  });

  test("a browser failure on a phone rejects (so the caller can say Couldn't open this link)", async () => {
    mockOpenBrowser.mockRejectedValueOnce(new Error("no browser"));
    await expect(openHostChatLink("https://usemingla.com/e/x")).rejects.toThrow("no browser");
  });
});
