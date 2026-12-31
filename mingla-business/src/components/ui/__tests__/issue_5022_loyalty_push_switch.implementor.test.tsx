/**
 * #5022 — the switch for loyalty pushes shows only to someone whose loyalty card is on.
 * FAILS ON REVERT: show it to everyone, or to nobody.
 */
import { expect, jest, test } from "@jest/globals";
import React from "react";

let mockCard: { on: boolean } | undefined;
let mockBrand: string | null = "brand";
jest.mock("react-native", () => jest.requireActual("react-native-web"));
jest.mock("expo-router", () => ({ useRouter: () => ({}) }));
jest.mock("../../../store/currentBrandStore", () => ({ useCurrentBrandStore: () => mockBrand }));
jest.mock("@tanstack/react-query", () => ({ useQuery: ({ queryKey, enabled }: { queryKey: string[]; enabled: boolean }) => ({ data: enabled && queryKey[0] === "loyalty-host" && queryKey[1] === "brand" ? mockCard : undefined }), useQueryClient: () => ({}) }));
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

import NotificationSettings from "../../../../app/account/notifications";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void) => void;
  create: (element: React.ReactElement) => { root: { findAll: (match: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] }; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test.each<[string, { on: boolean } | undefined, string | null, boolean]>([
  ["the card is on", { on: true }, "brand", true],
  ["the card is off", { on: false }, "brand", false],
  ["loyalty doesn't answer for the brand", undefined, "brand", false],
  ["they have no brand", { on: true }, null, false],
])("%s", (_name, card, brand, shown) => {
  mockCard = card;
  mockBrand = brand;
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<NotificationSettings />); });
  const groups = tree.root.findAll((node) => Array.isArray(node.props.children_)).map((node) => node.props.children_ as { type: string; label: string }[]);
  expect(groups.length).toBeGreaterThan(2);
  expect(groups.flat().filter((row) => row.type === "loyalty").map((row) => row.label)).toEqual(shown ? ["Loyalty card"] : []);
  // The rows around it stay.
  expect(groups.flat().some((row) => row.type === "referrals")).toBe(true);
  act(() => tree.unmount());
});
