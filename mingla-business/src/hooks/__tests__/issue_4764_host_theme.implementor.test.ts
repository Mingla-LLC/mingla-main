// MINGLA-INVARIANT: I-4764-HOST-THEME | issue #4764 | Native Host stays dark until the device-following flag ships with a store build, web follows the browser, and every sign-in text/fill pair in both themes meets WCAG AA (4.5:1 body text, 3:1 tertiary text).
/**
 * #4764 Phase 1 — `resolveHostScheme` and the two sign-in themes.
 *
 * Phones must stay dark: app.json builds `userInterfaceStyle: "light"` into
 * the binary, so `useColorScheme()` reports "light" on every iPhone; following
 * it would turn sign-in light for everyone.
 *
 * fails-on-revert: follow the device on native while the flag is off, flip the
 * flag on, stop following on web, or change a token so a pair drops below AA.
 */
import { describe, expect, test } from "@jest/globals";

import {
  DARK_THEME,
  LIGHT_THEME,
  NATIVE_FOLLOWS_DEVICE,
  resolveHostScheme,
  type HostTheme,
} from "../useHostTheme";

describe("#4764 resolveHostScheme", () => {
  test("phones do not follow the device yet", () => {
    expect(NATIVE_FOLLOWS_DEVICE).toBe(false);
  });

  test.each([
    ["ios", "light", "dark"],
    ["ios", "dark", "dark"],
    ["android", "light", "dark"],
    ["android", null, "dark"],
    ["web", "light", "light"],
    ["web", "dark", "dark"],
    ["web", null, "dark"],
    ["web", undefined, "dark"],
    ["web", "no-preference", "dark"],
  ] as [string, string | null | undefined, string][])("%s, device %p -> %s", (platform, device, scheme) => {
    expect(resolveHostScheme(platform, device)).toBe(scheme);
  });

  test.each([
    ["ios", "light", "light"],
    ["android", "light", "light"],
    ["ios", "dark", "dark"],
    ["ios", null, "dark"],
  ] as [string, string | null, string][])("with the flag on, %s device %p -> %s", (platform, device, scheme) => {
    expect(resolveHostScheme(platform, device, true)).toBe(scheme);
  });

  test("the themes say which scheme they are", () => {
    expect(LIGHT_THEME.scheme).toBe("light");
    expect(DARK_THEME.scheme).toBe("dark");
    expect(LIGHT_THEME.statusBar).toBe("dark-content");
    expect(DARK_THEME.statusBar).toBe("light-content");
  });
});

// ── WCAG 2.x contrast ────────────────────────────────────────────────────────
type Rgba = { r: number; g: number; b: number; a: number };

const parseColor = (value: string): Rgba => {
  const text = value.trim().toLowerCase();
  const hex = text.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = [...digits].map((d) => d + d).join("");
    const n = (i: number) => parseInt(digits.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: digits.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = text.match(/^rgba?\(([^)]+)\)$/);
  if (fn) {
    const parts = fn[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  throw new Error(`Unparsed colour: ${value}`);
};

const over = (top: Rgba, bottom: Rgba): Rgba => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});

const luminance = ({ r, g, b }: Rgba): number => {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (theme: HostTheme, text: keyof HostTheme, fill: keyof HostTheme): number => {
  const canvas = parseColor(theme.canvas as string);
  expect(canvas.a).toBe(1);
  const background = over(parseColor(theme[fill] as string), canvas);
  const foreground = over(parseColor(theme[text] as string), background);
  const [hi, lo] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const PAIRS: [keyof HostTheme, keyof HostTheme, number][] = [
  ["text1", "canvas", 4.5],
  ["text2", "canvas", 4.5],
  ["text3", "canvas", 3],
  ["text1", "field", 4.5],
  ["text2", "field", 4.5],
  ["text3", "field", 3],
  ["primaryText", "primaryFill", 4.5],
  ["secondaryText", "secondaryFill", 4.5],
  ["errorText", "errorFill", 4.5],
];

describe("#4764 sign-in theme contrast (WCAG AA)", () => {
  test("the colour parser reads hex and rgba", () => {
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("rgba(0, 0, 0, 0.5)")).toEqual({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(contrast({ ...LIGHT_THEME, canvas: "#ffffff", text1: "#000000" }, "text1", "canvas")).toBeCloseTo(21, 5);
  });

  test.each(
    [
      ["LIGHT", LIGHT_THEME],
      ["DARK", DARK_THEME],
    ].flatMap(([name, theme]) =>
      PAIRS.map(([text, fill, min]) => [name as string, text, fill, min, theme as HostTheme] as const),
    ),
  )("%s %s on %s >= %d:1", (_name, text, fill, min, theme) => {
    const ratio = contrast(theme, text, fill);
    expect({ pair: `${text} on ${fill}`, ratio: Math.round(ratio * 100) / 100, passes: ratio >= min }).toEqual({
      pair: `${text} on ${fill}`,
      ratio: Math.round(ratio * 100) / 100,
      passes: true,
    });
  });
});
