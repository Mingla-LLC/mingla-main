/**
 * #4931 — with the app open, every push shows its banner except for the chat
 * on screen (all chat kinds). Also: a tapped push closes what is on top.
 */
import { describe, expect, jest, test } from "@jest/globals";

import { registerReadingChat } from "../activeChat";
import { shouldDisplayForegroundBusinessNotification as shows } from "../brandGroupNotificationForeground";
import { closeAllOverlays } from "../closeOverlaysBus";

describe("foreground banner", () => {
  test.each([
    ["business.brand_guest_message", { conversationId: "c1" }, "c1", "/brand/b1/guest-chat"],
    ["business.brand_enquiry_message", { enquiryId: "e1" }, "e1", "/messages/enquiry/e1"],
    ["business.team_message", { threadId: "t1" }, "t1", "/team"],
    ["business.support_ticket_reply", { ticketId: "s1" }, "s1", "/support/s1"],
  ])("%s is quiet only while that chat is open", (type, data, chat, path) => {
    expect(shows({ type, ...data }, path)).toBe(true);
    const leave = registerReadingChat([chat]);
    expect(shows({ type, ...data }, path)).toBe(false);
    expect(shows({ type, ...data }, "/home")).toBe(true);
    leave();
    expect(shows({ type, ...data }, path)).toBe(true);
  });

  test("the conversation in the path is quiet even before the screen registers", () => {
    expect(shows({ type: "business.brand_group_message", conversation_id: "c2" }, "/messages/c2")).toBe(false);
  });

  test("a non-chat push always shows", () => {
    const leave = registerReadingChat(["c1"]);
    expect(shows({ type: "business.order_paid", conversationId: "c1" }, "/messages/c1")).toBe(true);
    leave();
  });

  test("closeAllOverlays with nothing open is harmless", () => {
    expect(() => closeAllOverlays()).not.toThrow();
    jest.restoreAllMocks();
  });
});
