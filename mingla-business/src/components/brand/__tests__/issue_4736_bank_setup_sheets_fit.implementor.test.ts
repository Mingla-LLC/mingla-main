// MINGLA-INVARIANT: I-4736-SETUP-SHEETS-FIT | issue #4736 | Bank-setup sheets with two large buttons or long copy open above half the screen, so their actions are not cut off under the Android navigation bar.
/**
 * FAILS-ON-REVERT: any of these Sheets going back to snapPoint "half", or the
 * payout explainer losing its bottom safe-area padding, fails this file.
 */
import fs from "fs";
import path from "path";

const read = (file: string): string => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

const sheetLines = (src: string): string[] => src.split("\n").filter((l) => l.includes("<Sheet "));

describe("#4736 bank-setup sheets fit the screen", () => {
  test("BrandSetupInterruptions: discard sheet is tall, session-expired (one short line, one button) stays half", () => {
    const lines = sheetLines(read("BrandSetupInterruptions.tsx"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("snapPoint={0.85}");
    expect(lines[1]).toContain('snapPoint="half"');
  });

  test("BrandCreationFlow: bank-now (K1) and discard-confirm (N1) sheets are tall", () => {
    const lines = sheetLines(read("BrandCreationFlow.tsx"));
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).toContain("snapPoint={0.85}");
      expect(l).not.toContain('"half"');
    }
  });

  test("BrandPayoutTimelineExplainer: tall, scrolls, and clears the bottom inset", () => {
    const src = read("BrandPayoutTimelineExplainer.tsx");
    expect(sheetLines(src)[0]).toContain("snapPoint={0.85}");
    expect(src).toContain("useSafeAreaInsets");
    expect(src).toContain("Math.max(insets.bottom, 16) + 24");
    expect(src).toContain('keyboardShouldPersistTaps="handled"');
  });
});
