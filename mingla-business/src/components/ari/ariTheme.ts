/**
 * #4599 — the Ari screen's light and dark theme (design token table).
 *
 * WHICH SCHEME. Web follows the browser's appearance setting. Phones stay
 * DARK: app.json sets `userInterfaceStyle: "light"`, built into the binary, so
 * `useColorScheme()` reports "light" on every phone today and reading it there
 * would silently turn every host's Ari light. A phone follows the device only
 * once a build ships `userInterfaceStyle: "automatic"`, read here from the
 * app config, so no code change is needed when that build lands.
 *
 * ROLLOUT GATE. `ARI_LIGHT_THEME_LIVE` is false: every surface resolves dark
 * until it is flipped. Light is built for the Ari thread itself (canvas,
 * prose, turn header, done line and trail, scope line, answer actions, meta
 * lines, top bar), but several thread components still draw translucent
 * graphite fills meant for a dark canvas (rendition card on web, tool
 * ribbons, proposal and flow cards, reply chips, the empty state and the
 * first-run greeting), so their white text would vanish on paper. Flip the
 * gate in the change that themes those.
 *
 * WHERE. The Ari screen provides the theme; Ari components read it through
 * `useAriTheme()`. Outside the provider (other screens, tests) the theme is
 * dark, so nothing else in Host changes.
 */
import { createContext, useContext } from "react";
import { Platform, useColorScheme } from "react-native";

import { color } from "../../constants/designSystem";
// Not imported from hooks/useHostTheme: sharing that module with this lazy
// chunk hoisted it into Host web's eager bundle (+1.7 KB, bundle-baseline).
export type AriScheme = "light" | "dark";

export type AriTheme = {
  scheme: AriScheme;
  canvas: string;
  card: string;
  text1: string;
  text2: string;
  /** Tertiary text; equals text2 in light (paper text3 fails contrast). */
  text3: string;
  line: string;
  lineStrong: string;
  fixText: string;
  /** #4599 one card — the 1 px underline under a linked name in prose. */
  linkUnderline: string;
  /** #4599 one card — the card header's 28 px icon well. */
  iconWell: string;
  /** #4599 one card — the receipt tick. */
  success: string;
  /** #4599 one card — the footer's primary pill fill (paper on graphite,
   *  ink on paper). Orange is never a button fill. */
  primaryFill: string;
  /** #4599 one card — the label on the primary pill. */
  onPrimary: string;
  /** #4599 one card — the frame line of a destructive (typed) confirm. */
  dangerLine: string;
};

export const ARI_LIGHT_THEME_LIVE = false;

/**
 * #4599 Ari-only tokens. They live here, in the lazily loaded Ari chunk, and
 * not in designSystem.ts, which every Host web page loads up front (the
 * bundle-baseline gate holds that eager chunk to +1 KB per pull request).
 */
export const ariOneAnswerTokens = {
  /** Scope line: 13/18 500 text2, info icon 14, 1 px line border. */
  scopePadV: 8,
  scopePadH: 10,
  scopeRadius: 12,
  scopeIcon: 14,
  scopeBelow: 10,
  /** The trail's 12 px fix (pencil) icon. */
  fixIcon: 12,
} as const;

/**
 * #4599 one card — the canonical Ari answer card frame (design contract
 * "text first, one card"): radius 16, 1 px hairline, rows 9×14, footer
 * buttons 36 high inside a 44 px target. Ari-only, so it lives in this lazy
 * chunk and not in designSystem.ts.
 */
export const ariCardTokens = {
  radius: 16,
  hairline: 1,
  padH: 14,
  padV: 12,
  gap: 10,
  rowPadV: 9,
  rowPadH: 14,
  iconWell: 28,
  iconWellRadius: 9,
  iconSize: 16,
  titleFont: 15,
  titleLine: 20,
  countFont: 13,
  countLine: 18,
  metaFont: 12,
  metaLine: 16,
  tileFigureFont: 20,
  tileFigureLine: 24,
  tileMinScale: 0.8,
  /** A tile figure longer than this takes the full card width. */
  tileFullWidthChars: 11,
  buttonHeight: 36,
  buttonHitSlop: { top: 4, bottom: 4, left: 0, right: 0 },
  /** Web: the underline sits a little below the text. */
  linkUnderlineOffset: 3,
} as const;

/**
 * The Ari screen's semantic colours (design token table). Dark is today's
 * graphite `color.*` exactly, so the dark thread is pixel-identical. Light is
 * the paper palette; paper text3 fails body-text contrast (3.4:1), so every
 * readable tertiary line uses text2 there. `?.`: several suites stub
 * designSystem with a partial `color`; the thread then uses their stubs.
 */
export const ariScheme = {
  dark: {
    canvas: color?.canvas,
    card: color?.card,
    text1: color?.text1,
    text2: color?.text2,
    text3: color?.text3,
    line: color?.line,
    lineStrong: color?.lineStrong,
    /** "fixed N" / "N left out": orange.300, 7.8:1 on card. */
    fixText: color?.accentText,
    linkUnderline: color?.linkUnderline,
    iconWell: color?.fill?.tile,
    success: color?.successText,
    primaryFill: color?.paper,
    onPrimary: color?.ink,
    dangerLine: color?.errorLine,
  },
  light: {
    canvas: color?.paperUi?.canvas,
    card: color?.paperUi?.card,
    text1: color?.paperUi?.text1,
    text2: color?.paperUi?.text2,
    text3: color?.paperUi?.text2,
    line: color?.lineOnPaper,
    lineStrong: color?.paperUi?.line,
    /** Paper accent text, 6.4:1 on card. */
    fixText: color?.onPaper?.accent,
    linkUnderline: color?.paperUi?.text3,
    iconWell: color?.paperUi?.canvas,
    success: color?.onPaper?.success,
    primaryFill: color?.ink,
    onPrimary: color?.paper,
    dangerLine: color?.onPaper?.danger,
  },
} as const;

// `?.`: several suites stub designSystem without the Ari scheme; the thread
// then renders with their stubbed colours instead of failing to load.
export const ARI_DARK_THEME: AriTheme = {
  scheme: "dark",
  ...ariScheme?.dark,
};
export const ARI_LIGHT_THEME: AriTheme = {
  scheme: "light",
  ...ariScheme?.light,
};

/**
 * Which scheme the Ari screen shows. Pure.
 * - web: the device (browser) scheme;
 * - native: dark, unless the app config's userInterfaceStyle is "automatic",
 *   in which case the device scheme.
 */
export function resolveAriScheme(
  platform: string,
  deviceScheme: string | null | undefined,
  nativeUserInterfaceStyle: string | null | undefined,
  lightLive: boolean = ARI_LIGHT_THEME_LIVE,
): AriScheme {
  if (!lightLive) return "dark";
  // Same rule as useHostTheme's resolveHostScheme.
  if (platform !== "web" && nativeUserInterfaceStyle !== "automatic") {
    return "dark";
  }
  return deviceScheme === "light" ? "light" : "dark";
}

export function ariThemeFor(scheme: AriScheme): AriTheme {
  return scheme === "light" ? ARI_LIGHT_THEME : ARI_DARK_THEME;
}

/** The built app config's userInterfaceStyle ("light" | "dark" |
 *  "automatic"), read lazily so a test or tool without the native module
 *  simply resolves dark. */
function configuredUserInterfaceStyle(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("expo-constants") as {
      default?: { expoConfig?: { userInterfaceStyle?: unknown } | null };
    };
    const style = mod.default?.expoConfig?.userInterfaceStyle;
    return typeof style === "string" ? style : null;
  } catch {
    return null;
  }
}

/** The theme the Ari screen resolves for this device (provider side). */
export function useResolvedAriTheme(): AriTheme {
  const deviceScheme = useColorScheme();
  if (!ARI_LIGHT_THEME_LIVE) return ARI_DARK_THEME;
  return ariThemeFor(
    resolveAriScheme(Platform.OS, deviceScheme, configuredUserInterfaceStyle()),
  );
}

export const AriThemeContext = createContext<AriTheme>(ARI_DARK_THEME);

/** The Ari screen's theme; dark outside the Ari screen. */
export function useAriTheme(): AriTheme {
  return useContext(AriThemeContext);
}
