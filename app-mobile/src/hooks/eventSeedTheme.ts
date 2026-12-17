// issue #4921 — the event's own theme, read from the seed card.
//
// An unlisted event ("Pretty in Pinkmas", opened from its invite link) is not in
// `business_public_events_view`, so the theme query finds no row and used to fall
// back to Mingla's default look. The seed card already holds the event's theme
// fields (publicEventSeedService, from the `pg_public_rsvp_by_slug` row), so
// useEventTheme and the event sheet fall back to THIS before the default.
//
// Kept in its own tiny file (no react-query, no supabase) so it is unit-testable;
// useEventTheme.ts re-exports it, which is where callers import it from.

import {
  resolveTheme,
  themeInputFromFields,
} from "@mingla/offering-rendering/themeResolver";
import type { ResolvedTheme } from "@mingla/offering-rendering/designTokens";

/** The part of a BusinessEventCard this reads. */
export interface SeedThemeCard {
  brandTheme?: {
    color: string | null;
    font: string | null;
    animation: string | null;
    color_override: string | null;
    font_override: string | null;
    animation_override: string | null;
    gradient?: string | null;
    gradient_override?: string | null;
  } | null;
}

/**
 * brand = color / font / animation / gradient, override = the `*_override`
 * fields, each through the existing `themeInputFromFields` guard. Returns null
 * when the card has no brandTheme, or neither side holds a usable value.
 */
export const themeFromSeedCard = (
  card: SeedThemeCard | null | undefined,
): ResolvedTheme | null => {
  const seedTheme = card?.brandTheme;
  if (seedTheme === null || seedTheme === undefined) return null;
  const brand = themeInputFromFields(
    seedTheme.color,
    seedTheme.font,
    seedTheme.animation,
    seedTheme.gradient,
  );
  const override = themeInputFromFields(
    seedTheme.color_override,
    seedTheme.font_override,
    seedTheme.animation_override,
    seedTheme.gradient_override,
  );
  if (brand === null && override === null) return null;
  return resolveTheme(brand, override);
};
