/** #4931: photo, video and GIF sends ask the Broadcast confirm first, like text. */
import fs from "node:fs";
import path from "node:path";
import { guestMediaSendNeedsConfirm } from "../guestChatComposerModel";

const panel = fs.readFileSync(path.join(__dirname, "../GroupChatPanel.tsx"), "utf8");

describe("#4931 media sends in Broadcast", () => {
  it("asks first in Broadcast, once per thread open, and cancel sends nothing (happy)", () => {
    expect(guestMediaSendNeedsConfirm(true, false)).toBe(true);
    expect(guestMediaSendNeedsConfirm(true, true)).toBe(false);
    const wrapper = panel.slice(panel.indexOf("const sendMediaFiles = async"), panel.indexOf("const pickFrom"));
    expect(wrapper).toContain("guestConfirmCopy(t, guestCount, brandName, broadcastOnly)");
    // Only the confirm button's onPress reaches the real send; cancel has no handler.
    expect(wrapper.match(/sendMediaFilesNow\(files\)/g)).toHaveLength(2);
    expect(wrapper).toMatch(/style: "cancel" \}/);
    expect(wrapper).toMatch(/onPress: \(\) => \{[\s\S]*void sendMediaFilesNow\(files\)/);
    // Picker and GIF both go through the gated wrapper.
    expect(panel).toContain("await sendMediaFiles(picked)");
    expect(panel).toContain("sendMediaFiles([file])");
  });

  it("Open chat media sends never ask (adversarial)", () => {
    expect(guestMediaSendNeedsConfirm(false, false)).toBe(false);
    expect(guestMediaSendNeedsConfirm(false, true)).toBe(false);
  });
});
