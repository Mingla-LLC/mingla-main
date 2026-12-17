// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4912 bundle A: the pure rules of the Explorer ad funnel.
// - installAttributionUpdate: the install facts PostHog keeps on the person,
//   read the way deriveSignupSource (#4226) reads paid vs organic, and split
//   into $set / $set_once the way record_install_attribution keeps them.
// - the `city` OneLink kind and its slug rule (oneLinkResolver.ts).
// - matching a link's slug to exactly one live city, and the held link city's
//   7-day life.
//
// FAILS-ON-REVERT: without the `city` case L-1 gets null; without the helpers
// the module load throws.
import { resolveOneLinkDestination, sanitizeCitySlug } from "../oneLinkResolver.ts";
import * as resolver from "../oneLinkResolver.ts";
import { loadWithFakes } from "./appsFlyerHarness.issue4238.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

const logic = await loadWithFakes("src/services/explorerFunnelLogic.ts", {
  "./oneLinkResolver": resolver,
});
const journey = await loadWithFakes("src/services/peopleJourneyService.ts", {
  "./supabase": { supabase: {} },
  "@react-native-async-storage/async-storage": { default: { getItem: async () => null, setItem: async () => {} } },
});

// ── Install source ─────────────────────────────────────────────────────────

Deno.test("I-1 a paid install: status overwrites, source and campaign set once, nothing else", () => {
  const update = logic.installAttributionUpdate({
    af_status: "Non-organic",
    media_source: "Facebook Ads",
    campaign: "Lagos Dec",
    install_time: "2026-12-15 10:23:45.123",
    // Never copied: ad ids, click ids, adset, email.
    idfa: "AAAA",
    advertising_id: "BBBB",
    af_adset: "adset",
    af_c_id: "123",
    email: "a@b.co",
  });
  assertEquals(update, {
    set: { install_af_status: "Non-organic" },
    setOnce: { install_source: "Facebook Ads", install_campaign: "Lagos Dec", install_time: "2026-12-15 10:23:45.123" },
  });
});

Deno.test("I-2 an organic install only sets its status once (a later paid answer can upgrade it)", () => {
  assertEquals(logic.installAttributionUpdate({ af_status: "Organic", install_time: "2026-12-15 10:00:00" }), {
    set: {},
    setOnce: { install_af_status: "Organic", install_time: "2026-12-15 10:00:00" },
  });
  // Case-insensitive, like deriveSignupSource.
  assertEquals(logic.installAttributionUpdate({ af_status: "ORGANIC" })?.setOnce, { install_af_status: "Organic" });
  assertEquals(logic.installAttributionUpdate({ af_status: "non-ORGANIC", media_source: "x" })?.set, {
    install_af_status: "Non-organic",
  });
});

Deno.test("I-3 paid without a media source still says paid; unknown statuses and junk set nothing", () => {
  // No media source: still paid, but `install_source` stays unset so a later
  // answer that names it can set it once (never sealed as "unknown").
  assertEquals(logic.installAttributionUpdate({ af_status: "Non-organic" }), { set: { install_af_status: "Non-organic" }, setOnce: {} });
  // The campaign and time wait with it: the answer that names the source sets
  // all three once, together (as record_install_attribution does).
  assertEquals(
    logic.installAttributionUpdate({ af_status: "Non-organic", campaign: "lagos_dec", install_time: "2026-12-01 10:00:00" }),
    { set: { install_af_status: "Non-organic" }, setOnce: {} },
  );
  for (const payload of [null, undefined, {}, { af_status: "" }, { af_status: "   " }, { af_status: "Retargeting" },
    { af_status: 7 }, { media_source: "Facebook Ads" }, "Organic"]) {
    assertEquals(logic.installAttributionUpdate(payload), null, `payload ${JSON.stringify(payload)}`);
  }
  // Junk field types drop out; whitespace is trimmed.
  assertEquals(
    logic.installAttributionUpdate({ af_status: " Non-organic ", media_source: "  tiktokglobal_int ", campaign: 42, install_time: {} }),
    { set: { install_af_status: "Non-organic" }, setOnce: { install_source: "tiktokglobal_int" } },
  );
});

Deno.test("I-4 values are capped at 200 characters", () => {
  const long = "x".repeat(201);
  const update = logic.installAttributionUpdate({ af_status: "Non-organic", media_source: long, campaign: "y".repeat(200) });
  assertEquals(update.setOnce.install_source.length, 200);
  assertEquals(update.setOnce.install_campaign.length, 200);
});

Deno.test("I-5 paid vs organic agrees with deriveSignupSource for every status", () => {
  const none = { friendInvite: false, collabInvite: false, ticketLink: false, referralLink: false };
  for (const af_status of ["Non-organic", "non-organic", "Organic", "organic", "Retargeting", "", undefined]) {
    const payload = { af_status, media_source: "Facebook Ads", campaign: "c" };
    const server = journey.deriveSignupSource(none, payload, false).source;
    const update = logic.installAttributionUpdate(payload);
    const ours = update === null ? "unknown" : update.set.install_af_status === "Non-organic" ? "paid_ad" : "organic";
    assertEquals(ours, server, `af_status ${af_status}`);
  }
});

// ── The city link ──────────────────────────────────────────────────────────

Deno.test("L-1 a city link resolves to its slug (trimmed, lower-cased)", () => {
  assertEquals(resolveOneLinkDestination({ deep_link_value: "city", deep_link_sub1: "lagos" }), { kind: "city", citySlug: "lagos" });
  assertEquals(resolveOneLinkDestination({ deep_link_value: "CITY", deep_link_sub1: " New-York-City " }), {
    kind: "city",
    citySlug: "new-york-city",
  });
  assertEquals(resolveOneLinkDestination({ deep_link_value: "city", deep_link_sub1: "a".repeat(64) })?.citySlug.length, 64);
});

Deno.test("L-2 anything but a plain slug resolves to null", () => {
  for (const sub1 of ["", "   ", undefined, 7, "a".repeat(65), "-lagos", "lagos-", "a--b", "../etc", "%2F", "a/b",
    "são-paulo", "lagos?x=1", "new york", "lagos_ng", "lagos.ng"]) {
    assertEquals(resolveOneLinkDestination({ deep_link_value: "city", deep_link_sub1: sub1 }), null, `sub1 ${JSON.stringify(sub1)}`);
    assertEquals(sanitizeCitySlug(sub1), null, `sanitize ${JSON.stringify(sub1)}`);
  }
});

Deno.test("L-3 the other link kinds are unchanged", () => {
  assertEquals(resolveOneLinkDestination({ deep_link_value: "brand", deep_link_sub1: "kolanut" }), {
    kind: "entity",
    entity: "brand",
    brandSlug: "kolanut",
  });
  assertEquals(resolveOneLinkDestination({ deep_link_value: "unknown_kind", deep_link_sub1: "lagos" }), null);
});

Deno.test("C-1 city names slug the way the ad links are written", () => {
  assertEquals(logic.citySlug("Lagos"), "lagos");
  assertEquals(logic.citySlug("New York City"), "new-york-city");
  assertEquals(logic.citySlug("Washington, D.C."), "washington-d-c");
  assertEquals(logic.citySlug("São Paulo"), "sao-paulo");
  assertEquals(logic.citySlug("St. Louis"), "st-louis");
  assertEquals(logic.citySlug("Coeur d'Alene"), "coeur-d-alene");
  assertEquals(logic.citySlug("  Durham  "), "durham");
});

Deno.test("C-2 a slug matches exactly one live city or none", () => {
  const lagos = { id: "1", name: "Lagos" };
  const raleigh = { id: "2", name: "Raleigh" };
  assertEquals(logic.matchLinkCity("lagos", [raleigh, lagos]), lagos);
  assertEquals(logic.matchLinkCity("sao-paulo", [{ id: "3", name: "São Paulo" }])?.id, "3");
  assertEquals(logic.matchLinkCity("paris", [raleigh, lagos]), null);
  // Names are unique only per country: two live Birminghams preset neither.
  assertEquals(logic.matchLinkCity("birmingham", [{ id: "4", name: "Birmingham" }, { id: "5", name: "Birmingham" }]), null);
  assertEquals(logic.matchLinkCity("lagos", [null, { id: "6" }, lagos]), lagos);
});

Deno.test("C-3 the held link city lives 7 days; malformed or future-dated is dropped", () => {
  const now = Date.UTC(2026, 11, 15, 12);
  const day = 24 * 60 * 60 * 1000;
  const held = (at: number, slug = "lagos") => JSON.stringify({ slug, at });
  assertEquals(logic.readHeldLinkCity(held(now - 7 * day + 1), now), { slug: "lagos", at: now - 7 * day + 1 });
  assertEquals(logic.readHeldLinkCity(held(now - 7 * day), now), { slug: "lagos", at: now - 7 * day });
  assertEquals(logic.readHeldLinkCity(held(now - 7 * day - 1), now), null);
  assertEquals(logic.readHeldLinkCity(held(now + 2 * 60 * 60 * 1000), now), null);
  assertEquals(logic.readHeldLinkCity(held(now, "../x"), now), null);
  for (const raw of [null, "", "{", "null", "[]", JSON.stringify({ slug: "lagos" }), JSON.stringify({ slug: "lagos", at: "x" })]) {
    assertEquals(logic.readHeldLinkCity(raw, now), null, `raw ${raw}`);
  }
  assertEquals(logic.LINK_CITY_KEY, "mingla_link_city");
});

Deno.test("U-1 the activated event id: a UUID, the same for one person, different between people", () => {
  const a = logic.activationEventUuid("6f1c2a9e-0d3b-4c1e-9a77-1b2c3d4e5f60");
  assertEquals(a, logic.activationEventUuid("6f1c2a9e-0d3b-4c1e-9a77-1b2c3d4e5f60"));
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a)) throw new Error(`not a UUID: ${a}`);
  if (a === "6f1c2a9e-0d3b-4c1e-9a77-1b2c3d4e5f60") throw new Error("must not reuse the user id");
  const ids = new Set(Array.from({ length: 500 }, (_, i) => logic.activationEventUuid(`user-${i}`)));
  assertEquals(ids.size, 500, "distinct people, distinct ids");
});

Deno.test("U-2 the activated id is pinned, so a later change cannot split one person's events", () => {
  // Changing these makes every resend after a release a new event in PostHog.
  assertEquals(logic.activationEventUuid("u-1"), "5ba4fee4-37fb-535a-a1d9-21c4287b1c2e");
  assertEquals(logic.activationEventUuid("6f1c2a9e-0000-4000-8000-000000000001"), "00d2e60f-e54f-52c9-9015-f7efef432c75");
  const words = logic.activationEventUuid("u-1").replace(/-/g, "").match(/.{8}/g);
  assertEquals(new Set(words).size, 4, "four different hash words");
});
