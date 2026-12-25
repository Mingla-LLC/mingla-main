/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-HEAD-START-WATCH-ENDS | issue #5022 | the loyalty page looks at a head start every 5 s for 2 minutes, then every 30 s, and stops by 15 minutes; it never looks while it is out of view, and once stopped it says so and offers "Check again".
/**
 * #5022 — watching a head start being given. The real page, the real hooks and
 * the real refresh-on-return rule; only the clock, the app's state and the
 * server's answers are set by the test.
 * FAILS ON REVERT: look every 5 s for ever, look in the background, look twice
 * on coming back, or stop without saying so -> red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

interface Found {
  type: unknown;
  props: Record<string, any>;
  children: (Found | string)[];
}
interface Renderer {
  root: { findAll: (match: (node: Found) => boolean) => Found[] };
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockProbe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);

const mockApp = { currentState: "active", listeners: new Set<(next: string) => void>() };
jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native");
  const AppState = {
    get currentState() {
      return mockApp.currentState;
    },
    addEventListener: (_: string, heard: (next: string) => void) => {
      mockApp.listeners.add(heard);
      return { remove: () => mockApp.listeners.delete(heard) };
    },
  };
  return new Proxy(actual, { get: (target, key) => (key === "AppState" ? AppState : target[key as string]) });
});

const mockScreenEffects = new Set<{ run: () => (() => void) | void; undo: (() => void) | void }>();
const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "50220000-0000-4000-8000-000000000001" }),
  useRouter: () => mockRouter,
  useFocusEffect: (run: () => (() => void) | void) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").useEffect(() => {
      const entry = { run, undo: run() };
      mockScreenEffects.add(entry);
      return () => {
        entry.undo?.();
        mockScreenEffects.delete(entry);
      };
    }, [run]);
  },
}));

const mockRpc = jest.fn();
const mockAuth = { isAuthReady: true, user: { id: "host" } };
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../programs/ProgramSheet", () => ({ ProgramSheet: () => null }));
jest.mock("../../ui/SheetScrollLayout", () => ({ SheetScrollLayout: () => null }));
jest.mock("../../ui/SimpleConfirmDialog", () => ({ SimpleConfirmDialog: () => null }));
jest.mock("../../ui/toastStore", () => ({
  nextToastEntryId: () => 1,
  useToastStore: { getState: () => ({ upsert: jest.fn(), remove: jest.fn() }) },
}));
jest.mock("../../programs/ProgramKit", () => {
  const probe = mockProbe;
  return {
    Card: probe("Card"),
    FieldError: () => null,
    ListGroup: probe("ListGroup"),
    ProgramButton: probe("Button"),
    ProgramColumns: ({ primary, support }: any) => [primary, support],
    ProgramEmpty: probe("Empty"),
    ProgramLoading: probe("Loading"),
    ProgramScreen: probe("Screen"),
    SectionLabel: probe("Text"),
    StatusTag: () => null,
    SummaryLine: () => null,
  };
});
jest.mock("../../ui/Button", () => ({ Button: mockProbe("Button") }));
jest.mock("../../ui/Input", () => ({ Input: mockProbe("Input") }));
jest.mock("../../ui/Icon", () => ({ Icon: mockProbe("Icon") }));
jest.mock("../../ui/Avatar", () => ({ Avatar: mockProbe("Avatar") }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: mockProbe("GlassCard") }));
jest.mock("../../ui/DateField", () => ({ DateField: mockProbe("DateField") }));
jest.mock("../../ui/NumberStepper", () => ({ NumberStepper: mockProbe("Stepper") }));
jest.mock("../../ui/Switch", () => ({ Switch: mockProbe("Switch") }));

import LoyaltyCardScreen from "../screens/LoyaltyCardScreen";
import { nextLook } from "../useHeadStartWatch";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let headStart: object | null;
let down: Error | null;
let screen: Renderer;
const looks = (): number => mockRpc.mock.calls.filter(([name]) => name === "loyalty_host_card").length;
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
/** How many looks happen while this much time goes by. */
const looksIn = async (ms: number): Promise<number> => {
  const before = looks();
  await pass(ms);
  return looks() - before;
};
const byId = (id: string): Found[] =>
  screen.root.findAll((node) => node.props.testID === id && typeof node.type === "string");
const words = (): string => {
  const read = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(read).join(""));
  return screen.root.findAll((node) => node.type === "Text").map(read).join(" | ").replace(/\u00a0/g, " ");
};
const app = async (next: string): Promise<void> => {
  await act(async () => {
    mockApp.currentState = next;
    mockApp.listeners.forEach((heard) => heard(next));
  });
};
const leave = async (): Promise<void> => {
  await act(async () => mockScreenEffects.forEach((entry) => {
    entry.undo?.();
    entry.undo = undefined;
  }));
};
const comeBack = async (): Promise<void> => {
  await act(async () => mockScreenEffects.forEach((entry) => {
    entry.undo = entry.run();
  }));
};

beforeEach(async () => {
  jest.useFakeTimers();
  mockApp.currentState = "active";
  headStart = { people: 44, given: 25, done: false, askedAt: "2028-12-25T10:00:00Z" };
  down = null;
  mockRpc.mockReset().mockImplementation(async (name: string) => {
    if (down) return { data: null, error: down };
    const data = JSON.parse(JSON.stringify((examples as any).answers[name]));
    data.card.headStart = headStart;
    return { data, error: null };
  });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retryDelay: 1 } } });
  await act(async () => {
    screen = TestRenderer.create(
      <QueryClientProvider client={client}>
        <LoyaltyCardScreen />
      </QueryClientProvider>,
    );
  });
  await pass(100);
  expect(looks()).toBe(1);
  expect(words()).toContain("25 of 44 so far");
});
afterEach(async () => {
  await act(async () => screen.unmount());
  jest.useRealTimers();
});

describe("#5022 watching a head start", () => {
  it("knows what to do at each stage", () => {
    expect(nextLook(0, 0, 5 * SECOND)).toBe("look");
    expect(nextLook(0, 3 * SECOND, 5 * SECOND)).toBe("wait");
    expect(nextLook(0, 2 * MINUTE, 2 * MINUTE + 5 * SECOND)).toBe("wait");
    expect(nextLook(0, 2 * MINUTE, 2 * MINUTE + 30 * SECOND)).toBe("look");
    expect(nextLook(0, 14 * MINUTE, 15 * MINUTE)).toBe("stop");
  });

  it("looks every 5 s for 2 minutes, then every 30 s, then stops, says so and offers another look", async () => {
    expect(await looksIn(2 * MINUTE)).toBe(24);
    expect(await looksIn(5 * MINUTE)).toBe(10);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(0);
    await pass(8 * MINUTE);
    expect(await looksIn(60 * MINUTE)).toBe(0);
    expect(words()).toContain("The head start is still being given. This page has stopped checking on its own.");
    expect(words()).toContain("25 of 44 so far");
    // Only a pull shows the spinner.
    expect(byId("loyalty-card-screen")[0].props.refreshing).toBe(false);

    // Check again looks at once, and watches afresh with the same limits.
    const before = looks();
    await act(async () => byId("loyalty-head-start-check")[0].props.onPress());
    await pass(100);
    expect(looks() - before).toBe(1);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(0);
    expect(await looksIn(2 * MINUTE)).toBe(24);
    await pass(14 * MINUTE);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(1);
    expect(await looksIn(60 * MINUTE)).toBe(0);
  });

  it("stops as soon as it's finished", async () => {
    await pass(10 * SECOND);
    headStart = { people: 44, given: 44, done: true, askedAt: "2028-12-25T10:00:00Z" };
    expect(await looksIn(5 * SECOND)).toBe(1);
    expect(byId("loyalty-head-start-progress")).toHaveLength(0);
    expect(await looksIn(30 * MINUTE)).toBe(0);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(0);
  });

  it("stops when a look fails, says it might be out of date, and Try again picks it up", async () => {
    down = new Error("Network request failed");
    await pass(20 * SECOND);
    expect(words()).toContain("This might be out of date. Check your connection.");
    expect(await looksIn(10 * MINUTE)).toBe(0);
    down = null;
    await act(async () =>
      screen.root.findAll((node) => node.type === "Button" && node.props.label === "Try again")[0].props.onPress(),
    );
    await pass(100);
    expect(words()).not.toContain("This might be out of date.");
    expect(await looksIn(MINUTE)).toBe(2);
  });

  it.each([
    ["the app is in the background", () => app("background"), () => app("active")],
    ["another screen is in front", leave, comeBack],
  ])("doesn't look while %s, and looks once on return", async (_, away, back) => {
    await pass(10 * SECOND);
    await away();
    expect(await looksIn(MINUTE)).toBe(0);
    // Back just before the timer would have fired: still one look, not two.
    await pass(4 * SECOND);
    const before = looks();
    await back();
    await pass(4 * SECOND);
    expect(looks() - before).toBe(1);
    // It carries on, and the time away counts towards the limit.
    expect(await looksIn(30 * SECOND)).toBeGreaterThanOrEqual(5);

    await away();
    expect(await looksIn(20 * MINUTE)).toBe(0);
    const later = looks();
    await back();
    await pass(30 * MINUTE);
    expect(looks() - later).toBe(1);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(1);
  });

  it("finds out on return that it finished while the host was away", async () => {
    await app("background");
    await pass(20 * MINUTE);
    headStart = { people: 44, given: 44, done: true, askedAt: "2028-12-25T10:00:00Z" };
    await app("active");
    await pass(100);
    expect(byId("loyalty-head-start-progress")).toHaveLength(0);
    expect(byId("loyalty-head-start-stopped")).toHaveLength(0);
  });

  it("a pull shows the spinner until the answer is in", async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockRpc.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    await act(async () => byId("loyalty-card-screen")[0].props.onRefresh());
    expect(byId("loyalty-card-screen")[0].props.refreshing).toBe(true);
    await act(async () => answer({ data: (examples as any).answers.loyalty_host_card, error: null }));
    await pass(10);
    expect(byId("loyalty-card-screen")[0].props.refreshing).toBe(false);
  });
});
