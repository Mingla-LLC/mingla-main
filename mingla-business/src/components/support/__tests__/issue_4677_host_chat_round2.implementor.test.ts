// MINGLA-INVARIANT: I-4677-HOST-BANNER-WHO-SPOKE-LAST | issue #4677 | the Host support banner and request list follow who spoke last: after a Mingla reply "Mingla replied. Reply if you need anything else.", after the host's message "Waiting on Mingla", closed keeps the closed copy; "Waiting on you" never shows (R2-4 here).
// MINGLA-INVARIANT: I-4677-HOST-NO-STAFF-SYSTEM-LINES | issue #4677 | the host's thread never shows a staff-only system line ("Reopened automatically") or an internal note; "{name} from Mingla joined" stays (R2-6 here; the server stores the line internal, #4677 SQL suite T-ROUND2).
/**
 * #4677 round 2 of Seth's walkthrough (a live host and staff chat), Host
 * app side:
 *   R2-3  desktop web: Enter sends, Shift+Enter is a new line; phones (native
 *         or a touch browser) keep Return as a new line; IME composition never sends
 *   R2-4  the banner and the list label follow who spoke last
 *   R2-5  the thread opens on the newest message, follows new ones at the
 *         bottom, and shows a "New message" pill when the host scrolled up
 *   R2-6  staff-only system lines are hidden from the host, not from staff
 *
 * FAILS-ON-REVERT: putting "waiting_you" back fails R2-4; dropping the
 * system-line filter fails R2-6; removing the Enter rule fails R2-3; a thread
 * that always scrolls (or never does) fails R2-5.
 */
import fs from "fs";
import path from "path";

import {
  composerEnterSends,
  isDesktopWebPointer,
  supportBannerTitle,
  supportCopy,
  supportListStatusKey,
  supportStatusBanner,
  threadNearBottom,
  threadScrollAction,
  visibleSupportMessages,
} from "../supportRequestModel";

const NOW = Date.parse("2026-12-01T12:00:00Z");

describe("#4677 R2-3: Enter sends on desktop web", () => {
  test("Enter sends, Shift+Enter does not", () => {
    expect(composerEnterSends({ key: "Enter", shiftKey: false, nativeEvent: {} }, true)).toBe(true);
    expect(composerEnterSends({ key: "Enter", shiftKey: true, nativeEvent: {} }, true)).toBe(false);
    expect(composerEnterSends({ nativeEvent: { key: "Enter", shiftKey: true } }, true)).toBe(false);
    expect(composerEnterSends({ key: "a", nativeEvent: {} }, true)).toBe(false);
  });
  test("composing (IME) and modifier keys never send", () => {
    expect(composerEnterSends({ key: "Enter", nativeEvent: { isComposing: true } }, true)).toBe(false);
    expect(composerEnterSends({ key: "Enter", nativeEvent: { keyCode: 229 } }, true)).toBe(false);
    expect(composerEnterSends({ key: "Enter", metaKey: true, nativeEvent: {} }, true)).toBe(false);
  });
  test("phones keep Return as a new line", () => {
    expect(composerEnterSends({ key: "Enter", nativeEvent: {} }, false)).toBe(false);
    expect(isDesktopWebPointer("ios", () => ({ matches: true }))).toBe(false);
    expect(isDesktopWebPointer("android", () => ({ matches: true }))).toBe(false);
    expect(isDesktopWebPointer("web", () => ({ matches: false }))).toBe(false);
    expect(isDesktopWebPointer("web", undefined)).toBe(false);
    expect(isDesktopWebPointer("web", (q) => ({ matches: q === "(hover: hover) and (pointer: fine)" }))).toBe(true);
  });
});

describe("#4677 R2-4: the banner follows who spoke last", () => {
  test("after a Mingla reply", () => {
    const b = supportStatusBanner({ status: "pending", last_sender_kind: "staff" }, NOW);
    expect(b.kind).toBe("mingla_replied");
    expect(supportBannerTitle(b.kind)).toBe("Mingla replied. Reply if you need anything else.");
    // A plain Send keeps the conversation open: still "Mingla replied".
    expect(supportStatusBanner({ status: "open", last_sender_kind: "staff" }, NOW).kind).toBe("mingla_replied");
  });
  test("after the host's message", () => {
    const b = supportStatusBanner({ status: "open", last_sender_kind: "customer" }, NOW);
    expect(supportBannerTitle(b.kind)).toBe("Waiting on Mingla");
    // Even if the internal status still says pending.
    expect(supportStatusBanner({ status: "pending", last_sender_kind: "customer" }, NOW).kind).toBe("waiting_mingla");
    expect(supportStatusBanner({ status: "new", last_sender_kind: null }, NOW).kind).toBe("waiting_mingla");
  });
  test("closed keeps its copy", () => {
    const b = supportStatusBanner({ status: "closed", last_sender_kind: "staff" }, NOW);
    expect(supportBannerTitle(b.kind)).toBe("This request is closed");
  });
  test("the request list says the same", () => {
    expect(supportCopy(supportListStatusKey({ status: "pending", last_sender_kind: "staff" }))).toBe("Mingla replied");
    expect(supportCopy(supportListStatusKey({ status: "pending", last_sender_kind: "customer" }))).toBe("Waiting on Mingla");
    expect(supportCopy(supportListStatusKey({ status: "closed", last_sender_kind: "staff" }))).toBe("Closed");
  });
  test('"Waiting on you" is gone from the host copy and the thread', () => {
    const json = fs.readFileSync(path.join(__dirname, "../../../i18n/locales/en/hostSupport.json"), "utf8");
    expect(json).not.toMatch(/Waiting on you/);
    const thread = fs.readFileSync(path.join(__dirname, "../SupportThreadCore.tsx"), "utf8");
    expect(thread).not.toMatch(/waiting_you/);
    expect(thread).toMatch(/\{supportBannerTitle\(banner\.kind\)\}/);
  });
});

describe("#4677 R2-5: the thread follows the newest message", () => {
  test("opening jumps to the newest; an empty thread does nothing", () => {
    expect(threadScrollAction({ previousCount: null, count: 4, nearBottom: true, newestIsMine: false })).toBe("jump");
    expect(threadScrollAction({ previousCount: null, count: 0, nearBottom: true, newestIsMine: false })).toBe("none");
  });
  test("a new message at the bottom scrolls; scrolled up shows the pill", () => {
    expect(threadScrollAction({ previousCount: 4, count: 5, nearBottom: true, newestIsMine: false })).toBe("scroll");
    expect(threadScrollAction({ previousCount: 4, count: 5, nearBottom: false, newestIsMine: false })).toBe("pill");
    // The host's own message always comes into view.
    expect(threadScrollAction({ previousCount: 4, count: 5, nearBottom: false, newestIsMine: true })).toBe("scroll");
    // A refetch with nothing new never moves the thread.
    expect(threadScrollAction({ previousCount: 5, count: 5, nearBottom: false, newestIsMine: false })).toBe("none");
  });
  test("near the bottom means within 80 points", () => {
    const at = (y: number) => threadNearBottom({ contentOffset: { y }, contentSize: { height: 1000 }, layoutMeasurement: { height: 400 } });
    expect(at(600)).toBe(true);
    expect(at(530)).toBe(true);
    expect(at(400)).toBe(false);
  });
  test("the thread is wired to it (scroll handlers and the pill)", () => {
    const thread = fs.readFileSync(path.join(__dirname, "../SupportThreadCore.tsx"), "utf8");
    expect(thread).toMatch(/onContentSizeChange=\{handleContentSizeChange\}/);
    expect(thread).toMatch(/onScroll=\{handleThreadScroll\}/);
    expect(thread).toMatch(/testID="support-thread-new-message"/);
    expect(thread).toMatch(/if \(!composerEnterSends\(key, desktopWeb\)\) return;/);
    expect(supportCopy("thread.new_message")).toBe("New message");
  });
});

describe("#4677 R2-6: staff-only system lines never reach the host", () => {
  const messages = [
    { id: "1", message_type: "text", content: "My payout is late", is_internal: false },
    { id: "2", message_type: "system", content: "Ray Demo from Mingla joined", is_internal: false },
    { id: "3", message_type: "text", content: "Looking now.", is_internal: false },
    { id: "4", message_type: "text", content: "Any news?", is_internal: false },
    { id: "5", message_type: "system", content: "Reopened automatically", is_internal: false },
    { id: "6", message_type: "text", content: "Team note", is_internal: true },
  ];
  test("the host sees people and the joined line only", () => {
    expect(visibleSupportMessages(messages, false).map((m) => m.id)).toEqual(["1", "2", "3", "4"]);
  });
  test("staff see everything", () => {
    expect(visibleSupportMessages(messages, true).map((m) => m.id)).toEqual(["1", "2", "3", "4", "5", "6"]);
  });
});
