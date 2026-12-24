/**
 * #4931 — the phone reports itself to Mingla's sender, silently: no server
 * function yet must cost nothing, and sign-out never waits on the network.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const TOKEN = "AB".repeat(32);
const mockRpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>>();
let mockUser = "ada";
let mockPermission = "granted";
let mockToken: ((value: string | null) => void) | null = null;

jest.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: jest.fn() },
}));
jest.mock("../oneSignalService", () => ({
  onPushSubscriptionToken: (listener: (value: string | null) => void) => { mockToken = listener; },
  readPushRegistrationState: async () => ({ permission: mockPermission }),
  whenOneSignalReady: async () => true,
}));
jest.mock("../supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args),
    auth: { getSession: async () => ({ data: { session: { user: { id: mockUser } } } }) },
  },
}));
jest.mock("../appVersionIdentity", () => ({ getInstalledNativeBuildVersion: () => "131" }));

import {
  __resetPushDeviceRegistrationForTests,
  normalisePushToken,
  setPushDeviceUser,
  shouldRegister,
  syncPushDevice,
  UNREGISTER_TIMEOUT_MS,
  unregisterPushDevice,
} from "../pushDeviceRegistration";

async function start(user = "ada"): Promise<void> {
  mockUser = user;
  setPushDeviceUser(user);
  mockToken?.(TOKEN);
  await syncPushDevice("token");
}

describe("push device registration", () => {
  beforeEach(() => {
    __resetPushDeviceRegistrationForTests();
    mockRpc.mockReset().mockResolvedValue({ error: null });
    mockPermission = "granted";
    mockToken = null;
  });

  test("registers with a lowercase iOS token, once", async () => {
    await start();
    await syncPushDevice("foreground");
    expect(mockRpc.mock.calls).toEqual([
      ["register_push_device", { p_app: "business", p_platform: "ios", p_token: TOKEN.toLowerCase(), p_permission: "granted", p_app_build: "131" }],
    ]);
  });

  test("reports again for another person or a changed permission", async () => {
    await start();
    mockPermission = "denied";
    await syncPushDevice("foreground");
    mockUser = "ben";
    setPushDeviceUser("ben");
    await syncPushDevice("sign_in");
    expect(mockRpc).toHaveBeenCalledTimes(3);
  });

  test("daily at most when nothing changed", () => {
    const device = { userId: "a", platform: "ios" as const, token: "t", permission: "granted" as const, build: "1" };
    expect(shouldRegister({ ...device, at: 0 }, device, 60_000)).toBe(false);
    expect(shouldRegister({ ...device, at: 0 }, device, 24 * 60 * 60 * 1000)).toBe(true);
  });

  test("a missing server function stops it until next launch, without an error", async () => {
    mockRpc.mockResolvedValue({ error: { code: "PGRST202" } });
    await start();
    mockPermission = "denied";
    await syncPushDevice("foreground");
    await unregisterPushDevice();
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  test("refuses tokens the server would refuse", () => {
    expect(normalisePushToken("ios", "not-hex-".repeat(8))).toBeNull();
    expect(normalisePushToken("android", "short")).toBeNull();
    expect(normalisePushToken("android", "Ab:".repeat(20))).toBe("Ab:".repeat(20));
  });

  test("sign-out unregisters, and never waits more than its limit", async () => {
    await start();
    jest.useFakeTimers();
    mockRpc.mockReturnValue(new Promise(() => {}));
    const done = unregisterPushDevice();
    await jest.advanceTimersByTimeAsync(UNREGISTER_TIMEOUT_MS);
    await done;
    jest.useRealTimers();
    expect(mockRpc.mock.calls[1][0]).toBe("unregister_push_device");
  });

  test("sign-out waits for a registration still in flight, then unregisters", async () => {
    let land: (value: { error: unknown }) => void = () => {};
    mockRpc.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
    mockUser = "ada";
    setPushDeviceUser("ada");
    mockToken?.(TOKEN);
    for (let i = 0; i < 20 && mockRpc.mock.calls.length === 0; i += 1) await Promise.resolve();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    const done = unregisterPushDevice();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(mockRpc).toHaveBeenCalledTimes(1);
    land({ error: null });
    await done;
    expect(mockRpc.mock.calls.map((call) => call[0])).toEqual(["register_push_device", "unregister_push_device"]);
  });

  test("an unregister that runs late never touches the next person's phone", async () => {
    await start();
    mockUser = "ben";
    await unregisterPushDevice();
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  test("sign-out calls it while the session is still valid", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    const source = fs.readFileSync(`${__dirname}/../../context/AuthContext.tsx`, "utf8");
    expect(source).toMatch(/await unregisterPushDevice\(\);\s+const \{ error \} = await supabase\.auth\.signOut\(\{ scope \}\);/);
  });
});
