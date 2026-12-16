// @ts-nocheck — Deno runtime test of the REAL linkCitySeed.ts (import-free) and
// source checks that OnboardingFlow.tsx wires it.
//
// Issue #4912 bundle A: an ad link's city presets onboarding's city.
// - The seed is tried only for a signed-in person before the location step,
//   with no location yet, once, never over a ticket's city.
// - No live city, a failed write, or reaching the location step first: the
//   location step stays. A good write before the location step hides it.
//
// FAILS-ON-REVERT: without linkCitySeed.ts the import fails; drop the
// `|| linkCitySeeded` from skipLocation, the helper calls, or clearLinkCity on
// completion and W-1 fails.
import { identityLocale, LOCATION_STEP, linkCityLocale, noteTicketCity, restoredLinkCitySeed, runLinkCitySeed, sessionOwnerCheck, shouldTryLinkCitySeed } from "../linkCitySeed.ts";
import { completesStep } from "../onboardingSequenceLogic.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

const base = {
  userId: "u-1",
  attempted: false,
  inFlight: false,
  step: 1,
  hasCoordinates: false,
  ticketSeedWins: false,
};

Deno.test("G-1 the seed is tried only for a signed-in person before the location step with no location", () => {
  assertEquals(LOCATION_STEP, 3);
  assertEquals(shouldTryLinkCitySeed(base), true);
  assertEquals(shouldTryLinkCitySeed({ ...base, step: 2 }), true);
  assertEquals(shouldTryLinkCitySeed({ ...base, userId: null }), false, "signed out");
  assertEquals(shouldTryLinkCitySeed({ ...base, userId: undefined }), false, "no user yet");
  assertEquals(shouldTryLinkCitySeed({ ...base, userId: "" }), false, "empty id");
  assertEquals(shouldTryLinkCitySeed({ ...base, attempted: true }), false, "once");
  assertEquals(shouldTryLinkCitySeed({ ...base, inFlight: true }), false, "one at a time");
  assertEquals(shouldTryLinkCitySeed({ ...base, step: 3 }), false, "at the location step");
  assertEquals(shouldTryLinkCitySeed({ ...base, step: 5 }), false, "past it");
  assertEquals(shouldTryLinkCitySeed({ ...base, hasCoordinates: true }), false, "a location already");
  assertEquals(shouldTryLinkCitySeed({ ...base, ticketSeedWins: true }), false, "a ticket's city wins");
});

const lagos = { id: "c1", name: "Lagos", country: "Nigeria", center_lat: 6.52, center_lng: 3.37 };

function world(opts: { held?: string | null; city?: unknown; steps?: number[]; writeThrows?: boolean } = {}) {
  const log: unknown[][] = [];
  const owner = { same: true, loseOn: null as null | "fetch" | "write" };
  const steps = [...(opts.steps ?? [1])];
  const deps = {
    readHeldSlug: async () => {
      log.push(["read"]);
      return opts.held === undefined ? "lagos" : opts.held;
    },
    markAttempted: () => log.push(["attempted"]),
    fetchCity: async (slug: string) => {
      log.push(["fetch", slug]);
      if (owner.loseOn === "fetch") owner.same = false;
      return opts.city === undefined ? lagos : opts.city;
    },
    currentStep: () => (steps.length > 1 ? steps.shift() : steps[0]),
    writeCity: async (city: { name: string }) => {
      log.push(["write", city.name]);
      if (owner.loseOn === "write") owner.same = false;
      if (opts.writeThrows) throw new Error("offline");
    },
    applyCity: (city: { name: string }) => log.push(["apply", city.name]),
    latch: () => log.push(["latch"]),
    stillOwner: () => owner.same,
    log: (message: string) => log.push(["log", message]),
  };
  return { deps, log, owner };
}

Deno.test("S-1 a good write before the location step applies the city and hides the step", async () => {
  const { deps, log } = world();
  assertEquals(await runLinkCitySeed(deps), "seeded");
  assertEquals(log, [["read"], ["attempted"], ["fetch", "lagos"], ["write", "Lagos"], ["apply", "Lagos"], ["latch"]]);
});

Deno.test("S-7 a sign-out or switch during the lookup: nothing written, applied or hidden", async () => {
  const { deps, log, owner } = world();
  owner.loseOn = "fetch";
  assertEquals(await runLinkCitySeed(deps), "owner_changed");
  assertEquals(log, [["read"], ["attempted"], ["fetch", "lagos"]]);
});

Deno.test("S-8 a sign-out or switch during the write: the write happened, nothing applied or hidden", async () => {
  const { deps, log, owner } = world();
  owner.loseOn = "write";
  assertEquals(await runLinkCitySeed(deps), "owner_changed");
  assertEquals(log, [["read"], ["attempted"], ["fetch", "lagos"], ["write", "Lagos"]]);
  // The same on the path that would not have hidden the step.
  const late = world({ steps: [1, 3] });
  late.owner.loseOn = "write";
  assertEquals(await runLinkCitySeed(late.deps), "owner_changed");
  assertEquals(late.log.some((entry) => entry[0] === "apply"), false);
});

Deno.test("R-1 a saved link seed counts only for the same person, with the same city, and only when well formed", () => {
  const saved = { userId: "u-1", city: "Lagos", locale: { currency: "NGN", measurement_system: "metric" }, latched: true };
  const here = { userId: "u-1", cityName: "Lagos" };
  assertEquals(restoredLinkCitySeed(saved, here), saved);
  assertEquals(restoredLinkCitySeed({ ...saved, locale: null, latched: false }, here), { ...saved, locale: null, latched: false });
  assertEquals(restoredLinkCitySeed(saved, { userId: "u-2", cityName: "Lagos" }), null, "another person's");
  assertEquals(restoredLinkCitySeed(saved, { userId: undefined, cityName: "Lagos" }), null, "nobody signed in");
  assertEquals(restoredLinkCitySeed(saved, { userId: "u-1", cityName: "Raleigh" }), null, "a city since changed");
  for (const bad of [
    null, undefined, "x", 7, {},
    { ...saved, userId: undefined }, { ...saved, city: "" }, { ...saved, latched: "true" },
    { ...saved, locale: "NGN" }, { ...saved, locale: { currency: "naira", measurement_system: "metric" } },
    { ...saved, locale: { currency: "NGN", measurement_system: "furlongs" } },
  ]) {
    assertEquals(restoredLinkCitySeed(bad, here), null, JSON.stringify(bad));
  }
});

Deno.test("T-1 a ticket's city is noted only for the seed's person, with no city key for a venue in no live city", async () => {
  const sent: unknown[] = [];
  await noteTicketCity({ lookup: async () => "Lagos", stillOwner: () => true, capture: (p) => sent.push(p) });
  await noteTicketCity({ lookup: async () => null, stillOwner: () => true, capture: (p) => sent.push(p) });
  assertEquals(sent, [{ city: "Lagos", city_source: "ticket" }, { city_source: "ticket" }]);
  // Gone before the lookup: no lookup, nothing sent.
  let looked = 0;
  await noteTicketCity({ lookup: async () => (looked += 1, "Lagos"), stillOwner: () => false, capture: (p) => sent.push(p) });
  assertEquals(looked, 0);
  // Gone during the lookup: nothing sent.
  let same = true;
  await noteTicketCity({ lookup: async () => ((same = false), "Lagos"), stillOwner: () => same, capture: (p) => sent.push(p) });
  assertEquals(sent.length, 2);
});

Deno.test("O-1 a step is completed once, going forward only", () => {
  assertEquals(completesStep(2, 3, 0), true);
  assertEquals(completesStep(2, 3, 1), true);
  assertEquals(completesStep(4, 2, 3), false, "Back");
  assertEquals(completesStep(3, 3, 2), false, "a substep change");
  assertEquals(completesStep(2, 3, 2), false, "Back then Forward again");
  assertEquals(completesStep(2, 4, 3), false, "already past it");
  assertEquals(completesStep(1, 2, 0), true);
  // Resumed at step 4 (steps 1-3 done earlier): Back to 3, then Forward.
  assertEquals(completesStep(4, 3, 3), false);
  assertEquals(completesStep(3, 4, 3), false, "step 3 was completed before the resume");
  assertEquals(completesStep(4, 5, 3), true);
});

Deno.test("S-2 no held city: nothing, and the seed may be tried again later", async () => {
  const { deps, log } = world({ held: null });
  assertEquals(await runLinkCitySeed(deps), "none_held");
  assertEquals(log, [["read"]]);
});

Deno.test("S-3 not one live city: no write, no latch, not tried again", async () => {
  const { deps, log } = world({ city: null });
  assertEquals(await runLinkCitySeed(deps), "no_city");
  assertEquals(log.map((l) => l[0]), ["read", "attempted", "fetch", "log"]);
});

Deno.test("S-4 the person reached the location step during the lookup: no write", async () => {
  const { deps, log } = world({ steps: [3] });
  assertEquals(await runLinkCitySeed(deps), "too_late");
  assertEquals(log.some((l) => l[0] === "write"), false);
});

Deno.test("S-5 a failed write keeps the location step", async () => {
  const { deps, log } = world({ writeThrows: true });
  assertEquals(await runLinkCitySeed(deps), "write_failed");
  assertEquals(log.some((l) => l[0] === "apply" || l[0] === "latch"), false);
});

Deno.test("S-6 the write lands after the person reached the location step: applied, not hidden", async () => {
  const { deps, log } = world({ steps: [2, 3] });
  assertEquals(await runLinkCitySeed(deps), "seeded_not_latched");
  assertEquals(log.some((l) => l[0] === "apply"), true);
  assertEquals(log.some((l) => l[0] === "latch"), false);
});

Deno.test("L-1 a known country gives the link city's currency and units; an unknown one gives none", () => {
  assertEquals(
    linkCityLocale({ currency: "NGN", measurementSystemDb: "metric", countryCode: "NG" }),
    { currency: "NGN", measurement_system: "metric" },
  );
  assertEquals(
    linkCityLocale({ currency: "USD", measurementSystemDb: "imperial", countryCode: "US" }),
    { currency: "USD", measurement_system: "imperial" },
  );
  assertEquals(linkCityLocale({ currency: "USD", measurementSystemDb: "imperial", countryCode: null }), null);
});

Deno.test("L-2 the details step keeps the link city's locale over the chosen country's, both fields", () => {
  const phone = { currency: "GBP", measurement_system: "metric" as const };
  assertEquals(identityLocale({ currency: "USD", measurement_system: "imperial" }, phone), { currency: "USD", measurement_system: "imperial" });
  assertEquals(identityLocale(null, phone), phone);
});

async function onboarding(): Promise<string> {
  return await Deno.readTextFile(new URL("../../components/OnboardingFlow.tsx", import.meta.url));
}

/** The text between two anchors; a missing anchor fails (never the whole file). */
function between(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  if (start < 0) throw new Error(`anchor missing: ${from}`);
  const end = src.indexOf(to, start);
  if (end < 0) throw new Error(`anchor missing: ${to}`);
  return src.slice(start, end + to.length);
}

function need(src: string, needle: string, what: string): void {
  if (!src.includes(needle)) throw new Error(`OnboardingFlow.tsx: ${what}\n  missing: ${needle}`);
}

Deno.test("W-1 OnboardingFlow feeds the seed the real state and effects", async () => {
  const src = await onboarding();
  const effect = between(src, "if (!shouldTryLinkCitySeed({", "}, [data.coordinates, deferredLocationSeed, navState.step, onboardingMode, queryClient, setProfile, user?.id])");
  need(src, "from '../hooks/linkCitySeed'", "imports the helper");
  need(effect, "userId: user?.id,", "gate: the signed-in person");
  need(effect, "attempted: linkCitySeedAttemptedRef.current,", "gate: once");
  need(effect, "inFlight: linkCitySeedInFlightRef.current,", "gate: one at a time");
  need(effect, "step: navState.step,", "gate: the current step");
  need(effect, "hasCoordinates: data.coordinates != null,", "gate: no location yet");
  need(effect, "ticketSeedWins: onboardingMode === 'finish_setup' && deferredLocationSeed !== null,", "gate: a ticket's city wins");
  need(effect, "readHeldSlug: async () => (await readLinkCity())?.slug ?? null,", "reads the held city");
  need(effect, "markAttempted: () => { linkCitySeedAttemptedRef.current = true },", "marks the attempt");
  need(effect, "fetchCity: (slug) => fetchLinkCity(slug, stillOwner),", "looks the city up");
  need(effect, "currentStep: () => navStepRef.current,", "reads the live step");
  need(effect, "await PreferencesService.updateUserPreferences(userId, buildLaunchCityOverride(city))", "writes the city like the picker");
  need(effect, "coordinates: { lat: city.center_lat, lng: city.center_lng },", "keeps the city's point for the Step-4 save");
  need(effect, "const locale = linkCityLocale(detectLocaleFromCountryName(city.country))", "takes the city's locale");
  need(effect, "linkCityLocaleRef.current = locale", "keeps it for the details step");
  need(effect, "postHogService.registerCity(city.name)", "registers the live city");
  need(effect, "city_source: 'link',", "notes the link source");
  need(effect, "latch: () => {\n        setLinkCitySeeded(true)", "hides the step on the latch");
  need(effect, "? { ...previous, linkCitySeed: { ...previous.linkCitySeed, latched: true } }", "saves the latch with the onboarding data");
  need(effect, "linkCitySeed: { userId, city: city.name, locale, latched: false },", "saves the seed with its person");
  need(effect, "const stillOwner = sessionOwnerCheck(userId, sessionNow)\n    void runLinkCitySeed({", "the person and session are taken before the run starts");
  need(effect, "      stillOwner,\n", "stops for another person");
  need(src, "const sessionNow = {\n  userId: () => useAppStore.getState().user?.id,\n  generation: () => postHogService.sessionGeneration(),\n}", "reads the person and session live");
  need(src, "const restoredLinkSeed = restoredLinkCitySeed(initialData.linkCitySeed, { userId: user?.id, cityName: initialData.cityName })", "reopening restores the seed for its person");
  need(src, "useState(restoredLinkSeed?.latched === true)", "a restored latch keeps the step hidden");
  need(src, "useRef(restoredLinkSeed !== null)", "a restored seed is not tried again");
  need(src, "useRef<LinkCityLocale | null>(restoredLinkSeed?.locale ?? null)", "a restored seed keeps its locale");
  need(effect, "linkCitySeedInFlightRef.current = false", "frees the next try");
  if (!/\.finally\(\(\) => \{\s*linkCitySeedInFlightRef\.current = false/.test(effect)) {
    throw new Error("the in-flight flag must be cleared in finally");
  }
  need(src, "|| linkCitySeeded,", "skipLocation reads the latch");
  // The step options recompute when the latch lands, or the step never hides.
  need(src, "}), [deferredLocationSeeded, foundItems.length, linkCitySeeded, onboardingMode, phonePreVerified])", "the options depend on the latch");
  need(src, "identityLocale(\n      linkCityLocaleRef.current,", "the details step prefers the link city's locale");
});

Deno.test("W-2 the onboarding PostHog events are sent, and the completion event leaves city to the super property", async () => {
  const src = await onboarding();
  for (const event of ["onboarding_step_viewed", "onboarding_step_completed", "onboarding_completed", "onboarding_city_set"]) {
    need(src, `postHogService.capture('${event}'`, `sends ${event}`);
  }
  // The first screen's view: sent once, on mount.
  const first = between(src, "const firstStepViewSentRef = useRef(false)", "}, [])");
  for (const line of [
    "if (firstStepViewSentRef.current) return\n    firstStepViewSentRef.current = true\n    postHogService.capture('onboarding_step_viewed', {",
    "step: navState.step,",
    "substep: navState.subStep,",
    "location_skipped: onboardingSequenceOptions.skipLocation === true,",
  ]) need(first, line, "the first screen's view");
  if (src.split("postHogService.capture('onboarding_step_viewed'").length < 3) {
    throw new Error("onboarding_step_viewed must be sent for the first screen and on every change");
  }
  const at = src.indexOf("postHogService.capture('onboarding_completed'");
  const props = src.slice(at, src.indexOf("})", at));
  if (/\bcity\b/.test(props)) throw new Error("onboarding_completed must not send its own city");
  need(src, "void clearLinkCity()", "clears the held city on completion");
  // (The ticket source is noteTicketCity's: T-1.)
  for (const source of ["'gps'", "'picker'"]) need(src, `city_source: ${source}`, `notes the ${source} source`);
  need(
    src,
    "postHogService.registerCity(city.name)\n      postHogService.capture('onboarding_city_set', { city: city.name, city_id: city.id, city_source: 'picker' })",
    "the picker registers the city it captures",
  );
  if (src.split("postHogService.registerCity(gateResult.matchedCity.name)").length + src.split("postHogService.registerCity(result.matchedCity.name)").length < 4) {
    throw new Error("both GPS paths register the matched live city");
  }
  need(src, "lookup: () => noteCityFromPoint(seed.lat, seed.lng),", "the ticket seed resolves its point");
  need(src, "stillOwner: seedStillOwner,", "the ticket seed's city is for its person");
  need(src, "    const seedStillOwner = sessionOwnerCheck(user.id, sessionNow)\n    void PreferencesService.updateUserPreferences(", "the ticket seed takes its person before the write");
  need(src, "}).then(() => {\n      // #4912 — a sign-out or switch while the write ran: this screen is no\n      // longer the seed's person's to change.\n      if (!seedStillOwner()) return", "the ticket seed applies only for its person");
  // Completed steps: forward only, once (the view is sent either way).
  // Steps before the one onboarding opens at (a resume or reopen) were completed before.
  need(src, "const highestCompletedStepRef = useRef(navState.step - 1)", "a resumed onboarding does not complete earlier steps again");
  const steps = between(src, "const highestCompletedStepRef = useRef(navState.step - 1)", "prevStepRef.current = navState.step");
  need(steps, "if (completesStep(prevStepRef.current, navState.step, highestCompletedStepRef.current)) {\n        highestCompletedStepRef.current = prevStepRef.current\n        postHogService.capture('onboarding_step_completed', {", "completes a step forward, once");
  const guardEnd = steps.indexOf("      }\n", steps.indexOf("if (completesStep("));
  if (steps.indexOf("postHogService.capture('onboarding_step_viewed'") < guardEnd) throw new Error("the step view must not be inside the completion guard");
});

Deno.test("W-3 the person's solo location sets their city on every launch, lazily", async () => {
  const src = await Deno.readTextFile(new URL("../useUserLocation.ts", import.meta.url));
  need(src, "const analyticsOptOut = useAppStore((state) => state.analyticsOptOut === true);", "reads the analytics switch");
  need(src, "if (analyticsOptOut) return;", "notes nothing while analytics is off");
  need(src, "if (currentMode !== 'solo' || !query.data?.lat || !query.data?.lng) return;", "solo only");
  need(src, "require('../services/explorerFunnelAnalytics')", "lazy load");
  need(src, "void funnel.noteCityFromPoint(query.data.lat, query.data.lng);", "notes the point");
  need(src, "}, [analyticsOptOut, currentMode, query.data?.lat, query.data?.lng]);", "re-runs when the location or the analytics switch changes");
  if (/^import .*explorerFunnelAnalytics/m.test(src)) throw new Error("analytics must not be a static import of the hook");
});

Deno.test("SO-1 the owner check holds only for the same person in the same session", () => {
  const now = { user: "u-1" as string | null, generation: 4 };
  const live = { userId: () => now.user, generation: () => now.generation };
  const check = sessionOwnerCheck("u-1", live);
  assertEquals(check(), true);
  now.user = "u-2";
  assertEquals(check(), false, "another person");
  now.user = null;
  assertEquals(check(), false, "signed out");
  now.user = "u-1";
  now.generation = 5;
  assertEquals(check(), false, "signed out and back in");
  // The session is taken when the check is made, not when it is asked.
  const later = sessionOwnerCheck("u-1", live);
  assertEquals(later(), true);
  assertEquals(sessionOwnerCheck("u-2", live)(), false);
});

Deno.test("R-2 a restored locale carries only currency and units", () => {
  const saved = { userId: "u-1", city: "Lagos", locale: { currency: "NGN", measurement_system: "metric", extra: "x" }, latched: true };
  assertEquals(restoredLinkCitySeed(saved, { userId: "u-1", cityName: "Lagos" })?.locale, { currency: "NGN", measurement_system: "metric" });
});
