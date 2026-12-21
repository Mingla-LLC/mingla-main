// @ts-nocheck — Deno-runtime suite (deno2-discovered lane); the app's tsc sweep has no Deno globals.
/* eslint-disable import/no-unresolved -- Deno-discovered suite; Expo ESLint does not resolve URL imports. */
// Enforces I-4969-MAPS-ASK-THEN-OPEN (declared in packages/offering-rendering/__tests__/issue_4969_maps_chooser_plan.test.ts): in app-mobile every "Open in maps" control opens through useMapsChooser (useOpenInMaps here, or the shared useVenueMapsActions on public pages); nothing else calls openMapsTarget / buildMapsDeepLink / buildMapsAppLink directly.
/**
 * Issue #4969 (item 9) — "Open in maps" asks before it opens, everywhere.
 *
 *   deno test --allow-read --no-check app-mobile/src/utils/__tests__/issue_4969_maps_ask_then_open.implementor.test.ts
 *
 * Allowed direct callers: the host effect itself, the useOpenInMaps hook, and
 * files that hand the effect to the shared chooser as `onOpenMaps` (public
 * pages, useVenueMapsActions). Other: inAppLink.ts builds the https map shown INSIDE Mingla (chat plan cards), not a maps-app hand-off.
 * "Route all stops" builds its own multi-stop Google link (no builder call).
 *
 * FAILS-ON-REVERT: call openMapsTarget / buildMapsDeepLink straight from a
 * button again (the stops card opened Apple Maps only on iPhone).
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

const ROOT = new URL("../../../", import.meta.url);
const ALLOW = new Set(["src/utils/openMapsTarget.ts", "src/hooks/useOpenInMaps.ts", "src/utils/inAppLink.ts"]);
const DIRECT = /\b(openMapsTarget|buildMapsDeepLink|buildMapsAppLink)\(/;

function walk(dir: URL, rel: string, out: string[]) {
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) continue;
    const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory) walk(new URL(entry.name + "/", dir), childRel, out);
    else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(childRel);
  }
}

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

Deno.test("#4969 no maps button opens a maps app without the chooser", () => {
  const files: string[] = [];
  walk(new URL("src/", ROOT), "src", files);
  walk(new URL("app/", ROOT), "app", files);
  const offenders = files.filter((rel) => {
    if (ALLOW.has(rel)) return false;
    const src = code(Deno.readTextFileSync(new URL(rel, ROOT)));
    if (!DIRECT.test(src)) return false;
    // Public pages hand the effect to the shared chooser (useVenueMapsActions).
    return !/onOpenMaps|useVenueMapsActions\(/.test(src);
  });
  assertEquals(offenders, []);
});

Deno.test("#4969 every listed site goes through useOpenInMaps", () => {
  for (const rel of ["src/components/purchases/ExperienceStopsCard.tsx", "src/components/activity/RsvpPassSheet.tsx", "src/components/ExpandedCardModal.tsx", "src/components/expandedCard/TimelineSection.tsx", "src/components/expandedCard/PracticalDetailsSection.tsx", "src/components/venuePage/VenueExplorerLayer.tsx"]) {
    const src = Deno.readTextFileSync(new URL(rel, ROOT));
    assert(src.includes("useOpenInMaps()"), `${rel} must open maps through useOpenInMaps`);
  }
  const hook = Deno.readTextFileSync(new URL("src/hooks/useOpenInMaps.ts", ROOT));
  assert(hook.includes("useMapsChooser({"));
});
