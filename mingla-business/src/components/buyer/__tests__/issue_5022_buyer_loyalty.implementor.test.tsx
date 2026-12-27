// MINGLA-INVARIANT: I-5022-BUYER-LINE-NEVER-IN-THE-WAY | issue #5022 | on buyer web the loyalty line loads only once the browser is idle, works without a session, and draws nothing (never an error, never a wait) unless the event counts.
/**
 * #5022 — "Counts toward your loyalty card" on buyer pages and confirmations.
 * FAILS ON REVERT: ask before the page is idle, wait on a timer, go on after the page is gone, draw for an event that doesn't
 * count, print the server's own line, or show a group's line to one person ->
 * red.
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

interface Found {
  type: unknown;
  children: unknown[];
}
interface Renderer {
  root: { findAll: (match: (node: Found) => boolean) => Found[] };
  toJSON: () => unknown;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockPlatform = { OS: "web" };
jest.mock("react-native", () => ({
  Platform: mockPlatform,
  StyleSheet: { create: (styles: unknown) => styles },
  Text: "Text",
  View: "View",
}));
const mockRpc = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

const { default: BuyerLoyaltyLine } = require("../BuyerLoyaltyLine");
const { buyerLoyaltyDeal, placesInReceipt } = require("../buyerLoyaltyWords");

const good = (): any => JSON.parse(JSON.stringify((examples as any).answers.loyalty_offer));
const colors = { card: "#111", border: "#222", text: "#fff", textSoft: "#ccc" };

let screen: Renderer | undefined;
beforeEach(() => {
  mockPlatform.OS = "web";
  (globalThis as any).requestAnimationFrame = (run: () => void) => setTimeout(run, 0);
  (globalThis as any).cancelAnimationFrame = (id: number) => clearTimeout(id);
  mockRpc.mockReset().mockResolvedValue({ data: good(), error: null });
});
afterEach(() => {
  void act(() => screen?.unmount());
  screen = undefined;
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 5));
    });
  }
};
async function show(props: object = {}): Promise<Renderer> {
  await act(async () => {
    screen = TestRenderer.create(
      <BuyerLoyaltyLine brandId="b1" eventId="e1" colors={colors} {...props} />,
    );
  });
  return screen as Renderer;
}
async function showSettled(props: object = {}): Promise<Renderer> {
  const shown = await show(props);
  await settle();
  return shown;
}
const words = (shown: Renderer): string =>
  shown.root
    .findAll((node) => node.type === "Text")
    .map((node) => node.children.join(""))
    .join(" | ");

it("does nothing in the native apps or without a host", async () => {
  expect((await showSettled({ brandId: null })).toJSON()).toBeNull();
  mockPlatform.OS = "ios";
  expect((await showSettled()).toJSON()).toBeNull();
  expect(mockRpc).not.toHaveBeenCalled();
});

describe("a page shows the line through BuyerLoyalty, which", () => {
  const page = globalThis as any;
  const Late: React.ComponentType<object> = require("../../scanner/loyalty/DoorLoyalty").BuyerLoyalty;
  let idle: Map<number, () => void>;
  let load: jest.Mock;
  const browserWithIdle = (): void => {
    page.requestIdleCallback = (run: () => void) => idle.set(idle.size + 1, run).size;
    page.cancelIdleCallback = (id: number) => idle.delete(id);
  };
  const open = async (): Promise<void> => {
    await act(async () => {
      screen = TestRenderer.create(
        <>
          {"the page"}
          <Late {...{ brandId: "b1", eventId: "e1", colors, load }} />
        </>,
      );
    });
  };
  beforeEach(() => {
    idle = new Map();
    load = jest.fn(async () => ({ default: BuyerLoyaltyLine }));
  });
  afterEach(() => {
    jest.useRealTimers();
    delete page.requestIdleCallback;
    delete page.cancelIdleCallback;
  });

  it("fetches, and asks, only once the browser is idle", async () => {
    browserWithIdle();
    await open();
    await settle();
    expect(load).not.toHaveBeenCalled();
    expect(screen!.toJSON()).toBe("the page");
    idle.forEach((run) => run());
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(mockRpc.mock.calls).toEqual([["loyalty_offer", { p_brand_id: "b1", p_event_id: "e1" }]]);
    expect(words(screen!)).toContain("Counts toward your loyalty card");
  });

  it("keeps no timer where the browser can't say it is idle, so a page dropped without unmounting leaves nothing waiting", async () => {
    jest.useFakeTimers();
    mockRpc.mockResolvedValue({ data: { ok: true, offer: null }, error: null });
    await open();
    jest.advanceTimersByTime(0); // React's own, due at once.
    expect(jest.getTimerCount()).toBe(0);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("shows the line there too", async () => {
    await open();
    await settle();
    expect(words(screen!)).toContain("Counts toward your loyalty card");
  });

  it("fetches nothing after the page is gone", async () => {
    browserWithIdle();
    await open();
    const late = [...idle.values()];
    expect(late).toHaveLength(1);
    await act(() => screen!.unmount());
    expect(idle.size).toBe(0);
    late.forEach((run) => run()); // Even one the browser had already begun.
    await settle();
    expect(load).not.toHaveBeenCalled();
  });

  it("sets nothing when its code arrives after the page is gone", async () => {
    const taken = jest.fn(() => BuyerLoyaltyLine);
    let arrive: (found: unknown) => void = () => undefined;
    load.mockReturnValue(new Promise((done) => (arrive = done)));
    await open();
    expect(load).toHaveBeenCalledTimes(1);
    await act(() => screen!.unmount());
    arrive(Object.defineProperty({}, "default", { get: taken }));
    await settle();
    expect(taken).not.toHaveBeenCalled();
  });

  it("leaves the page whole when its code can't load", async () => {
    load.mockRejectedValue(new Error("Loading module failed"));
    await open();
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen!.toJSON()).toBe("the page");
  });

  it.each([
    "app/checkout/[eventId]/confirm.tsx",
    "app/checkout-experience/[experienceEventId]/confirm.tsx",
    "app/exp/[brandSlug]/[experienceSlug].tsx",
    "src/components/brand/PublicBrandPage.tsx",
    "src/components/event/PublicEventPage.tsx",
  ])("is the only way %s loads it", (file) => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../../..", file), "utf8");
    expect(source).toMatch(/\nconst loadLoyaltyLine = \(\) => import\("[^"]*\/buyer\/BuyerLoyaltyLine"\);\n/);
    expect(source.match(/<BuyerLoyalty\n\s*load=\{loadLoyaltyLine\}\n/g)).not.toBeNull();
    // Named where it is made and where it is handed over, and called nowhere.
    expect(source.match(/loadLoyaltyLine/g)).toHaveLength(1 + source.match(/<BuyerLoyalty\n/g)!.length);
    expect(source).not.toContain("requestIdleCallback");
  });
});

it("says the deal from its own numbers, never the server's own line", async () => {
  const answer = good();
  answer.offer.line = "SERVER WORDS";
  mockRpc.mockResolvedValue({ data: answer, error: null });
  const shown = words(await showSettled());
  expect(shown).toContain(buyerLoyaltyDeal(answer.offer));
  expect(shown).not.toContain("SERVER WORDS");
});

it.each<[string, () => Promise<unknown>]>([
  ["an event that doesn't count", async () => ({ data: { ...good(), offer: { ...good().offer, counts: false } }, error: null })],
  ["no offer", async () => ({ data: { ok: true, offer: null }, error: null })],
  ["a refusal", async () => ({ data: { ok: false, code: "off", message: "SERVER WORDS" }, error: null })],
  ["a database without the call", async () => ({ data: null, error: { code: "PGRST202", message: "x" } })],
  ["an empty answer", async () => ({ data: null, error: null })],
  ["no connection", async () => Promise.reject(new Error("Failed to fetch"))],
])("draws nothing for %s", async (_why, answer) => {
  mockRpc.mockImplementation(answer);
  const shown = await showSettled();
  expect(mockRpc).toHaveBeenCalledTimes(1);
  expect(shown.toJSON()).toBeNull();
});

// FAILS ON REVERT: say the event earns something, call a reward ready from anything but the state, or drop the line.
describe.each([
  [true, "Counts toward your loyalty card"],
  [false, "You have a reward with Lantern Room"],
])("a guest with a reward already, where counts is %s", (counts, title) => {
  const say = async (mine: object, props: object = {}): Promise<string> => {
    const answer = good();
    Object.assign(answer.offer, { counts, programs: counts ? answer.offer.programs : [], line: "SERVER WORDS" });
    Object.assign(answer.offer.mine, { line: "SERVER WORDS", ...mine });
    mockRpc.mockResolvedValue({ data: answer, error: null });
    return words(await showSettled(props)).replace(/\u00a0/g, " ");
  };
  const year = new Date().getFullYear();
  it.each<[object, string]>([
    [{ state: "ready" }, "A free cocktail | Ready to use"],
    [{ state: "held" }, "You’re using a reward"],
    [{ state: "not_today", reason: "blackout", nextOn: `${year}-05-03` }, "A free cocktail | You can use it from May 3"],
    [{ state: "not_today", reason: "blackout", nextOn: `${year + 1}-05-03` }, `A free cocktail | You can use it from May 3, ${year + 1}`],
    [{ state: "not_today", reason: "blackout", nextOn: null }, "A free cocktail | Can’t be used today"],
    [{ state: "not_today", reason: "clock_stopped", nextOn: null }, "A free cocktail | This host is paused"],
  ])("%j", async (mine, says) => {
    expect(await say(mine)).toBe(`${title} | ${says}`);
  });
  it("after buying, there is a visit to keep only where the event adds one", async () => {
    const said = await say({ state: "ready" }, { confirmed: { people: 2 } });
    expect(said.includes("keep this visit") && said.includes("earn too")).toBe(counts);
    expect(said.startsWith(title)).toBe(true);
  });
});

it("tells one buyer to keep the visit, and a group to pass the tickets on", async () => {
  const one = words(await showSettled({ confirmed: { people: 1 } }));
  expect(one).toContain("Get the app to keep this visit.");
  expect(one).not.toContain("Send your friends");
  void act(() => screen?.unmount());
  const group = words(await showSettled({ confirmed: { people: 3 } }));
  expect(group).toContain("Get the app to keep this visit.");
  expect(group).toContain("Send your friends their tickets so they earn too.");
});

it("counts people, not add-ons, and nobody for a missing receipt", () => {
  expect(placesInReceipt({ lines: [{ qty: 2 }, { qty: 5, addOn: true }, { qty: 1 }] })).toBe(3);
  expect(placesInReceipt(null)).toBe(0);
});

it("gives a points deal its nearest reward", () => {
  const offer = good().offer;
  offer.programs = [
    {
      ...offer.programs[0],
      kind: "points",
      visitsNeeded: null,
      rewards: [
        { ...offer.programs[0].rewards[0], title: "A table", price: 5000 },
        { ...offer.programs[0].rewards[0], title: "$10 off", price: 1200 },
      ],
    },
  ];
  expect(buyerLoyaltyDeal(offer)).toBe("$10 off at 1,200\u00a0points");
});
