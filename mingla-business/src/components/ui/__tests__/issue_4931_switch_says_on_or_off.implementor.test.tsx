/**
 * #4931 R4-6 — on Host web a switch tells a screen reader whether it is on. The
 * real Switch and the real notification settings row, drawn by react-native-web.
 */
import { expect, jest, test } from "@jest/globals";
import React from "react";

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
import { Switch } from "../Switch";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { renderToStaticMarkup } = require("react-dom/server") as { renderToStaticMarkup: (node: React.ReactElement) => string };

const states = (html: string): (string | undefined)[] =>
  [...html.matchAll(/<[^>]*role="switch"[^>]*>/g)].map(([tag]) => /aria-checked="(\w+)"/.exec(tag)?.[1]);

test.each([[true, false], [false, false], [true, true], [false, true]])("on: %s, disabled: %s", (value, disabled) => {
  const html = renderToStaticMarkup(<Switch value={value} disabled={disabled} onValueChange={() => undefined} accessibilityLabel="News" />);
  expect(states(html)).toEqual([String(value)]);
});

test("in notification settings, a row and the switch in it say the same", () => {
  const html = renderToStaticMarkup(<NotificationSettings />);
  const said = (label: string): (string | undefined)[] => states(html.split("<").filter((tag) => tag.includes(`aria-label="${label}"`)).map((tag) => `<${tag}`).join(""));
  expect(said("News from Mingla on your phone")).toEqual(["true", "true"]);
  expect(said("News from Mingla by email")).toEqual(["false", "false"]);
  expect(states(html).length).toBeGreaterThan(8);
  expect(states(html)).not.toContain(undefined);
});
