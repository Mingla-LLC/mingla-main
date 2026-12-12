import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

const businessRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(businessRoot, "..");
const screen = fs.readFileSync(
  path.join(businessRoot, "src/components/auth/BusinessWelcomeScreen.tsx"),
  "utf8",
);
const hostLogo = fs.readFileSync(
  path.join(businessRoot, "src/components/ui/HostLogo.tsx"),
  "utf8",
);

// #4764 Phase 1: the welcome screen's logo is now the Mingla Host logo via
// HostLogo (build contract §3 / F12), replacing the Mingla wordmark pill. The
// adversarial checks below pin the assets and dimensions that logo relies on.
describe("#4764 Phase 1 Host welcome logo adversarial contract", () => {
  test("the Host logo master is a 2000 by 2000 PNG and the web vector is its served mirror", () => {
    // #4764 Phase 1: was the 1356x480 wordmark PNG.
    const asset = fs.readFileSync(path.join(repoRoot, "packages/brand-assets/mingla-business-logo.png"));
    expect(asset.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(asset.readUInt32BE(16)).toBe(2000);
    expect(asset.readUInt32BE(20)).toBe(2000);
    const vector = fs.readFileSync(path.join(repoRoot, "packages/brand-assets/mingla-business-logo.svg"));
    const served = fs.readFileSync(path.join(businessRoot, "public/brand/mingla-business-logo.svg"));
    expect(served.equals(vector)).toBe(true);
    expect(vector.toString("utf8")).toContain('viewBox="0 0 2000 2000"');
  });

  test("the wordmark pill and any second logo path cannot return to the screen", () => {
    // #4764 Phase 1: the pill constants and the wordmark sources are retired.
    expect(screen).not.toMatch(/MINGLA_WORDMARK|mingla-wordmark|WEB_LOGO_SRC|WELCOME_LOGO_PILL|WELCOME_WORDMARK_WIDTH/);
    expect(screen).not.toContain('React.createElement("img"');
    expect(screen).not.toContain("Image.resolveAssetSource");
    expect(screen).not.toContain('accessibilityLabel="Mingla Business"');
    expect(screen).not.toMatch(/MINGLA_HOST/);
    expect(hostLogo.match(/\/brand\//g)).toHaveLength(1);
    expect(hostLogo).not.toContain("mingla-business-logo.png");
  });

  test("the logo is on every step: one per layout, each the first child of its brand box", () => {
    // #4764 Phase 1 (F12): the logo stays on the email and code steps too.
    expect(screen).toMatch(/<View style=\{styles\.phoneBrand\}>\s*\n\s*<HostLogo width=\{logoWidth\} testID="welcome-logo" \/>/);
    expect(screen).toMatch(/<View style=\{styles\.panelCentre\}>\s*\n\s*<HostLogo width=\{logoWidth\} testID="welcome-logo" \/>/);
    expect(screen).toContain("const logoWidth = layout.compact ? LOGO_WIDTH_COMPACT : LOGO_WIDTH;");
    expect(screen).toContain("const LOGO_WIDTH = 120;");
    expect(screen).toContain("const LOGO_WIDTH_COMPACT = 96;");
  });

  test("the crop box and the image both bind explicit width and height", () => {
    const box = hostLogo.match(/style=\{\[styles\.logoCrop, \{([^}]*)\}\]\}/);
    expect(box).not.toBeNull();
    expect(box![1]).toContain("width");
    expect(box![1]).toContain("height: hostLogoHeight(width)");
    const image = hostLogo.match(/<Image[\s\S]*?\/>/);
    expect(image).not.toBeNull();
    expect(image![0]).toContain("width: full");
    expect(image![0]).toContain("height: full");
    expect(image![0]).toContain("source={useWeb ? LOGO_WEB_SOURCE : MINGLA_BUSINESS_LOGO}");
    expect(image![0]).toContain("onError={useWeb ? () => setWebFailed(true) : undefined}");
    expect(hostLogo).toContain("Math.round(LOGO_ART.h * (width / LOGO_ART.w))");
  });
});
