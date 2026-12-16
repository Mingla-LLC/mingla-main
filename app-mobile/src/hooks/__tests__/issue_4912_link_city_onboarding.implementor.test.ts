// @ts-nocheck — Deno runtime test of the REAL onboardingSequenceLogic.ts and
// authCleanup.ts sweep rule (harness fakes for their imports).
//
// Issue #4912 bundle A, the ad link's city in onboarding:
// - `skipLocation` hides the location step (3) in every mode (full,
//   ticket_first, finish_setup), so a person whose city came from the link
//   goes 2 -> 4 and back 4 -> 2, and a resume at 3 lands on 4.
// - The signed-out cold start keeps the held link city (AppsFlyer sends a
//   deferred link only on the first launch); a real sign-out removes it.
//
// FAILS-ON-REVERT: S-1 / S-2 fail with the finish_setup-only skip; K-1 fails
// without the keep rule.
import { loadWithFakes } from "../../services/__tests__/appsFlyerHarness.issue4238.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

const seq = await loadWithFakes("src/hooks/onboardingSequenceLogic.ts", {
  "../types/onboarding": {},
  "./ticketFirstLogic": {},
});

const SKIP = { needsLanguage: false, phonePreVerified: false, skipLocation: true, showTicketConfirmation: false };
const KEEP = { ...SKIP, skipLocation: false };
const lastOf = (step: number, mode: string, opts = SKIP) => {
  const s = seq.buildSequence(step, false, mode, opts);
  return { step, subStep: s[s.length - 1] };
};
const firstOf = (step: number, mode: string, opts = SKIP) => ({ step, subStep: seq.buildSequence(step, false, mode, opts)[0] });

for (const mode of ["full", "ticket_first", "finish_setup"]) {
  Deno.test(`S-1 ${mode}: the link city hides the location step; without it the step stays`, () => {
    assertEquals(seq.buildSequence(3, false, mode, SKIP), [], "hidden");
    assertEquals(seq.buildSequence(3, false, mode, KEEP).length > 0, true, "shown without a city");
  });

  Deno.test(`S-2 ${mode}: forward 2 -> 4, back 4 -> 2, and a resume at 3 lands on 4`, () => {
    const next = seq.advance(lastOf(2, mode), false, mode, SKIP);
    assertEquals(next.kind, "move");
    assertEquals(next.next.step, 4, "advance skips 3");
    const back = seq.retreat(firstOf(4, mode), false, mode, SKIP);
    assertEquals(back?.step ?? back?.next?.step, 2, "retreat skips 3");
    assertEquals(seq.resolveEntry(3, false, mode, SKIP).step, 4, "resume");
  });
}

Deno.test("S-3 other steps are unchanged by the option", () => {
  for (const mode of ["full", "ticket_first", "finish_setup"]) {
    for (const step of [1, 2, 4, 5, 7]) {
      assertEquals(seq.buildSequence(step, false, mode, SKIP), seq.buildSequence(step, false, mode, KEEP), `${mode} ${step}`);
    }
  }
});

const noop = () => {};
const cleanup = await loadWithFakes("src/utils/authCleanup.ts", {
  "@react-native-async-storage/async-storage": { default: {} },
  "../config/queryClient": { queryClient: {} },
  "../store/appStore": { useAppStore: { getState: () => ({}) } },
  "../services/supabase": { supabase: {} },
  "./queryPersistence": { shouldRemoveForAuthChange: () => true },
  "../services/appsFlyerService": { clearAppsFlyerUserId: noop, resetAppsFlyerDeviceCache: noop },
  "../services/nativeAdAttributionService": { clearNativeAdAttribution: noop },
  "../services/explorerFunnelLogic": { LINK_CITY_KEY: "mingla_link_city" },
  "../hooks/useSeenSessionMatches": { SEEN_MATCHES_KEY_PREFIX: "chat:seen-matches:" },
  "../components/connections/teamBrandCache": { TEAM_BRAND_CACHE_PREFIX: "team_brand_ids:v1:" },
  "../components/venuePage/deckVenueHandoff": { clearDeckVenueHandoff: noop },
  "../components/forms/checkoutFormRefusal": { forgetCheckoutForm: noop },
  "../store/sharedCardArrivalStore": { clearSharedCardArrival: noop },
});

Deno.test("K-1 the signed-out cold start keeps the link city; a real sign-out removes it", () => {
  const keys = ["mingla_link_city", "mingla_deferred_deeplink", "@mingla_private", "mingla_other", "unrelated"];
  assertEquals(cleanup.privateKeysToSweep(keys, "initial-no-session"), ["@mingla_private", "mingla_other"]);
  assertEquals(cleanup.privateKeysToSweep(keys, "sign-out"), ["mingla_link_city", "mingla_deferred_deeplink", "@mingla_private", "mingla_other"]);
});

async function loadLiveCleanup() {
  const removed: string[][] = [];
  const posthog: string[] = [];
  const keys = ["mingla_link_city", "mingla_deferred_deeplink", "mingla_other", "unrelated"];
  const mod = await loadWithFakes("src/utils/authCleanup.ts", {
    "@react-native-async-storage/async-storage": {
      default: {
        getAllKeys: async () => keys,
        multiRemove: async (k: string[]) => removed.push(k),
      },
    },
    "../config/queryClient": {
      queryClient: { cancelQueries: () => Promise.resolve(), removeQueries: noop, clear: noop },
    },
    "../store/appStore": { useAppStore: { getState: () => ({ clearUserData: noop }) } },
    "../services/supabase": { supabase: {} },
    "./queryPersistence": { shouldRemoveForAuthChange: () => true },
    "../services/appsFlyerService": { clearAppsFlyerUserId: noop, resetAppsFlyerDeviceCache: noop },
    "../services/nativeAdAttributionService": { clearNativeAdAttribution: async () => {} },
    "../services/explorerFunnelLogic": { LINK_CITY_KEY: "mingla_link_city" },
    "../hooks/useSeenSessionMatches": { SEEN_MATCHES_KEY_PREFIX: "chat:seen-matches:" },
    "../components/connections/teamBrandCache": { TEAM_BRAND_CACHE_PREFIX: "team_brand_ids:v1:" },
    "../components/venuePage/deckVenueHandoff": { clearDeckVenueHandoff: noop },
    "../components/forms/checkoutFormRefusal": { forgetCheckoutForm: noop },
    "../store/sharedCardArrivalStore": { clearSharedCardArrival: noop },
    "../services/postHogService": { postHogService: { forgetCity: () => posthog.push("forgetCity") } },
    "../payments/nativeCheckoutFlow": { clearAllHeldHandoffs: noop },
    "../payments/nativeCheckoutRecovery": { purgeNativeCheckoutRecovery: async () => {} },
  });
  return { mod, removed, posthog };
}

Deno.test("K-2 the live sweep keeps the link city on the signed-out cold start and removes it on sign-out", async () => {
  const cold = await loadLiveCleanup();
  await cold.mod.performPrivateAuthCleanup({ reason: "initial-no-session", currentUserId: null });
  assertEquals(cold.removed, [["mingla_other"]]);
  const out = await loadLiveCleanup();
  await out.mod.performPrivateAuthCleanup({ reason: "sign-out", currentUserId: null });
  assertEquals(out.removed, [["mingla_link_city", "mingla_deferred_deeplink", "mingla_other"]]);
});

Deno.test("K-3 sign-out forgets the PostHog city, so the next person on this phone does not carry it", async () => {
  const out = await loadLiveCleanup();
  await out.mod.performPrivateAuthCleanup({ reason: "sign-out", currentUserId: null });
  assertEquals(out.posthog, ["forgetCity"]);
});

Deno.test("K-4 an account switch (no integrations clean-up) forgets the PostHog city too", async () => {
  const sw = await loadLiveCleanup();
  await sw.mod.performPrivateAuthCleanup({
    reason: "auth-user-switch", previousUserId: "a", currentUserId: "b", includeIntegrations: false,
  });
  assertEquals(sw.posthog, ["forgetCity"]);
});
Deno.test("PR-K1 forgetCity runs before the clean-up's first await (the analytics session ends at once)", async () => {
  const out = await loadLiveCleanup();
  const pending = out.mod.performPrivateAuthCleanup({ reason: "sign-out", currentUserId: null });
  assertEquals(out.posthog, ["forgetCity"], "synchronously, before any await");
  await pending;
  const sw = await loadLiveCleanup();
  const p2 = sw.mod.performPrivateAuthCleanup({ reason: "auth-user-switch", previousUserId: "a", currentUserId: "b", includeIntegrations: false });
  assertEquals(sw.posthog, ["forgetCity"], "account switch too");
  await p2;
});
