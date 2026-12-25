/**
 * #5022 — the Loyalty row in Blast › Overview: after Referrals when the brand has
 * a card, and nothing at all when loyalty is off, unavailable, slow or missing.
 * FAILS ON REVERT: draw the row without an answer, or let its call hold up or
 * break the rest of the page -> red.
 *
 * Run: npx jest --config jest.issue3872promote.web.render.cjs --ci --maxWorkers=2
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

interface Found {
  type: unknown;
  props: Record<string, unknown>;
  children: (Found | string)[];
}
interface Renderer {
  root: { findAll: (match: (node: Found) => boolean) => Found[] };
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const mockRpc = jest.fn();
const mockPush = jest.fn();
let mockWide = false;
const mockAuth: { isAuthReady: boolean; user: object | null } = { isAuthReady: true, user: { id: "host" } };
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));
jest.mock("expo-blur", () => ({ BlurView: ({ children }: { children?: React.ReactNode }) => children ?? null }));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  useFocusEffect: () => undefined,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("react-native-reanimated", () => ({ useReducedMotion: () => true }));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("../../programs/ProgramSheet", () => ({ ProgramSheet: () => null }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: mockWide, isWeb: true, width: mockWide ? 1440 : 390, isShort: false }),
}));
jest.mock("../../../services/promotionOverviewService", () => ({
  fetchPromotionOverview: async () =>
    jest.requireActual("../../../services/promotionOverview").mapPromotionOverview({
      ok: true, listings: [], listing: null, currency: "USD", sold_minor: 0, tickets: 0, clicks: 0, spent_minor: 0,
      campaigns: { sent: 0, last_sent_at: null }, ads: { live: 0, draft: 0, needs_setup: false },
      creators: { gigs_live: 0, interested: 0, hired: 0, paid: 0 }, referrals: { offers_live: 0, promoters: 0 },
    }),
  PromotionOverviewError: class extends Error {},
}));

import { BlastPromotionOverview } from "../BlastPromotionOverview";

const card = (change: (card: any) => void = () => undefined): unknown => {
  const answer = JSON.parse(JSON.stringify(examples.answers.loyalty_host_card));
  change(answer.card);
  return { data: answer, error: null };
};
let screen: Renderer | undefined;
beforeEach(() => {
  mockWide = false;
  mockAuth.isAuthReady = true;
  mockPush.mockReset();
  mockRpc.mockReset();
});
async function open(): Promise<string[]> {
  await act(async () => {
    screen = TestRenderer.create(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BlastPromotionOverview brandId="b1" brandName="Lantern Room" initialListing={null} onNewCampaign={jest.fn()} />
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 5));
    });
  }
  return screen!.root
    .findAll((node) => typeof node.type === "string")
    .flatMap((node) => node.children.filter((child): child is string => typeof child === "string"))
    .filter((text) => /^(Campaigns|Ads|Creators|Referrals|Loyalty|Your card|Not started|\d+ people)/.test(text));
}

it.each([false, true])("sits after Referrals and opens the card (desktop: %s)", async (wide) => {
  mockWide = wide;
  mockRpc.mockResolvedValue(card());
  expect(await open()).toEqual(["Campaigns", "Ads", "Creators", "Referrals", "Loyalty", "210 people · 9 rewards owed"]);
  const [row] = screen!.root.findAll(
    (node) => typeof node.type === "string" && /^Loyalty/.test(String(node.props["aria-label"] ?? "")) && !!node.props.onClick,
  );
  await act(async () =>
    (row.props.onClick as (event: unknown) => void)({ nativeEvent: {}, altKey: false, preventDefault: () => undefined, stopPropagation: () => undefined, isDefaultPrevented: () => false }),
  );
  expect(mockPush).toHaveBeenCalledWith("/brand/b1/loyalty");
});

it("says what's next before anyone collects", async () => {
  mockRpc.mockResolvedValue(card((c) => { c.programs = []; }));
  expect(await open()).toContain("Your card for regulars");
});

it.each<[string, () => unknown]>([
  ["off", async () => ({ data: { ok: false, code: "off", message: "Off" }, error: null })],
  ["not available", async () => ({ data: { ok: false, code: "not_available", message: "No" }, error: null })],
  ["missing from the database", async () => ({ data: null, error: { code: "PGRST202", message: "not found" } })],
  ["hanging", () => new Promise(() => undefined)],
  ["throwing", () => { throw new Error("down"); }],
])("shows nothing and leaves the page alone when loyalty is %s", async (_how, call) => {
  mockRpc.mockImplementation(call);
  expect(await open()).toEqual(["Campaigns", "Ads", "Creators", "Referrals"]);
});

it("waits for sign-in before asking, so an early refusal can't hide the card", async () => {
  mockAuth.isAuthReady = false;
  mockRpc.mockResolvedValue(card());
  expect(await open()).toEqual(["Campaigns", "Ads", "Creators", "Referrals"]);
  expect(mockRpc).not.toHaveBeenCalled();
  mockAuth.isAuthReady = true;
  expect(await open()).toContain("Loyalty");
});

it("the loyalty line wraps on a narrow phone, and no other row changes", async () => {
  mockRpc.mockResolvedValue(card());
  await open();
  const cut = (text: string): boolean =>
    screen!.root.findAll((node) => typeof node.type === "string" && node.children[0] === text && /line-clamp|WebkitLineClamp|textOverflow|r-WebkitLineClamp/i.test(JSON.stringify(node.props))).length > 0;
  expect(cut("210 people · 9 rewards owed")).toBe(false);
  expect(cut("Hire creators to make videos")).toBe(true);
});
