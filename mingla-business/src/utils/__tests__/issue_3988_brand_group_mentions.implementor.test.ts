import fs from "node:fs";
import path from "node:path";

import {
  brandGroupMentionTarget,
  insertBrandGroupMention,
  retainedBrandGroupMentions,
} from "../brandGroupMentions";

const ROOT = path.resolve(__dirname, "../../..");

describe("#3988 Brand group composer and mentions", () => {
  test("finds the active token and inserts a selected teammate without losing following text", () => {
    const value = "Hello @am tomorrow";
    const target = brandGroupMentionTarget(value, "Hello @am".length);
    expect(target).toEqual({ start: 6, end: 9, query: "am" });

    const inserted = insertBrandGroupMention(value, target!, {
      user_id: "user-1",
      display_name: "  Amina   Bello ",
      username: "amina",
    });
    expect(inserted.value).toBe("Hello @Amina Bello  tomorrow");
    expect(inserted.caret).toBe("Hello @Amina Bello ".length);
    expect(inserted.mention).toEqual({ userId: "user-1", displayName: "Amina Bello" });
  });

  test("does not reopen autocomplete after a completed name and drops deleted recipients", () => {
    expect(brandGroupMentionTarget("Thanks @Amina Bello for this", 19)).toBeNull();
    expect(retainedBrandGroupMentions("Thanks everyone", [
      { userId: "user-1", displayName: "Amina Bello" },
    ])).toEqual([]);
    expect(retainedBrandGroupMentions("Thanks @Amina Belloza", [
      { userId: "user-1", displayName: "Amina Bello" },
    ])).toEqual([]);
    expect(retainedBrandGroupMentions("Thanks @Amina Bello, please confirm", [
      { userId: "user-1", displayName: "Amina Bello" },
    ])).toHaveLength(1);
  });

  test("route anchors the sanctioned native lift at workspace level, keeps the web viewport visible, and sends validated IDs", () => {
    const route = fs.readFileSync(path.join(ROOT, "app/messages/[conversationId].tsx"), "utf8");
    // #4734: the one keyboard boundary is the Host chat kit's frame (the
    // sanctioned KeyboardAvoidingView with DONE_BAR_OCCUPIED, in
    // HostChatComposer.tsx), still round the whole workspace; the kit composer
    // owns liftedBottomSpacer.
    expect(route).toMatch(/<HostChatKeyboardFrame>\s*<View style=\{styles\.workspace\}>\s*<View style=\{styles\.threadColumn\}>/);
    expect(route.match(/<HostChatKeyboardFrame>/g)).toHaveLength(1);
    expect(route).not.toContain("<KeyboardAvoidingView");
    const kitComposer = fs.readFileSync(path.join(ROOT, "src/components/hostChat/HostChatComposer.tsx"), "utf8");
    expect(kitComposer).toContain('from "../../wrappers/SmartKeyboardAvoidingView"');
    expect(kitComposer).toContain("keyboardVerticalOffset={DONE_BAR_OCCUPIED}");
    // #4420 A2: the web pin moved into messagesScreenWebSize (visible height off the desktop shell).
    expect(route).toContain("messagesScreenWebSize(windowHeight, embedded || shellActive, shellTop)");
    expect(fs.readFileSync(path.join(ROOT, "src/components/hostChat/HostChatThread.tsx"), "utf8")).toContain('keyboardShouldPersistTaps="handled"');
    expect(route).toContain("listBrandGroupMentionCandidates");
    expect(route).toContain("mentionedUserIds: selectedMentions.map");
  });
});
