// @ts-nocheck — Deno runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// issue #4921 — an unlisted event opened from its invite link ("Pretty in
// Pinkmas") showed Mingla's default look because business_public_events_view
// returns no row for it. The seed card already carries the event's own theme
// fields, so a missing row now falls back to the seed theme before the default.
// A row that exists still wins.
//
// Source gates (the hook needs react-query + supabase). Behaviour: see below.
//
// FAILS-ON-REVERT: drop the `row === null` seed fallback -> source gate fails;
// drop themeFromSeedCard in the screen -> the screen gate fails; let a bad seed
// colour through -> "invalid seed colour" fails.
//
// Run: deno test --allow-read --no-check app-mobile/src/hooks/__tests__/issue_4921_event_theme_seed.implementor.test.ts
import { assert } from "https://deno.land/std@0.224.0/assert/mod.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const hookSrc = read("../useEventTheme.ts");

// The behaviour cases (null row plus seed gives #e8508f / #7c5cff, a present row
// wins, an invalid seed colour gives the default, a null seed gives the default)
// run the REAL resolver, which the Deno lane cannot load (extensionless imports).
// They live in the mingla-business jest suite:
// mingla-business/src/components/theme/__tests__/issue_4921_event_theme_seed_behaviour.implementor.test.ts

Deno.test("source gate: the query falls back to the seed ONLY when the view returns no row; a row wins", () => {
  const src = strip(hookSrc);
  assert(/if \(row === null\) return themeFromSeedCard\(card\) \?\? resolveTheme\(null, null\);/.test(src));
  // the row path is untouched: the view's brand + override columns still feed resolveTheme
  assert(/row\?\.brand_theme_color,/.test(src) && /row\?\.theme_color_override,/.test(src));
  // the seed reuses the existing guard (asThemeInput) for brand and override
  const seedSrc = strip(read("../eventSeedTheme.ts"));
  assert((seedSrc.match(/themeInputFromFields\(/g) ?? []).length === 2, "brand and override both go through the guard");
  assert(/seedTheme\.color_override/.test(seedSrc) && /seedTheme\.gradient_override/.test(seedSrc));
  assert(/export \{ themeFromSeedCard \}/.test(src), "useEventTheme re-exports it");
  assert(/query key|queryKey: eventId === null \? eventThemeKeys\.all : eventThemeKeys\.byEventId\(eventId\)/.test(src), "query key unchanged");
});

Deno.test("source gate: the event sheet keeps the seed theme while the query loads or errors", () => {
  const src = strip(read("../../screens/Event/ConsumerEventDetailScreen.tsx"));
  assert(/themeQuery\.data \?\? themeFromSeedCard\(seed\) \?\? resolveTheme\(null, null\)/.test(src));
  assert(/import \{ themeFromSeedCard, useEventTheme \} from "\.\.\/\.\.\/hooks\/useEventTheme"/.test(src));
});

Deno.test("source gate: the experience sheet hands its seed to useEventTheme (no edit needed)", () => {
  const src = strip(read("../../screens/Experience/ConsumerExperienceDetailScreen.tsx"));
  assert(/const themeQuery = useEventTheme\(seed\)/.test(src));
  assert(/themeQuery\.data \?\? seedTheme/.test(src));
});
