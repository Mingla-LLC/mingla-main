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

import { ariScheme } from "../../constants/designSystem";
import { resolveHostScheme, type HostScheme } from "../../hooks/useHostTheme";

export type AriScheme = HostScheme;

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
};

export const ARI_LIGHT_THEME_LIVE = false;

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
  return resolveHostScheme(
    platform,
    deviceScheme,
    nativeUserInterfaceStyle === "automatic",
  );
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
