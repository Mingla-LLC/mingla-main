/**
 * #4931: a dispute alert opens the dispute's one conversation with Mingla. The server finds or makes it
 * (issue_4931_dispute_tickets.implementor.pg17.test.sql); this screen only goes there.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const params: { disputeId?: string } = {};
const went: string[] = [];
const mockRpc = jest.fn();
let mockHistory = true;
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => params,
  useRouter: () => ({
    canGoBack: () => mockHistory,
    back: () => went.push("back"),
    replace: (to: string) => went.push(to),
  }),
  Redirect: ({ href }: { href: string }) => { went.push(href); return null; },
}));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: "IconChrome" }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));

/* eslint-disable @typescript-eslint/no-require-imports */
const { create, act } = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { root: { findAll: (p: (n: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] }; unmount: () => void };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const Route = (require("../../../../app/support/dispute/[disputeId]") as { default: React.ComponentType }).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const TICKET = "11111111-1111-4111-8111-111111111111";
let tree: ReturnType<typeof create>;
let client: QueryClient;
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)); });
const open = async (id?: string) => {
  params.disputeId = id;
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  await act(async () => { tree = create(<QueryClientProvider client={client}><Route /></QueryClientProvider>); });
  await settle();
};
const back = () => tree.root.findAll((n) => n.props.testID === "dispute-conversation-back" && typeof n.props.onPress === "function")[0];
const goBack = () => act(async () => { (back().props.onPress as () => void)(); });
const retry = () => tree.root.findAll((n) => n.props.testID === "dispute-conversation-retry" && typeof n.props.onPress === "function")[0];

beforeEach(() => { went.length = 0; mockRpc.mockReset(); });
afterEach(async () => { await act(async () => { tree.unmount(); }); client.clear(); });

test("it asks for this dispute's conversation and goes there", async () => {
  mockRpc.mockResolvedValue({ data: TICKET, error: null });
  await open("dp_1");
  expect(mockRpc.mock.calls).toEqual([["dispute_ticket_open_v1", { p_dispute: "dp_1" }]]);
  expect(new Set(went)).toEqual(new Set([`/support/${TICKET}`]));
});

test("with none to open, Message Mingla opens", async () => {
  mockRpc.mockResolvedValue({ data: null, error: null });
  await open("7001");
  expect(new Set(went)).toEqual(new Set(["/account/support?tab=support&mode=person"]));
});

test("a failure says so and Retry gets there; it never goes to a new request instead", async () => {
  mockRpc.mockResolvedValue({ data: null, error: { message: "offline" } });
  await open("dp_1");
  expect(went).toEqual([]);
  expect(retry()).toBeDefined();
  mockRpc.mockResolvedValue({ data: TICKET, error: null });
  await act(async () => { (retry().props.onPress as () => void)(); });
  await settle();
  expect(new Set(went)).toEqual(new Set([`/support/${TICKET}`]));
});

describe("R3-8: Back is there while it looks and when it could not", () => {
  const looking = () => mockRpc.mockReturnValue(new Promise(() => undefined));
  const failing = () => mockRpc.mockResolvedValue({ data: null, error: { message: "offline" } });

  test.each([["looking", looking], ["failed", failing]])("%s: it returns to the alert", async (_state, set) => {
    mockHistory = true;
    set();
    await open("dp_1");
    expect(back().props).toMatchObject({ accessibilityLabel: "Back", size: 44 });
    await goBack();
    expect(went).toEqual(["back"]);
  });

  test.each([["looking", looking], ["failed", failing]])("%s, opened cold with nothing under it: it goes to Messages", async (_state, set) => {
    mockHistory = false;
    set();
    await open("dp_1");
    await goBack();
    expect(went).toEqual(["/messages"]);
  });
});
