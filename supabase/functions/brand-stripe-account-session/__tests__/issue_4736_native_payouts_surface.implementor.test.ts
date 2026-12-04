// MINGLA-INVARIANT: I-4736-NATIVE-PAYOUTS-SESSION | issue #4736 | The "payouts" account session (native payouts component in the Host app) is minted only for the brand owner (requirePaymentsManager before any session) or the partner's own account, enables the bank and standard payouts, and never enables instant payouts.
/**
 * #4736 OD-1 (b) — adding or changing a bank and managing payouts on a phone
 * use the payment partner's native payouts component. This pins the session
 * the app asks for.
 *
 * FAILS-ON-REVERT: removing "payouts" from either function's surface list,
 * turning instant payouts on, or minting the session before the owner check
 * fails a test below.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.190.0/testing/asserts.ts";

import { nativePayoutsComponents, NATIVE_PAYOUTS_SURFACE } from "../../_shared/nativePayoutsSession.ts";
import { requirePaymentsManager } from "../../_shared/stripeEdgeAuth.ts";

const BRAND = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
const PARTNER = await Deno.readTextFile(
  new URL("../../partner-stripe-account-session/index.ts", import.meta.url),
);

Deno.test("#4736 happy: the payouts session enables the bank and standard payouts, never instant payouts", () => {
  const components = nativePayoutsComponents();
  assertEquals(Object.keys(components), ["payouts"]);
  assertEquals(components.payouts?.enabled, true);
  assertEquals(components.payouts?.features?.external_account_collection, true);
  assertEquals(components.payouts?.features?.standard_payouts, true);
  assertEquals(components.payouts?.features?.edit_payout_schedule, true);
  assertEquals(components.payouts?.features?.instant_payouts, false);
  assertEquals(components.payouts?.features?.disable_stripe_user_authentication, false);
});

Deno.test("#4736 happy: both session functions accept the payouts surface and route it to the payouts components", () => {
  for (const source of [BRAND, PARTNER]) {
    assert(source.includes('type AccountSessionSurface = "account_management" | "onboarding" | "payouts";'));
    assert(source.includes("value === NATIVE_PAYOUTS_SURFACE"));
    assert(source.includes("if (surface === NATIVE_PAYOUTS_SURFACE) return nativePayoutsComponents();"));
  }
  assertEquals(NATIVE_PAYOUTS_SURFACE, "payouts");
});

Deno.test("#4736 adversarial: a caller who is not the brand owner is refused (403) before any session is minted", async () => {
  const calls: string[] = [];
  const fake = {
    rpc: (name: string) => {
      calls.push(name);
      return Promise.resolve({ data: false, error: null });
    },
  };
  const refused = await requirePaymentsManager(fake as never, "4736a0b1-0000-4000-8000-000000004736", "not-the-owner");
  assert(refused instanceof Response);
  assertEquals(refused.status, 403);
  assertEquals(await refused.json(), { error: "forbidden", detail: "permission_denied" });
  assertEquals(calls, ["biz_can_mutate_payouts_for_brand"]);
  // In the brand function the owner check runs before the account read and
  // the session create, for every surface (payouts included).
  const owner = BRAND.indexOf("await requirePaymentsManager(supabase, brandId, userId)");
  assert(owner > -1);
  assert(BRAND.indexOf('.from("stripe_connect_accounts")') > owner);
  assert(BRAND.indexOf("await createAccountSession({") > owner);
});

Deno.test("#4736 adversarial: an unknown surface is still refused", () => {
  for (const source of [BRAND, PARTNER]) {
    assert(source.includes('detail: "surface_invalid"'));
    assert(!/value === "instant_payouts"/.test(source));
  }
});

Deno.test("#4736 nit: the payouts session never hands out a hosted-page link carrying the session", () => {
  assert(/if \(input\.surface === NATIVE_PAYOUTS_SURFACE\) \{\s*return new URL\(\s*`\/brand\/\$\{encodeURIComponent\(input\.brandId\)\}\/payments`/.test(BRAND));
  assert(PARTNER.includes('new URL("/partner/earnings", `${businessWebOrigin}/`)'));
  assert(PARTNER.includes("if (body.surface !== NATIVE_PAYOUTS_SURFACE) {"));
});
