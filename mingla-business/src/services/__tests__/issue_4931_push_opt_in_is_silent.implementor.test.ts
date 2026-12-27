/**
 * #4931 R4-2 — Host start and sign-in never raise the "Open Settings" pop-up or
 * the OS question. The push SDK's optIn() asks for the permission by itself, with
 * that pop-up on, so it may run only once notifications are allowed. The real
 * oneSignalService and pushRegistrationHealth over a fake SDK that behaves so.
 */
process.env.EXPO_PUBLIC_ONESIGNAL_APP_ID = "4505e476-0000-4000-8000-000000000000";
(globalThis as { __DEV__?: boolean }).__DEV__ = false;

const mockPlatform = { OS: "ios" };
const mockActive: ((status: string) => void)[] = [];
jest.mock("react-native", () => ({
  Platform: mockPlatform,
  AppState: { addEventListener: (_: string, listener: (status: string) => void) => mockActive.push(listener) },
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: async () => "1", setItem: async () => {} },
}));

type Permission = "never_asked" | "denied" | "granted";
const phone = {
  permission: "denied" as Permission,
  answer: "granted" as Permission,
  subscriptionId: "sub-1" as string | null,
  linked: null as string | null,
  optedIn: false,
  readFails: false,
  shown: [] as string[],
  calls: [] as string[],
  permissionListeners: [] as ((granted: boolean) => void)[],
  subscriptionListeners: [] as ((change: unknown) => void)[],
};
let mockSession: string | null = "me";
const mockRpcs: { name: string; args: Record<string, unknown> }[] = [];
const TOKEN = "ab".repeat(32);
const ask = async (fallbackToSettings: boolean): Promise<boolean> => {
  if (phone.permission === "never_asked") {
    phone.shown.push("OS question");
    phone.permission = phone.answer;
  } else if (phone.permission === "denied" && fallbackToSettings) phone.shown.push("Open Settings");
  return phone.permission === "granted";
};
jest.mock("react-native-onesignal", () => ({
  LogLevel: { Verbose: 0, Warn: 4 },
  OneSignal: {
    Debug: { setLogLevel: () => {} },
    initialize: () => {},
    login: (id: string) => { phone.calls.push("login"); phone.linked = id; },
    logout: () => { phone.linked = null; },
    User: {
      removeTag: () => {},
      getExternalId: async () => phone.linked,
      pushSubscription: {
        optIn: () => { phone.calls.push("optIn"); phone.optedIn = true; void ask(true); },
        optOut: () => { phone.calls.push("optOut"); phone.optedIn = false; },
        getIdAsync: async () => phone.subscriptionId,
        getTokenAsync: async () => TOKEN,
        getOptedInAsync: async () => phone.optedIn,
        addEventListener: (_: string, listener: (change: unknown) => void) => { phone.subscriptionListeners.push(listener); },
      },
    },
    Notifications: {
      canRequestPermission: async () => {
        if (phone.readFails) throw new Error("no answer");
        // Android learns only from its own question: allowed in Settings still says "can ask".
        return phone.permission === "never_asked" || (mockPlatform.OS === "android" && !phone.shown.includes("OS question"));
      },
      permissionNative: async () => ({ never_asked: 0, denied: 1, granted: 2 })[phone.permission],
      getPermissionAsync: async () => phone.permission === "granted",
      requestPermission: (fallback: boolean) => ask(fallback),
      addEventListener: (event: string, listener: (granted: boolean) => void) => {
        if (event === "permissionChange") phone.permissionListeners.push(listener);
      },
      removeEventListener: () => {},
    },
  },
}));
let mockAction = "none";
let mockServerTakes = 0;
jest.mock("../supabase", () => ({
  supabase: {
    rpc: async (name: string, args: Record<string, unknown>) => {
      mockRpcs.push({ name, args });
      if (mockServerTakes > 0) await new Promise((resolve) => setTimeout(resolve, mockServerTakes));
      return { data: { action: mockAction }, error: null };
    },
    auth: { getSession: async () => ({ data: { session: mockSession === null ? null : { user: { id: mockSession } } } }) },
  },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({ reportNonFatal: () => {} }));
jest.mock("../appVersionIdentity", () => ({ getInstalledNativeBuildVersion: () => "42" }));

let os: typeof import("../oneSignalService");
let health: typeof import("../pushRegistrationHealth");
beforeEach(() => {
  jest.useFakeTimers();
  jest.resetModules();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  Object.assign(phone, { permission: "denied", answer: "granted", subscriptionId: "sub-1", linked: null, optedIn: false, readFails: false, shown: [], calls: [], permissionListeners: [], subscriptionListeners: [] });
  mockPlatform.OS = "ios";
  mockSession = "me";
  mockServerTakes = 0;
  mockActive.length = 0;
  mockRpcs.length = 0;
  mockAction = "none";
  /* eslint-disable @typescript-eslint/no-require-imports */
  os = require("../oneSignalService");
  health = require("../pushRegistrationHealth");
  /* eslint-enable @typescript-eslint/no-require-imports */
  os.initializeOneSignal();
});
afterEach(() => jest.useRealTimers());

/** As AuthContext does: at start with a saved sign-in, and when someone signs in. */
const start = async (reason: "launch" | "sign_in"): Promise<void> => {
  if (reason === "sign_in") os.loginToOneSignal("me");
  const run = health.ensurePushRegistration("me", reason);
  await jest.advanceTimersByTimeAsync(300_000);
  await run;
};

const CASES = (["launch", "sign_in"] as const).flatMap((reason) =>
  (["never_asked", "denied"] as const).flatMap((permission) =>
    // A build without a real OneSignal id never gets a subscription.
    ([["sub-1", "none"], [null, "none"], ["sub-1", "reregister"]] as const).map(
      ([subscriptionId, action]) => [reason, permission, subscriptionId, action] as const)));

test.each(CASES)("%s, notifications %s, subscription %s, server says %s: nothing pops up, and the phone is linked", async (reason, permission, subscriptionId, action) => {
  Object.assign(phone, { permission, subscriptionId });
  mockAction = action;
  await start(reason);
  expect(phone.shown).toEqual([]);
  expect(phone.linked).toBe("me");
  // Never left switched off by a repair that could not finish.
  expect(phone.calls).not.toContain("optOut");
});

test.each(["launch", "sign_in"] as const)("%s with notifications allowed still registers the phone", async (reason) => {
  phone.permission = "granted";
  await start(reason);
  expect(phone.optedIn).toBe(true);
  expect(phone.shown).toEqual([]);
});

test("a yes to the question registers the phone, a no leaves it alone", async () => {
  phone.permission = "never_asked";
  await start("sign_in");
  expect(await os.requestPushPermission()).toBe(true);
  expect(phone.shown).toEqual(["OS question"]);
  expect(phone.optedIn).toBe(true);

  Object.assign(phone, { permission: "never_asked", answer: "denied", optedIn: false, shown: [] });
  expect(await os.requestPushPermission()).toBe(false);
  expect(phone.shown).toEqual(["OS question"]);
  expect(phone.optedIn).toBe(false);
});

test("a permission that cannot be read counts as not allowed", async () => {
  phone.readFails = true;
  await start("sign_in");
  expect(phone.calls).not.toContain("optIn");
});

test("signing out while the permission is read never registers the phone", async () => {
  phone.permission = "granted";
  os.loginToOneSignal("me");
  os.logoutOneSignal();
  await jest.advanceTimersByTimeAsync(0);
  expect(phone.calls).not.toContain("optIn");
});

describe.each(["ios", "android"] as const)("%s: notifications turned on in the phone's Settings, back within 5 minutes", (platform) => {
  /** The SDK re-reads the permission on return and tells of a change; Host also hears "active". */
  const comeBack = async (permission: Permission): Promise<void> => {
    const changed = phone.permission !== permission;
    phone.permission = permission;
    if (changed) for (const tell of phone.permissionListeners) tell(permission === "granted");
    for (const active of mockActive) active("active");
    void health.ensurePushRegistrationOnForeground();
    await jest.advanceTimersByTimeAsync(60_000);
  };
  const optIns = (): number => phone.calls.filter((call) => call === "optIn").length;
  beforeEach(() => { mockPlatform.OS = platform; });

  test("a phone that was opted out earlier is opted in, once per change, with nothing shown", async () => {
    await start("sign_in");
    expect(optIns()).toBe(0);
    await comeBack("granted");
    expect(phone.optedIn).toBe(true);
    await comeBack("granted");
    expect(optIns()).toBe(1);

    await comeBack("denied");
    phone.optedIn = false;
    await comeBack("granted");
    expect(optIns()).toBe(2);
    expect(phone.shown).toEqual([]);
  });

  test("a phone that was never opted out is left to the SDK", async () => {
    await start("sign_in");
    phone.optedIn = true;
    await comeBack("granted");
    expect(optIns()).toBe(0);
  });

  test("a check that read \"off\" and is still reporting does not swallow the change", async () => {
    mockServerTakes = 5_000;
    os.loginToOneSignal("me");
    void health.ensurePushRegistration("me", "sign_in");
    await jest.advanceTimersByTimeAsync(2_500);
    await comeBack("granted");
    expect(phone.optedIn).toBe(true);
  });

  test("never after a sign-out", async () => {
    await start("sign_in");
    os.logoutOneSignal();
    mockSession = null;
    await comeBack("granted");
    expect(phone.calls).not.toContain("optIn");
    expect(phone.linked).toBeNull();
  });

  test("a sign-out while the change is handled wins", async () => {
    await start("sign_in");
    for (const tell of phone.permissionListeners) { phone.permission = "granted"; tell(true); }
    os.logoutOneSignal();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(phone.calls).not.toContain("optIn");
  });

  test("Mingla's own sender hears of it too, even when the SDK's answer is late", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const device = require("../pushDeviceRegistration") as typeof import("../pushDeviceRegistration");
    device.setPushDeviceUser("me");
    await start("sign_in");
    // Back at the front while the SDK still says "off" (Android reads it off the main thread).
    for (const active of mockActive) active("active");
    await jest.advanceTimersByTimeAsync(0);
    phone.permission = "granted";
    for (const tell of phone.subscriptionListeners) tell({ current: { token: TOKEN } });
    await jest.advanceTimersByTimeAsync(0);
    const sent = mockRpcs.filter((rpc) => rpc.name === "register_push_device").map((rpc) => rpc.args.p_permission);
    expect(sent).toEqual([platform === "android" ? "not_determined" : "denied", "granted"]);
  });
});
