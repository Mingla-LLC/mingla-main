import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "..", "..", "..", "..");

// [TEST-MOD-APPROVED #4420] the 80 rail became the grouped 248 sidebar (B6),
// which lives in DesktopSidebar.tsx (shared by BottomNav.web and the root
// HostDesktopShell).
// The intent is unchanged: the official logo (never a letter mark), and a
// restrained selected state: a soft `fill.railOn` wash with the orange icon,
// no glow, no hard-coded colours (Graphite tokens only).
describe("BottomNav.web desktop rail polish", () => {
  const source = fs.readFileSync(
    path.join(root, "src/components/ui/DesktopSidebar.tsx"),
    "utf8",
  );

  it("uses the official Mingla Host logo instead of a temporary letter mark", () => {
    // #4764 Phase 1: the logo moved into the shared HostLogo (the sign-in
    // screen uses it too); the sidebar draws it in both the rail and the
    // expanded sidebar, and HostLogo draws the MINGLA_BUSINESS_LOGO master.
    const hostLogo = fs.readFileSync(path.join(root, "src/components/ui/HostLogo.tsx"), "utf8");
    expect(source).toContain('import { HostLogo } from "./HostLogo";');
    expect(source).toContain("logo={<HostLogo width={LOGO_WIDTH_RAIL}");
    expect(source).toMatch(/<HostLogo width=\{LOGO_WIDTH_SIDEBAR\}/);
    // One home for the logo source: not redrawn in the sidebar.
    expect(source).not.toContain("MINGLA_BUSINESS_LOGO");
    expect(hostLogo).toContain('import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets";');
    expect(hostLogo).toContain("<Image");
    expect(hostLogo).toContain("source={useWeb ? LOGO_WEB_SOURCE : MINGLA_BUSINESS_LOGO}");
    for (const file of [source, hostLogo]) {
      expect(file).not.toContain("LinearGradient");
      expect(file).not.toContain("brandMarkLetter");
    }
  });

  it("keeps the selected rail state restrained and glass-like", () => {
    expect(source).toContain("itemOn: { backgroundColor: color.fill.railOn }");
    expect(source).toContain("color={on ? color.accent : color.text2}");
    expect(source).not.toMatch(/shadowColor|glassChromeActive/);
    expect(source).not.toMatch(/rgba\(|#[0-9a-fA-F]{6}\b/);
  });
});
