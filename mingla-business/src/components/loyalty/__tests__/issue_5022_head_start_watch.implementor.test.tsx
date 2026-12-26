/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-HEAD-START-WATCH-ENDS | issue #5022 | the loyalty page looks at a head start every 5 s for 2 minutes, then every 30 s, and stops by 15 minutes; it never looks while it is out of view, and once stopped it says so and offers "Check again".
/**
 * #5022 — watching a head start being given. The real page, the real hooks and
 * the real refresh-on-return rule; only the clock, the app's state and the
 * server's answers are set by the test.
 * FAILS ON REVERT: look every 5 s for ever, look in the background, look twice
 * on coming back, stop without saying so, or wait for ever on a look nobody
 * answers -> red.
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

const mockWindow = { width: 375, height: 700, scale: 2, fontScale: 1 };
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
  return new Proxy(actual, { get: (target, key) => (key === "AppState" ? AppState : key === "useWindowDimensions" ? () => ({ ...mockWindow }) : target[key as string]) });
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
/** Looks nobody has answered yet, when `hang` is on. */
let hang: boolean;
let unanswered: ((given: number) => void)[];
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
  hang = false;
  unanswered = [];
  mockRpc.mockReset().mockImplementation(async (name: string) => {
    if (down) return { data: null, error: down };
    const data = JSON.parse(JSON.stringify((examples as any).answers[name]));
    data.card.headStart = headStart;
    if (hang) {
      return new Promise((done) => {
        unanswered.push((given) => {
          data.card.headStart = { ...headStart, given };
          done({ data, error: null });
        });
      });
    }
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

  const button = (words: string): Found | undefined =>
    screen.root.findAll((node) => node.type === "Button" && node.props.label === words)[0];
  const tap = async (words: string): Promise<void> => {
    await act(async () => button(words)?.props.onPress());
  };

  it("Check again shows it's checking at once, and no answer in about 20 s is a failed look", async () => {
    await pass(16 * MINUTE);
    hang = true;
    const before = looks();
    await tap("Check again");
    await pass(1);
    expect(looks() - before).toBe(1);
    expect(button("Checking now")?.props.disabled).toBe(true);
    expect(button("Check again")).toBeUndefined();
    await pass(15 * SECOND);
    expect(button("Checking now")).toBeDefined();
    expect(words()).not.toContain("This might be out of date.");
    await pass(7 * SECOND);
    // One automatic retry, and never a second question beside the first.
    expect(looks() - before).toBe(2);
    expect(words()).toContain("This might be out of date. Check your connection.");
    expect(button("Checking now")).toBeUndefined();
    expect(await looksIn(10 * MINUTE)).toBe(0);

    // Try again says so too, and picks the watch up when the answer comes.
    await tap("Try again");
    await pass(1);
    expect(button("Checking now")?.props.disabled).toBe(true);
    headStart = { people: 44, given: 30, done: false, askedAt: "2028-12-25T10:00:00Z" };
    await act(async () => unanswered.at(-1)?.(30));
    await pass(10);
    expect(words()).toContain("30 of 44 so far");
    expect(words()).not.toContain("This might be out of date.");
    expect(button("Checking now")).toBeUndefined();
    // The two looks nobody waited for answer at last: too late to count.
    await act(async () => unanswered.slice(0, 2).forEach((answer) => answer(26)));
    await pass(10);
    expect(words()).toContain("30 of 44 so far");
  });

  // FAILS ON REVERT: tell a failed look at the top of the page instead.
  it("a failed look is told where the host is watching, in the note that was already there", async () => {
    await pass(16 * MINUTE);
    const live = (): Found[] => screen.root.findAll((node) => node.type === "Text" && node.props.accessibilityLiveRegion === "polite");
    const order = (): string[] => screen.root.findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string").map((node) => node.props.testID);
    const after = (id: string): string => order()[order().indexOf(id) - 1];
    const before = after("loyalty-head-start-stopped");
    const region = live()[0];
    hang = true;
    await tap("Check again");
    await pass(22 * SECOND);
    // One note, so it is read once, in the region a screen reader already follows.
    expect(words().split("This might be out of date.")).toHaveLength(2);
    expect(live()).toHaveLength(1);
    expect(live()[0]).toBe(region);
    expect(after("loyalty-head-start-failed")).toBe(before);
    expect(order().indexOf("loyalty-head-start-failed")).toBeGreaterThan(order().indexOf("loyalty-head-start-progress"));
    // The button is outside that region: its own changes don't read the note again.
    expect(region.children.every((child) => typeof child === "string" || child.type === "span")).toBe(true);
    await tap("Try again");
    await pass(1);
    expect(byId("loyalty-head-start-failed")).toHaveLength(1);
    expect(byId("loyalty-head-start-check")[0].props).toMatchObject({ label: "Checking now", disabled: true });
  });

  it("an iPhone, which has no live regions, is told once", async () => {
    const { AccessibilityInfo, Platform } = jest.requireActual("react-native");
    const say = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => undefined);
    const os = Platform.OS;
    Platform.OS = "ios";
    try {
      down = new Error("Network request failed");
      await pass(20 * SECOND);
      await tap("Try again");
      await pass(SECOND);
      expect(say.mock.calls).toEqual([["This might be out of date. Check your connection."]]);
    } finally {
      Platform.OS = os;
      say.mockRestore();
    }
  });

  it("a pull that fails is told at the top, where the host pulled", async () => {
    down = new Error("Network request failed");
    await act(async () => byId("loyalty-card-screen")[0].props.onRefresh());
    await pass(SECOND);
    expect(words().split("This might be out of date.")).toHaveLength(2);
    expect(byId("loyalty-head-start-failed")).toHaveLength(0);
    // Once a check works again, the next failure is told by the head start.
    down = null;
    await tap("Try again");
    await pass(100);
    down = new Error("Network request failed");
    await pass(20 * SECOND);
    expect(byId("loyalty-head-start-failed")).toHaveLength(1);
  });

  // FAILS ON REVERT: ignore the reader's text size, keep two tiles to a line whatever they need, or let a sum split.
  it("tiles take a whole line when a word or sum needs it at this text size, and money shrinks before it splits", async () => {
    const { StyleSheet } = jest.requireActual("react-native");
    const style = (node: Found): Record<string, any> => StyleSheet.flatten(node.props.style);
    const before = { ...mockWindow };
    const lay = (width: number): Promise<void> =>
      act(async () => byId("loyalty-stats")[0].props.onLayout({ nativeEvent: { layout: { width } } }));
    const at = async (width: number, fontScale: number): Promise<void> => {
      Object.assign(mockWindow, { width, fontScale });
      await lay(1);
      await lay(width - 32);
    };
    const tiles = (): Found[] => (byId("loyalty-stats")[0].children as Found[]).flatMap((node) => node.type === "View" ? [node] : (node.children as Found[]));
    const basis = (): unknown[] => tiles().map((tile) => style(tile).flexBasis);
    const money = (): number =>
      style(screen.root.findAll((node) => node.type === "Text" && node.children[0] === "$126")[0]).fontSize;
    try {
      await at(375, 1);
      expect(basis()).toEqual(["46%", "46%", "46%", "46%"]);
      const usual = money();
      // The sums still fit side by side here, but "collecting" doesn't.
      await at(320, 1);
      expect(basis()).toEqual(["46%", "46%", "46%", "46%"]);
      await at(320, 1.35);
      expect(basis()).toEqual(["100%", "100%", "100%", "100%"]);
      // The largest text on a phone: one tile to a line, and no word is wider than its tile.
      await at(375, 3.1);
      expect(basis()).toEqual(["100%", "100%", "100%", "100%"]);
      expect(money()).toBe(usual);
      // A narrower one: the sum itself gets smaller.
      await at(240, 3.1);
      expect(money()).toBeLessThan(usual);
    } finally {
      Object.assign(mockWindow, before);
    }
  });

  it("a look of its own that hangs fails the same way", async () => {
    hang = true;
    await pass(27 * SECOND);
    expect(words()).toContain("This might be out of date. Check your connection.");
  });

  it("leaves no timer behind when the page closes in the middle of a look", async () => {
    await pass(16 * MINUTE);
    hang = true;
    await tap("Check again");
    await pass(3 * SECOND);
    const before = looks();
    await act(async () => screen.unmount());
    await pass(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(await looksIn(MINUTE)).toBe(0);
    expect(looks()).toBe(before);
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
