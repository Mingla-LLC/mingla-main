// MINGLA-INVARIANT: I-4969-SHEET-HANDOFF | issue #4969 | Guest chat attach: Photos, Camera and GIF open only after the attach sheet is gone
/**
 * #4969 — the Guest chat attach sheet used to close and open the GIF sheet (and the system photo
 * picker) in one handler, which freezes iPhone. The panel needs Supabase and the chat hooks to
 * mount, so this pins the source rules (as the #4931 chrome test does).
 *
 * FAILS ON REVERT: restoring `setAttachOpen(false); setGifOpen(true);` or calling `pickFrom(...)`
 * straight from the row removes `closeThen` and fails every assertion below.
 */
import fs from "fs";
import path from "path";

const panel = fs.readFileSync(path.resolve(__dirname, "../GroupChatPanel.tsx"), "utf8");
const gifSheet = fs.readFileSync(path.resolve(__dirname, "../GuestChatGifSheet.tsx"), "utf8");

describe("Guest chat attach hand-off (#4969)", () => {
  it("the attach sheet is driven by useSheetHandoff and reports when it is gone", () => {
    expect(panel).toMatch(/const attach = useSheetHandoff\(\)/);
    expect(panel).toMatch(/<Sheet \{\.\.\.attach\.sheetProps\}/);
    expect(panel).not.toMatch(/setAttachOpen|setGifOpen/);
  });

  it("Photos and Camera launch the system picker only from closeThen", () => {
    expect(panel).toMatch(/attach\.closeThen\(\(\) => void pickFrom\("photos"\)\)/);
    expect(panel).toMatch(/attach\.closeThen\(\(\) => void pickFrom\("camera"\)\)/);
    // pickFrom itself no longer closes anything.
    const pickFrom = panel.slice(panel.indexOf("const pickFrom"), panel.indexOf("const sendNow"));
    expect(pickFrom).not.toMatch(/Open\(false\)/);
  });

  it("GIF opens its sheet from the attach sheet's dismissal, and the Broadcast confirm waits for the GIF sheet", () => {
    expect(panel).toMatch(/attach\.closeThen\(gifSheet\.open\)/);
    expect(panel).toMatch(/<GuestChatGifSheet\s+\{\.\.\.gifSheet\.sheetProps\}/);
    expect(panel).toMatch(/gifSheet\.closeThen\(\(\) => \{[\s\S]*sendMediaFiles\(\[file\]\)/);
    expect(gifSheet).toMatch(/onDismissed=\{onDismissed\}/);
  });
});
