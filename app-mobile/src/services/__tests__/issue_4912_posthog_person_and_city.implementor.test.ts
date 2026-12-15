// @ts-nocheck — Deno runtime test of the REAL postHogService.ts (fakes for the
// native imports; the PostHog client is a recording fake handed over through
// the real adoptClient(), which initialize() calls once the client is built).
//
// Issue #4912 bundle A: person properties ($set / $set_once) and the `city`
// super property.
// - Properties set before the client exists wait and are sent once it is
//   ready; nothing is kept or sent while analytics is off.
// - The city is registered on every event and set on the person; a blank city
//   keeps the last one; identify re-applies it; sign-out (forgetCity) and
//   reset forget it, while queued install properties survive forgetCity.
// - Neither ever throws, and a rejected register() promise is caught.
//
// FAILS-ON-REVERT: without the new methods every test throws on the call.
import { loadWithFakes } from "./appsFlyerHarness.issue4238.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

async function load(optedOut = false) {
  const state = { analyticsOptOut: optedOut };
  const mod = await loadWithFakes("src/services/postHogService.ts", {
    "expo-constants": { default: { expoConfig: { extra: {} } } },
    "react-native": { Platform: { OS: "android" } },
    "posthog-react-native": {},
    "../store/appStore": { useAppStore: { getState: () => state } },
    "../constants/dynamicType": { textSizeAnalyticsProperties: () => ({}) },
    "./screenTracking": {
      createScreenTracker: () => ({ track: () => {}, reset: () => {} }),
      registerAppSuperProperty: (c: { register: (p: unknown) => unknown }) => {
        c.register({ app: "explorer" });
        return true;
      },
    },
  });
  const calls: unknown[][] = [];
  const client = {
    setPersonProperties: (...a: unknown[]) => calls.push(["setPersonProperties", ...a]),
    register: (p: unknown) => {
      calls.push(["register", p]);
      return Promise.resolve();
    },
    identify: (...a: unknown[]) => calls.push(["identify", ...a]),
    capture: (...a: unknown[]) => calls.push(["capture", ...a]),
    reset: () => calls.push(["reset"]),
    unregister: (p: unknown) => {
      calls.push(["unregister", p]);
      return Promise.resolve();
    },
    optOut: () => calls.push(["optOut"]),
  };
  const svc = mod.postHogService;
  const makeReady = () => {
    // The real hand-off; its first act is the #4226 app tag.
    const before = calls.length;
    svc.adoptClient(client);
    assertEquals(calls[before], ["register", { app: "explorer" }], "the app tag goes first");
    calls.splice(before, 1);
    if (state.analyticsOptOut) {
      assertEquals(calls[before], ["optOut"], "the stored opt-out is honoured");
      calls.splice(before, 1);
    }
  };
  return { svc, calls, client, state, makeReady };
}

Deno.test("P-1 person properties wait for the client, then go out once", async () => {
  const { svc, calls, makeReady } = await load();
  svc.setPersonProperties({ install_af_status: "Non-organic" }, { install_source: "Facebook Ads", skip: undefined });
  assertEquals(calls, []);
  makeReady();
  assertEquals(calls, [["setPersonProperties", { install_af_status: "Non-organic" }, { install_source: "Facebook Ads" }, false]]);
  makeReady();
  assertEquals(calls.length, 1, "the queue empties");
});

Deno.test("P-2 analytics off: nothing queued, nothing sent; turned off before ready drops the queue", async () => {
  const off = await load(true);
  off.svc.setPersonProperties({ a: "1" }, {});
  off.makeReady();
  off.svc.setPersonProperties({ a: "1" }, {});
  off.svc.registerCity("Lagos");
  assertEquals(off.calls, []);
  const later = await load(false);
  later.svc.setPersonProperties({ a: "1" }, {});
  later.state.analyticsOptOut = true;
  later.makeReady();
  assertEquals(later.calls, []);
});

Deno.test("P-3 empty updates are ignored, and the queue is capped", async () => {
  const { svc, calls, makeReady } = await load();
  svc.setPersonProperties({}, {});
  svc.setPersonProperties({ a: undefined }, { b: undefined });
  for (let i = 0; i < 15; i += 1) svc.setPersonProperties({ n: i }, {});
  makeReady();
  assertEquals(calls.length, 10);
  assertEquals(calls[0][1], { n: 5 });
});

Deno.test("P-4 a build with no client (web, no key) keeps nothing", async () => {
  const { svc, calls } = await load();
  svc.initialized = true; // initialize() finished without a client
  svc.setPersonProperties({ a: "1" }, {});
  assertEquals(svc.pendingPersonProperties.length, 0);
  assertEquals(calls, []);
});

Deno.test("C-1 the city goes on every event and on the person; a blank city keeps the last", async () => {
  const { svc, calls, makeReady } = await load();
  makeReady();
  svc.registerCity("  Lagos ");
  svc.registerCity("");
  svc.registerCity(null);
  svc.registerCity(undefined);
  assertEquals(calls, [["register", { city: "Lagos" }], ["setPersonProperties", { city: "Lagos" }, {}, false]]);
});

Deno.test("C-2 a city set before the client exists is applied when it starts", async () => {
  const { svc, calls, makeReady } = await load();
  svc.registerCity("Raleigh");
  assertEquals(calls, []);
  makeReady();
  assertEquals(calls, [["register", { city: "Raleigh" }], ["setPersonProperties", { city: "Raleigh" }, {}, false]]);
});

Deno.test("C-3 identify re-applies the city; reset forgets it (legacy reset path)", async () => {
  const { svc, calls, makeReady } = await load();
  makeReady();
  svc.registerCity("Lagos");
  calls.length = 0;
  svc.identify("u-1", { provider: "phone" });
  assertEquals(calls, [["identify", "u-1", { provider: "phone" }], ["register", { app: "explorer" }], ["register", { city: "Lagos" }]]);
  calls.length = 0;
  svc.reset();
  svc.identify("u-2");
  assertEquals(calls.some((c) => c[0] === "register" && c[1].city), false, "no city after reset");
});

Deno.test("C-4 never throws: a throwing client and a rejected register are both swallowed", async () => {
  const { svc, client, makeReady } = await load();
  makeReady();
  let unhandled = false;
  const onUnhandled = (e: PromiseRejectionEvent) => {
    unhandled = true;
    e.preventDefault();
  };
  globalThis.addEventListener("unhandledrejection", onUnhandled);
  client.register = () => Promise.reject(new Error("network"));
  client.setPersonProperties = () => {
    throw new Error("sync");
  };
  svc.registerCity("Lagos");
  svc.setPersonProperties({ a: "1" }, {});
  client.register = () => {
    throw new Error("sync");
  };
  svc.registerCity("Paris");
  await new Promise((r) => setTimeout(r, 10));
  globalThis.removeEventListener("unhandledrejection", onUnhandled);
  assertEquals(unhandled, false);
});

Deno.test("C-5 sign-out forgets the city on the device; the next identify sends none", async () => {
  const { svc, calls, makeReady } = await load();
  makeReady();
  svc.registerCity("Lagos");
  calls.length = 0;
  svc.forgetCity();
  assertEquals(calls, [["unregister", "city"]]);
  calls.length = 0;
  svc.identify("u-2");
  assertEquals(calls.some((c) => c[0] === "register" && c[1].city), false, "no city for the next person");
});

Deno.test("C-6 sign-out before the client starts: the queued city goes, queued install properties stay", async () => {
  const { svc, calls, makeReady } = await load();
  svc.setPersonProperties({ install_af_status: "Non-organic" }, { install_source: "Facebook Ads" });
  svc.registerCity("Lagos");
  svc.forgetCity();
  makeReady();
  assertEquals(calls, [["setPersonProperties", { install_af_status: "Non-organic" }, { install_source: "Facebook Ads" }, false]]);
});

Deno.test("C-7 forgetCity never throws, with no client or a failing one", async () => {
  const { svc, client, makeReady } = await load();
  svc.forgetCity();
  makeReady();
  client.unregister = () => Promise.reject(new Error("disk"));
  svc.forgetCity();
  client.unregister = () => {
    throw new Error("sync");
  };
  svc.forgetCity();
  await new Promise((r) => setTimeout(r, 5));
});

Deno.test("C-8 the same city again sends nothing new; after sign-out it is sent again", async () => {
  const { svc, calls, makeReady } = await load();
  makeReady();
  svc.registerCity("Lagos");
  svc.registerCity("Lagos");
  assertEquals(calls.length, 2, "one register and one person property");
  svc.forgetCity();
  calls.length = 0;
  svc.registerCity("Lagos");
  assertEquals(calls, [["register", { city: "Lagos" }], ["setPersonProperties", { city: "Lagos" }, {}, false]]);
});

Deno.test("P-5 initialize() hands the built client to adoptClient (the only hand-off)", async () => {
  const src = await Deno.readTextFile(new URL("../postHogService.ts", import.meta.url));
  const init = src.slice(src.indexOf("const client = new PostHogClass("), src.indexOf("} catch (error) {", src.indexOf("const client = new PostHogClass(")));
  if (!init.includes("this.adoptClient(client);")) throw new Error("initialize must call this.adoptClient(client)");
  if (init.includes("this.client = client")) throw new Error("the hand-off must stay in adoptClient");
});

Deno.test("C-9 a city chosen while analytics was off is sent in full once it is back on", async () => {
  const { svc, calls, state, makeReady } = await load();
  makeReady();
  svc.registerCity("Lagos");
  state.analyticsOptOut = true;
  svc.registerCity("Paris");
  state.analyticsOptOut = false;
  calls.length = 0;
  svc.registerCity("Paris");
  assertEquals(calls, [["register", { city: "Paris" }], ["setPersonProperties", { city: "Paris" }, {}, false]]);
});

Deno.test("C-10 with the real funnel: a city answer in flight at sign-out never reaches the next person", async () => {
  const { svc, calls, makeReady } = await load();
  makeReady();
  const resolver = await import("../oneLinkResolver.ts");
  const logic = await loadWithFakes("src/services/explorerFunnelLogic.ts", { "./oneLinkResolver": resolver });
  let release!: (v: unknown) => void;
  const pending = new Promise((r) => (release = r));
  let next: unknown = null;
  const funnel = await loadWithFakes("src/services/explorerFunnelAnalytics.ts", {
    "@react-native-async-storage/async-storage": { default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } },
    "./supabase": { supabase: {} },
    "./postHogService": { postHogService: svc },
    "../hooks/useLaunchCityGate": { checkLaunchCity: async () => next ?? (await pending) },
    "./analyticsOptOut": { explorerAnalyticsOptedOut: () => false },
    "./explorerFunnelLogic": logic,
    "./activationClaim": {},
  });
  const a = funnel.noteCityFromPoint(6.45, 3.4); // person A's point, check in flight
  svc.forgetCity(); // A signs out
  calls.length = 0;
  release({ status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] });
  assertEquals(await a, "Lagos");
  assertEquals(calls, [], "A's late answer registers nothing");
  svc.identify("user-B");
  next = { status: "out_of_city", liveCities: [] };
  await funnel.noteCityFromPoint(40.4, -3.7); // B's point, in no live city
  assertEquals(calls[0]?.[0], "identify");
  assertEquals(JSON.stringify(calls).includes("city"), false, "B carries no city");
});
