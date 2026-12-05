/**
 * LucideIcons — META-ORCH-1174 Leg A.4 [trip-page polish · lucide pills].
 *
 * The ONE shared, pure-presentational lucide-icon module consumed by the three
 * shared offering bodies (TripOfferingBody / EventOfferingBody / RsvpOfferingBody)
 * to replace the prior emoji / geometric-glyph `<Text>` icons (📅 ✈ ⏱ 👥 ◷ ◯ ⌖
 * − + ✓) with crisp, theme-tinted vector icons that render IDENTICALLY on every
 * surface (buyer-web react-native-web + business iOS/Android + consumer iOS/Android).
 *
 * WHY hand-drawn paths, not the `lucide-react-native` dependency:
 *   - The package stays dependency-isolated (I-MOR-0827-PACKAGE-ISOLATION) and adds
 *     NO new runtime dep — it already peer-depends on `react-native-svg` (see the
 *     `RsvpMomentumDecision` glyph pattern). We render the EXACT lucide path data
 *     (lucide is MIT-licensed) inside a 24×24 viewBox via react-native-svg, the same
 *     way every other glyph in this package is drawn.
 *   - lucide's standard stroke styling: a 24×24 viewBox, `fill="none"`,
 *     `stroke={color}`, `strokeWidth={2}` (overridable), round caps + round joins.
 *
 * Each icon is a small pure component taking `{ size, color, strokeWidth? }` and
 * scales the 24×24 art to the requested footprint (so it slots into the same space
 * the prior glyph occupied). No state, no data, no app-src import. Renders on
 * react-native-web AND native RN.
 */

import React, { useId } from "react";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

import { accentIcon } from "./themeAccentStyle";
import type { ThemePalette } from "./themePalette";




export interface LucideIconProps {
  /** Rendered width = height in px (the 24×24 art scales to fit). */
  size: number;
  /** Stroke color (theme token — palette.accent / palette.accentText / etc.). */
  color: string;
  /** lucide's standard stroke width is 2; callers may thin/thicken it. */
  strokeWidth?: number;
  /**
   * issue #1023 — the theme gradient's two stops. When set, the stroke is a
   * 135° gradient (first stop top-left); otherwise `color` as before.
   */
  gradient?: readonly [string, string];
}

/**
 * issue #1023 — the stroke for an accent SVG: with a gradient, `url(#id)` plus
 * the `<Defs>` to render inside the <Svg> (a 135° two-stop gradient, first stop
 * top-left); without one, the plain colour and nothing to render.
 */
export const useAccentStroke = (
  color: string,
  gradient: readonly [string, string] | undefined,
): { stroke: string; defs: React.ReactNode } => {
  const id = `g${useId().replace(/[^A-Za-z0-9]/g, "")}`;
  return gradient === undefined
    ? { stroke: color, defs: null }
    : {
        stroke: `url(#${id})`,
        defs: (
          <Defs>
            <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor={gradient[0]} />
              <Stop offset="1" stopColor={gradient[1]} />
            </LinearGradient>
          </Defs>
        ),
      };
};

/** Any lucide-style icon: an SVG component taking size, color and children. */
export type StrokeIconComponent = React.ComponentType<{
  size?: number | string;
  color?: string;
  children?: React.ReactNode;
}>;

/**
 * issue #1023 — a lucide icon component (lucide-react-native, passed in so
 * this package never imports it) drawn in the theme accent: the gradient
 * stroke when the theme has one, the first colour otherwise. lucide renders
 * its children inside the <svg>, so the gradient definition rides along.
 */
export const AccentLucideIcon: React.FC<{
  Icon: StrokeIconComponent;
  size: number;
  palette: ThemePalette;
}> = ({ Icon, size, palette }) => {
  const { stroke, defs } = useAccentStroke(palette.accent, accentIcon(palette).gradient);
  return (
    <Icon size={size} color={stroke}>
      {defs}
    </Icon>
  );
};

/**
 * Shared lucide frame — a 24×24-viewBox SVG with `fill="none"` and the canonical
 * lucide stroke styling. Children are the per-icon `<Path>` / `<Circle>` art (which
 * inherit `stroke`/`strokeWidth`/`strokeLinecap`/`strokeLinejoin` from here).
 */
const LucideFrame: React.FC<
  LucideIconProps & { children: React.ReactNode }
> = ({ size, color, strokeWidth = 2, gradient, children }) => {
  const { stroke, defs } = useAccentStroke(color, gradient);
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {defs}
      {children}
    </Svg>
  );
};

// ───────────────────────────── the 9 icons ──────────────────────────────────
// Each uses the REAL lucide path data (24×24 grid). Stroke styling is inherited
// from <LucideFrame>; per-element overrides are avoided so the whole icon shares
// the one color/width.

/** lucide `calendar` — rounded rect body + two top ticks + a horizontal divider. */
export const Calendar: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M8 2v4" />
    <Path d="M16 2v4" />
    <Path d="M3 10h18" />
    <Path d="M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" />
  </LucideFrame>
);

/** lucide `plane` — the airplane silhouette. */
export const Plane: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z" />
  </LucideFrame>
);

/** lucide `moon` — the crescent (used for the nights pill). */
export const Moon: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
  </LucideFrame>
);

/** lucide `users` — two overlapping person shapes (seats / headcount). */
export const Users: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <Circle cx={9} cy={7} r={4} />
    <Path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <Path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </LucideFrame>
);

/** lucide `globe` — circle + meridian + the two horizontal lat lines. */
export const Globe: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Circle cx={12} cy={12} r={10} />
    <Path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
    <Path d="M2 12h20" />
  </LucideFrame>
);

/** lucide `map-pin` — the pin teardrop + the inner circle. */
export const MapPin: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0" />
    <Circle cx={12} cy={10} r={3} />
  </LucideFrame>
);

/** lucide `minus` — a single horizontal stroke (stepper decrement). */
export const Minus: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M5 12h14" />
  </LucideFrame>
);

/** lucide `plus` — a horizontal + vertical stroke cross (stepper increment). */
export const Plus: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M5 12h14" />
    <Path d="M12 5v14" />
  </LucideFrame>
);

/** lucide `badge-check` — the scalloped verification badge + the inner check. */
export const BadgeCheck: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
    <Path d="m9 12 2 2 4-4" />
  </LucideFrame>
);

/** lucide `copy` — the two offset sheets. issue #2508 [maps-app-chooser]. */
export const Copy = (props: LucideIconProps) => (
  <LucideFrame {...props}>
    <Rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <Path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </LucideFrame>
);

/** lucide `check` — the bare tick, for the "Copied" confirm (issue #2508). */
export const Check = (props: LucideIconProps) => (
  <LucideFrame {...props}>
    <Path d="M20 6 9 17l-5-5" />
  </LucideFrame>
);

/** lucide `clock` — the circle + the two hands (experience start-time chip). */
export const Clock: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Circle cx={12} cy={12} r={10} />
    <Path d="M12 6v6l4 2" />
  </LucideFrame>
);

/** lucide `message-circle` — a speech bubble (#3281 3d "I'll send it" line). */
export const MessageCircle: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
  </LucideFrame>
);

/** lucide `sparkles` — the four-point star + two tiny accents (vibe chips). */
export const Sparkles: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
  </LucideFrame>
);

/** lucide `tag` — the price tag (issue #4420 venue "Spend" fact). */
export const Tag: React.FC<LucideIconProps> = (props) => (
  <LucideFrame {...props}>
    <Path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <Circle cx={7.5} cy={7.5} r={0.5} />
  </LucideFrame>
);
