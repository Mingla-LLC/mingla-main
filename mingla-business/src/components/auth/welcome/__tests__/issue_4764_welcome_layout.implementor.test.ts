// MINGLA-INVARIANT: I-4764-WELCOME-LAYOUT | issue #4764 | The sign-in layout is chosen by window size alone, and a split layout's panel is 40% of the width clamped to 340..560 with a 22..46 headline.
/**
 * #4764 Phase 1 — `pickWelcomeLayout` is the whole layout contract for the
 * rebuilt sign-in screen. Every device size the phase was designed against is a
 * row here, plus each boundary on both sides.
 *
 * fails-on-revert: change any constant, flip a `<` / `>=` at a boundary, drop
 * the panel clamp or the headline clamp, and a row below goes red.
 */
import { describe, expect, test } from "@jest/globals";

import {
  COMPACT_MAX_HEIGHT,
  HEADLINE_MAX,
  HEADLINE_MIN,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  PANEL_SHARE,
  PHONE_LANDSCAPE_MAX_HEIGHT,
  TABLET_MIN_WIDTH,
  WIDE_MIN_WIDTH,
  headlineSizeFor,
  pickWelcomeLayout,
  splitPanelWidth,
  type WelcomeLayout,
} from "../welcomeLayout";

describe("#4764 welcome layout constants (the contract)", () => {
  test("panel is 40% of the window, clamped 340..560", () => {
    expect(PANEL_SHARE).toBe(0.4);
    expect(PANEL_MIN_WIDTH).toBe(340);
    expect(PANEL_MAX_WIDTH).toBe(560);
  });

  test("size boundaries", () => {
    expect(PHONE_LANDSCAPE_MAX_HEIGHT).toBe(500);
    expect(WIDE_MIN_WIDTH).toBe(700);
    expect(TABLET_MIN_WIDTH).toBe(600);
    expect(COMPACT_MAX_HEIGHT).toBe(700);
    expect(HEADLINE_MIN).toBe(22);
    expect(HEADLINE_MAX).toBe(46);
  });
});

// [label, width, height, kind, panelWidth, mediaWidth, headlineSize, compact]
type Row = [string, number, number, WelcomeLayout["kind"], number, number, number, boolean];

const DEVICES: Row[] = [
  ["iPhone SE", 375, 667, "phone", 0, 375, 25, true],
  ["iPhone 16", 393, 852, "phone", 0, 393, 26, false],
  ["iPhone Pro Max", 440, 956, "phone", 0, 440, 29, false],
  ["Android 360x800", 360, 800, "phone", 0, 360, 24, false],
  ["Android 412x915", 412, 915, "phone", 0, 412, 27, false],
  ["iPhone sideways", 852, 393, "phoneLandscape", 341, 511, 34, true],
  ["iPhone SE sideways", 667, 375, "phoneLandscape", 340, 327, 22, true],
  ["iPad mini", 744, 1133, "tabletPortrait", 0, 744, 46, false],
  ["iPad Air", 820, 1180, "tabletPortrait", 0, 820, 46, false],
  ["iPad Pro sideways", 1366, 1024, "wide", 546, 820, 46, false],
  ["Android tablet upright", 800, 1280, "tabletPortrait", 0, 800, 46, false],
  ["Android tablet sideways", 1280, 800, "wide", 512, 768, 46, false],
  ["fold closed", 344, 882, "phone", 0, 344, 23, false],
  ["fold open", 884, 1104, "tabletPortrait", 0, 884, 46, false],
  ["square window", 1024, 1024, "tabletPortrait", 0, 1024, 46, false],
  ["zero window", 0, 0, "phone", 0, 0, 22, true],
  ["web 390x844", 390, 844, "phone", 0, 390, 26, false],
  ["web 768x1024", 768, 1024, "tabletPortrait", 0, 768, 46, false],
  ["web 1024x768", 1024, 768, "wide", 410, 614, 41, false],
  ["web 1280x800", 1280, 800, "wide", 512, 768, 46, false],
  ["web 1440x900", 1440, 900, "wide", 560, 880, 46, false],
  ["web 1920x1080", 1920, 1080, "wide", 560, 1360, 46, false],
];

describe("#4764 pickWelcomeLayout per device", () => {
  test.each(DEVICES)(
    "%s (%i x %i) -> %s, panel %i, media %i, headline %i, compact %s",
    (_label, width, height, kind, panelWidth, mediaWidth, headlineSize, compact) => {
      expect(pickWelcomeLayout({ width, height })).toEqual({
        kind,
        panelWidth,
        mediaWidth,
        headlineSize,
        compact,
      });
    },
  );

  test("a negative size is treated as zero", () => {
    expect(pickWelcomeLayout({ width: -10, height: -10 })).toEqual(
      pickWelcomeLayout({ width: 0, height: 0 }),
    );
  });
});

describe("#4764 layout boundaries", () => {
  test.each([
    // landscape height 499 / 500
    [900, 499, "phoneLandscape"],
    [900, 500, "wide"],
    [650, 499, "phoneLandscape"],
    [650, 500, "phone"],
    // upright width 599 / 600
    [599, 900, "phone"],
    [600, 900, "tabletPortrait"],
    [601, 900, "tabletPortrait"],
    // WIDE_MIN_WIDTH - 1 / exact / + 1 (landscape, tall enough not to be a phone)
    [699, 600, "phone"],
    [700, 600, "wide"],
    [701, 600, "wide"],
    // width === height is upright, never landscape
    [700, 700, "tabletPortrait"],
    [599, 599, "phone"],
  ] as [number, number, WelcomeLayout["kind"]][])("%i x %i -> %s", (width, height, kind) => {
    expect(pickWelcomeLayout({ width, height }).kind).toBe(kind);
  });

  test.each([
    [400, 699, true],
    [400, 700, false],
    [900, 699, true],
    [900, 700, false],
  ] as [number, number, boolean][])("%i x %i compact %s", (width, height, compact) => {
    expect(pickWelcomeLayout({ width, height }).compact).toBe(compact);
  });

  test.each([
    [700, 340], // 280 -> clamped up
    [848, 340], // 339.2 -> 339 -> clamped up
    [849, 340], // 339.6 -> 340
    [850, 340],
    [851, 340], // 340.4 -> 340
    [1000, 400],
    [1399, 560], // 559.6 -> 560
    [1400, 560],
    [1401, 560], // 560.4 -> 560
    [1403, 560], // 561.2 -> 561 -> clamped down
    [3000, 560],
  ] as [number, number][])("panel for a %i window is %i", (width, panel) => {
    expect(splitPanelWidth(width)).toBe(panel);
    const layout = pickWelcomeLayout({ width, height: 600 });
    expect(layout.panelWidth).toBe(panel);
    expect(layout.mediaWidth).toBe(width - panel);
  });

  test("the panel never leaves 340..560 for any split window", () => {
    for (let width = 501; width <= 4000; width += 1) {
      const layout = pickWelcomeLayout({ width, height: 500 });
      expect(layout.kind).toBe(width >= WIDE_MIN_WIDTH ? "wide" : "phone");
      if (layout.kind !== "wide") continue;
      expect(layout.panelWidth).toBeGreaterThanOrEqual(340);
      expect(layout.panelWidth).toBeLessThanOrEqual(560);
    }
    for (let width = 1; width <= 4000; width += 1) {
      const layout = pickWelcomeLayout({ width, height: 499 });
      if (width <= 499) continue;
      expect(layout.kind).toBe("phoneLandscape");
      expect(layout.panelWidth).toBeGreaterThanOrEqual(340);
      expect(layout.panelWidth).toBeLessThanOrEqual(560);
    }
  });

  test("upright layouts have no panel", () => {
    for (const size of [
      { width: 375, height: 667 },
      { width: 820, height: 1180 },
    ]) {
      const layout = pickWelcomeLayout(size);
      expect(layout.panelWidth).toBe(0);
      expect(layout.mediaWidth).toBe(size.width);
    }
  });

  test.each([
    [0, 22],
    [329, 22], // 21.9 -> 22
    [330, 22],
    [345, 23],
    [600, 40],
    [690, 46],
    [697, 46], // 46.47 -> 46
    [705, 46], // 47 -> clamped down
    [10000, 46],
  ] as [number, number][])("headline for %i media is %i", (media, size) => {
    expect(headlineSizeFor(media)).toBe(size);
  });

  test("headline always within 22..46", () => {
    for (let width = 0; width <= 3000; width += 7) {
      for (const height of [300, 499, 500, 800, 1400]) {
        const { headlineSize } = pickWelcomeLayout({ width, height });
        expect(headlineSize).toBeGreaterThanOrEqual(22);
        expect(headlineSize).toBeLessThanOrEqual(46);
      }
    }
  });
});
