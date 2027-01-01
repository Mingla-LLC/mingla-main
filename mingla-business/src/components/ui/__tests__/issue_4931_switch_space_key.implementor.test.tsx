/**
 * #4931 R5-6 — on Host web, Space flips a switch once and does not scroll the
 * page; Return still flips it once. The real Switch and the real notification
 * settings rows, with react-native-web's own key handling.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import React from "react";

const mockSaved = jest.fn<(on: boolean) => void>();
jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => null }));
jest.mock("../../../hooks/useBrandListShim", () => ({ useBrandList: () => [] }));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: undefined }), useQueryClient: () => ({}) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useCreatorAccount", () => ({
  useCreatorAccount: () => ({ data: null }),
  useUpdateCreatorAccount: () => ({ mutateAsync: async () => undefined }),
}));
jest.mock("../../../hooks/useNotificationTypePrefs", () => ({
  useNotificationChannelPrefs: () => ({ isOn: () => true, unavailable: false, query: {} }),
  useNotificationTypePrefs: () => ({ isOn: () => true, prefs: {}, query: { isPending: false, isError: false } }),
}));
jest.mock("../../../hooks/useCommunityEmailPref", () => ({
  useCommunityEmailPref: () => ({ enabled: false, isLoading: false, isSaving: false, setEnabled: async (on: boolean) => { mockSaved(on); } }),
}));
jest.mock("../../../hooks/useBusinessNotifications", () => ({ teamChatKey: () => ["badge"] }));
jest.mock("../../../services/postHogService", () => ({ postHogService: {} }));
jest.mock("../../../services/brandGroupsService", () => ({ getBrandGroupPushPrefEnabled: async () => true }));
jest.mock("../GlassCard", () => ({ GlassCard: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../FitHeader", () => ({ FitHeader: () => null }));
jest.mock("../IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../Icon", () => ({ Icon: () => null }));
jest.mock("../Toast", () => ({ Toast: () => null }));

import NotificationSettings from "../../../../app/account/notifications";
import { Switch } from "../Switch";

type Host = { type: unknown; props: Record<string, unknown>; parent: Host | null };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: { findAll: (match: (node: Host) => boolean) => Host[] }; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let tree: ReturnType<typeof create>;
let keyUp: Set<(event: unknown) => void>;
const page = globalThis as unknown as { document?: unknown };
const before = page.document;
beforeEach(() => {
  mockSaved.mockClear();
  keyUp = new Set();
  page.document = {
    addEventListener: (_: string, run: (event: unknown) => void) => keyUp.add(run),
    removeEventListener: (_: string, run: (event: unknown) => void) => keyUp.delete(run),
  };
});
afterEach(async () => {
  await act(() => tree.unmount());
  page.document = before;
});

const switches = (label: string): Host[] =>
  tree.root.findAll((node) => typeof node.type === "string" && node.props.role === "switch" && node.props["aria-label"] === label);

/** One press of a key with the switch in focus, going up the page as the browser sends it. */
async function press(node: Host, key: string, repeats = 0): Promise<{ scrolls: boolean }> {
  let stopped = false;
  let kept = false;
  const target = { tagName: "DIV", getAttribute: (name: string) => node.props[name] ?? null };
  const event = (repeat: boolean) => {
    const it: Record<string, unknown> = { key, repeat, target, currentTarget: target, preventDefault: () => { kept = true; }, stopPropagation: () => { stopped = true; }, persist: () => undefined };
    return { ...it, nativeEvent: it };
  };
  await act(async () => {
    for (let turn = 0; turn <= repeats; turn += 1) {
      stopped = false;
      const down = event(turn > 0);
      for (let at: Host | null = node; at && !stopped; at = at.parent) {
        if (typeof at.type === "string") (at.props.onKeyDown as ((e: unknown) => void) | undefined)?.(down);
      }
    }
    for (const run of [...keyUp]) run(event(false));
  });
  return { scrolls: key === " " && !kept };
}

const flips = jest.fn<(on: boolean) => void>();
const draw = async (node: React.ReactElement): Promise<void> => {
  flips.mockClear();
  await act(async () => { tree = create(node); });
};
const one = (value: boolean, disabled = false) => <Switch value={value} disabled={disabled} onValueChange={flips} accessibilityLabel="News" />;

test.each([[" ", true], [" ", false], ["Enter", true], ["Enter", false]])("%j flips a switch that is on: %s, once, and it keeps focus and its state", async (key, value) => {
  await draw(one(value));
  const [node] = switches("News");
  expect((await press(node, key)).scrolls).toBe(false);
  expect(flips.mock.calls).toEqual([[!value]]);
  expect([node.props.role, node.props["aria-checked"], node.props.tabIndex]).toEqual(["switch", value, 0]);
});

test("Space held down flips once, and other keys do nothing", async () => {
  await draw(one(false));
  expect((await press(switches("News")[0], " ", 5)).scrolls).toBe(false);
  expect(flips).toHaveBeenCalledTimes(1);
  await press(switches("News")[0], "a");
  await press(switches("News")[0], "Tab");
  expect(flips).toHaveBeenCalledTimes(1);
});

test("a switch that is off limits stays as it is", async () => {
  await draw(one(false, true));
  await press(switches("News")[0], " ");
  expect(flips).not.toHaveBeenCalled();
});

test.each([" ", "Enter"])("%j on a settings row, or on the switch in it, flips it once", async (key) => {
  await draw(<NotificationSettings />);
  const both = switches("News from Mingla by email");
  expect(both).toHaveLength(2);
  for (const node of both) {
    mockSaved.mockClear();
    expect((await press(node, key)).scrolls).toBe(false);
    expect(mockSaved.mock.calls).toEqual([[true]]);
  }
});
