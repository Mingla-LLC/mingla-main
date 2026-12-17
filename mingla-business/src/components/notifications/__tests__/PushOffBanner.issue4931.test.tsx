/**
 * #4931 §5.7 / SC-10 — "Notifications are off": each bad state shows its
 * button, the button runs its fix, Not now hides it for 7 days, and nothing
 * shows on web or when push works. A permission API that throws never crashes
 * the screen and the banner stays.
 */
import React from "react";
import { describe, expect, test, beforeEach } from "@jest/globals";

interface TestNode {
  props: Record<string, unknown> & { testID?: string; onPress?: () => void };
}
interface ReactTestRenderer {
  root: { find: (pred: (n: TestNode) => boolean) => TestNode };
  toJSON: () => unknown;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (e: React.ReactElement) => ReactTestRenderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act, create } = TestRenderer;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockOneSignal = {
  isPushAvailableInBuild: jest.fn(() => true),
  readPushRegistrationState: jest.fn(),
  requestPushPermission: jest.fn(async () => true),
  canRequestPushPermission: jest.fn(async () => false),
  repairPushRegistration: jest.fn(async () => true),
};
jest.mock("../../../services/oneSignalService", () => mockOneSignal);
const mockEnsure = jest.fn(async () => undefined);
jest.mock("../../../services/pushRegistrationHealth", () => ({ ensurePushRegistration: (...a: unknown[]) => mockEnsure(...(a as [])) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
const mockStore = new Map<string, string>();
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async (k: string) => mockStore.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => { mockStore.set(k, v); }),
  },
}));

import { Linking, Platform } from "react-native";
import { PushOffBanner, pushOffActionLabel, PUSH_OFF_TITLE } from "../PushOffBanner";
import { derivePushHealth, PUSH_OFF_DISMISS_KEY } from "../../../hooks/usePushHealth";
import type { PushRegistrationState } from "../../../services/oneSignalService";

const reg = (over: Partial<PushRegistrationState>): PushRegistrationState => ({
  sdkReady: true, permission: "granted", canPrompt: false, subscriptionIdPresent: true, subscriptionId: "s",
  tokenPresent: true, optedIn: true, externalId: "user-1", ...over,
});

async function mount(): Promise<ReactTestRenderer> {
  let r: ReactTestRenderer | undefined;
  await act(async () => { r = create(<PushOffBanner testID="b" />); });
  await act(async () => { await Promise.resolve(); });
  return r as ReactTestRenderer;
}
const text = (r: ReactTestRenderer): string => JSON.stringify(r.toJSON());
const press = async (r: ReactTestRenderer, id: string): Promise<void> => {
  const node = r.root.find((n) => n.props.testID === id && typeof n.props.onPress === "function");
  await act(async () => { node.props.onPress?.(); await Promise.resolve(); });
};

beforeEach(() => {
  mockStore.clear();
  jest.clearAllMocks();
  mockOneSignal.isPushAvailableInBuild.mockReturnValue(true);
  (Platform as { OS: string }).OS = "ios";
});

describe("derivePushHealth", () => {
  test.each([
    [{ platform: "web", availableInBuild: true, registration: reg({}) }, "web"],
    [{ platform: "ios", availableInBuild: false, registration: null }, "unavailable_build"],
    [{ platform: "ios", availableInBuild: true, registration: null }, null],
    [{ platform: "ios", availableInBuild: true, registration: reg({ sdkReady: false }) }, null],
    [{ platform: "ios", availableInBuild: true, registration: reg({ permission: "not_determined" }) }, "never_asked"],
    [{ platform: "android", availableInBuild: true, registration: reg({ permission: "denied" }) }, "denied"],
    [{ platform: "ios", availableInBuild: true, registration: reg({ optedIn: false }) }, "unsubscribed"],
    [{ platform: "ios", availableInBuild: true, registration: reg({ tokenPresent: false }) }, "unsubscribed"],
    [{ platform: "ios", availableInBuild: true, registration: reg({}) }, "ok"],
  ])("%j → %s", (input, expected) => {
    expect(derivePushHealth(input)).toBe(expected);
  });

  test("every bad state has a button; ok, web and unknown have none", () => {
    expect(pushOffActionLabel("never_asked")).toBe("Turn on");
    expect(pushOffActionLabel("denied")).toBe("Open Settings");
    expect(pushOffActionLabel("unsubscribed")).toBe("Fix");
    expect(pushOffActionLabel("unavailable_build")).toBe("Update the app");
    expect([pushOffActionLabel("ok"), pushOffActionLabel("web"), pushOffActionLabel(null)]).toEqual([null, null, null]);
  });
});

describe("PushOffBanner", () => {
  test("never asked: Turn on asks the OS once", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({ permission: "not_determined", canPrompt: true }));
    const r = await mount();
    expect(text(r)).toContain(PUSH_OFF_TITLE);
    expect(text(r)).toContain("Turn on");
    await press(r, "b-action");
    expect(mockOneSignal.requestPushPermission).toHaveBeenCalledTimes(1);
  });

  test("denied on iOS: Open Settings opens the OS page", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({ permission: "denied" }));
    const open = jest.fn(async () => undefined);
    (Linking as unknown as { openSettings: () => Promise<void> }).openSettings = open;
    const r = await mount();
    await press(r, "b-action");
    expect(open).toHaveBeenCalledTimes(1);
    expect(mockOneSignal.requestPushPermission).not.toHaveBeenCalled();
  });

  test("unsubscribed: Fix relinks and re-reports this phone", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({ optedIn: false }));
    const r = await mount();
    expect(text(r)).toContain("Fix");
    await press(r, "b-action");
    expect(mockOneSignal.repairPushRegistration).toHaveBeenCalledWith("user-1", "relink");
    expect(mockEnsure).toHaveBeenCalledWith("user-1", "sign_in");
  });

  test("push working, or on web: no banner", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({}));
    expect((await mount()).toJSON()).toBeNull();
    (Platform as { OS: string }).OS = "web";
    expect((await mount()).toJSON()).toBeNull();
    expect(mockOneSignal.readPushRegistrationState).toHaveBeenCalledTimes(1);
  });

  test("Not now hides it and stores 7 days", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({ permission: "denied" }));
    const r = await mount();
    await press(r, "b-dismiss");
    expect(r.toJSON()).toBeNull();
    const until = Number(mockStore.get(PUSH_OFF_DISMISS_KEY));
    expect(until - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect((await mount()).toJSON()).toBeNull();
  });

  test("a permission call that throws never crashes and the banner stays", async () => {
    mockOneSignal.readPushRegistrationState.mockResolvedValue(reg({ permission: "not_determined", canPrompt: true }));
    mockOneSignal.requestPushPermission.mockRejectedValueOnce(new Error("native boom"));
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await mount();
    await press(r, "b-action");
    expect(text(r)).toContain("Turn on");
    warn.mockRestore();
  });
});
