// MINGLA-INVARIANT: I-3281-GLASS-HEADER-SOLID-AT | issue #3281 | The offering glass header turns solid strictly past one shared point (premiumHeaderSolidAt.ts: the cover minus the seam and the header, or a short page's end), flipping once per crossing, on the Host/buyer-web shell and the Explorer offering screens alike.
// issue #3281 — the Explorer offering screens drew their close / share / pause
// circles over the scrolled body forever; the web shell already turned its
// header solid once the cover scrolled away (#4420). The rule moved to a pure
// module both read, and the header itself to OfferingPremiumHeader.
//
// FAILS-ON-REVERT: solid at y >= threshold instead of y > threshold → T-1
// fails; drop the short-page clamp → T-3 fails; drop the 120 floor → T-5
// fails; let the shell keep its own copy of the header → S-1 fails.

import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  PREMIUM_SOLID_FALLBACK_AT,
  PREMIUM_SOLID_MIN_AT,
  premiumPhoneSolidAt,
  premiumSolidBase,
  premiumSolidChange,
  premiumSolidThreshold,
} from "../premiumHeaderSolidAt.ts";
import { OFFERING_CHROME_Z, OFFERING_PREMIUM_HEADER_ROW } from "../offeringFrameMetrics.ts";

const read = (rel: string): string =>
  Deno.readTextFileSync(new URL(rel, import.meta.url));

Deno.test("T-1 solid strictly past the threshold", () => {
  assertEquals(premiumSolidChange(false, 300, 300), null);
  assertEquals(premiumSolidChange(false, 301, 300), true);
  assertEquals(premiumSolidChange(false, -40, 300), null);
  assertEquals(premiumSolidChange(true, 0, 300), false);
  assertEquals(premiumSolidChange(true, 300, 300), false);
});

Deno.test("T-2 the state flips once per crossing", () => {
  let solid = false;
  let flips = 0;
  for (const y of [0, 100, 299, 300, 301, 302, 500, 900, 400, 301, 300, 120, 0, -20, 0, 299]) {
    const next = premiumSolidChange(solid, y, 300);
    if (next !== null) {
      solid = next;
      flips += 1;
    }
  }
  // up at 301, down at 300
  assertEquals(flips, 2);
  assertEquals(solid, false);
});

Deno.test("T-3 a short page turns solid by its end", () => {
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: 50 }), 48);
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: 2 }), 1);
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: 1 }), 1);
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: 900 }), 300);
  // a page that cannot scroll, or is unmeasured, keeps the usual point
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: 0 }), 300);
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: -10 }), 300);
  assertEquals(premiumSolidThreshold({ base: 300, maxScroll: null }), 300);
});

Deno.test("T-4 an unmeasured cover uses the fallback point", () => {
  assertEquals(PREMIUM_SOLID_FALLBACK_AT, 300);
  assertEquals(premiumSolidBase({ coverHeight: 0, seam: 28, headerHeight: 103 }), 300);
});

Deno.test("T-5 the usual point is the cover minus the seam and the header, never below 120", () => {
  assertEquals(PREMIUM_SOLID_MIN_AT, 120);
  // 375 pt phone, 4:5 cover = 469; 47 inset + 56 row.
  assertEquals(premiumSolidBase({ coverHeight: 469, seam: 28, headerHeight: 47 + OFFERING_PREMIUM_HEADER_ROW }), 338);
  assertEquals(premiumSolidBase({ coverHeight: 150, seam: 28, headerHeight: 103 }), 120);
});

Deno.test("T-6 the phone point combines the cover, viewport and content", () => {
  const base = { coverHeight: 469, seam: 28, headerHeight: 103 };
  assertEquals(premiumPhoneSolidAt({ ...base, viewportHeight: 0, contentHeight: 0 }), 338);
  assertEquals(premiumPhoneSolidAt({ ...base, viewportHeight: 800, contentHeight: 3000 }), 338);
  // content shrinks (a short page) → the point moves to its end
  assertEquals(premiumPhoneSolidAt({ ...base, viewportHeight: 800, contentHeight: 900 }), 98);
  assertEquals(premiumPhoneSolidAt({ ...base, viewportHeight: 800, contentHeight: 0 }), 338);
  // content measured before the viewport: no clamp yet (never a 0 viewport's "end")
  assertEquals(premiumPhoneSolidAt({ ...base, viewportHeight: 0, contentHeight: 200 }), 338);
});

Deno.test("S-1 the shell reads the shared rule and mounts the shared header", () => {
  const shell = read("../ParallaxCoverShell.tsx");
  assertStringIncludes(shell, 'export { premiumSolidThreshold } from "./premiumHeaderSolidAt";');
  assertStringIncludes(shell, "premiumPhoneSolidAt({");
  assertStringIncludes(shell, "premiumSolidChange(solidRef.current, y, solidThreshold)");
  assertStringIncludes(shell, "<OfferingPremiumHeader");
  assert(!shell.includes("styles.premiumHeaderNative"), "the shell no longer draws its own header");
  // one owner for the chrome layer: the shell and the header both name it
  assertStringIncludes(shell, "export const CHROME_Z = OFFERING_CHROME_Z;");
  assertEquals(OFFERING_CHROME_Z, 70);
  const header = read("../OfferingPremiumHeader.tsx");
  assertEquals(header.match(/zIndex: OFFERING_CHROME_Z/g)?.length, 2);
  assert(!/zIndex: \d/.test(header), "the header owns no layer number of its own");
});

Deno.test("S-2 the header and its scroll state stay free of the shell", () => {
  for (const rel of ["../OfferingPremiumHeader.tsx", "../usePremiumHeaderSolid.ts", "../premiumHeaderSolidAt.ts"]) {
    const src = read(rel);
    assert(!src.includes('from "./ParallaxCoverShell"'), rel);
    assert(!src.includes('from "expo-blur"'), rel);
  }
  const pure = read("../premiumHeaderSolidAt.ts");
  assert(!/^import /m.test(pure), "the rule imports nothing");
});
