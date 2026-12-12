// @ts-nocheck -- the test supplies a minimal host-component RN runtime.
import { describe, expect, test } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// #4764 Phase 1: the sign-in screen no longer draws the white Mingla
// wordmark pill; it shows the Mingla Host logo through the shared HostLogo
// (build contract §3 / F12). These tests pin that logo rule: HostLogo with
// its crop constants, the served web vector with a PNG fallback, explicit
// width and height, and the "Mingla Host" label.

let platformOS = "ios";
jest.mock("react-native", () => {
  const ReactLocal = require("react");
  const host = (name: string) =>
    ReactLocal.forwardRef((props: any, ref: any) =>
      ReactLocal.createElement(name, { ...props, ref }, props.children),
    );
  return {
    View: host("View"),
    Image: host("Image"),
    StyleSheet: { create: (styles: unknown) => styles },
    Platform: { get OS() { return platformOS; } },
  };
});
jest.mock("@mingla/brand-assets", () => ({ MINGLA_BUSINESS_LOGO: 4764, MINGLA_WORDMARK: 2052 }));

import { HostLogo, hostLogoHeight } from "../../src/components/ui/HostLogo";

const repoRoot = path.resolve(__dirname, "../..");
const screen = fs.readFileSync(
  path.join(repoRoot, "src/components/auth/BusinessWelcomeScreen.tsx"),
  "utf8",
);
const hostLogo = fs.readFileSync(path.join(repoRoot, "src/components/ui/HostLogo.tsx"), "utf8");

const flattenStyle = (style: unknown) =>
  Object.assign({}, ...((Array.isArray(style) ? style : [style]).filter(Boolean)));

const render = (width: number) => {
  let tree: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<HostLogo width={width} testID="welcome-logo" />);
  });
  return tree!;
};

describe("#4764 Phase 1 Host welcome logo (HostLogo)", () => {
  afterEach(() => {
    platformOS = "ios";
  });

  test("the sign-in screen draws the Host logo through HostLogo, never the wordmark", () => {
    // #4764 Phase 1: was MINGLA_WORDMARK + /brand/mingla-wordmark.png + "Mingla".
    expect(screen).toContain('import { HostLogo } from "../ui/HostLogo";');
    expect(screen.match(/<HostLogo width=\{logoWidth\} testID="welcome-logo" \/>/g)).toHaveLength(2);
    expect(screen).not.toContain("MINGLA_WORDMARK");
    expect(screen).not.toContain("mingla-wordmark");
    expect(screen).not.toContain('accessibilityLabel="Mingla"');
    // The logo source has one home: HostLogo.
    expect(screen).not.toContain("MINGLA_BUSINESS_LOGO");
    expect(screen).not.toContain("/brand/");
  });

  test("HostLogo crops the 2000 square master to the lockup's measured bounds", () => {
    // #4764 Phase 1: the crop moved out of DesktopSidebar unchanged.
    expect(hostLogo).toContain('import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets";');
    expect(hostLogo).toContain("const LOGO_MASTER = 2000;");
    expect(hostLogo).toContain("const LOGO_ART = { x: 307, y: 628, w: 1386, h: 744 } as const;");
    expect(hostLogo).toContain('const LOGO_WEB_SOURCE = { uri: "/brand/mingla-business-logo.svg" };');
    expect(hostLogo).toContain('accessibilityLabel="Mingla Host"');
    expect(hostLogo).toContain('accessibilityRole="image"');
    expect(hostLogo).toContain('resizeMode="contain"');
    expect(hostLogo).not.toContain("MINGLA_WORDMARK");
  });

  test("native renders the PNG master in an explicit-size crop box labelled Mingla Host", () => {
    platformOS = "ios";
    const tree = render(120);
    const box = tree.root.find((node) => node.type === "View" && node.props.testID === "welcome-logo");
    expect(box.props.accessibilityLabel).toBe("Mingla Host");
    expect(box.props.accessibilityRole).toBe("image");
    expect(hostLogoHeight(120)).toBe(Math.round(744 * (120 / 1386)));
    expect(flattenStyle(box.props.style)).toMatchObject({
      width: 120,
      height: hostLogoHeight(120),
      overflow: "hidden",
    });
    const image = tree.root.findByType("Image");
    expect(image.props.source).toBe(4764);
    expect(image.props.onError).toBeUndefined();
    const scale = 120 / 1386;
    expect(image.props.style).toEqual({
      position: "absolute",
      width: 2000 * scale,
      height: 2000 * scale,
      left: -307 * scale,
      top: -628 * scale,
    });
  });

  test("web renders the served vector and falls back to the PNG master if it fails", () => {
    platformOS = "web";
    const tree = render(96);
    const box = tree.root.find((node) => node.type === "View" && node.props.testID === "welcome-logo");
    expect(flattenStyle(box.props.style)).toMatchObject({ width: 96, height: hostLogoHeight(96) });
    let image = tree.root.findByType("Image");
    expect(image.props.source).toEqual({ uri: "/brand/mingla-business-logo.svg" });
    expect(typeof image.props.style.width).toBe("number");
    expect(typeof image.props.style.height).toBe("number");
    act(() => image.props.onError());
    image = tree.root.findByType("Image");
    expect(image.props.source).toBe(4764);
    expect(image.props.onError).toBeUndefined();
  });
});
