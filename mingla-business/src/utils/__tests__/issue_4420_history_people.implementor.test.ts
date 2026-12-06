/**
 * #4420 rework — history affordances (Load earlier on the real 120-message
 * pages, Jump to latest, sticky day markers) and People per side.
 *
 * FAILS ON REVERT: let a refresh drop older pages, show Load earlier after a
 * short page, put the sticky indices on the wrong children, show the Team
 * roster on the Guests side, or drop the Mingla entry, and this fails.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BRAND_GROUP_PAGE_SIZE,
  earlierCursor,
  mayHaveEarlier,
  mergeNewestPage,
  prependEarlierPage,
  showsJumpToLatest,
} from "../brandThreadHistory";

const source = (relative: string): string => readFileSync(join(process.cwd(), relative), "utf8");
const msg = (id: string, minute: number) => ({ id, created_at: `2026-11-19T10:${String(minute).padStart(2, "0")}:00Z` });

describe("Load earlier is real pagination", () => {
  test("a full page may have more; a short page is the start", () => {
    expect(BRAND_GROUP_PAGE_SIZE).toBe(120);
    expect(mayHaveEarlier(120)).toBe(true);
    expect(mayHaveEarlier(119)).toBe(false);
  });
  test("an older page goes in front, without duplicates; the cursor is the oldest loaded", () => {
    const merged = prependEarlierPage([msg("c", 3), msg("d", 4)], [msg("a", 1), msg("b", 2), msg("c", 3)]);
    expect(merged.map((m) => m.id)).toEqual(["a", "b", "c", "d"]);
    expect(earlierCursor(merged)).toBe(msg("a", 1).created_at);
  });
  test("a refresh of the newest page keeps older pages and drops what left the newest page", () => {
    const current = [msg("a", 1), msg("b", 2), msg("c", 3), msg("gone", 4), msg("d", 5)];
    const fresh = [msg("c", 3), msg("d", 5), msg("e", 6)];
    expect(mergeNewestPage(current, fresh).map((m) => m.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(mergeNewestPage(current, [])).toEqual([]);
  });
  test("the thread wires the control to listBrandGroupMessages(conversationId, before)", () => {
    const route = source("app/messages/[conversationId].tsx");
    expect(route).toContain("const older = await listBrandGroupMessages(conversationId, before);");
    // #4734: the control is the Host chat kit list's Load earlier.
    expect(route).toContain("onLoadEarlier={() => void loadEarlier()}");
    expect(route).toContain('testID="brand-group-message-scroll"');
    expect(route).toContain("setMessages((current) => threadSupport().mergeNewestPage(current, result.messages));");
  });
});

describe("Jump to latest", () => {
  test("shows only when far from the newest message", () => {
    expect(showsJumpToLatest(401)).toBe(true);
    expect(showsJumpToLatest(400)).toBe(false);
  });
  // #4734: the Team side is the Host chat kit's inverted list. Its day labels
  // are separators in the list (the kit's, like every Host chat), no longer
  // pinned sticky headers: an inverted list cannot pin a header to its top.
  test("both sides render Jump to latest", () => {
    const route = source("app/messages/[conversationId].tsx");
    expect(route).not.toContain("stickyHeaderIndices");
    expect(route).toContain('jumpLabel={t("messages.jump_latest")}');
    expect(route).toContain('jumpTestID="brand-group-jump-latest"');
    expect(source("src/components/groupChat/GroupChatPanel.tsx")).toContain('testID="brand-guests-jump-latest"');
  });
});

describe("People per side", () => {
  test("Team: your team, then Mingla as one entry", () => {
    const people = source("src/components/messages/BrandGroupPeoplePanel.tsx");
    expect(people).toContain('t("messages.people_team")');
    expect(people).toContain('testID="brand-group-people-mingla"');
  });
  test("Guests: the guest list, names through the fallback, never the team", () => {
    const panel = source("src/components/groupChat/GroupChatPanel.tsx");
    expect(panel).toContain("filter((member) => !member.is_team)");
    expect(panel).toContain('guest.display_name?.trim() || t("messages.people_guest")');
    const route = source("app/messages/[conversationId].tsx");
    expect(route).toContain('detailTab === "people" && side === "guests" && guestChat ?');
    expect(route).toContain("<LazyBrandGuestPeoplePanel conversationId={guestChat.conversation_id} />");
  });
});

describe("#4420 Messages words go through the locale files", () => {
  test("no new English literals left in the Guests side, switcher, plan card or Select text", () => {
    const panel = source("src/components/groupChat/GroupChatPanel.tsx");
    for (const literal of ["Who can post in the Guests room", "Replies are off.", "Message guests as", "Guest list and chat settings"]) {
      expect(panel).not.toContain(literal);
    }
    const route = source("app/messages/[conversationId].tsx");
    for (const literal of ["Switch to Guests</Text>", "\"Open Plan\"", "Press and hold to select", "Who you are talking to\""]) {
      expect(route).not.toContain(literal);
    }
  });
  test("the words load on intent, never in the boot chunk", () => {
    const lazy = source("src/components/groupChat/LazyGroupChatPanel.tsx");
    expect(lazy).toContain('import("../../i18n/brandMessagesEnglish")');
    // #4734: the Host chat kit loads in the same step.
    expect(lazy).toContain('Promise.all([import("./GroupChatPanel"), ensureMessagesEnglish(), import("../hostChat/kit")])');
    expect(source("src/i18n/index.ts")).not.toContain("brandMessages");
  });
});

describe("#4420 I2 Guests chrome folds while the phone keyboard is up", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { compactGuestsChrome } = require("../brandGuestAudience") as typeof import("../brandGuestAudience");
  test("keyboard up → compact; down (or desktop, height 0) → full", () => {
    expect(compactGuestsChrome(336)).toBe(true);
    expect(compactGuestsChrome(0)).toBe(false);
  });
  test("the band and the explainer hide; the chip, switch and blue composer stay", () => {
    const panel = source("src/components/groupChat/GroupChatPanel.tsx");
    expect(panel).toContain("const compactChrome = compactGuestsChrome(keyboardHeight);");
    expect(panel).toMatch(/\{compactChrome \? null : \(\s*<View style=\{styles\.band\}/);
    expect(panel).toContain("{compactChrome ? null : <Text style={styles.modeLine}>");
    expect(panel).not.toMatch(/compactChrome \? null : [^\n]*brand-guests-audience/);
    expect(panel).toContain('testID="brand-guests-audience"');
  });
});
