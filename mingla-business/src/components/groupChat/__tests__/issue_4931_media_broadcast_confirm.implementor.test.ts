/** #4931: photo, video, file and GIF sends ask the same confirm as text, in Broadcast and in Open chat
 * (behaviour in issue_4931_open_chat_photo_asks.implementor.test.tsx). */
import fs from "node:fs";
import path from "node:path";
import { guestSendNeedsConfirm } from "../../../utils/brandThreadSend";

const panel = fs.readFileSync(path.join(__dirname, "../GroupChatPanel.tsx"), "utf8");

describe("#4931 media sends in the Guest chat", () => {
  it("asks first, once per thread open, and cancel sends nothing (happy)", () => {
    expect(guestSendNeedsConfirm("guests", false)).toBe(true);
    expect(guestSendNeedsConfirm("guests", true)).toBe(false);
    const wrapper = panel.slice(panel.indexOf("const sendMediaFiles = async"), panel.indexOf("const pickFrom"));
    expect(wrapper).toContain("guestConfirmCopy(t, guestCount, brandName, broadcastOnly)");
    // Only the confirm button's onPress reaches the real send; cancel has no handler.
    expect(wrapper.match(/sendMediaFilesNow\(files\)/g)).toHaveLength(2);
    expect(wrapper).toMatch(/style: "cancel" \}/);
    expect(wrapper).toMatch(/onPress: \(\) => \{[\s\S]*void sendMediaFilesNow\(files\)/);
    // The picker goes through the gated wrapper.
    expect(panel).toContain("await sendMediaFiles(picked)");
    // [TEST-MOD-APPROVED #4969] a GIF now goes by GIPHY reference through sendGif,
    // which asks the same Broadcast confirm (only its confirm reaches sendGifNow).
    expect(panel).toContain("attach.closeThen(() => sendGif(gif))");
    const gif = panel.slice(panel.indexOf("const sendGif ="), panel.indexOf("const pickFrom"));
    expect(gif).toContain('guestSendNeedsConfirm("guests", sendConfirmed)');
    expect(gif.match(/sendGifNow\(gif\)/g)).toHaveLength(2);
  });
});
