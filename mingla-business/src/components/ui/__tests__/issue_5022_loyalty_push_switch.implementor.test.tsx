/**
 * #5022 — the switch for loyalty pushes shows to someone with any brand that has loyalty, whichever brand they are in.
 * FAILS ON REVERT: show it to everyone, to nobody, or only for the brand they are in.
 */
import { expect, jest, test } from "@jest/globals";
import React from "react";

let mockBrands: string[] = [];
let mockAnswers: Record<string, unknown> = {};
let mockAsk: { queryFn: () => Promise<boolean>; enabled: boolean };
let mockHas: boolean | undefined;
jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => "lantern" }));
jest.mock("../../../hooks/useBrandListShim", () => ({ useBrandList: () => mockBrands.map((id) => ({ id })) }));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: async (name: string, { p_brand_id: id }: { p_brand_id: string }) => {
      if (name !== "loyalty_host_card") throw new Error(name);
      if (mockAnswers[id] === "off") return { data: { ok: false, code: "off" }, error: null };
      if (mockAnswers[id] === "down") return { data: null, error: { message: "down" } };
      return { data: { ok: true, card: mockAnswers[id] }, error: null };
    },
  },
}));
jest.mock("@tanstack/react-query", () => ({ useQuery: (ask: { queryKey: string[]; queryFn: () => Promise<boolean>; enabled: boolean }) => {
    if (ask.queryKey[0] !== "loyalty-host") return { data: undefined };
    mockAsk = ask;
    return { data: ask.enabled ? mockHas : undefined };
  }, useQueryClient: () => ({}) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useCreatorAccount", () => ({
  useCreatorAccount: () => ({ data: null }),
  useUpdateCreatorAccount: () => ({ mutateAsync: async () => undefined }),
}));
jest.mock("../../../hooks/useNotificationTypePrefs", () => ({
  useNotificationChannelPrefs: () => ({ isOn: () => true, unavailable: false, query: {} }),
  useNotificationTypePrefs: () => ({ isOn: () => true, prefs: {}, query: { isPending: false, isError: false } }),
}));
jest.mock("../../../hooks/useCommunityEmailPref", () => ({ useCommunityEmailPref: () => ({ enabled: false, isLoading: false, isSaving: false }) }));
jest.mock("../../../hooks/useBusinessNotifications", () => ({ teamChatKey: () => ["badge"] }));
jest.mock("../../../services/postHogService", () => ({ postHogService: {} }));
jest.mock("../../../services/brandGroupsService", () => ({ getBrandGroupPushPrefEnabled: async () => true }));
jest.mock("../GlassCard", () => ({ GlassCard: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("../FitHeader", () => ({ FitHeader: () => null }));
jest.mock("../IconChrome", () => ({ IconChrome: () => null }));
jest.mock("../Icon", () => ({ Icon: () => null }));
jest.mock("../Toast", () => ({ Toast: () => null }));

import { longestWord } from "@mingla/offering-rendering/wordFit";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import NotificationSettings from "../../../../app/account/notifications";

type Node = { type: unknown; props: Record<string, unknown>; findAll: (match: (node: Node) => boolean) => Node[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: Node; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test.each<[string, Record<string, unknown>, boolean | "fails"]>([
  ["the brand they are in has it", { lantern: { on: true } }, true],
  ["only another brand has it", { harmattan: { on: true }, lantern: "off" }, true],
  ["its programs are closing", { lantern: { on: false } }, true],
  ["another brand has it and one can't be read", { harmattan: { on: true }, lantern: "down" }, true],
  ["no brand has it", { harmattan: "off", lantern: "off" }, false],
  ["a brand can't be read", { harmattan: "off", lantern: "down" }, "fails"],
  ["they have no brand", {}, false],
])("%s", async (_name, answers, has) => {
  mockAnswers = answers;
  mockBrands = Object.keys(answers);
  mockHas = undefined;
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<NotificationSettings />); });
  const shown = has === true;
  expect(mockAsk.enabled).toBe(mockBrands.length > 0);
  if (has === "fails") await expect(mockAsk.queryFn()).rejects.toThrow("down");
  else if (mockAsk.enabled) expect(await mockAsk.queryFn()).toBe(has);
  act(() => tree.unmount());
  mockHas = shown;
  act(() => { tree = create(<NotificationSettings />); });
  const groups = tree.root.findAll((node) => Array.isArray(node.props.children_)).map((node) => node.props.children_ as { type: string; label: string }[]);
  expect(groups.length).toBeGreaterThan(2);
  expect(groups.flat().filter((row) => row.type === "loyalty").map((row) => row.label)).toEqual(shown ? ["Loyalty card"] : []);
  // The rows around it stay.
  expect(groups.flat().some((row) => row.type === "referrals")).toBe(true);
  act(() => tree.unmount());
});

// FAILS ON REVERT: draw the row as a plain View, or its words as plain Text.
test.each([320, 375, 402])("with the largest text no word in a row is broken, and its switch goes under the words: %s wide", (width) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const size = jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({ width, height: 700, scale: 2, fontScale: 3.571 });
  mockAnswers = { lantern: { on: true } }; mockBrands = ["lantern"]; mockHas = true;
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<NotificationSettings />); });
  const open = tree.root.findAll((node) => String(node.props.accessibilityLabel).endsWith("expand options") && typeof node.props.onPress === "function")
    .filter((node, index, all) => all.findIndex((one) => one.props.accessibilityLabel === node.props.accessibilityLabel) === index);
  act(() => open.forEach((node) => (node.props.onPress as () => void)()));
  const cap = (words: string) => tree.root.findAll((node) => node.props.children === words && node.props.maxFontSizeMultiplier !== undefined)[0]!.props.maxFontSizeMultiplier as number;
  // What the card leaves the row: the page's margins, the card's border and padding, and the row's own step in.
  const room = width - 90;
  expect(longestWord("Loyalty card") * 14 * Math.min(3.571, cap("Loyalty card"))).toBeLessThanOrEqual(room);
  const row = tree.root.findAll((node) => node.type === WordRow).find((node) => JSON.stringify(node.props.children, (key, value) => (key.startsWith("_") ? undefined : value)).includes("Loyalty card"))!;
  const box = row.findAll((node) => node.type !== WordRow && Array.isArray(node.props.style))[0]!;
  expect(Object.assign({}, ...(box.props.style as unknown[]).flat(5).filter(Boolean))).toMatchObject({ flexDirection: "column" });
  act(() => tree.unmount());
  size.mockRestore();
});
