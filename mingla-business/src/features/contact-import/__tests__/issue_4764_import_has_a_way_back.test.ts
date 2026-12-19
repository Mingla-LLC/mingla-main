// MINGLA-INVARIANT: I-4764-IMPORT-HAS-A-WAY-BACK | issue #4764 | /people/import hides the tab bar, so it must render its own back control that returns to People.
import fs from "node:fs";
import path from "node:path";

// #4764 — on iPhone, People → Import opened a screen with no back, no close
// and no tab bar (#4658 hides it), so the only exit was force-quitting the
// app. Node-only jest config, so like the sibling suites this pins source.

const root = path.resolve(__dirname, "../../../../..");
const route = fs.readFileSync(path.join(root, "mingla-business/app/(tabs)/people/import.tsx"), "utf8");

describe("#4764 the import screen has a way back", () => {
  it("renders a back TopBar", () => {
    expect(route).toContain('import { TopBar } from "../../../src/components/ui/TopBar";');
    expect(route).toMatch(/<TopBar leftKind="back" onBack=\{goBack\} rightSlot=\{null\} \/>/);
  });
  it("the back control is People unless the import was opened from the campaign composer (#4962)", () => {
    expect(route).toContain('const fromCompose = returnTo === "compose";');
    expect(route).toContain("const goBack = fromCompose ? returnToCompose : returnToPeople;");
    expect(route).toMatch(/const returnToCompose = React\.useCallback\(\(\): void => \{\s*replacingRef\.current = true;\s*router\.replace\(composeHref as never\);/);
    // The system back gesture and the wrong-brand message take the same way out.
    expect(route).toMatch(/if \(replacingRef\.current\) return;\s*event\.preventDefault\(\);\s*goBack\(\);/);
    expect(route).toMatch(/<Text style=\{s\.empty\} onPress=\{goBack\}/);
    expect(route).not.toMatch(/onBack=\{returnToPeople\}/);
  });
  it("the back control returns to People through the guarded replace", () => {
    expect(route).toMatch(/const returnToPeople = React\.useCallback\(\(\): void => \{\s*replacingRef\.current = true;\s*router\.replace\("\/\(tabs\)\/marketing\/people" as never\);/);
  });
  it("draws the back control before both the flow and the wrong-brand message", () => {
    const bar = route.indexOf("<TopBar");
    expect(bar).toBeGreaterThan(route.indexOf('<SafeScreen edges={["top"]}'));
    expect(bar).toBeLessThan(route.indexOf("brand && validRoute ?"));
  });
});
