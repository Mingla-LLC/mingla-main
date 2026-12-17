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
  const distinct = { id: "anon-1" };
  const client = {
    setPersonProperties: (...a: unknown[]) => calls.push(["setPersonProperties", ...a]),
    register: (p: unknown) => {
      calls.push(["register", p]);
      return Promise.resolve();
    },
    identify: (...a: unknown[]) => {
      calls.push(["identify", ...a]);
      distinct.id = a[0] as string;
    },
    getDistinctId: () => distinct.id,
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
  return { svc, calls, client, state, makeReady, distinct, mod };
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
  // The device's saved city is cleared first (the SDK keeps it across launches).
  assertEquals(calls, [
    ["unregister", "city"],
    ["setPersonProperties", { install_af_status: "Non-organic" }, { install_source: "Facebook Ads" }, false],
  ]);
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
    "../store/appStore": { useAppStore: { getState: () => ({ user: null }) } },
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

Deno.test("P-6 a sign-out before the client exists clears the device's city when it starts, before anything else goes out", async () => {
  const { svc, calls, makeReady } = await load();
  svc.setPersonProperties({ install_af_status: "Organic" }, {});
  svc.registerCity("Lagos");
  svc.forgetCity(); // performPrivateAuthCleanup while PostHog waits for ATT
  makeReady();
  assertEquals(calls, [
    ["unregister", "city"],
    ["setPersonProperties", { install_af_status: "Organic" }, {}, false],
  ]);
  // A city registered after the clear wins over it (no clear is sent).
  const again = await load();
  again.svc.forgetCity();
  again.svc.registerCity("Paris");
  again.makeReady();
  assertEquals(again.calls, [["register", { city: "Paris" }], ["setPersonProperties", { city: "Paris" }, {}, false]]);
  // No sign-out: nothing is cleared.
  const plain = await load();
  plain.makeReady();
  assertEquals(plain.calls, []);
});

Deno.test("P-7 an event that must not be lost waits for the client, keeping its id and time", async () => {
  const { svc, calls, makeReady } = await load();
  const at = new Date("2026-12-16T10:00:00Z");
  svc.captureWhenReady("activated", { activation_kind: "save", card_id: undefined }, { uuid: "u-id", timestamp: at });
  assertEquals(calls, []);
  makeReady();
  assertEquals(calls, [["capture", "activated", { activation_kind: "save" }, { uuid: "u-id", timestamp: at }]]);
  // Ready: sent at once.
  calls.length = 0;
  svc.captureWhenReady("activated", { activation_kind: "rsvp" });
  assertEquals(calls, [["capture", "activated", { activation_kind: "rsvp" }, {}]]);
  // At most five are held (the oldest goes).
  const many = await load();
  for (let i = 0; i < 7; i += 1) many.svc.captureWhenReady("activated", { n: i });
  many.makeReady();
  assertEquals(many.calls.map((c) => (c[2] as { n: number }).n), [2, 3, 4, 5, 6]);
});

Deno.test("P-8 held events are dropped by a sign-out, by turning analytics off, and never kept while it is off", async () => {
  const signOut = await load();
  signOut.svc.captureWhenReady("activated", { activation_kind: "save" });
  signOut.svc.forgetCity();
  signOut.makeReady();
  assertEquals(signOut.calls.filter((c) => c[0] === "capture"), []);
  const off = await load();
  off.svc.captureWhenReady("activated", { activation_kind: "save" });
  off.svc.optOut();
  off.makeReady();
  assertEquals(off.calls.filter((c) => c[0] === "capture"), []);
  const offFirst = await load(true);
  offFirst.svc.captureWhenReady("activated", { activation_kind: "save" });
  offFirst.state.analyticsOptOut = false;
  offFirst.makeReady();
  assertEquals(offFirst.calls.filter((c) => c[0] === "capture"), []);
  // Off when the client starts: what is held is not sent.
  const offAtStart = await load();
  offAtStart.svc.captureWhenReady("activated", { activation_kind: "save" });
  offAtStart.state.analyticsOptOut = true;
  offAtStart.makeReady();
  assertEquals(offAtStart.calls.filter((c) => c[0] === "capture"), []);
});

Deno.test("P-9 the session generation changes on every forgetCity, and only then", async () => {
  const { svc, makeReady } = await load();
  const start = svc.sessionGeneration();
  svc.registerCity("Lagos");
  makeReady();
  svc.identify("u-1");
  assertEquals(svc.sessionGeneration(), start);
  svc.forgetCity();
  assertEquals(svc.sessionGeneration(), start + 1);
  svc.forgetCity();
  assertEquals(svc.sessionGeneration(), start + 2);
});

Deno.test("P-10 an event held for a person is sent only as that person: when the client starts as them, or once identified", async () => {
  // The client starts as someone else (the device's last id): held until identify.
  const { svc, calls, makeReady, distinct } = await load();
  distinct.id = "anon-9";
  svc.captureWhenReady("activated", { activation_kind: "save" }, {
    uuid: "u-id", distinctId: "user-A", setOnce: { activated_at: "2026-12-16T10:00:00.000Z", activation_kind: "save" },
  });
  makeReady();
  assertEquals(calls.filter((c) => c[0] === "capture"), []);
  svc.identify("user-A");
  assertEquals(calls.filter((c) => c[0] === "capture"), [[
    "capture", "activated",
    { activation_kind: "save", $set_once: { activated_at: "2026-12-16T10:00:00.000Z", activation_kind: "save" } },
    { uuid: "u-id" },
  ]]);
  // Already identified as them: sent at once. As someone else: held.
  calls.length = 0;
  svc.captureWhenReady("activated", { activation_kind: "rsvp" }, { distinctId: "user-A" });
  svc.captureWhenReady("activated", { activation_kind: "rsvp" }, { distinctId: "user-B" });
  assertEquals(calls.filter((c) => c[0] === "capture").length, 1);
  // The client starts already as them (the saved id): sent on start.
  const same = await load();
  same.distinct.id = "user-A";
  same.svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "user-A" });
  same.makeReady();
  assertEquals(same.calls.filter((c) => c[0] === "capture").length, 1);
  // Held for A, then a sign-out: never sent, not even after identify(A).
  const gone = await load();
  gone.svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "user-A" });
  gone.makeReady();
  gone.svc.forgetCity();
  gone.svc.identify("user-A");
  assertEquals(gone.calls.filter((c) => c[0] === "capture"), []);
});

Deno.test("P-11 a build with no client (web, no key) holds nothing", async () => {
  const { svc, calls, mod } = await load();
  // initialize() on web marks the service started with no client.
  (svc as unknown as { initialized: boolean }).initialized = true;
  svc.captureWhenReady("activated", { activation_kind: "save" });
  assertEquals((svc as unknown as { pendingEvents: unknown[] }).pendingEvents, []);
  assertEquals(calls, []);
  void mod;
});

Deno.test("P-12 no code still calls the old cityGeneration name", async () => {
  for (const path of ["../postHogService.ts", "../explorerFunnelAnalytics.ts", "../../components/OnboardingFlow.tsx"]) {
    const src = await Deno.readTextFile(new URL(path, import.meta.url));
    if (src.includes("cityGeneration")) throw new Error(`${path} still calls cityGeneration`);
  }
});
Deno.test("PR-A1c a held event goes out after the city it was waiting with (it carries the city)", async () => {
  const { svc, calls, makeReady } = await load();
  svc.registerCity("Lagos");
  svc.captureWhenReady("activated", { activation_kind: "save" });
  makeReady();
  const reg = calls.findIndex((c) => c[0] === "register" && c[1].city === "Lagos");
  const cap = calls.findIndex((c) => c[0] === "capture");
  if (!(reg >= 0 && cap > reg)) throw new Error(`city must be registered before the held event: ${JSON.stringify(calls)}`);
});

Deno.test("PR-A1c2 on identify, the city is re-applied before held events are flushed", async () => {
  const { svc, calls, makeReady, distinct } = await load();
  distinct.id = "anon";
  svc.registerCity("Lagos");
  makeReady();
  svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "u-1" });
  calls.length = 0;
  svc.identify("u-1");
  const reg = calls.findIndex((c) => c[0] === "register" && c[1].city === "Lagos");
  const cap = calls.findIndex((c) => c[0] === "capture");
  if (!(reg >= 0 && cap > reg)) throw new Error(JSON.stringify(calls));
});

Deno.test("PR-A6d a client whose distinct id cannot be read holds a person's event", async () => {
  const { svc, calls, makeReady, client } = await load();
  makeReady();
  client.getDistinctId = () => { throw new Error("native"); };
  svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "u-1" });
  assertEquals(calls.filter((c) => c[0] === "capture"), []);
});

Deno.test("PR-A4b reset drops held events", async () => {
  const { svc, calls, makeReady } = await load();
  svc.captureWhenReady("activated", { activation_kind: "save" });
  svc.reset();
  makeReady();
  assertEquals(calls.filter((c) => c[0] === "capture"), []);
});

// The real SDK loads its saved state after it is built: until then it knows no
// distinct id (''), and identify/capture wait for it.
function loadingClient(client: Record<string, unknown>, calls: unknown[][], stored: string) {
  let loaded = false;
  let finish!: () => void;
  const done = new Promise<void>((r) => (finish = r));
  const deferred: Array<() => void> = [];
  const realIdentify = client.identify as (...a: unknown[]) => void;
  const realCapture = client.capture as (...a: unknown[]) => void;
  let id = stored;
  client.getDistinctId = () => (loaded ? id : "");
  client.identify = (...a: unknown[]) => {
    const run = () => {
      realIdentify(...a);
      id = a[0] as string;
    };
    loaded ? run() : deferred.push(run);
  };
  client.capture = (...a: unknown[]) => (loaded ? realCapture(...a) : deferred.push(() => realCapture(...a)));
  client.ready = () => done;
  return {
    load: async () => {
      loaded = true;
      for (const run of deferred.splice(0)) run();
      finish();
      await done;
      await Promise.resolve();
    },
  };
}

Deno.test("P-13 a held event goes out once the SDK has loaded the claimant's saved id", async () => {
  const { svc, calls, makeReady, client } = await load();
  const sdk = loadingClient(client, calls, "user-A");
  svc.captureWhenReady("activated", { activation_kind: "ticket" }, { distinctId: "user-A" });
  makeReady();
  assertEquals(calls.filter((c) => c[0] === "capture"), [], "not before the SDK knows who it is");
  await sdk.load();
  assertEquals(calls.filter((c) => c[0] === "capture").length, 1);
  // Saved as someone else: still held.
  const other = await load();
  const sdk2 = loadingClient(other.client, other.calls, "user-B");
  other.svc.captureWhenReady("activated", { activation_kind: "ticket" }, { distinctId: "user-A" });
  other.makeReady();
  await sdk2.load();
  assertEquals(other.calls.filter((c) => c[0] === "capture"), []);
});

Deno.test("P-14 a claim answered, or an identify made, while the SDK loads still goes out", async () => {
  const { svc, calls, makeReady, client } = await load();
  const sdk = loadingClient(client, calls, "anon-7");
  makeReady();
  svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "user-A" });
  svc.identify("user-A");
  await sdk.load();
  const order = calls.filter((c) => c[0] === "identify" || c[0] === "capture").map((c) => c[0]);
  assertEquals(order, ["identify", "capture"]);
});

Deno.test("P-15 someone signed in before the client started is identified when it starts, before their city and properties", async () => {
  const { svc, calls, makeReady } = await load();
  svc.identify("user-A", { plan: "free" });
  svc.registerCity("Lagos");
  svc.captureWhenReady("activated", { activation_kind: "save" }, { distinctId: "user-A" });
  makeReady();
  assertEquals(calls.map((c) => c[0]), ["identify", "register", "register", "setPersonProperties", "capture"]);
  assertEquals(calls[0], ["identify", "user-A", { plan: "free" }]);
  // A sign-out before the client starts forgets who was signed in.
  const gone = await load();
  gone.svc.identify("user-A");
  gone.svc.forgetCity();
  gone.makeReady();
  assertEquals(gone.calls.filter((c) => c[0] === "identify"), []);
  // So does reset.
  const reset = await load();
  reset.svc.identify("user-A");
  reset.svc.reset();
  reset.makeReady();
  assertEquals(reset.calls.filter((c) => c[0] === "identify"), []);
});

Deno.test("P-16 a claim queued after the client started and identified, but before the SDK loaded, still goes out once loaded", async () => {
  const { svc, calls, makeReady, client } = await load();
  const sdk = loadingClient(client, calls, "user-A");
  makeReady();
  svc.identify("user-A"); // deferred by the SDK; nothing was held yet
  svc.captureWhenReady("activated", { activation_kind: "ticket" }, { distinctId: "user-A" });
  await sdk.load();
  assertEquals(calls.filter((c) => c[0] === "capture").length, 1);
});

Deno.test("P-17 PostHog starts once, however many callers start it at the same time", async () => {
  const { svc } = await load();
  let starts = 0;
  let finish!: () => void;
  (svc as unknown as { startClient: () => Promise<void> }).startClient = () => {
    starts += 1;
    return new Promise<void>((r) => (finish = r));
  };
  const first = svc.initialize();
  const second = svc.initialize();
  if (first !== second) throw new Error("a second caller must join the first start, not begin another");
  assertEquals(starts, 1);
  finish();
  await first;
  await svc.initialize();
  assertEquals(starts, 1, "started once for good");
  const src = await Deno.readTextFile(new URL("../postHogService.ts", import.meta.url));
  // A start that finds a client already adopted after its import stops.
  if (!src.includes('const PostHogClass = (await import("posthog-react-native")).default;\n      if (this.initialized) return;')) {
    throw new Error("re-check after the SDK import");
  }
});
