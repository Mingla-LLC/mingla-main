/**
 * #4420 D2 — your own bubble is the selected graphite material, never an
 * orange field (approved design; Seth's "no orange fields" rule). Text and
 * links on it are white (links stay underlined), pending uploads match.
 *
 * FAILS ON REVERT: point mineBubble back at color.accent, or the bubble text
 * back at the ink-on-orange colour, and this fails.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { brandGroupChat } from "../../../constants/brandGroupChatTokens";
import { hostChatTokens } from "../../hostChat/hostChatTokens";
import { color } from "../../../constants/designSystem";

const source = (relative: string): string => readFileSync(join(process.cwd(), relative), "utf8");

function luminance(hex: string): number {
  const value = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// #4734: the Brand group bubble is the Host chat kit's; D2 holds for its tokens.
describe("#4420 D2 own bubble", () => {
  test("is graphite, not the brand orange", () => {
    expect(hostChatTokens.mineBubble).toBe(color.card3);
    expect(hostChatTokens.mineBubble).not.toBe(color.accent);
    expect(hostChatTokens.otherBubble).toBe(color.card);
    expect(brandGroupChat.mineBubble).toBe(hostChatTokens.mineBubble);
  });
  test("its text and links read on it (WCAG AA 4.5:1) on both bubbles", () => {
    expect(contrast(hostChatTokens.textPrimary, hostChatTokens.mineBubble)).toBeGreaterThan(4.5);
    expect(contrast(hostChatTokens.textPrimary, hostChatTokens.otherBubble)).toBeGreaterThan(4.5);
    expect(contrast(hostChatTokens.link, hostChatTokens.mineBubble)).toBeGreaterThan(4.5);
    expect(contrast(hostChatTokens.link, hostChatTokens.otherBubble)).toBeGreaterThan(4.5);
    expect(source("src/components/hostChat/HostChatText.tsx")).toContain('textDecorationLine: "underline"');
  });
  test("pending uploads and file cards use the same bubble text", () => {
    expect(source("src/components/messages/BrandGroupPendingUploadRow.tsx")).not.toContain("brandGroupChat.mineText");
    expect(source("app/messages/[conversationId].tsx")).toContain("messageTextMine: { color: brandGroupChat.mineBubbleText }");
  });
});

// #4734: the day marker is the Host chat kit's day label inside the inverted
// list (an inverted list cannot pin a sticky header to its top); D3's opaque
// chip rule is the kit's (HostChatDayLabel on the strip token).
describe("#4420 D3 day marker", () => {
  test("the Team side draws the kit's day label, and no sticky header", () => {
    const route = source("app/messages/[conversationId].tsx");
    expect(route).toContain('if (row.type === "day") return <kit.HostChatDayLabel label={row.label} />;');
    expect(route).not.toContain("stickyHeaderIndices");
  });
});

describe("#4420 D4 Media is Team-only", () => {
  test("the Guests side has no Media button, rail tab, menu row or full-screen panel", () => {
    const route = source("app/messages/[conversationId].tsx");
    expect(route).toContain('const mediaShown = side === "team";');
    expect(route).toContain('(desktopDetailTab === "media" && !mediaShown) ? "people"');
    expect(route).toContain("if (!railAllowed && mediaPanelOpen && mediaShown && conversationId) {");
    expect(route).toContain('...(mediaShown ? [{ key: "media"');
    // #4764: the options menu is the kit Menu now, so its Media row is the conditional
    // spread above; the Media button stays the one JSX branch.
    expect((route.match(/\{mediaShown \? \(/g) ?? []).length).toBe(1);
  });
});

describe("#4420 D5 narrow header subtitle", () => {
  test("phones and narrow web use the short subtitle on both sides", () => {
    const route = source("app/messages/[conversationId].tsx");
    expect(route).toContain('t(narrowHeader ? "messages.subtitle_guests_short" : "messages.subtitle_guests")');
    expect(route).toContain('narrowHeader ? t("messages.subtitle_team_short")');
    const english = JSON.parse(source("src/i18n/locales/en/brandMessages.json")) as { messages: Record<string, string> };
    expect(english.messages.subtitle_guests_short).toBe("Guests room");
    expect(english.messages.subtitle_team_short).toBe("Team chat · private");
  });
});
