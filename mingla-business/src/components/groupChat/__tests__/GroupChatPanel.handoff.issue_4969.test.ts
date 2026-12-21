// Enforces I-4969-SHEET-HANDOFF (declared in scripts/sheet-handoff-check.cjs): Guest chat attach: Photos, Camera and File open only after the attach sheet is gone; GIF is a step inside the same sheet (no second window), and a picked GIF sends (and Broadcast confirms) only after the sheet is gone
/**
 * #4969 — the Guest chat attach sheet used to close and open the GIF sheet (and the system photo
 * picker) in one handler, which freezes iPhone. Wave 3: the GIF picker is step 2 inside the attach
 * sheet itself (design C), so there is only ever one window. The panel needs Supabase and the chat
 * hooks to mount, so this pins the source rules (as the #4931 chrome test does).
 *
 * [TEST-MOD-APPROVED #4969] wave 3 replaced the separate GIF sheet with the in-sheet GIF step.
 *
 * FAILS ON REVERT: bringing back a second GIF Sheet, calling `pickFrom(...)` straight from a row,
 * or sending the picked GIF before the sheet has gone fails the assertions below.
 */
import fs from "fs";
import path from "path";

const panel = fs.readFileSync(path.resolve(__dirname, "../GroupChatPanel.tsx"), "utf8");
const attachBlock = panel.slice(panel.indexOf("const attachSheet = ("), panel.indexOf("// #4420: inside the brand's thread"));

describe("Guest chat attach hand-off (#4969)", () => {
  it("the attach sheet is driven by useSheetHandoff and reports when it is gone", () => {
    expect(panel).toMatch(/const attach = useSheetHandoff\(\)/);
    expect(attachBlock).toMatch(/<Sheet \{\.\.\.attach\.sheetProps\}/);
    expect(panel).not.toMatch(/setAttachOpen|setGifOpen/);
  });

  it("Photos, Camera and File launch the system picker only from closeThen", () => {
    expect(attachBlock).toMatch(/attach\.closeThen\(\(\) => void pickFrom\("photos"\)\)/);
    expect(attachBlock).toMatch(/attach\.closeThen\(\(\) => void pickFrom\("camera"\)\)/);
    expect(attachBlock).toMatch(/attach\.closeThen\(\(\) => void pickFrom\("files"\)\)/);
    // pickFrom itself no longer closes anything.
    const pickFrom = panel.slice(panel.indexOf("const pickFrom"), panel.indexOf("const sendNow"));
    expect(pickFrom).not.toMatch(/Open\(false\)|\.close\(\)/);
  });

  it("GIF is a step inside the one attach sheet, never a second Sheet", () => {
    expect(attachBlock.match(/<Sheet\b/g)).toHaveLength(1);
    expect(attachBlock).toMatch(/onPress=\{\(\) => setAttachStep\("gif"\)\}/);
    expect(attachBlock).toMatch(/<GifPickerPanel/);
    expect(panel).not.toMatch(/GuestChatGifSheet|gifSheet/);
    // Re-opening the sheet starts on the first step.
    expect(panel).toMatch(/const openAttach = \(\): void => \{\s*setAttachStep\("menu"\);\s*attach\.open\(\);/);
  });

  it("a picked GIF sends (and Broadcast confirms) only after the sheet has gone", () => {
    expect(attachBlock).toMatch(/onPick=\{\(gif\) => attach\.closeThen\(\(\) => sendGif\(gif\)\)\}/);
    const sendGif = panel.slice(panel.indexOf("const sendGif ="), panel.indexOf("const pickFrom"));
    expect(sendGif).toMatch(/guestMediaSendNeedsConfirm\(broadcastOnly, sendConfirmed\)/);
    expect(sendGif).toMatch(/showAlert\(copy\.title/);
  });
});
