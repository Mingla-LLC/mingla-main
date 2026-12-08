/**
 * #4814 rework (P2-1, Constitution rule 6) — signing out clears a shared card
 * waiting to open and the saved deferred link, so the next account on this
 * phone never gets the first account's card.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (harness from the #4490 W4
 * sign-out suite: the cleanup's integrations are doubled, the store is real).
 * FAILS-ON-REVERT: delete `clearSharedCardArrival();` from
 * performPrivateAuthCleanup and the first case fails (pending survives).
 */
const mockStorage = new Map<string, string>();

jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));
jest.mock("../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn() }, auth: { signOut: jest.fn(() => Promise.resolve({ error: null })) } },
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getAllKeys: jest.fn(async () => [...mockStorage.keys()]),
    multiRemove: jest.fn(async (keys: string[]) => { keys.forEach((k) => mockStorage.delete(k)); }),
  },
}));
jest.mock("../../config/queryClient", () => ({
  queryClient: { cancelQueries: jest.fn(() => Promise.resolve()), removeQueries: jest.fn(), clear: jest.fn() },
}));
jest.mock("../../store/appStore", () => ({ useAppStore: { getState: () => ({ clearUserData: jest.fn() }) } }));
jest.mock("../../utils/queryPersistence", () => ({ shouldRemoveForAuthChange: () => true }));
jest.mock("../../services/appsFlyerService", () => ({ clearAppsFlyerUserId: jest.fn(), resetAppsFlyerDeviceCache: jest.fn() }));
jest.mock("../../services/nativeAdAttributionService", () => ({ clearNativeAdAttribution: jest.fn(() => Promise.resolve()) }));
jest.mock("../../services/oneSignalService", () => ({ logoutOneSignal: jest.fn() }));
jest.mock("../../services/revenueCatService", () => ({ logoutRevenueCatIfIdentified: jest.fn(() => Promise.resolve()) }));
jest.mock("../../services/mixpanelService", () => ({ mixpanelService: { trackLogout: jest.fn() } }));
jest.mock("../../services/realtimeService", () => ({ realtimeService: { clearQueue: jest.fn() } }));
jest.mock("../../services/postHogService", () => ({ postHogService: { capture: jest.fn(), reset: jest.fn() } }));
jest.mock("../../payments/nativeCheckoutFlow", () => ({ clearAllHeldHandoffs: jest.fn() }));
jest.mock("../../payments/nativeCheckoutRecovery", () => ({ purgeNativeCheckoutRecovery: jest.fn(async () => undefined) }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { performPrivateAuthCleanup, isPrivateAsyncStorageKey } = require("../authCleanup");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useSharedCardArrivalStore } = require("../../store/sharedCardArrivalStore");

describe("#4814 sign-out clears the shared card hand-off", () => {
  beforeEach(() => mockStorage.clear());

  it("clears a pending arrival", async () => {
    useSharedCardArrivalStore.getState().open({ code: "Aa0Bb1Cc2Dd3Ee4F", kind: "place", sharedBy: { firstName: "Ada", avatarUrl: null }, arrival: "direct" });
    await performPrivateAuthCleanup({ reason: "test-signout" });
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
  });

  it("removes the saved deferred link", async () => {
    expect(isPrivateAsyncStorageKey("mingla_deferred_deeplink")).toBe(true);
    mockStorage.set("mingla_deferred_deeplink", JSON.stringify({ url: "/s/Aa0Bb1Cc2Dd3Ee4F?resume=1", ts: 1, router: true }));
    await performPrivateAuthCleanup({ reason: "test-signout" });
    expect(mockStorage.has("mingla_deferred_deeplink")).toBe(false);
  });
});
