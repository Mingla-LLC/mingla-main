/**
 * #4734 — the Host chat kit's pure rules: time format, grouping, day
 * separators, the follow / pill rule of the inverted thread, bubble corners,
 * the keyboard chrome and the text tokens.
 *
 * FAILS ON REVERT: change the 2-minute group window, the day split, the time
 * words, the pill rule or the keyboard spacer and the matching test fails.
 */
import { describe, expect, test } from "@jest/globals";

import { chatDayLabel, chatTimeLabel } from "../chatTime";
import { BUBBLE_RADIUS, BUBBLE_TAIL, bubbleCorners, composerMaxHeight, hostChatChrome } from "../hostChatLayout";
import { buildHostChatRows, invertedThreadAction, type HostChatMessageFacts } from "../hostChatRows";
import { segmentChatText, splitMentions } from "../hostChatSegments";
import { liftedBottomSpacer } from "../../../wrappers/keyboardClearance";

// Thursday 3 Dec 2026, 15:00 local.
const NOW = new Date(2026, 11, 3, 15, 0, 0);
const at = (y: number, m: number, d: number, h: number, min: number): string => new Date(y, m, d, h, min).toISOString();

describe("chat time (never a raw toLocaleString)", () => {
  test("a message time reads 14:05, Yesterday 14:05, Mon 14:05, 3 Nov, 3 Nov 2025", () => {
    expect(chatTimeLabel(at(2026, 11, 3, 14, 5), NOW)).toBe("14:05");
    expect(chatTimeLabel(at(2026, 11, 2, 14, 5), NOW)).toBe("Yesterday 14:05");
    expect(chatTimeLabel(at(2026, 11, 1, 9, 7), NOW)).toBe("Tue 09:07");
    expect(chatTimeLabel(at(2026, 10, 3, 14, 5), NOW)).toBe("3 Nov");
    expect(chatTimeLabel(at(2025, 10, 3, 14, 5), NOW)).toBe("3 Nov 2025");
    expect(chatTimeLabel(null, NOW)).toBe("");
    expect(chatTimeLabel("not a date", NOW)).toBe("");
  });

  test("a day separator reads Today, Yesterday, a weekday, Mon 3 Nov", () => {
    expect(chatDayLabel(at(2026, 11, 3, 1, 0), NOW)).toBe("Today");
    expect(chatDayLabel(at(2026, 11, 2, 23, 59), NOW)).toBe("Yesterday");
    expect(chatDayLabel(at(2026, 11, 1, 12, 0), NOW)).toBe("Tue");
    expect(chatDayLabel(at(2026, 10, 3, 12, 0), NOW)).toBe("Tue 3 Nov");
    expect(chatDayLabel(at(2025, 10, 3, 12, 0), NOW)).toBe("Mon 3 Nov 2025");
  });
});

describe("grouping and day separators", () => {
  const msg = (id: string, sender: string, min: number, extra: Partial<HostChatMessageFacts> = {}): HostChatMessageFacts => ({
    id, senderKey: sender, createdAt: at(2026, 11, 3, 10, min), mine: sender === "me", kind: "message", ...extra,
  });
  const rowsOf = (list: HostChatMessageFacts[]) => buildHostChatRows(list, (m) => m, NOW);

  test("one sender within 2 minutes is one group, named once; rows run newest first", () => {
    const rows = rowsOf([msg("a", "zara", 0), msg("b", "zara", 1), msg("c", "zara", 2)]);
    expect(rows.map((r) => r.key)).toEqual(["c", "b", "a", expect.stringMatching(/^day-/)]);
    const byKey = Object.fromEntries(rows.flatMap((r) => (r.type === "message" ? [[r.key, r]] : [])));
    expect([byKey.a.position, byKey.b.position, byKey.c.position]).toEqual(["first", "middle", "last"]);
    expect([byKey.a.showName, byKey.b.showName, byKey.c.showName]).toEqual([true, false, false]);
    expect([byKey.a.showTime, byKey.b.showTime, byKey.c.showTime]).toEqual([false, false, true]);
    expect(byKey.c.showAvatar).toBe(true);
  });

  test("3 minutes apart, another sender, or my own message each start a new group; mine never shows a name", () => {
    const rows = rowsOf([msg("a", "zara", 0), msg("b", "zara", 3), msg("c", "dami", 4), msg("d", "me", 5)]);
    const m = Object.fromEntries(rows.flatMap((r) => (r.type === "message" ? [[r.key, r]] : [])));
    expect([m.a.position, m.b.position, m.c.position, m.d.position]).toEqual(["solo", "solo", "solo", "solo"]);
    expect(m.d.showName).toBe(false);
    expect(m.d.showAvatar).toBe(false);
  });

  test("a new day gets one separator and starts a new group even inside 2 minutes", () => {
    const a = { ...msg("a", "zara", 0), createdAt: new Date(2026, 11, 2, 23, 59).toISOString() };
    const b = { ...msg("b", "zara", 0), createdAt: new Date(2026, 11, 3, 0, 1).toISOString() };
    const rows = rowsOf([a, b]);
    expect(rows.map((r) => (r.type === "day" ? r.label : r.key))).toEqual(["b", "Today", "a", "Yesterday"]);
    expect(rows.filter((r) => r.type === "message").map((r) => (r.type === "message" ? r.position : ""))).toEqual(["solo", "solo"]);
  });

  test("system lines and internal notes never join a group", () => {
    const rows = rowsOf([msg("a", "zara", 0), msg("s", "zara", 1, { kind: "system" }), msg("n", "zara", 1, { kind: "note" }), msg("b", "zara", 1)]);
    expect(rows.filter((r) => r.type !== "day").map((r) => r.type)).toEqual(["message", "note", "system", "message"]);
  });
});

describe("the inverted thread: follow, stay, or show the pill", () => {
  const base = { previousNewestId: "a", newestId: "b", offsetY: 0, newestIsMine: false };
  test("opening, and no change, do nothing", () => {
    expect(invertedThreadAction({ ...base, previousNewestId: null })).toBe("none");
    expect(invertedThreadAction({ ...base, newestId: "a" })).toBe("none");
  });
  test("at the newest end an incoming message follows; scrolled up it shows the pill; your own always follows", () => {
    expect(invertedThreadAction(base)).toBe("follow");
    expect(invertedThreadAction({ ...base, offsetY: 400 })).toBe("pill");
    expect(invertedThreadAction({ ...base, offsetY: 400, newestIsMine: true })).toBe("follow");
  });
});

describe("bubble corners, composer and keyboard chrome", () => {
  test("outer corners are round, the corners where bubbles join are tight", () => {
    expect(bubbleCorners(true, "solo")).toEqual({ topLeft: BUBBLE_RADIUS, topRight: BUBBLE_RADIUS, bottomLeft: BUBBLE_RADIUS, bottomRight: BUBBLE_TAIL });
    expect(bubbleCorners(true, "middle")).toMatchObject({ topRight: BUBBLE_TAIL, bottomRight: BUBBLE_TAIL });
    expect(bubbleCorners(false, "first")).toMatchObject({ topLeft: BUBBLE_TAIL, bottomLeft: BUBBLE_RADIUS });
    expect(bubbleCorners(false, "middle")).toMatchObject({ topLeft: BUBBLE_TAIL, bottomLeft: BUBBLE_TAIL });
  });

  test("the composer grows to five lines, then scrolls", () => {
    expect(composerMaxHeight()).toBe(21 * 5 + 20);
  });

  test("keyboard up: the composer's spacer is the lifted one and a tall banner collapses; keyboard 0 restores both", () => {
    const up = hostChatChrome(336, 34);
    expect(up).toEqual({ keyboardOpen: true, collapseBanner: true, composerBottom: liftedBottomSpacer(true, 34) });
    const down = hostChatChrome(0, 34);
    expect(down).toEqual({ keyboardOpen: false, collapseBanner: false, composerBottom: liftedBottomSpacer(false, 34) });
    expect(up.composerBottom).toBeLessThan(34 + 1);
  });
});

describe("text tokens: words, mentions and links", () => {
  test("a link and a mention in one message", () => {
    expect(segmentChatText("hi @Zara see usemingla.com/e/x and mingla-business://event/1", ["Zara"])).toEqual([
      { type: "text", text: "hi " },
      { type: "mention", text: "@Zara" },
      { type: "text", text: " see " },
      { type: "link", text: "usemingla.com/e/x", url: "https://usemingla.com/e/x" },
      { type: "text", text: " and " },
      { type: "link", text: "mingla-business://event/1", url: "mingla-business://event/1" },
    ]);
  });
  test("@everyone is always a mention; plain text is one token", () => {
    expect(splitMentions("ping @everyone now", [])).toEqual([
      { text: "ping ", mention: false },
      { text: "@everyone", mention: true },
      { text: " now", mention: false },
    ]);
    expect(segmentChatText("Doors at 6pm", [])).toEqual([{ type: "text", text: "Doors at 6pm" }]);
  });
});
