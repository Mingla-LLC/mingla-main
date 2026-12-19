/**
 * #4764 Phase 1 — the Host app's light and dark theme, first used by sign-in.
 *
 * Web follows the browser's appearance setting. Phones stay DARK (today's
 * look) for now: app.json sets `userInterfaceStyle: "light"`, which is built
 * into the binary, so `useColorScheme()` reports "light" on every iPhone even
 * in dark mode. Reading it there would turn sign-in light for everyone. Phones
 * follow the device once a store build ships `userInterfaceStyle: "automatic"`
 * (a release Seth approves); flip NATIVE_FOLLOWS_DEVICE in that same change.
 *
 * Only redesigned screens read this; the rest of Host stays dark until its
 * own phase.
 */
import { Platform, useColorScheme } from "react-native";

import { color, edge, materials } from "../constants/designSystem";

export type HostScheme = "light" | "dark";

export type HostTheme = {
  scheme: HostScheme;
  canvas: string;
  text1: string;
  text2: string;
  text3: string;
  line: string;
  field: string;
  fieldBorder: string;
  focusRing: string;
  primaryFill: string;
  primaryText: string;
  secondaryFill: string;
  secondaryBorder: string;
  secondaryText: string;
  errorFill: string;
  errorLine: string;
  errorText: string;
  neutralFill: string;
  neutralText: string;
  spinner: string;
  statusBar: "light-content" | "dark-content";
};

/**
 * #4764 (Seth, comment 7474138938): the phone apps stay dark until the light
 * theme has been checked on device; the web follows the device now. Flipping
 * this ships to every installed app through an OTA, so it needs a store build
 * whose native status-bar handling was checked in light, plus Seth's release
 * go (AGENTS.md § Standing holds).
 */
export const NATIVE_FOLLOWS_DEVICE = false;

export const DARK_THEME: HostTheme = {
  scheme: "dark",
  canvas: color.canvas,
  text1: color.text1,
  text2: color.text2,
  text3: color.text3,
  line: color.line,
  field: color.card,
  fieldBorder: edge.lineStrong.borderColor,
  focusRing: edge.ringInputFocus.borderColor,
  primaryFill: color.paper,
  primaryText: color.ink,
  secondaryFill: materials.control.glassFill,
  secondaryBorder: edge.control.borderColor,
  secondaryText: color.text1,
  errorFill: color.errorTint,
  errorLine: color.errorLine,
  errorText: color.errorText,
  neutralFill: color.card,
  neutralText: color.text1,
  spinner: color.text1,
  statusBar: "light-content",
};

export const LIGHT_THEME: HostTheme = {
  scheme: "light",
  canvas: color.paperUi.canvas,
  text1: color.paperUi.text1,
  text2: color.paperUi.text2,
  text3: color.paperUi.text3,
  line: color.paperUi.line,
  field: color.paperUi.card,
  fieldBorder: color.paperUi.line,
  focusRing: color.paperUi.text1,
  primaryFill: color.paperUi.text1,
  primaryText: color.paperUi.card,
  secondaryFill: color.paperUi.card,
  secondaryBorder: color.paperUi.line,
  secondaryText: color.paperUi.text1,
  errorFill: color.paperUi.dangerFill,
  errorLine: color.onPaper.danger,
  errorText: color.onPaper.danger,
  neutralFill: color.paperUi.card,
  neutralText: color.paperUi.text1,
  spinner: color.paperUi.text1,
  statusBar: "dark-content",
};

/** Which scheme a platform shows for a reported device scheme. Pure. */
export const resolveHostScheme = (
  platform: string,
  deviceScheme: string | null | undefined,
  nativeFollowsDevice: boolean = NATIVE_FOLLOWS_DEVICE,
): HostScheme => {
  if (platform !== "web" && !nativeFollowsDevice) return "dark";
  return deviceScheme === "light" ? "light" : "dark";
};

export function useHostTheme(): HostTheme {
  const deviceScheme = useColorScheme();
  return resolveHostScheme(Platform.OS, deviceScheme) === "light" ? LIGHT_THEME : DARK_THEME;
}

/**
 * [TRANSITIONAL] #4928 polish. Exit condition: every Host page has its own light/dark phase; delete this
 * fallback then. The theme for a screen that sits inside a Host page that has not had its own
 * light/dark phase yet (Edit brand, the event pages, the campaign composer). Those pages paint with
 * the dark design-system tokens on every platform, so a screen inside them must too, or it turns
 * paper-white on a light-mode browser while everything around it stays dark. When the surrounding
 * page gets its light/dark phase, swap the call back to `useHostTheme()`.
 */
export function useHostShellTheme(): HostTheme {
  return DARK_THEME;
}
