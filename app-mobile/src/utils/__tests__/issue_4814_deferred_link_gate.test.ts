// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
// #4814 (RC-4c) — a saved deep link replays only once the person is truly in
// the app proper: signed in, auth settled, profile loaded, onboarding complete
// and the onboarding flow closed. The old gate waited only for
// `showOnboardingFlow`, so a link could fire (and be deleted) before the
// profile loaded and onboarding opened.
// FAILS-ON-REVERT: drop the profile or has_completed_onboarding checks from
// canReplayDeferredLink and the "false" cases fail; restore the old
// `if (!isAuthenticated || isLoadingAuth || showOnboardingFlow) return;` in
// app/index.tsx and the wiring case fails.
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { canReplayDeferredLink } from "../deferredLinkGate.ts";

const done = { has_completed_onboarding: true };
const base = { isAuthenticated: true, isLoadingAuth: false, showOnboardingFlow: false, profile: done };

Deno.test("#4814 the gate is false until everything is complete", () => {
  assertEquals(canReplayDeferredLink({ ...base, profile: null }), false);
  assertEquals(canReplayDeferredLink({ ...base, profile: undefined }), false);
  assertEquals(canReplayDeferredLink({ ...base, profile: { has_completed_onboarding: false } }), false);
  assertEquals(canReplayDeferredLink({ ...base, profile: {} }), false);
  assertEquals(canReplayDeferredLink({ ...base, showOnboardingFlow: true }), false);
  assertEquals(canReplayDeferredLink({ ...base, isLoadingAuth: true }), false);
  assertEquals(canReplayDeferredLink({ ...base, isAuthenticated: false }), false);
});

Deno.test("#4814 the gate is true only when signed in, settled, loaded and onboarded", () => {
  assertEquals(canReplayDeferredLink(base), true);
});

Deno.test("#4814 the shell uses the gate for the replay and the arrival host", async () => {
  const src = await Deno.readTextFile(new URL("../../../app/index.tsx", import.meta.url));
  const effect = src.indexOf("AsyncStorage.getItem('mingla_deferred_deeplink')");
  const gate = src.lastIndexOf("canReplayDeferredLink({ isAuthenticated, isLoadingAuth, showOnboardingFlow, profile })", effect);
  assertEquals(effect > 0 && gate > 0 && effect - gate < 400, true, "the replay effect is gated by canReplayDeferredLink");
  assertEquals(src.includes("}, [isAuthenticated, isLoadingAuth, showOnboardingFlow, profile?.has_completed_onboarding]);"), true, "the effect re-runs when onboarding completes");
  assertEquals(/<SharedCardArrivalHost[\s\S]{0,200}onShowDeck=\{\(\) => setCurrentPage\("home"\)\}/.test(src), true, "the arrival host is mounted with the deck hand-off");
  assertEquals(src.includes("url: `${path}?resume=1`, ts: Date.now(), router: true"), true, "a signed-out OneLink content share is saved with resume=1");
});
