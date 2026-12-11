/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * issue #3281 — the Explorer offering screens (experience, event, trip) drew
 * close / share / pause as frosted circles at a fixed spot over the scrolled
 * body forever. They now mount the shared glass header (OfferingPremiumHeader)
 * driven by the shared scroll rule (usePremiumHeaderSolid), as the web page
 * does: frosted circles over the cover, a solid page-colour band with plain
 * icons and the title once the cover has scrolled away.
 *
 * H-*: the REAL header and hook, mounted (react-native-web, Platform "ios").
 * W-*: each screen's wiring (the screens mount ~100 modules; the experience
 * screen's own mount is in issue_3321_experience_detail_opens).
 *
 * FAILS-ON-REVERT: a screen that drops the header for the old fixed chrome
 * → W-1; a scroll / spacer / content size not fed to the hook → W-2; a
 * floating pause control over the page again → W-3; the header mounted before
 * the scroll or the motion → W-4; the solid flip at y >= threshold → H-1.
 */
import React from "react";
import { readFileSync } from "fs";
import { join } from "path";

const { act, create } = require("react-test-renderer") as typeof import("react-test-renderer");
const RN = require("react-native") as typeof import("react-native");

const { OfferingPremiumHeader } = require("@mingla/offering-rendering/OfferingPremiumHeader") as typeof import("@mingla/offering-rendering/OfferingPremiumHeader");
const { usePremiumHeaderSolid } = require("@mingla/offering-rendering/usePremiumHeaderSolid") as typeof import("@mingla/offering-rendering/usePremiumHeaderSolid");
const { OfferingChrome } = require("@mingla/offering-rendering/OfferingChrome") as typeof import("@mingla/offering-rendering/OfferingChrome");
const { ThemeEntranceAnimation } = require("@mingla/offering-rendering/ThemeEntranceAnimation") as typeof import("@mingla/offering-rendering/ThemeEntranceAnimation");
const { resolveTheme } = require("@mingla/offering-rendering/themeResolver") as typeof import("@mingla/offering-rendering/themeResolver");
const { createThemePalette } = require("@mingla/offering-rendering/themePalette") as typeof import("@mingla/offering-rendering/themePalette");

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const theme = resolveTheme(null, null);
const palette = createThemePalette(theme);

type HeaderState = ReturnType<typeof usePremiumHeaderSolid>;
let state: HeaderState | null = null;

function Page({ insetTop }: { insetTop: number }): React.ReactElement {
  const header = usePremiumHeaderSolid({ safeAreaTop: insetTop, seam: 28 });
  state = header;
  return (
    <OfferingPremiumHeader
      palette={palette}
      theme={theme}
      entranceAnimationKey="experience:x"
      showMute={false}
      muted={false}
      onClose={() => undefined}
      onShare={() => undefined}
      onToggleMute={() => undefined}
      closeAccessibilityLabel="Close"
      solid={header.solid}
      title="Sunset Supper"
      bandOpacity={header.bandOpacity}
      safeAreaTop={insetTop}
      testID="issue-3281-header"
      chromeTestID="issue-3281-chrome"
    />
  );
}

type Tree = ReturnType<typeof create>;
let tree: Tree | null = null;
const was = RN.Platform.OS;

beforeEach(() => {
  (RN.Platform as { OS: string }).OS = "ios";
  state = null;
  act(() => {
    tree = create(<Page insetTop={47} />);
  });
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
  (RN.Platform as { OS: string }).OS = was;
});

const chrome = () => tree!.root.findByType(OfferingChrome).props;
const scroll = (y: number) => act(() => state!.onScrollY(y));
const measure = (cover: number, viewport: number, content: number) =>
  act(() => {
    state!.onCoverHeight(cover);
    state!.onViewportHeight(viewport);
    state!.onContentHeight(content);
  });

describe("#3281 the shared glass header, mounted", () => {
  test("H-1 glass before and at the threshold, solid past it, glass again back at the top", () => {
    // unmeasured: the shared fallback point
    expect(state!.threshold).toBe(300);
    expect(chrome().solid).toBe(false);
    scroll(300);
    expect(chrome().solid).toBe(false);
    scroll(301);
    expect(chrome().solid).toBe(true);
    expect(chrome().title).toBe("Sunset Supper");
    scroll(0);
    expect(chrome().solid).toBe(false);
  });

  test("H-2 the band sits behind the chrome row and fades in up to the threshold", () => {
    // the header's own view (not the component element that names it)
    const header = tree!.root.findAll(
      (n: { props: Record<string, unknown> }) =>
        n.props.testID === "issue-3281-header" && n.props.style !== undefined,
    )[0];
    expect(header).toBeDefined();
    // the native layer: absolute at the top, the chrome's z (70)
    const style = RN.StyleSheet.flatten(header.props.style) as Record<string, unknown>;
    expect(style).toEqual(expect.objectContaining({ position: "absolute", top: 0, zIndex: 70 }));
    expect(chrome().titleOpacity).toBe(state!.bandOpacity);
    expect(chrome().testID).toBe("issue-3281-chrome");
  });

  test("H-3 the pause control rides in the chrome row, plain once solid", () => {
    const pause = () =>
      tree!.root
        .findAllByType(ThemeEntranceAnimation)
        .filter((n: { props: Record<string, unknown> }) => n.props.part === "pauseButton");
    expect(pause()).toHaveLength(1);
    expect(pause()[0].props.sessionKey).toBe("experience:x");
    expect(pause()[0].props.pauseTone).toBe("chrome");
    scroll(301);
    expect(pause()).toHaveLength(1);
    expect(pause()[0].props.pauseTone).toBe("plain");
    expect(pause()[0].props.pauseGlyphColor).toBe(palette.primaryText);
  });

  test("H-4 the threshold follows the measured cover, and a content change recomputes it", () => {
    // 469 cover − 28 seam − (47 inset + 56 row) = 338
    measure(469, 800, 3000);
    expect(state!.threshold).toBe(338);
    scroll(338);
    expect(chrome().solid).toBe(false);
    scroll(339);
    expect(chrome().solid).toBe(true);
    scroll(0);
    // a short page (max scroll 100) turns solid by its end
    measure(469, 800, 900);
    expect(state!.threshold).toBe(98);
    scroll(99);
    expect(chrome().solid).toBe(true);
  });

  test("H-5 the page growing or shrinking with no scroll re-checks solid (icons follow the band)", () => {
    // solid at the end of a short page
    measure(469, 800, 900);
    scroll(99);
    expect(chrome().solid).toBe(true);
    // the content grows (a section loads): the point moves to 338, y stays 99
    act(() => state!.onContentHeight(3000));
    expect(state!.threshold).toBe(338);
    expect(chrome().solid).toBe(false);
    // and shrinks back under the reader's current offset
    scroll(200);
    expect(chrome().solid).toBe(false);
    act(() => state!.onContentHeight(900));
    expect(state!.threshold).toBe(98);
    expect(chrome().solid).toBe(true);
  });
});

const REPO = join(__dirname, "..", "..", "..", "..");
// [kind, file, motion session key, the title the page shows, the screen's
// last loading/empty early return]
const SCREENS: Array<[string, string, string, string, string]> = [
  ["experience", "app-mobile/src/screens/Experience/ConsumerExperienceDetailScreen.tsx", "experience:${seed.eventId}", "seed.title", "if (ticketsQuery.isLoading) {"],
  ["event", "app-mobile/src/screens/Event/ConsumerEventDetailScreen.tsx", "event:${seed.eventId}", "fnd.title", "if (canonical === null && ticketsQuery.isLoading) {"],
  ["trip", "app-mobile/src/screens/Trip/ConsumerTripDetailScreen.tsx", "trip:${detail.tripId}", "detail.title", "if (detail === null) {"],
];

describe.each(SCREENS)("#3281 the %s screen wears the shared glass header", (kind: string, rel: string, sessionKey: string, title: string, lastEarlyReturn: string) => {
  const src = readFileSync(join(REPO, rel), "utf8");

  test("W-1 one shared header, its chrome keeping the screen's testID", () => {
    expect(src).toContain('import { OfferingPremiumHeader } from "@mingla/offering-rendering/OfferingPremiumHeader";');
    expect(src).toContain('import { usePremiumHeaderSolid } from "@mingla/offering-rendering/usePremiumHeaderSolid";');
    expect(src.match(/<OfferingPremiumHeader\b/g)).toHaveLength(1);
    expect(src).toContain("solid={header.solid}");
    expect(src).toContain("bandOpacity={header.bandOpacity}");
    expect(src).toContain("safeAreaTop={insets.top}");
    expect(src).toContain(`entranceAnimationKey={\`${sessionKey}\`}`);
    expect(src).toContain(`chromeTestID="orch-1138-consumer-${kind}-chrome"`);
    // the solid header names the page by the title its hero is named for
    const header = src.slice(src.indexOf("<OfferingPremiumHeader"), src.indexOf("/>", src.indexOf("<OfferingPremiumHeader")));
    expect(header).toContain(`title={${title}}`);
    expect(src).toContain(`accessibilityLabel={${title}}`);
  });

  test("W-6 the loading and empty states keep the glass chrome; the header mounts only on the page", () => {
    expect(src.indexOf(lastEarlyReturn)).toBeGreaterThan(0);
    expect(src.indexOf("<OfferingPremiumHeader")).toBeGreaterThan(src.indexOf(lastEarlyReturn));
    const loading = src.slice(src.indexOf("  const chrome = ("), src.indexOf("\n  );", src.indexOf("  const chrome = (")));
    expect(loading.length).toBeGreaterThan(0);
    expect(loading).not.toContain("solid=");
    expect(loading).not.toContain("OfferingPremiumHeader");
    if (kind === "trip") {
      // the trip's state chrome: its own frosted close / share buttons
      expect(loading).toContain("styles.closeChrome");
      expect(loading).toContain("styles.shareChrome");
    } else {
      expect(loading).toContain("<OfferingChrome");
    }
  });

  test("W-2 the scroll, the cover spacer, the viewport and the content size feed the hook", () => {
    expect(src).toContain("usePremiumHeaderSolid({ safeAreaTop: insets.top, seam: SEAM })");
    expect(src).toContain("onScrollY(e.nativeEvent.contentOffset.y);");
    expect(src).toContain("onCoverHeight(e.nativeEvent.layout.height);");
    expect(src).toContain("onViewportHeight(e.nativeEvent.layout.height);");
    expect(src).toContain("onContentHeight(h);");
    const scroll = src.slice(src.indexOf("<BottomSheetScrollView"), src.indexOf("</BottomSheetScrollView>"));
    expect(scroll).toContain("onScroll={handleScroll}");
    expect(scroll).toContain("onLayout={handleScrollLayout}");
    expect(scroll).toContain("onContentSizeChange={handleContentSize}");
    expect(scroll).toContain("onLayout={handleMotionSpacerLayout}");
  });

  test("W-3 no pause control floats over the page", () => {
    expect(src).not.toContain("styles.motionPause");
    expect(src).not.toMatch(/motionPause:/);
    expect(src.match(/part="pauseButton"/g)).toBeNull();
  });

  test("W-4 mounted after the scroll and the motion (gorhom's direct-child rule kept)", () => {
    const header = src.indexOf("<OfferingPremiumHeader");
    expect(header).toBeGreaterThan(src.indexOf("</BottomSheetScrollView>"));
    expect(header).toBeGreaterThan(src.indexOf('testID="issue-1023-motion-overlay"'));
    // the gorhom scroll host is still a direct child of the sheet
    expect(/<BaseBottomSheet[\s\S]*?<BottomSheetScrollView/.test(src)).toBe(true);
    // the hook runs before the first early return (React's hook order)
    expect(src.indexOf("usePremiumHeaderSolid({")).toBeLessThan(src.search(/\n  if \((seed === null|isLoading && detail === null)/));
  });

  test("W-5 never names the shell the Explorer screens must not mount", () => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toMatch(/ParallaxCoverShell/);
  });
});
