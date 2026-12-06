/**
 * #4734 the staff Manage sheet must reach every action on short screens with a
 * bottom navigation bar (Samsung A72: Hand to a teammate sat behind the bar).
 * The sheet lives in SupportManageSheet.tsx so the chat thread file holds no
 * scroll view (issue_4734_one_kit invariant).
 * FAILS ON REVERT: the body was a plain View in a "half" sheet that never scrolled.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sheet = readFileSync(join(__dirname, "..", "SupportManageSheet.tsx"), "utf8");
const core = readFileSync(join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");

describe("#4734 Manage sheet is scrollable", () => {
  test("uses a taller snap than half", () => {
    expect(sheet).toMatch(/snapPoint=\{0\.75\}/);
    expect(sheet).not.toMatch(/snapPoint="half"/);
    expect(sheet).toContain('testID="support-manage-sheet"');
  });
  test("body is a react-native ScrollView holding every action", () => {
    expect(sheet).toMatch(/import \{[^}]*\bScrollView\b[^}]*\} from "react-native"/);
    expect(sheet).not.toMatch(/SmartScrollView/);
    expect(sheet).not.toMatch(/ScrollView as /);
    expect(sheet).toMatch(/<ScrollView[^>]*contentContainerStyle=\{styles\.manage\}/);
    expect(sheet).toContain('testID="support-manage-scroll"');
    expect(sheet).toContain('label="Claim"');
    expect(sheet.indexOf("</ScrollView>")).toBeGreaterThan(sheet.indexOf('testID="support-manage-hand"'));
  });
  test("the thread file carries no scroll view at all and uses the sheet", () => {
    expect(core).not.toMatch(/ScrollView/);
    expect(core).toContain("<SupportManageSheet");
  });
});
