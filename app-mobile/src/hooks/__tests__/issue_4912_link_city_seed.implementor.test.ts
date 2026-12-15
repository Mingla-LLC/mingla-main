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
import { identityLocale, LOCATION_STEP, linkCityLocale, runLinkCitySeed, shouldTryLinkCitySeed } from "../linkCitySeed.ts";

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
  const steps = [...(opts.steps ?? [1])];
  const deps = {
    readHeldSlug: async () => {
      log.push(["read"]);
      return opts.held === undefined ? "lagos" : opts.held;
    },
    markAttempted: () => log.push(["attempted"]),
    fetchCity: async (slug: string) => {
      log.push(["fetch", slug]);
      return opts.city === undefined ? lagos : opts.city;
    },
    currentStep: () => (steps.length > 1 ? steps.shift() : steps[0]),
    writeCity: async (city: { name: string }) => {
      log.push(["write", city.name]);
      if (opts.writeThrows) throw new Error("offline");
    },
    applyCity: (city: { name: string }) => log.push(["apply", city.name]),
    latch: () => log.push(["latch"]),
    log: (message: string) => log.push(["log", message]),
  };
  return { deps, log };
}

Deno.test("S-1 a good write before the location step applies the city and hides the step", async () => {
  const { deps, log } = world();
  assertEquals(await runLinkCitySeed(deps), "seeded");
  assertEquals(log, [["read"], ["attempted"], ["fetch", "lagos"], ["write", "Lagos"], ["apply", "Lagos"], ["latch"]]);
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
  need(effect, "fetchCity: fetchLinkCity,", "looks the city up");
  need(effect, "currentStep: () => navStepRef.current,", "reads the live step");
  need(effect, "await PreferencesService.updateUserPreferences(userId, buildLaunchCityOverride(city))", "writes the city like the picker");
  need(effect, "coordinates: { lat: city.center_lat, lng: city.center_lng },", "keeps the city's point for the Step-4 save");
  need(effect, "const locale = linkCityLocale(detectLocaleFromCountryName(city.country))", "takes the city's locale");
  need(effect, "linkCityLocaleRef.current = locale", "keeps it for the details step");
  need(effect, "postHogService.registerCity(city.name)", "registers the live city");
  need(effect, "city_source: 'link',", "notes the link source");
  need(effect, "latch: () => setLinkCitySeeded(true),", "hides the step on the latch");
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
  for (const source of ["'gps'", "'picker'", "'ticket'"]) need(src, `city_source: ${source}`, `notes the ${source} source`);
  need(
    src,
    "postHogService.registerCity(city.name)\n      postHogService.capture('onboarding_city_set', { city: city.name, city_id: city.id, city_source: 'picker' })",
    "the picker registers the city it captures",
  );
  if (src.split("postHogService.registerCity(gateResult.matchedCity.name)").length + src.split("postHogService.registerCity(result.matchedCity.name)").length < 4) {
    throw new Error("both GPS paths register the matched live city");
  }
  need(src, "noteCityFromPoint(seed.lat, seed.lng)", "the ticket seed resolves its point");
  need(src, "...(city !== null ? { city } : {}),", "the ticket seed never sends a null city");
});

Deno.test("W-3 the person's solo location sets their city on every launch, lazily", async () => {
  const src = await Deno.readTextFile(new URL("../useUserLocation.ts", import.meta.url));
  need(src, "if (currentMode !== 'solo' || !query.data?.lat || !query.data?.lng) return;", "solo only");
  need(src, "require('../services/explorerFunnelAnalytics')", "lazy load");
  need(src, "void funnel.noteCityFromPoint(query.data.lat, query.data.lng);", "notes the point");
  need(src, "}, [currentMode, query.data?.lat, query.data?.lng]);", "re-runs when the location changes");
  if (/^import .*explorerFunnelAnalytics/m.test(src)) throw new Error("analytics must not be a static import of the hook");
});
