/**
 * #4931 SC-9 — the Guest chat chrome (wave 1: chrome only). The panel needs Supabase, the chat hooks
 * and the lazy kit to mount, so this pins the source rules: no band, no audience chip, a Segmented
 * switch with one hint line, a round graphite send, no bubble bins, delete through a message sheet
 * that uses the existing moderation delete, and no blue anywhere.
 * FAILS ON REVERT: bring back the band / audience chip / bin / blue composer.
 */
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(__dirname, "..", "GroupChatPanel.tsx"), "utf8");

describe("GroupChatPanel chrome (#4931)", () => {
  test("no band, no audience chip, no blue", () => {
    expect(src).not.toMatch(/brand-guests-band|brand-guests-audience|audienceChip|styles\.band/);
    expect(src).not.toMatch(/color\.(info|infoTint|infoText|guestWash|guestTint2|guestLine)\b|solidTint\.info/);
  });

  test("a Segmented mode switch with one hint line, and members and settings behind the ... button", () => {
    expect(src).toMatch(/<Segmented/);
    expect(src).toMatch(/Only you post\. Guests read\./);
    expect(src).toMatch(/Guests can reply\. Everyone sees replies\./);
    expect(src).toMatch(/name="moreH"/);
    expect(src).toMatch(/Header|Guest chat/);
  });

  // #4931 retest: one hint line (the old "Replies are off" chip repeated it) and one ⋯ (the header
  // ⋯ opened the same sheet as the mode bar's; the mode bar's is the only one in the embedded thread).
  test("ADVERSARIAL: no Replies-are-off chip and exactly one ... button", () => {
    expect(src).not.toMatch(/messages\.replies_off/);
    expect(src.match(/onPress=\{\(\) => setModerationOpen\(true\)\}/g) ?? []).toHaveLength(1);
  });

  test("composer: placeholder names the audience and send is a round 42pt paper circle", () => {
    expect(src).toMatch(/messages\.placeholder_broadcast_count/);
    expect(src).toMatch(/messages\.placeholder_open/);
    expect(src).not.toMatch(/"Message everyone"/);
    expect(src).toMatch(/send: \{\s*width: 42,\s*height: 42,\s*borderRadius: 21/);
    expect(src).toMatch(/backgroundColor: color\.textStrong/);
  });

  test("ADVERSARIAL: no bubble bin; delete goes through the message sheet and the existing moderation delete", () => {
    expect(src).not.toMatch(/accessibilityLabel="Delete message"/);
    expect(src).not.toMatch(/name="trash" size=\{13\}/);
    expect(src).toMatch(/onLongPress=\{\(\) => setMessageSheet\(message\)\}/);
    expect(src).toMatch(/moderation\.deleteMessage\(messageId\)/);
    expect(src).toMatch(/Delete for everyone/);
    expect(src).toMatch(/Unsend/);
  });

  // [TEST-MOD #4931 wave 2] reply, reactions and media now ship, built on the Team chat parts;
  // "Message privately" stays out (G3).
  test("wave 2: Team chat gestures, a + attach button, and no Message privately", () => {
    expect(src).toMatch(/<BrandGroupBubbleGestures onReply=/);
    expect(src).toContain('testID="brand-guests-attach"');
    expect(src).not.toMatch(/Message privately/);
  });
});
