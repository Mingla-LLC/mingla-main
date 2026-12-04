/**
 * #4734 the staff Manage sheet must reach every action on short screens with a
 * bottom navigation bar (Samsung A72: Hand to a teammate sat behind the bar).
 * FAILS ON REVERT: the body was a plain View in a "half" sheet that never scrolled.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const core = readFileSync(join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");
const start = core.indexOf('testID="support-manage-sheet"');
const end = core.indexOf("</Sheet>", start);
const manage = core.slice(start, end);

describe("#4734 Manage sheet is scrollable", () => {
  test("uses a taller snap than half", () => {
    const open = core.slice(core.lastIndexOf("<Sheet", start), start);
    expect(open).toMatch(/snapPoint=\{0\.75\}/);
    expect(open).not.toMatch(/snapPoint="half"/);
  });
  test("body is a react-native ScrollView holding every action", () => {
    const rn = core.slice(core.indexOf("import {\n  ActivityIndicator"), core.indexOf('from "react-native"'));
    expect(rn).toMatch(/\bScrollView as ManageScrollView\b/);
    expect(core).not.toMatch(/from "[^"]*SmartScrollView"/);
    expect(manage).toMatch(/<ManageScrollView[^>]*contentContainerStyle=\{styles\.manage\}/);
    expect(manage).toContain('label="Claim"');
    expect(manage).toContain('testID="support-manage-hand"');
    expect(manage.indexOf("</ManageScrollView>")).toBeGreaterThan(manage.indexOf('testID="support-manage-hand"'));
  });
});
