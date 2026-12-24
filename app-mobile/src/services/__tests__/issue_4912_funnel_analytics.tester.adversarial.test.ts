// @ts-nocheck — Deno runtime test of the REAL explorerFunnelAnalytics.ts and the
// REAL appsFlyerService.ts wiring (fakes only for storage, network and PostHog).
//
// Issue #4912 bundle A:
// - AppsFlyer's install conversion reaches the PostHog person (and still the
//   server), never while analytics is off or on a failure callback.
// - A FOUND city OneLink is held for onboarding (latest wins, 7-day life) and
//   noted on the person once; analytics off keeps the city but sends nothing.
// - The live city a slug names, refusing ambiguity and bad coordinates.
// - `activated` is captured only when the server's claim is new, with one
//   server call per person per session and none while analytics is off.
//
// FAILS-ON-REVERT: remove the funnel calls from appsFlyerService and W-1 / W-3
// fail; remove the claim guards and A-2 / A-3 fail.
import { flush, loadWithFakes } from "./appsFlyerHarness.issue4238.ts";
import * as resolver from "../oneLinkResolver.ts";

function assertEquals(actual: unknown, expected: unknown, label = "mismatch"): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}\n  actual:   ${a}\n  expected: ${e}`);
}

const logic = await loadWithFakes("src/services/explorerFunnelLogic.ts", { "./oneLinkResolver": resolver });

function makeWorld(opts: { optedOut?: boolean; userId?: string | null } = {}) {
  const store = new Map<string, string>();
  const posthog = { props: [] as unknown[][], events: [] as unknown[][] };
  const rpcCalls: unknown[][] = [];
  const world = {
    store,
    posthog,
    rpcCalls,
    optedOut: opts.optedOut === true,
    userId: opts.userId === undefined ? "u-1" : opts.userId,
    rpcResult: { data: { claimed: true, days_since_install: 2 }, error: null } as unknown,
    rpcHeaders: [] as Record<string, string>[],
    cities: { data: [] as unknown[], error: null } as unknown,
    failSetItem: false,
    launchCity: { status: "out_of_city" } as unknown,
    launchCalls: [] as unknown[][],
    sessionGeneration: 0,
    captureOptions: [] as unknown[],
  };
  const fakes = {
    "@react-native-async-storage/async-storage": {
      default: {
        getItem: async (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: async (k: string, v: string) => {
          if (world.failSetItem) throw new Error("disk full");
          store.set(k, v);
        },
        removeItem: async (k: string) => {
          store.delete(k);
        },
      },
    },
    "./sessionUser": { getSessionUser: async () => ({ data: { user: { id: "u-1", email: "a@b.co" } } }) },
    "./supabase": {
      supabase: {
        auth: {
          getSession: async () => {
            await world.onGetSession?.();
            return {
              data: {
                session: world.userId
                  ? { user: { id: world.userId }, ...(world.noToken ? {} : { access_token: `tok-${world.userId}` }) }
                  : null,
              },
            };
          },
        },
        // The query builder: setHeader, then awaited.
        rpc: (...args: unknown[]) => {
          rpcCalls.push(args);
          const call = { headers: {} as Record<string, string> };
          world.rpcHeaders.push(call.headers);
          const builder = {
            setHeader: (name: string, value: string) => {
              call.headers[name] = value;
              return builder;
            },
            then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
              Promise.resolve()
                .then(() => (typeof world.rpcResult === "function" ? world.rpcResult() : world.rpcResult))
                .then(ok, fail),
          };
          return builder;
        },
        from: (table: string) => ({
          select: () => ({
            eq: async (col: string, val: unknown) => {
              if (table !== "seeding_cities" || col !== "is_live_for_consumers" || val !== true) {
                throw new Error(`unexpected read ${table}.${col}`);
              }
              return world.cities;
            },
          }),
        }),
      },
    },
    "../store/appStore": { useAppStore: { getState: () => ({ user: world.userId ? { id: world.userId } : null }) } },
    "./postHogService": {
      postHogService: {
        setPersonProperties: (...a: unknown[]) => posthog.props.push(a),
        capture: (...a: unknown[]) => posthog.events.push(a),
        registerCity: (...a: unknown[]) => posthog.events.push(["registerCity", ...a]),
        sessionGeneration: () => world.sessionGeneration,
        captureWhenReady: (e: unknown, p: unknown, o: unknown) => {
          posthog.events.push([e, p]);
          world.captureOptions.push(o);
        },
      },
    },
    "../hooks/useLaunchCityGate": {
      checkLaunchCity: async (...a: unknown[]) => {
        world.launchCalls.push(a);
        if (world.launchCity instanceof Error) throw world.launchCity;
        if (typeof world.launchCity === "function") return await world.launchCity(...a);
        return world.launchCity;
      },
    },
    "./analyticsOptOut": { explorerAnalyticsOptedOut: () => world.optedOut },
    "./explorerFunnelLogic": logic,
    "./activationClaim": {},
  };
  return { world, fakes };
}

async function loadFunnel(opts = {}) {
  const { world, fakes } = makeWorld(opts);
  const funnel = await loadWithFakes("src/services/explorerFunnelAnalytics.ts", fakes);
  return { world, funnel };
}

const settle = async () => {
  await flush(12);
  await new Promise((r) => setTimeout(r, 0));
  await flush(12);
};

// ── Install source ─────────────────────────────────────────────────────────

Deno.test("F-1 an install conversion sets the person's install properties once", async () => {
  const { world, funnel } = await loadFunnel();
  funnel.noteInstallConversion({ af_status: "Non-organic", media_source: "Facebook Ads", campaign: "Lagos Dec", idfa: "x" });
  assertEquals(world.posthog.props, [[
    { install_af_status: "Non-organic" },
    { install_source: "Facebook Ads", install_campaign: "Lagos Dec" },
  ]]);
});

Deno.test("F-2 analytics off, or a payload with no status: nothing reaches PostHog", async () => {
  const off = await loadFunnel({ optedOut: true });
  off.funnel.noteInstallConversion({ af_status: "Non-organic", media_source: "Facebook Ads" });
  assertEquals(off.world.posthog.props, []);
  const on = await loadFunnel();
  on.funnel.noteInstallConversion({ media_source: "Facebook Ads" });
  on.funnel.noteInstallConversion(null);
  assertEquals(on.world.posthog.props, []);
});

// ── Link city ──────────────────────────────────────────────────────────────

Deno.test("F-3 a city link is held (latest wins); only the install's (deferred) link is noted on the person", async () => {
  const { world, funnel } = await loadFunnel();
  await funnel.holdLinkCity("lagos", true);
  await funnel.holdLinkCity("raleigh", false);
  assertEquals(JSON.parse(world.store.get("mingla_link_city")!).slug, "raleigh");
  assertEquals(world.posthog.props, [[{}, { install_link_city: "lagos" }]]);
  assertEquals((await funnel.readLinkCity())?.slug, "raleigh");
  await funnel.clearLinkCity();
  assertEquals(await funnel.readLinkCity(), null);
});

Deno.test("F-4 analytics off keeps the city for onboarding but tells PostHog nothing", async () => {
  const { world, funnel } = await loadFunnel({ optedOut: true });
  await funnel.holdLinkCity("lagos", true);
  assertEquals((await funnel.readLinkCity())?.slug, "lagos");
  assertEquals(world.posthog.props, []);
});

Deno.test("F-5 a corrupt or expired held city reads as none and is removed; a failed write never throws", async () => {
  const { world, funnel } = await loadFunnel();
  world.store.set("mingla_link_city", "{not json");
  assertEquals(await funnel.readLinkCity(), null);
  assertEquals(world.store.has("mingla_link_city"), false);
  world.store.set("mingla_link_city", JSON.stringify({ slug: "lagos", at: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
  assertEquals(await funnel.readLinkCity(), null);
  assertEquals(world.store.has("mingla_link_city"), false);
  world.failSetItem = true;
  await funnel.holdLinkCity("lagos", true);
  assertEquals(await funnel.readLinkCity(), null);
});

Deno.test("F-6 the live city a slug names: one match with good coordinates, else none", async () => {
  const { world, funnel } = await loadFunnel();
  const lagos = { id: "c1", name: "Lagos", country: "Nigeria", center_lat: 6.52, center_lng: 3.37 };
  world.cities = { data: [lagos, { id: "c2", name: "Raleigh", country: "United States", center_lat: 35.8, center_lng: -78.6 }], error: null };
  assertEquals(await funnel.fetchLinkCity("lagos"), lagos);
  assertEquals(await funnel.fetchLinkCity("paris"), null);
  world.cities = { data: [lagos, { ...lagos, id: "c9", country: "Elsewhere" }], error: null };
  assertEquals(await funnel.fetchLinkCity("lagos"), null, "ambiguous");
  world.cities = { data: [{ ...lagos, center_lat: 91 }], error: null };
  assertEquals(await funnel.fetchLinkCity("lagos"), null, "bad latitude");
  world.cities = { data: [{ ...lagos, center_lng: "3.37" }], error: null };
  assertEquals(await funnel.fetchLinkCity("lagos"), null, "string longitude");
  world.cities = { data: null, error: { message: "boom" } };
  assertEquals(await funnel.fetchLinkCity("lagos"), null, "read error");
  // Every miss is reported with the slug and why, so a broken ad link shows.
  assertEquals(world.posthog.events, [
    ["link_city_unmatched", { link_slug: "paris", reason: "no_match" }],
    ["link_city_unmatched", { link_slug: "lagos", reason: "ambiguous" }],
    ["link_city_unmatched", { link_slug: "lagos", reason: "bad_coordinates" }],
    ["link_city_unmatched", { link_slug: "lagos", reason: "bad_coordinates" }],
    ["link_city_unmatched", { link_slug: "lagos", reason: "read_failed" }],
  ]);
});

Deno.test("F-7 a link miss with analytics off is not reported", async () => {
  const { world, funnel } = await loadFunnel({ optedOut: true });
  assertEquals(await funnel.fetchLinkCity("paris"), null);
  assertEquals(world.posthog.events, []);
});

// ── City from a point ──────────────────────────────────────────────────────

Deno.test("G-1 a point inside a live city registers that city's name, never the typed place", async () => {
  const { world, funnel } = await loadFunnel();
  world.launchCity = { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  assertEquals(await funnel.noteCityFromPoint(6.45, 3.4), "Lagos");
  assertEquals(world.launchCalls, [[6.45, 3.4]]);
  assertEquals(world.posthog.events, [["registerCity", "Lagos"]]);
});

Deno.test("G-2 outside every live city, a failed check or a bad point: the city is left as it was", async () => {
  const { world, funnel } = await loadFunnel();
  world.launchCity = { status: "out_of_city", liveCities: [] };
  assertEquals(await funnel.noteCityFromPoint(51.5, -0.12), null);
  world.launchCity = { status: "check_failed" };
  assertEquals(await funnel.noteCityFromPoint(48.8, 2.35), null);
  world.launchCity = new Error("offline");
  assertEquals(await funnel.noteCityFromPoint(40.4, -3.7), null);
  assertEquals(await funnel.noteCityFromPoint(null, 3.4), null);
  assertEquals(await funnel.noteCityFromPoint("6.45", 3.4), null);
  assertEquals(world.launchCalls.length, 3, "no check without a usable point");
  assertEquals(world.posthog.events, []);
});

Deno.test("G-3 the same point needs no second check but is registered again; analytics off makes no check", async () => {
  const { world, funnel } = await loadFunnel();
  world.launchCity = { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  await funnel.noteCityFromPoint(6.45, 3.4);
  assertEquals(await funnel.noteCityFromPoint(6.45, 3.4), "Lagos");
  assertEquals(world.launchCalls.length, 1, "one check for one point");
  assertEquals(world.posthog.events, [["registerCity", "Lagos"], ["registerCity", "Lagos"]]);
  // A failed check is not remembered: the next Apply tries again.
  world.launchCity = { status: "check_failed" };
  await funnel.noteCityFromPoint(51.5, -0.12);
  world.launchCity = { status: "in_city", matchedCity: { id: "c2", name: "London" }, liveCities: [] };
  assertEquals(await funnel.noteCityFromPoint(51.5, -0.12), "London");
  const off = await loadFunnel({ optedOut: true });
  off.world.launchCity = { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  assertEquals(await off.funnel.noteCityFromPoint(6.45, 3.4), null);
  assertEquals(off.world.launchCalls, []);
});

Deno.test("G-4 every screen asking at once about the same point makes one check", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.launchCity = async () => {
    await gate;
    return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  };
  const answers = [funnel.noteCityFromPoint(6.451, 3.401), funnel.noteCityFromPoint(6.452, 3.399), funnel.noteCityFromPoint(6.45, 3.4)];
  release();
  assertEquals(await Promise.all(answers), ["Lagos", "Lagos", "Lagos"]);
  assertEquals(world.launchCalls.length, 1, "GPS drift inside about a kilometre is the same point");
});

Deno.test("G-5 the newest point wins: an older answer arriving late is not registered", async () => {
  const { world, funnel } = await loadFunnel();
  let releaseOld!: () => void;
  const oldGate = new Promise<void>((r) => (releaseOld = r));
  world.launchCity = async (lat: number) => {
    if (lat < 10) {
      await oldGate;
      return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
    }
    return { status: "in_city", matchedCity: { id: "c2", name: "London" }, liveCities: [] };
  };
  const older = funnel.noteCityFromPoint(6.45, 3.4);
  assertEquals(await funnel.noteCityFromPoint(51.5, -0.12), "London");
  releaseOld();
  await older;
  assertEquals(world.posthog.events, [["registerCity", "London"]]);
});

Deno.test("G-6 the newest point wins over a cached or joined older one", async () => {
  // A cached point asked again while a newer check is in flight.
  {
    const { world, funnel } = await loadFunnel();
    let releaseLondon!: () => void;
    const gate = new Promise<void>((r) => (releaseLondon = r));
    world.launchCity = async (lat: number) => {
      if (lat < 10) return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
      await gate;
      return { status: "in_city", matchedCity: { id: "c2", name: "London" }, liveCities: [] };
    };
    await funnel.noteCityFromPoint(6.45, 3.4);
    const london = funnel.noteCityFromPoint(51.5, -0.12);
    await funnel.noteCityFromPoint(6.45, 3.4);
    releaseLondon();
    assertEquals(await london, "London", "the late answer still resolves to its own city");
    const regs = world.posthog.events.filter((e) => e[0] === "registerCity").map((e) => e[1]);
    assertEquals(regs[regs.length - 1], "Lagos");
  }
  // An in-flight point asked again after a newer one: it is the newest again.
  {
    const { world, funnel } = await loadFunnel();
    const gates = new Map<number, () => void>();
    world.launchCity = (lat: number) =>
      new Promise((resolve) =>
        gates.set(lat, () =>
          resolve({ status: "in_city", matchedCity: { id: String(lat), name: lat < 10 ? "Lagos" : "London" }, liveCities: [] }),
        ),
      );
    const lagos = funnel.noteCityFromPoint(6.45, 3.4);
    const london = funnel.noteCityFromPoint(51.5, -0.12);
    const lagosAgain = funnel.noteCityFromPoint(6.45, 3.4);
    await settle();
    gates.get(51.5)!();
    await london;
    gates.get(6.45)!();
    assertEquals(await Promise.all([lagos, lagosAgain]), ["Lagos", "Lagos"]);
    assertEquals(world.launchCalls.length, 2);
    assertEquals(world.posthog.events, [["registerCity", "Lagos"]]);
  }
});

Deno.test("G-8 an answer that lands after a sign-out registers nothing; the next ask does", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.launchCity = async () => {
    await gate;
    return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  };
  const before = funnel.noteCityFromPoint(6.45, 3.4);
  world.sessionGeneration += 1; // forgetCity: sign-out or account switch
  release();
  assertEquals(await before, "Lagos");
  assertEquals(world.posthog.events, []);
  assertEquals(await funnel.noteCityFromPoint(6.45, 3.4), "Lagos");
  assertEquals(world.posthog.events, [["registerCity", "Lagos"]]);
});

Deno.test("G-7 the cache key is the whole point, to about a kilometre", async () => {
  const { world, funnel } = await loadFunnel();
  world.launchCity = async (_lat: number, lng: number) =>
    lng < 5
      ? { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] }
      : { status: "out_of_city", liveCities: [] };
  assertEquals(await funnel.noteCityFromPoint(6.45, 3.4), "Lagos");
  assertEquals(await funnel.noteCityFromPoint(6.45, 13.4), null, "same latitude, 1,100 km east");
  assertEquals(await funnel.noteCityFromPoint(16.45, 3.4), "Lagos", "same longitude, another latitude is checked");
  assertEquals(world.launchCalls.length, 3);
  const near = await loadFunnel();
  near.world.launchCity = { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  await near.funnel.noteCityFromPoint(6.45, 3.40);
  await near.funnel.noteCityFromPoint(6.45, 3.43);
  assertEquals(near.world.launchCalls.length, 2, "points about 3 km apart are checked separately");
  // An out-of-city answer is remembered too.
  await near.funnel.noteCityFromPoint(6.45, 3.43);
  assertEquals(near.world.launchCalls.length, 2);
});

// ── Activation ─────────────────────────────────────────────────────────────

Deno.test("A-1 a new claim captures `activated` once with its context and sets it once on the person", async () => {
  const { world, funnel } = await loadFunnel();
  funnel.claimActivation("rsvp", { event_id: "e-1" });
  await settle();
  assertEquals(world.rpcCalls, [["claim_explorer_activation", { p_kind: "rsvp" }]]);
  assertEquals(world.posthog.events.length, 1);
  const [name, props] = world.posthog.events[0];
  assertEquals(name, "activated");
  assertEquals(props, { activation_kind: "rsvp", days_since_install: 2, event_id: "e-1" });
  // Sent only as this person, with their own event id and the claim's time;
  // the person properties ride inside the event (never the shared queue).
  assertEquals(world.posthog.props, []);
  const opts = world.captureOptions[0] as {
    uuid: string; timestamp: Date; distinctId: string; setOnce: Record<string, string>;
  };
  assertEquals(opts.uuid, logic.activationEventUuid("u-1"));
  assertEquals(opts.distinctId, "u-1");
  if (!(opts.timestamp instanceof Date)) throw new Error("timestamp must be a Date");
  assertEquals(opts.setOnce, { activated_at: opts.timestamp.toISOString(), activation_kind: "rsvp" });
  // Every context field rides on the event.
  const other = await loadFunnel();
  other.funnel.claimActivation("reservation", { card_id: "c-1", brand_id: "b-1", venue_id: "v-1" });
  await settle();
  assertEquals(other.world.posthog.events[0][1], {
    activation_kind: "reservation", days_since_install: 2, card_id: "c-1", brand_id: "b-1", venue_id: "v-1",
  });
});

Deno.test("A-1b a sign-out or account switch while the server answers sends nothing", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.rpcResult = async () => {
    await gate;
    return { data: { claimed: true, days_since_install: 1 }, error: null };
  };
  funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  world.sessionGeneration += 1; // forgetCity
  release();
  await settle();
  assertEquals(world.rpcCalls.length, 1);
  assertEquals(world.posthog.events, []);
  assertEquals(world.posthog.props, []);
  // A sign-out before the action's session read is caught too.
  const early = await loadFunnel();
  early.funnel.claimActivation("save", { card_id: "c1" });
  early.world.sessionGeneration += 1;
  await settle();
  assertEquals(early.world.posthog.events, []);
});

Deno.test("A-1c the person signed in when the server answers is someone else: nothing is sent", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.rpcResult = async () => {
    await gate;
    return { data: { claimed: true, days_since_install: 1 }, error: null };
  };
  funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  world.userId = "u-2"; // B signed in before the session was bumped
  release();
  await settle();
  assertEquals(world.posthog.events, []);
  // The claim is the server's now: a later try answers already_activated and
  // sends nothing (never replayed for anyone else).
  world.userId = "u-1";
  world.rpcResult = { data: { claimed: false, reason: "already_activated" }, error: null };
  funnel.claimActivation("save", { card_id: "c2" });
  await settle();
  assertEquals(world.posthog.events, []);
});

Deno.test("G-9 a lookup started before a sign-out still registers for the person who asks again during it", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.launchCity = async () => {
    await gate;
    return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] };
  };
  const forA = funnel.noteCityFromPoint(6.45, 3.4);
  world.sessionGeneration += 1; // A signs out; B is on the same point
  const forB = funnel.noteCityFromPoint(6.45, 3.4);
  release();
  assertEquals(await Promise.all([forA, forB]), ["Lagos", "Lagos"]);
  assertEquals(world.posthog.events, [["registerCity", "Lagos"]], "registered once, for B");
  assertEquals(world.launchCalls.length, 1);
});

Deno.test("A-2 two quick saves make one server call and at most one event; later saves make none", async () => {
  const { world, funnel } = await loadFunnel();
  funnel.claimActivation("save", { card_id: "c1" });
  funnel.claimActivation("save", { card_id: "c2" });
  await settle();
  funnel.claimActivation("ticket", { event_id: "e1" });
  await settle();
  assertEquals(world.rpcCalls.length, 1);
  assertEquals(world.posthog.events.length, 1);
});

Deno.test("A-3 already activated or outside the window: no event, and no second call this session", async () => {
  for (const reason of ["already_activated", "outside_window", "no_profile"]) {
    const { world, funnel } = await loadFunnel();
    world.rpcResult = { data: { claimed: false, reason }, error: null };
    funnel.claimActivation("save");
    await settle();
    funnel.claimActivation("save");
    await settle();
    assertEquals(world.rpcCalls.length, 1, reason);
    assertEquals(world.posthog.events, [], reason);
  }
});

Deno.test("A-4 a server error leaves the next action to try again (offline, function not yet applied)", async () => {
  const { world, funnel } = await loadFunnel();
  world.rpcResult = { data: null, error: { code: "PGRST202", message: "not found" } };
  funnel.claimActivation("save");
  await settle();
  assertEquals(world.posthog.events, []);
  world.rpcResult = { data: { claimed: true, days_since_install: 0 }, error: null };
  funnel.claimActivation("save");
  await settle();
  assertEquals(world.rpcCalls.length, 2);
  assertEquals(world.posthog.events.length, 1);
  // A throwing call is swallowed too, and the next action tries again.
  const t = await loadFunnel();
  t.world.rpcResult = () => {
    throw new Error("network");
  };
  t.funnel.claimActivation("save");
  await settle();
  assertEquals(t.world.posthog.events, []);
  t.world.rpcResult = { data: { claimed: true, days_since_install: 1 }, error: null };
  t.funnel.claimActivation("save");
  await settle();
  assertEquals(t.world.rpcCalls.length, 2, "a thrown call does not settle the person");
  assertEquals(t.world.posthog.events.length, 1);
});

Deno.test("A-4b an answer that is not a clear claim sends no `activated`", async () => {
  for (const data of [null, { claimed: "true" }, { claimed: 1 }, {}]) {
    const { world, funnel } = await loadFunnel();
    world.rpcResult = { data, error: null };
    funnel.claimActivation("save");
    await settle();
    assertEquals(world.posthog.events, [], JSON.stringify(data));
  }
});

Deno.test("A-5 analytics off or signed out: no server call at all", async () => {
  const off = await loadFunnel({ optedOut: true });
  off.funnel.claimActivation("save");
  await settle();
  assertEquals(off.world.rpcCalls, []);
  const out = await loadFunnel({ userId: null });
  out.funnel.claimActivation("save");
  await settle();
  assertEquals(out.world.rpcCalls, []);
});

Deno.test("A-6 each person gets their own answer (an account switch on one phone)", async () => {
  const { world, funnel } = await loadFunnel();
  world.rpcResult = { data: { claimed: false, reason: "already_activated" }, error: null };
  funnel.claimActivation("save");
  await settle();
  world.userId = "u-2";
  world.rpcResult = { data: { claimed: true, days_since_install: 1 }, error: null };
  funnel.claimActivation("save");
  await settle();
  assertEquals(world.rpcCalls.length, 2);
  assertEquals(world.posthog.events.length, 1);
});

// ── appsFlyerService wiring ────────────────────────────────────────────────

async function loadAppsFlyer(optedOut = false) {
  const g = globalThis as Record<string, unknown>;
  g.__AF4912_INSTALL_NOTES = [];
  g.__AF4912_LINK_CITIES = [];
  const rpcNames: string[] = [];
  const db = {
    rpc: async (name: string) => {
      rpcNames.push(name);
      return { error: null };
    },
    from: () => ({
      upsert: () => ({ then: (f: (r: unknown) => void) => f({ error: null }) }),
      update: () => ({ eq: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }) }),
    }),
    auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "a@b.co" } } }) },
  };
  const asyncStore = { default: { getItem: async () => null, setItem: async () => {} } };
  const journey = await loadWithFakes("src/services/peopleJourneyService.ts", {
    "./sessionUser": { getSessionUser: async () => ({ data: { user: { id: "u-1", email: "a@b.co" } } }) },
    "./supabase": { supabase: db },
    "@react-native-async-storage/async-storage": asyncStore,
  });
  let initOk: ((r: unknown) => void) | null = null;
  let conversionCb: ((r: unknown) => void) | null = null;
  let deepLinkCb: ((r: unknown) => void) | null = null;
  const appsFlyer = {
    initSdk: (_c: unknown, ok: (r: unknown) => void) => {
      initOk = ok;
    },
    onDeepLink: (cb: (r: unknown) => void) => {
      deepLinkCb = cb;
      return () => {};
    },
    onInstallConversionData: (cb: (r: unknown) => void) => {
      conversionCb = cb;
      return () => {};
    },
    setOneLinkCustomDomains: () => {},
    performOnDeepLinking: () => {},
    startSdk: () => {},
    setCustomerUserId: () => {},
    logEvent: () => {},
    anonymizeUser: () => {},
    setUserEmails: (_o: unknown, ok: (r: unknown) => void) => ok({}),
    updateServerUninstallToken: () => {},
    getAppsFlyerUID: (cb: (e: unknown, uid: string) => void) => cb(null, "af-uid"),
  };
  const svc = await loadWithFakes("src/services/appsFlyerService.ts", {
    "react-native-appsflyer": { default: appsFlyer },
    "expo-constants": {
      default: { expoConfig: { extra: { EXPO_PUBLIC_APPSFLYER_DEV_KEY: "k", EXPO_PUBLIC_APPSFLYER_IOS_APP_ID: "1", EXPO_PUBLIC_APPSFLYER_ANDROID_APP_ID: "a" } } },
    },
    "react-native": { Platform: { OS: "ios" } },
    "./sessionUser": { getSessionUser: async () => ({ data: { user: { id: "u-1", email: "a@b.co" } } }) },
    "./supabase": { supabase: db },
    "./oneLinkResolver": resolver,
    "./nativeAdAttributionService": { captureNativeOneLinkAttribution: async () => {} },
    "./peopleJourneyService": journey,
    "../store/appStore": { useAppStore: { getState: () => ({ analyticsOptOut: optedOut }), subscribe: () => () => {} } },
    "@react-native-async-storage/async-storage": asyncStore,
    "./oneSignalService": { onPushSubscriptionToken: () => {} },
  });
  const sunk: unknown[] = [];
  svc.initializeAppsFlyer();
  initOk?.({});
  svc.subscribeOneLinkDeepLink((dest: unknown) => sunk.push(dest));
  return { svc, conversionCb: () => conversionCb, deepLinkCb: () => deepLinkCb, sunk, rpcNames, g };
}

Deno.test("W-1 the install conversion goes to PostHog's funnel module and still to the server", async () => {
  const af = await loadAppsFlyer();
  const payload = { af_status: "Non-organic", media_source: "Facebook Ads" };
  af.conversionCb()?.({ type: "onInstallConversionDataLoaded", data: payload });
  await flush();
  assertEquals(af.g.__AF4912_INSTALL_NOTES, [[payload]]);
  af.svc.setAppsFlyerUserId("u-1");
  af.svc.registerAppsFlyerDevice("u-1");
  await new Promise((r) => setTimeout(r, 20));
  await flush(20);
  assertEquals(af.rpcNames.includes("record_install_attribution"), true, "the server still gets it");
});

Deno.test("W-2 analytics off or a failure callback: the funnel module is not told", async () => {
  const off = await loadAppsFlyer(true);
  off.conversionCb()?.({ type: "onInstallConversionDataLoaded", data: { af_status: "Organic" } });
  assertEquals(off.g.__AF4912_INSTALL_NOTES, []);
  const on = await loadAppsFlyer();
  on.conversionCb()?.({ type: "onInstallConversionFailure", data: { af_status: "Organic" } });
  assertEquals(on.g.__AF4912_INSTALL_NOTES, []);
});

Deno.test("W-3 a FOUND city link is held for onboarding and reaches the sink; NOT_FOUND does nothing", async () => {
  const af = await loadAppsFlyer();
  af.deepLinkCb()?.({ deepLinkStatus: "FOUND", isDeferred: true, data: { deep_link_value: "city", deep_link_sub1: "Lagos", link: "https://go.usemingla.com/a" } });
  af.deepLinkCb()?.({ deepLinkStatus: "NOT_FOUND", data: { deep_link_value: "city", deep_link_sub1: "raleigh", link: "https://go.usemingla.com/b" } });
  af.deepLinkCb()?.({ deepLinkStatus: "FOUND", data: { deep_link_value: "city", deep_link_sub1: "../x", link: "https://go.usemingla.com/c" } });
  // A direct open by an installed app is held for onboarding but is not the install's link.
  af.deepLinkCb()?.({ deepLinkStatus: "FOUND", isDeferred: false, data: { deep_link_value: "city", deep_link_sub1: "raleigh", link: "https://go.usemingla.com/d" } });
  assertEquals(af.g.__AF4912_LINK_CITIES, [["lagos", true], ["raleigh", false]]);
  assertEquals(af.sunk, [{ kind: "city", citySlug: "lagos" }, { kind: "city", citySlug: "raleigh" }]);
});

Deno.test("A-1d a sign-out while the session is read: no claim is made (it would use up whoever is signed in now)", async () => {
  const { world, funnel } = await loadFunnel();
  let reads = 0;
  world.onGetSession = () => {
    reads += 1;
    world.sessionGeneration += 1; // A signs out, B signs in, while this runs
    world.userId = "u-2";
  };
  funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  assertEquals(reads, 1);
  assertEquals(world.rpcCalls.length, 0);
  assertEquals(world.posthog.events, []);
});
Deno.test("PR-B9 a joined lookup does not register for a person who arrived after the asker (second sign-out mid-wait)", async () => {
  const { world, funnel } = await loadFunnel();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  world.launchCity = async () => { await gate; return { status: "in_city", matchedCity: { id: "c1", name: "Lagos" }, liveCities: [] }; };
  const forA = funnel.noteCityFromPoint(6.45, 3.4);
  world.sessionGeneration += 1; // A signs out
  const forB = funnel.noteCityFromPoint(6.45, 3.4); // B joins
  world.sessionGeneration += 1; // B signs out; C signs in
  release();
  await Promise.all([forA, forB]);
  assertEquals(world.posthog.events, [], "neither A's nor B's answer is C's city");
});

Deno.test("PR-B11 a joined lookup that is no longer the newest point registers nothing", async () => {
  const { world, funnel } = await loadFunnel();
  const gates = new Map<number, () => void>();
  world.launchCity = (lat: number) => new Promise((resolve) => gates.set(lat, () =>
    resolve({ status: "in_city", matchedCity: { id: lat < 10 ? "c1" : "c2", name: lat < 10 ? "Lagos" : "London" }, liveCities: [] })));
  const forA = funnel.noteCityFromPoint(6.45, 3.4);
  world.sessionGeneration += 1; // A signs out
  const forB = funnel.noteCityFromPoint(6.45, 3.4); // B joins Lagos
  const newer = funnel.noteCityFromPoint(51.5, -0.12); // B moves: London is newest
  await settle();
  gates.get(51.5)!();
  await newer;
  gates.get(6.45)!();
  await Promise.all([forA, forB]);
  const regs = world.posthog.events.filter((e) => e[0] === "registerCity").map((e) => e[1]);
  assertEquals(regs, ["London"], "the stale joined answer never overwrites the newest city");
});

Deno.test("A-1e a claim bound to the session its person acted in: nothing for a later session or another person", async () => {
  // A sign-out came while the caller awaited its own server call.
  const stale = await loadFunnel();
  const taken = stale.funnel.activationSession("u-1");
  stale.world.sessionGeneration += 1;
  stale.funnel.claimActivation("save", { card_id: "c1" }, taken);
  await settle();
  assertEquals(stale.world.rpcCalls.length, 0);
  // Another person is signed in, in the same session (no cleanup seen yet).
  const other = await loadFunnel();
  const forA = other.funnel.activationSession("u-1");
  other.world.userId = "u-2";
  other.funnel.claimActivation("save", { card_id: "c1" }, forA);
  await settle();
  assertEquals(other.world.rpcCalls.length, 0);
  // Still the same person and session: claimed and sent.
  const same = await loadFunnel();
  same.funnel.claimActivation("save", { card_id: "c1" }, same.funnel.activationSession("u-1"));
  await settle();
  assertEquals(same.world.rpcCalls.length, 1);
  assertEquals(same.world.posthog.events.filter((e) => e[0] === "activated").length, 1);
});

Deno.test("L-9 a city link that matches nothing is reported only while the same person is signed in", async () => {
  const { world, funnel } = await loadFunnel();
  world.cities = { data: [], error: null };
  assertEquals(await funnel.fetchLinkCity("paris", () => false), null);
  assertEquals(world.posthog.events, [], "someone else signed in during the lookup");
  assertEquals(await funnel.fetchLinkCity("paris", () => true), null);
  assertEquals(world.posthog.events, [["link_city_unmatched", { link_slug: "paris", reason: "no_match" }]]);
});

Deno.test("A-1f a sign-out during the last session read sends nothing (cleanup runs before Supabase signs out)", async () => {
  const { world, funnel } = await loadFunnel();
  let reads = 0;
  world.onGetSession = () => {
    reads += 1;
    if (reads === 2) world.sessionGeneration += 1; // the read still names u-1
  };
  funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  assertEquals(reads, 2);
  assertEquals(world.rpcCalls.length, 1, "the server claimed");
  assertEquals(world.posthog.events, [], "but nothing is sent for the person who left");
});

Deno.test("A-1g the session is taken for the person given, else whoever is signed in, else none", async () => {
  const { world, funnel } = await loadFunnel();
  world.sessionGeneration = 3;
  assertEquals(funnel.activationSession("u-9"), { userId: "u-9", generation: 3 });
  assertEquals(funnel.activationSession(), { userId: "u-1", generation: 3 });
  world.userId = null;
  assertEquals(funnel.activationSession(), null);
  assertEquals(funnel.activationSession(""), null);
});

Deno.test("A-1h the claim is made with the validated person's own token, and not without one", async () => {
  const { world, funnel } = await loadFunnel();
  funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  assertEquals(world.rpcHeaders, [{ Authorization: "Bearer tok-u-1" }]);
  // A session with no token: no claim (the client would pick its own).
  const bare = await loadFunnel();
  bare.world.noToken = true;
  bare.funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  assertEquals(bare.world.rpcCalls.length, 0);
  // And it is not settled: a later try with a token claims.
  bare.world.noToken = false;
  bare.funnel.claimActivation("save", { card_id: "c1" });
  await settle();
  assertEquals(bare.world.rpcCalls.length, 1);
});
