// @ts-nocheck — Deno runtime test of the REAL savedCardsService.saveCard and
// activationClaim.ts (fakes for the network and the analytics module), plus
// source checks for the screens that claim after a commitment.
//
// Issue #4912 bundle A: the `activated` event's triggers.
// - A save claims ('save', {card_id}) only when the upsert succeeded.
// - The claim entry never throws, whatever the analytics module does.
// - RSVP "going", a ticket (paid or free: contract v2 answers provider
//   "free") once per order, and a reservation from ANY surface (the sheet's
//   one success path) claim.
//
// FAILS-ON-REVERT: remove a claimActivationSafely call and its case fails.
import { loadWithFakes } from "./appsFlyerHarness.issue4238.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

async function loadSaved(upsertResult: unknown) {
  const claims: unknown[][] = [];
  const activity: unknown[][] = [];
  const mod = await loadWithFakes("src/services/savedCardsService.ts", {
    "./supabase": {
      supabase: {
        from: () => ({ upsert: async () => upsertResult }),
        rpc: async () => ({ data: null, error: null }),
      },
    },
    "../types/expandedCardTypes": {},
    "./userActivityService": {
      userActivityService: { recordActivity: async (...a: unknown[]) => activity.push(a) },
    },
    "./activationClaim": {
      claimActivationSafely: (...a: unknown[]) => claims.push(a),
      activationSessionNow: (userId: string) => ({ userId, generation: 1 }),
    },
  });
  return { svc: mod.savedCardsService, claims, activity };
}

Deno.test("V-1 a saved card claims 'save' with its id", async () => {
  const { svc, claims, activity } = await loadSaved({ error: null });
  await svc.saveCard("u-1", { id: "card-9", title: "Jazz night", category: "music" });
  // With the saver's session, taken before the write.
  assertEquals(claims, [["save", { card_id: "card-9" }, { userId: "u-1", generation: 1 }]]);
  assertEquals(activity.length, 1, "the save still records its activity");
});

Deno.test("V-2 a duplicate save (23505) or a failed save does not claim", async () => {
  const dup = await loadSaved({ error: { code: "23505", message: "dup" } });
  await dup.svc.saveCard("u-1", { id: "card-9" });
  assertEquals(dup.claims, []);
  const failed = await loadSaved({ error: { code: "42501", message: "denied" } });
  let threw = false;
  try {
    await failed.svc.saveCard("u-1", { id: "card-9" });
  } catch {
    threw = true;
  }
  assertEquals(threw, true, "a failed save still fails");
  assertEquals(failed.claims, []);
});

Deno.test("V-3 a card id that is not a string is not sent", async () => {
  const { svc, claims } = await loadSaved({ error: null });
  await svc.saveCard("u-1", { id: 42 });
  assertEquals(claims, [["save", { card_id: null }, { userId: "u-1", generation: 1 }]]);
});

Deno.test("E-1 the claim entry hands over to the analytics module and never throws", async () => {
  const seen: unknown[][] = [];
  const ok = await loadWithFakes("src/services/activationClaim.ts", {
    "./explorerFunnelAnalytics": { claimActivation: (...a: unknown[]) => seen.push(a) },
  });
  ok.claimActivationSafely("rsvp", { event_id: "e-1" });
  ok.claimActivationSafely("save");
  assertEquals(seen, [["rsvp", { event_id: "e-1" }], ["save", {}]]);
  const broken = await loadWithFakes("src/services/activationClaim.ts", {
    "./explorerFunnelAnalytics": {
      claimActivation: () => {
        throw new Error("boom");
      },
    },
  });
  broken.claimActivationSafely("ticket", { event_id: "e-1" });
});

async function source(path: string): Promise<string> {
  return await Deno.readTextFile(new URL(`../../../${path}`, import.meta.url));
}

function after(src: string, anchor: string, length = 900): string {
  const at = src.indexOf(anchor);
  if (at < 0) throw new Error(`anchor not found: ${anchor}`);
  return src.slice(at, at + length);
}

Deno.test("W-1 a reservation claims in the sheet's one success path, before onReserved", async () => {
  const src = await source("src/components/expandedCard/VenueReserveSheet.tsx");
  const success = after(src, 'if (outcome.outcome === "succeeded") {', 500);
  const claim = success.indexOf('claimActivationSafely("reservation", { brand_id: brandId, venue_id: venueId }, claimSession)');
  const reserved = success.indexOf("onReserved(outcome.reservationId)");
  if (claim < 0 || reserved < 0 || claim > reserved) {
    throw new Error("VenueReserveSheet must claim 'reservation' on success, before onReserved");
  }
  // Who reserved is taken before the request is sent.
  const confirm = after(src, "const handleConfirm = async (): Promise<void> => {", 260);
  if (!confirm.includes("const claimSession = activationSessionNow();")) throw new Error("take the session before reserving");
  // Both surfaces mount the same sheet, so neither needs its own claim.
  for (const path of ["app/b/[brandSlug]/v/[venueSlug].tsx", "src/components/ExpandedCardModal.tsx"]) {
    const page = await source(path);
    if (!page.includes("<VenueReserveSheet")) throw new Error(`${path} no longer mounts VenueReserveSheet`);
  }
});

async function loadRecovery() {
  const claims: unknown[][] = [];
  const events: unknown[][] = [];
  const mod = await loadWithFakes("src/payments/nativeCheckoutRecovery.ts", {
    "../lib/secureStoreSafe": {
      isSecureStoreAvailable: () => false,
      secureDeleteItem: async () => {},
      secureGetItem: async () => null,
      secureSetItem: async () => {},
    },
    "../services/supabase": { supabase: {} },
    "../services/activationClaim": {
      claimActivationSafely: (...a: unknown[]) => claims.push(a),
      activationSessionNow: () => ({ userId: "u-1", generation: 1 }),
    },
    "./checkoutErrorMessages": { CHECKOUT_PAYMENT_MISMATCH_MESSAGE: "x" },
    "../utils/edgeFunctionError": { extractFunctionError: () => null },
    "@mingla/offering-rendering/discountQuote": {},
    "../services/postHogService": { postHogService: { capture: (...a: unknown[]) => events.push(a) } },
  });
  return { mod, claims, events };
}

Deno.test("W-2 a ticket purchase, paid or free, claims 'ticket' once per order", async () => {
  const { mod, claims, events } = await loadRecovery();
  assertEquals(mod.captureNativePurchaseCompleted({ orderId: "o-1", eventId: "e-1", provider: "free", recovered: false }), true);
  assertEquals(mod.captureNativePurchaseCompleted({ orderId: "o-1", eventId: "e-1", provider: "free", recovered: true }), false);
  mod.captureNativePurchaseCompleted({ orderId: "o-2", eventId: "e-2", provider: "paystack", recovered: false });
  assertEquals(claims, [["ticket", { event_id: "e-1" }, null], ["ticket", { event_id: "e-2" }, null]]);
  // The buyer's session, taken when checkout started, goes with the claim.
  const session = { userId: "u-1", generation: 4 };
  mod.captureNativePurchaseCompleted({ orderId: "o-3", eventId: "e-3", provider: "stripe", recovered: false, claimSession: session });
  assertEquals(claims[2], ["ticket", { event_id: "e-3" }, session]);
  assertEquals(events.filter((e) => e[0] === "purchase_completed").length, 3);
  // Every buy path takes it before its checkout; recovery when it checks the order.
  for (const path of ["src/screens/Experience/ConsumerExperienceDetailScreen.tsx", "src/screens/Trip/ConsumerTripDetailScreen.tsx"]) {
    const src = await source(path);
    const buy = after(src, "const handleBuy = useCallback(", 900);
    if (!buy.includes("const claimSession = activationSessionNow();")) throw new Error(`${path}: take the session before checkout`);
    if (!after(src, "captureNativePurchaseCompleted({", 400).includes("claimSession,")) throw new Error(`${path}: pass it to the claim`);
  }
  const recovery = await source("src/payments/nativeCheckoutRecovery.ts");
  const reconcile = after(recovery, "export const reconcileNativeCheckout = async (", 400);
  if (!reconcile.includes("const claimSession = activationSessionNow(pointer.accountId);")) {
    throw new Error("recovery binds the claim to the order's buyer");
  }
  if (!recovery.includes("        data.order?.currency,\n        claimSession,\n      );")) throw new Error("recovery passes its session to the claim");
});

Deno.test("W-3 contract v2 answers a free ticket with provider 'free', and every screen checks out on v2", async () => {
  const flow = await source("src/payments/nativeCheckoutFlow.ts");
  const free = after(flow, 'if (data.kind === "free_completed") {', 600);
  if (!free.includes('{ provider: "free" as const }')) throw new Error("a free ticket must report provider 'free'");
  for (const path of [
    "src/screens/Event/ConsumerEventDetailScreen.tsx",
    "src/screens/Experience/ConsumerExperienceDetailScreen.tsx",
    "src/screens/Trip/ConsumerTripDetailScreen.tsx",
  ]) {
    const src = await source(path);
    if (!src.includes("checkoutContractVersion: 2,")) throw new Error(`${path} must check out on contract v2`);
  }
});

Deno.test("W-4 the event screen: a paid inline ticket claims, and only a 'going' RSVP claims", async () => {
  const src = await source("src/screens/Event/ConsumerEventDetailScreen.tsx");
  const paid = after(src, "claimNativePurchaseCompleted(result.orderId)", 800);
  if (!paid.includes('claimActivationSafely("ticket", { event_id: seed.eventId }, claimSession)')) {
    throw new Error("an inline paid ticket must claim 'ticket'");
  }
  const rsvp = after(src, 'postHogService.capture("rsvp_completed"', 600);
  if (!/if \([^)]*status === "going"[^)]*\)\s*\{?\s*claimActivationSafely\("rsvp", \{ event_id: seed\.eventId \}, claimSession\)/.test(rsvp)) {
    throw new Error("only a 'going' RSVP may claim 'rsvp', with the session taken when it was sent");
  }
  const submit = after(src, 'if (seed === null) throw new Error("rsvp_not_open");', 200);
  if (!submit.includes("const claimSession = activationSessionNow();")) throw new Error("the RSVP takes the session before it is sent");
  const buy = after(src, "const handleBuy = useCallback(", 900);
  if (!buy.includes("const claimSession = activationSessionNow();")) throw new Error("the event checkout takes the session first");
});

async function loadCollab(answer: Record<string, unknown>) {
  const claims: unknown[][] = [];
  const order: string[] = [];
  const mod = await loadWithFakes("src/components/helpers/collabSaveCard.ts", {
    "../../services/boardCardService": {
      BoardCardService: {
        recordSwipeAndCheckMatch: async () => {
          order.push("board");
          return answer;
        },
      },
    },
    "../../services/boardNotificationService": { notifyMatch: () => {} },
    "../../services/mixpanelService": { mixpanelService: { track: () => {} } },
    "../../services/activationClaim": {
      claimActivationSafely: (...a: unknown[]) => claims.push(a),
      activationSessionNow: (userId: string) => {
        order.push("session");
        return { userId, generation: 7 };
      },
    },
    "../ui/Toast": { toastManager: { show: () => {} } },
    "../../utils/priceTiers": { canonicalDiscoveryPriceFields: () => ({}) },
    "../../utils/isBrandExperiencePayload": { isBrandExperiencePayload: () => false },
    "../../types/recommendation": {},
  });
  const run = () => mod.collabSaveCard({ card: { id: "card-1", title: "Jazz" }, sessionId: "s-1", userId: "u-1", t: (k: string) => k });
  return { run, claims, order };
}

Deno.test("V-4 a collaborative save that the board confirms claims 'save' with the card's own id (as a solo save does)", async () => {
  const { run, claims } = await loadCollab({ matched: true, savedCardId: "sc-9", matchedUserIds: ["u-1", "u-2"], cardTitle: "Jazz" });
  await run();
  assertEquals(claims, [["save", { card_id: "card-1" }, { userId: "u-1", generation: 7 }]], "the card's id, never the board's saved-row id");
});

Deno.test("V-5 a like still waiting for others, or a failed one, claims nothing", async () => {
  for (const answer of [
    { matched: false, savedCardId: "sc-9", reason: "waiting" },
    { matched: true, matchedUserIds: ["u-1"] },
    { error: new Error("rpc"), reason: "rpc_error" },
  ]) {
    const { run, claims } = await loadCollab(answer);
    await run();
    assertEquals(claims, [], JSON.stringify(answer));
  }
});

Deno.test("V-7 the saver and session are taken before the board answers, and the claim is bound to them", async () => {
  const { run, claims, order } = await loadCollab({ matched: true, savedCardId: "sc-9", matchedUserIds: ["u-1", "u-2"], cardTitle: "Jazz" });
  await run();
  assertEquals(order, ["session", "board"]);
  assertEquals(claims[0][2], { userId: "u-1", generation: 7 });
});

Deno.test("E-2 the session is taken through the analytics module, and is null if it cannot be", async () => {
  const seen: unknown[][] = [];
  const ok = await loadWithFakes("src/services/activationClaim.ts", {
    "./explorerFunnelAnalytics": {
      claimActivation: (...a: unknown[]) => seen.push(a),
      activationSession: (userId: string) => ({ userId, generation: 3 }),
    },
  });
  const session = ok.activationSessionNow("u-1");
  assertEquals(session, { userId: "u-1", generation: 3 });
  ok.claimActivationSafely("save", { card_id: "c" }, session);
  ok.claimActivationSafely("save", { card_id: "c" }, null);
  assertEquals(seen, [["save", { card_id: "c" }, { userId: "u-1", generation: 3 }], ["save", { card_id: "c" }]]);
  const broken = await loadWithFakes("src/services/activationClaim.ts", {
    "./explorerFunnelAnalytics": {
      activationSession: () => {
        throw new Error("boom");
      },
    },
  });
  assertEquals(broken.activationSessionNow("u-1"), null);
});

Deno.test("V-6 collabSaveCard reaches the claim through the lazy entry, never the analytics module", async () => {
  const src = await Deno.readTextFile(new URL("../../components/helpers/collabSaveCard.ts", import.meta.url));
  if (!src.includes('import { activationSessionNow, claimActivationSafely } from "../../services/activationClaim";')) throw new Error("uses the lazy entry");
  if (src.includes("explorerFunnelAnalytics")) throw new Error("must not import the analytics module");
});
