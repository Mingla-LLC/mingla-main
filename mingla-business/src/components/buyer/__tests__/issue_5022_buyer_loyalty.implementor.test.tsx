// MINGLA-INVARIANT: I-5022-BUYER-LINE-NEVER-IN-THE-WAY | issue #5022 | on buyer web the loyalty line loads only once the browser is idle, works without a session, and draws nothing (never an error, never a wait) unless the event counts.
/**
 * #5022 — "Counts toward your loyalty card" on buyer pages and confirmations.
 * FAILS ON REVERT: ask before the page is idle, draw for an event that doesn't
 * count, print the server's own line, or show a group's line to one person ->
 * red.
 */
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

const { BuyerLoyaltySlot, placesInReceipt } = require("../BuyerLoyaltySlot");
const { buyerLoyaltyDeal } = require("../buyerLoyaltyWords");

const good = (): any => JSON.parse(JSON.stringify((examples as any).answers.loyalty_offer));
const colors = { card: "#111", border: "#222", text: "#fff", textSoft: "#ccc" };

let idle: (() => void)[];
let screen: Renderer | undefined;
beforeEach(() => {
  idle = [];
  mockPlatform.OS = "web";
  (globalThis as any).requestIdleCallback = (run: () => void) => idle.push(run);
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
      <BuyerLoyaltySlot brandId="b1" eventId="e1" colors={colors} {...props} />,
    );
  });
  return screen as Renderer;
}
async function showIdle(props: object = {}): Promise<Renderer> {
  const shown = await show(props);
  idle.forEach((run) => run());
  await settle();
  return shown;
}
const words = (shown: Renderer): string =>
  shown.root
    .findAll((node) => node.type === "Text")
    .map((node) => node.children.join(""))
    .join(" | ");

it("asks nothing and draws nothing until the browser is idle", async () => {
  const shown = await show();
  await settle();
  expect(mockRpc).not.toHaveBeenCalled();
  expect(shown.toJSON()).toBeNull();
  idle.forEach((run) => run());
  await settle();
  expect(mockRpc).toHaveBeenCalledTimes(1);
  expect(mockRpc).toHaveBeenCalledWith("loyalty_offer", { p_brand_id: "b1", p_event_id: "e1" });
  expect(words(shown)).toContain("Counts toward your loyalty card");
});

it("says the deal from its own numbers, never the server's own line", async () => {
  const answer = good();
  answer.offer.line = "SERVER WORDS";
  mockRpc.mockResolvedValue({ data: answer, error: null });
  const shown = words(await showIdle());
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
  const shown = await showIdle();
  expect(mockRpc).toHaveBeenCalledTimes(1);
  expect(shown.toJSON()).toBeNull();
});

it("tells one buyer to keep the visit, and a group to pass the tickets on", async () => {
  const one = words(await showIdle({ confirmed: { people: 1 } }));
  expect(one).toContain("Get the app to keep this visit.");
  expect(one).not.toContain("Send your friends");
  void act(() => screen?.unmount());
  const group = words(await showIdle({ confirmed: { people: 3 } }));
  expect(group).toContain("Get the app to keep this visit.");
  expect(group).toContain("Send your friends their tickets so they earn too.");
});

it("counts people, not add-ons, and nobody for a missing receipt", () => {
  expect(placesInReceipt({ lines: [{ qty: 2 }, { qty: 5, addOn: true }, { qty: 1 }] })).toBe(3);
  expect(placesInReceipt(null)).toBe(0);
});

it("does nothing in the native apps or without a host", async () => {
  await showIdle({ brandId: null });
  mockPlatform.OS = "ios";
  await showIdle();
  expect(mockRpc).not.toHaveBeenCalled();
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
