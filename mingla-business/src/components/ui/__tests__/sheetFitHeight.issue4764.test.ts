// MINGLA-INVARIANT: I-4764-SHEETS-FIT-INCLUDE-SAFE-AREA | issue #4764 | A bottom sheet sized to its content uses sheetFitHeight: the measured body plus the 24pt handle band, space[6] and the bottom safe area, so no row ever sits behind the Android navigation bar (Manage event, trip / experience options, chat Add files).
/**
 * #4764 — Hub → draft ⋯ → "Manage event" hid its last row (Delete draft)
 * behind the Android navigation bar on a Samsung A72 (14 Dec 2026). The menu
 * sized itself with a hand sum (32 + 28 + N×52 + 16) that left out the kit
 * sheet's handle band and the bottom safe area. It now measures its body and
 * uses the kit's one content-fit helper, which the Mingla team sheet shares.
 * FAILS-ON-REVERT: put the hand sum back, or drop the inset from the helper.
 */
import { readFileSync } from "fs";
import { join } from "path";

import { describe, expect, test } from "@jest/globals";

import { space } from "../../../constants/designSystem";
import { minglaTeamSheetSnap } from "../../team/minglaTeamSheetSnap";
import { SHEET_FIT_CHROME_TOP, sheetFitHeight } from "../sheetFitHeight";

const read = (rel: string): string => readFileSync(join(__dirname, "..", "..", rel), "utf8");

describe("#4764 sheetFitHeight", () => {
  test("content + handle band + space[6] + the bottom safe area", () => {
    // Samsung A72 navigation bar ~48dp.
    expect(sheetFitHeight(200, 48)).toBe(SHEET_FIT_CHROME_TOP + 200 + space[6] + 48);
  });

  test("the safe area is never dropped: a taller inset makes a taller sheet", () => {
    const withBar = sheetFitHeight(200, 48) as number;
    const without = sheetFitHeight(200, 0) as number;
    expect(withBar - without).toBe(48);
  });

  test("unmeasured or bad input opens full (never clipped)", () => {
    expect(sheetFitHeight(null, 48)).toBe("full");
    expect(sheetFitHeight(0, 48)).toBe("full");
    expect(sheetFitHeight(Number.NaN, 48)).toBe("full");
    expect(sheetFitHeight(200, Number.NaN)).toBe(SHEET_FIT_CHROME_TOP + 200 + space[6]);
  });

  test("the Mingla team sheet uses the same helper (one owner)", () => {
    expect(minglaTeamSheetSnap(321, 34)).toBe(sheetFitHeight(321, 34));
  });
});

describe("#4764 Manage event sizes to its measured body", () => {
  const src = read("event/EventManageMenu.tsx");

  test("the sheet height comes from sheetFitHeight with the bottom inset", () => {
    expect(src).toMatch(/snapPoint=\{sheetFitHeight\(bodyHeight, insets\.bottom\)\}/);
    expect(src).toMatch(/onLayout=\{\(event\) => setBodyHeight\(event\.nativeEvent\.layout\.height\)\}/);
  });

  test("the old hand sum is gone", () => {
    expect(src).not.toMatch(/actions\.length \* 52/);
  });
});

/**
 * #4764 — trip / experience "⋯" options sheet (OfferingManageSheet) showed
 * only "Edit trip" on a Samsung A72: its hand sum (44 + N×52 + 24) left out
 * the handle band, the body padding and the navigation bar, so Orders, Share,
 * Cancel and Delete sat below the screen (15 Dec 2026).
 * FAILS-ON-REVERT: put the hand sum back.
 */
describe("#4764 trip / experience options sheet sizes to its measured body", () => {
  const src = read("offering/OfferingManageSheet.tsx");

  test("the sheet height comes from sheetFitHeight with the bottom inset", () => {
    expect(src).toMatch(/snapPoint=\{sheetFitHeight\(bodyHeight, insets\.bottom\)\}/);
    expect(src).toMatch(/onLayout=\{\(event\) => setBodyHeight\(event\.nativeEvent\.layout\.height\)\}/);
    expect(src).toMatch(/useSafeAreaInsets\(\)/);
  });

  test("the old hand sum is gone", () => {
    expect(src).not.toMatch(/actions\.length \* 52/);
  });
});

/**
 * #4969 live check (21 Dec 2026) — Host chat "Add files" opened at the fixed
 * "half" height. Adding the GIF row made four rows on phones (Camera, Photos &
 * video, Browse files, GIF), so GIF sat half under the A72 navigation bar and
 * the sheet would not scroll to it. The menu step now measures itself and uses
 * sheetFitHeight; the GIF step keeps its own 0.72 height.
 * FAILS-ON-REVERT: put `undefined` (the default half height) back for the menu.
 */
describe("#4969 Add files sheet sizes its menu to its measured rows", () => {
  const src = read("messages/BrandGroupFileUploadSheet.tsx");

  test("the menu height comes from sheetFitHeight with the bottom inset", () => {
    expect(src).toMatch(/snapPoint=\{step === "gif" \? 0\.72 : sheetFitHeight\(menuHeight, insets\.bottom\)\}/);
    expect(src).toMatch(/onLayout=\{\(event\) => setMenuHeight\(event\.nativeEvent\.layout\.height\)\}/);
    expect(src).toMatch(/useSafeAreaInsets\(\)/);
  });

  test("the menu never falls back to the fixed default height", () => {
    expect(src).not.toMatch(/snapPoint=\{step === "gif" \? 0\.72 : undefined\}/);
  });
});
