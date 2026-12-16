/**
 * issue #4921 — an unlisted event opened from its invite link ("Pretty in
 * Pinkmas") showed Mingla's default look in Explorer: business_public_events_view
 * returns no row for it, so the theme query fell back to the default. The seed
 * card holds the event's own theme fields; themeFromSeedCard turns them into the
 * real theme, using the REAL theme rules (no stubs).
 *
 * Happy: a null view row plus the seed gives #e8508f and the pink-to-purple
 * gradient. Adversarial: an invalid seed colour, a null seed and an empty seed all
 * give no theme (the caller then uses the default); a present row still wins
 * (the precedence the hook keeps: the view, then the seed, then the default).
 *
 * FAILS-ON-REVERT: ignore the seed -> the happy case fails; skip the colour guard
 * -> "invalid seed colour" fails.
 */
import { describe, expect, test } from "@jest/globals";

// require, not import: the business typecheck must not follow the Explorer hook
// into app-mobile's dependency graph (it has no app-mobile node_modules).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { themeFromSeedCard } = require("../../../../../app-mobile/src/hooks/eventSeedTheme") as {
  themeFromSeedCard: (card: unknown) => Record<string, unknown> | null;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { resolveTheme, themeInputFromFields } = require("../../../../../packages/offering-rendering/themeResolver") as {
  resolveTheme: (brand: unknown, override: unknown) => Record<string, unknown>;
  themeInputFromFields: (...a: unknown[]) => unknown;
};

const pinkmasTheme = {
  color: null,
  font: null,
  animation: null,
  color_override: "#e8508f",
  font_override: null,
  animation_override: null,
  gradient: null,
  gradient_override: "#e8508f,#7c5cff",
};

describe("issue #4921 — the event's seed theme for an unlisted event", () => {
  test("happy: a null row plus the seed gives #e8508f and #7c5cff", () => {
    const theme = themeFromSeedCard({ brandTheme: pinkmasTheme });
    expect(theme).not.toBeNull();
    expect(String(theme?.color).toLowerCase()).toBe("#e8508f");
    expect(JSON.stringify(theme).toLowerCase()).toContain("#7c5cff");
  });

  test("a present row wins over a different seed (the hook only falls back when the view has no row)", () => {
    const row = resolveTheme(
      themeInputFromFields("#112233", null, null, null),
      themeInputFromFields(null, null, null, null),
    );
    const seedTheme = themeFromSeedCard({ brandTheme: pinkmasTheme });
    // the hook's precedence, mirrored: row !== null -> the row's theme, not the seed's
    const chosen = row ?? seedTheme;
    expect(String(chosen?.color).toLowerCase()).toBe("#112233");
    expect(String(chosen?.color).toLowerCase()).not.toBe("#e8508f");
  });

  test("adversarial: an invalid seed colour gives no theme", () => {
    expect(
      themeFromSeedCard({
        brandTheme: { ...pinkmasTheme, color_override: "not-a-colour", gradient_override: "zzz" },
      }),
    ).toBeNull();
  });

  test("adversarial: a null seed, no theme, or an all-null theme gives no theme", () => {
    expect(themeFromSeedCard(null)).toBeNull();
    expect(themeFromSeedCard(undefined)).toBeNull();
    expect(themeFromSeedCard({})).toBeNull();
    expect(themeFromSeedCard({ brandTheme: null })).toBeNull();
    expect(
      themeFromSeedCard({
        brandTheme: {
          color: null, font: null, animation: null,
          color_override: null, font_override: null, animation_override: null,
        },
      }),
    ).toBeNull();
  });
});
