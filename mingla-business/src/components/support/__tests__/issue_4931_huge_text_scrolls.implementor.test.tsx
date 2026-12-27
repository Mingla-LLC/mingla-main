/**
 * #4931 R4-1 — Help & Support at the largest text on a small phone: nothing is
 * out of reach. A person: one page scrolls, header included. Ari: what is above
 * the chat scrolls in its own part and the chat keeps room, all of it while the
 * host types. Smaller sizes and the computer keep the fixed header.
 * Laid out with the phone's own layout engine.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout, type Layout } from "../../../test/phoneLayout";

let mockFontScale = 1;
let mockWidth = 375;
let mockWide = false;
let mockKeyboard = false;
let mockParams: Record<string, string> = {};
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return {
    ...actual,
    Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default },
    StyleSheet: { ...(actual.StyleSheet as object), absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
    useWindowDimensions: () => ({ width: mockWidth, height: 667, scale: 2, fontScale: mockFontScale }),
  };
});
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  Redirect: "Redirect",
}));
jest.mock("expo-blur", () => ({ BlurView: "BlurView" }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => "brand" }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: mockWide }) }));
jest.mock("../../../wrappers/useKeyboardIsVisible", () => ({ useKeyboardIsVisible: () => mockKeyboard }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: "ScrollView" }));
jest.mock("../../../hooks/useCommunity", () => ({ useSupportIsOnline: () => ({ online: true, isLoading: false }) }));
jest.mock("../../../hooks/useSupportTickets", () => ({
  useSupportTickets: () => ({ data: [], isLoading: false, isError: false, refetch: async () => undefined }),
}));
jest.mock("../SupportThread", () => ({ SupportThread: "Thread" }));
jest.mock("../SupportNewRequestForm", () => ({ SupportNewRequestForm: "Form" }));
jest.mock("../helpCentreLauncher", () => ({ openHelpCentre: jest.fn() }), { virtual: true });
jest.mock("../../home/HomeAriOrb", () => ({ HomeAriOrb: "Orb" }));
jest.mock("../../ui/DesktopCanvas", () => ({
  DesktopCanvas: ({ children }: { children: React.ReactNode }) => jest.requireActual<typeof React>("react").createElement("View", { style: { flex: 1 } }, children),
}));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("../../ui/IconChrome", () => ({
  IconChrome: () => jest.requireActual<typeof React>("react").createElement("View", { testID: "close", style: { width: 36, height: 36 } }),
}));
jest.mock("../../ui/Button", () => ({
  Button: ({ label }: { label: string }) => jest.requireActual<typeof React>("react").createElement("Text", { testID: "button", style: { fontSize: 15 } }, label),
}));
jest.mock("../LazySupportScreens", () => ({
  loadSupportScreens: async () => ({ listOwnSupportTickets: async () => [] }),
  LazySupportAriChat: () => jest.requireActual<typeof React>("react").createElement("View", { testID: "ari-chat", style: { flex: 1 } }),
  LazySupportPersonPane: (props: object) => {
    const pane = jest.requireActual<{ SupportPersonPane: React.ComponentType<object> }>("../SupportPersonPane");
    return jest.requireActual<typeof React>("react").createElement(pane.SupportPersonPane, props);
  },
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SupportRoute from "../../../../app/account/support";

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
  findAll: (which: (node: Node) => boolean) => Node[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: Node; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// An iPhone SE under its status bar.
const ROOM = 647;
const LARGEST = 3.57;

let tree: ReturnType<typeof create>;
async function open(mode: "ari" | "person", width: number, fontScale: number): Promise<Layout> {
  mockParams = { tab: "support", mode };
  mockWidth = width;
  mockFontScale = fontScale;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => { tree = create(<QueryClientProvider client={client}><SupportRoute /></QueryClientProvider>); });
  return phoneLayout(tree, act, { width, height: ROOM, fontScale });
}
afterEach(async () => {
  await act(() => tree?.unmount());
  mockWide = false;
  mockKeyboard = false;
});

/** The scrollers around a text, from the inside out. */
const scrollersOf = (words: string): Node[] => {
  const [text] = tree.root.findAll((node) => node.type === "Text" && [node.props.children].flat().join("") === words);
  if (!text) throw new Error(`"${words}" is not on screen`);
  const found: Node[] = [];
  for (let node = text.parent; node; node = node.parent) if (node.type === "ScrollView") found.push(node);
  return found;
};
const PERSON = ["Help & Support", "New request", "My requests"];

describe.each([320, 375])("%i wide, the largest text", (width) => {
  test("a person: one page scrolls from the header to the requests, and it has the screen", async () => {
    const page = await open("person", width, LARGEST);
    for (const words of PERSON) {
      const around = scrollersOf(words);
      expect(around).toHaveLength(1);
      expect(around[0].props.testID).toBe("support-page-scroll");
    }
    expect(page.box("support-page-scroll")).toMatchObject({ y: 0, height: ROOM });
  });

  test("Ari: the part above scrolls, and the chat keeps over half the screen", async () => {
    const page = await open("ari", width, LARGEST);
    for (const words of ["Help & Support", "Talk to a person"]) expect(scrollersOf(words)).toHaveLength(1);
    const above = page.box("support-page-scroll");
    const chat = page.box("ari-chat");
    expect(above.height).toBeGreaterThan(200);
    expect(chat.y).toBe(above.y + above.height);
    expect(chat.y + chat.height).toBe(ROOM);
    expect(chat.height).toBeGreaterThan(ROOM / 2);
  });

  test("Ari, while the host types: the chat has it all", async () => {
    mockKeyboard = true;
    const page = await open("ari", width, LARGEST);
    expect(page.box("ari-chat")).toMatchObject({ y: 0, height: ROOM });
  });
});

test("a person keeps scrolling while the host types a request", async () => {
  mockKeyboard = true;
  const page = await open("person", 375, LARGEST);
  expect(page.box("support-page-scroll").height).toBe(ROOM);
});

test.each<[string, number, boolean]>([
  ["the plain size", 1, false],
  ["the largest size without the accessibility ones", 1.353, false],
  ["a computer", LARGEST, true],
])("%s keeps the header and the switch in place", async (_when, size, wide) => {
  mockWide = wide;
  await open("person", 375, size);
  expect(tree.root.findAll((node) => node.props.testID === "support-page-scroll")).toEqual([]);
  expect(scrollersOf("Help & Support")).toEqual([]);
  expect(scrollersOf("A person")).toEqual([]);
  expect(scrollersOf("My requests")).toHaveLength(1);
});
