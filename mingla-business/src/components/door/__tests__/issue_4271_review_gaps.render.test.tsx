// MINGLA-INVARIANT: I-4389-TTP-SPLASH-HOME-ONLY | issue #4389 | TapToPayAwarenessModal shows by itself only on Home once brand setup is complete; a host request still opens it anywhere.
/**
 * #4271 — Tap to Pay on iPhone review gaps, against Apple's Human Interface
 * Guidelines, before the publishing-review videos:
 *   G1 the awareness splash is Apple's Hero banner with native controls on it
 *   G2 only someone who may accept Apple's terms sees the splash (one shared rule)
 *   G3 iPhone screens say "Tap to Pay on iPhone"; Android never says "iPhone"
 *   G4 every failed state offers "Get help", which opens Help & Support
 *   G5 Settings shows Apple's Tap to Pay symbol on iPhone
 * Mocks mirror issue_4271_apple_surfaces.render.test.tsx.
 *
 * The implementor regression test for these gaps. It was named
 * issue_4271_review_gaps.implementor.test.tsx; it is a render proof, so it is a
 * .render.test.tsx that runs only under jest.issue4271.render.cjs (the stock
 * jest.config.cjs ignores render proofs).
 */
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { Platform } from "react-native";

// react-test-renderer ships no types in this app.
interface ReactTestInstance {
  type: unknown;
  props: Record<string, any>;
  children: (ReactTestInstance | string)[];
  findAll: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
}
interface ReactTestRenderer {
  root: ReactTestInstance;
  unmount: () => void;
  toJSON: () => unknown;
}
const renderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => ReactTestRenderer;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};
const { act } = renderer;

// Every tree a test mounts is unmounted after it, so no screen keeps polling or
// ticking once Jest tears the environment down (the lane must exit 0).
const mountedTrees: ReactTestRenderer[] = [];
const createTree = renderer.create;
renderer.create = (element: React.ReactElement): ReactTestRenderer => {
  const created = createTree(element);
  mountedTrees.push(created);
  return created;
};
afterEach(() => {
  act(() => {
    for (let tree = mountedTrees.pop(); tree; tree = mountedTrees.pop()) tree.unmount();
  });
});

const mockIconNames: string[] = [];
jest.mock("../../ui/Icon", () => ({
  Icon: ({ name }: { name: string }) => {
    mockIconNames.push(name);
    return null;
  },
}));
jest.mock("../../ui/Button", () => {
  const { Pressable, Text } = jest.requireActual("react-native");
  const ReactLocal = jest.requireActual("react");
  return {
    Button: (props: { label: string; onPress: () => void; disabled?: boolean; testID?: string }) =>
      ReactLocal.createElement(
        Pressable,
        { onPress: props.onPress, disabled: props.disabled, testID: props.testID },
        ReactLocal.createElement(Text, null, props.label),
      ),
  };
});

let mockLive = false;
let mockBrandId: string | null = "brand-1";
const mockInitialize = jest.fn(async () => ({}));
const mockEasyConnect = jest.fn(async (_params: Record<string, unknown>) => ({}));
const mockProviderMounts = jest.fn();
const mockSdk = {
  StripeTerminalProvider: ({ children }: { children: React.ReactNode }) => {
    mockProviderMounts();
    return children;
  },
  useStripeTerminal: () => ({
    initialize: mockInitialize,
    disconnectReader: jest.fn(async () => ({})),
    clearCachedCredentials: jest.fn(async () => ({})),
    getConnectedReader: jest.fn(async () => null),
    easyConnect: mockEasyConnect,
    supportsReadersOfType: jest.fn(async () => ({ readerSupportResult: true })),
  }),
  requestNeededAndroidPermissions: jest.fn(async () => ({})),
};
jest.mock("../../../services/terminal/terminalSdk", () => ({
  loadTerminalSdk: () => mockSdk,
  isTerminalNativeModulePresent: () => true,
}));
jest.mock("../../../hooks/useTapToPayRelease", () => ({
  useTapToPayRelease: () => ({ live: mockLive }),
  tapToPayLive: () => mockLive,
}));
// #4389 — a brand whose payments are set up (Get started opens Tap to Pay
// setup); the #4389 case below flips it to a brand still in setup.
let mockBrandData: Record<string, unknown> = { id: "brand-1", displayName: "Door Brand", paymentProvider: "stripe", defaultCurrency: "GBP", stripeStatus: "active", chargesEnabled: true };
jest.mock("../../../hooks/useBrands", () => ({
  useBrand: () => ({ data: mockBrandData }),
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1" }, isAuthReady: true }),
}));
jest.mock("../../../store/currentBrandStore", () => ({
  useCurrentBrandId: () => mockBrandId,
}));
let mockRole: { rank: number; isLoading: boolean } = { rank: 60, isLoading: false };
jest.mock("../../../hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => mockRole,
}));
const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockAvailability: Record<string, unknown> = { available: true, needsSetup: true, reason: "ok" };
jest.mock("../../../hooks/useTapToPayAvailability", () => ({
  ...jest.requireActual("../../../hooks/useTapToPayAvailability"),
  useTapToPayAvailability: () => mockAvailability,
}));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    brand: { id: "brand-1", displayName: "Door Brand", defaultCurrency: "GBP" },
    event: { id: "event-1", brandId: "brand-1", currency: "GBP", tickets: [] },
  }),
}));
// #4389 — the splash auto-shows only on Home with brand setup complete.
let mockPathname = "/home";
let mockSetupComplete = true;
jest.mock("../../../hooks/useBrandSetupChecklist", () => ({
  useBrandSetupChecklist: () => ({ data: { facts: { complete: mockSetupComplete } } }),
}));
jest.mock("expo-router", () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ replace: mockReplace, push: mockPush, back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
  Stack: () => null,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../../ui/IconChrome", () => {
  const mocked: { lastOnPress?: () => void; IconChrome?: unknown } = {};
  mocked.IconChrome = ({ onPress }: { onPress: () => void }) => {
    mocked.lastOnPress = onPress;
    return null;
  };
  return mocked;
});
jest.mock("../../ui/Spinner", () => ({ Spinner: () => null }));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("../../../hooks/useEventDoorSales", () => ({
  doorSaleKeys: { byEvent: () => ["door-sales"] },
}));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { success: jest.fn() } }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));
jest.mock("../../../services/terminal/doorTapEdge", () => ({
  fetchDoorTapLocation: jest.fn(async () => "tml_1"),
  fetchTerminalConnectionToken: jest.fn(async () => "pst"),
  createDoorPayCodeForLines: jest.fn(async () => ({ codeId: "code-1" })),
  createDoorTapIntent: jest.fn(async () => ({
    paymentIntentId: "pi_1",
    clientSecret: "pi_1_secret",
    totalCents: 3135,
    currency: "GBP",
    stripeAccountId: "acct_1",
    locationId: "tml_1",
    feeCents: 135,
    subtotalCents: 3000,
  })),
  completeDoorTapIntent: jest.fn(async () => ({ orderId: "o1", ticketIds: ["t1"], receiptQueued: false, replayed: false })),
  cancelDoorTapIntent: jest.fn(async () => undefined),
  markDoorTapOutcomeSeen: jest.fn(async () => undefined),
  DoorTapError: class DoorTapError extends Error {
    code: string;
    detail: string | null;
    constructor(code: string, detail: string | null = null) {
      super(code);
      this.code = code;
      this.detail = detail;
    }
  },
}));
jest.mock("../../../diagnostics/reportNonFatal", () => ({ reportNonFatal: jest.fn() }));
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn() }, rpc: jest.fn() },
}));
jest.mock("../../../services/terminal/howToTap", () => ({
  isTapToPayIphoneEntitled: () => true,
  showHowToTapEducation: jest.fn(async () => "shown"),
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  },
}));


// eslint-disable-next-line import/first
import AsyncStorage from "@react-native-async-storage/async-storage";
// eslint-disable-next-line import/first
import { TapToPayAwarenessModal, openTapToPayAwareness, tapAwarenessAutoShowAllowed } from "../tap/TapToPayAwarenessModal";
// eslint-disable-next-line import/first
import { TapNotOnThisPhone } from "../tap/TapNotOnThisPhone";
// eslint-disable-next-line import/first
import { TapUpdateIos } from "../tap/TapUpdateIos";
// eslint-disable-next-line import/first
import { TapToPaySaleScreen } from "../tap/TapToPaySaleScreen";
// eslint-disable-next-line import/first
import { TapToPaySetupScreen } from "../tap/TapToPaySetupScreen";
// eslint-disable-next-line import/first
import { encodeTapToPayDraft } from "../../../services/terminal/tapToPayDraft";
// eslint-disable-next-line import/first
import { resetTapToPaySessionForTests, updateTapToPaySession } from "../../../services/terminal/tapToPaySession";
// eslint-disable-next-line import/first
import { tapToPayMayAcceptTerms, BRAND_ROLE_RANK } from "../../../utils/brandRole";
// eslint-disable-next-line import/first
import { HELP_AND_SUPPORT_ROUTE } from "../../../constants/supportHostFacing";
// eslint-disable-next-line import/first
import {
  TAP_TO_PAY_AWARENESS,
  TAP_TO_PAY_DISCLAIMERS,
  type TapToPayAwarenessAssets,
} from "../../../constants/tapToPayMarketing";

jest.setTimeout(60_000);

const BIZ_ROOT = path.join(__dirname, "..", "..", "..", "..");
const read = (rel: string): string => fs.readFileSync(path.join(BIZ_ROOT, rel), "utf8");

const flush = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await flush();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
const mount = (element: React.ReactElement): ReactTestRenderer => {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(element);
  });
  return tree as ReactTestRenderer;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join(" ");
const pressables = (root: ReactTestInstance, id: string): ReactTestInstance[] =>
  root.findAll((n) => n.props.testID === id && typeof n.props.onPress === "function");
const withOs = (os: string, version: string): void => {
  Object.defineProperty(Platform, "OS", { value: os, configurable: true });
  Object.defineProperty(Platform, "Version", { value: version, configurable: true });
};

/** A bare "Tap to Pay" that isn't the start of "Tap to Pay on iPhone". */
const BARE_NAME = /Tap to Pay(?! on iPhone)/;

const DRAFT = encodeTapToPayDraft({
  lines: [{ ticketTypeId: "tier-1", quantity: 2 }],
  eventDateId: null,
  buyerPhone: null,
  phoneCountryIso: null,
} as never);

const client = (overrides: Record<string, unknown> = {}) => ({
  ensureReaderConnected: async () => ({}),
  checkDeviceSupport: async () => ({ supported: true }),
  retrievePaymentIntent: async () => ({ paymentIntent: { id: "pi_1" } }),
  collectPaymentMethod: async () => ({ paymentIntent: { id: "pi_1", status: "requires_confirmation" } }),
  confirmPaymentIntent: async () => ({ paymentIntent: { id: "pi_1", status: "succeeded" } }),
  cancelCollectPaymentMethod: async () => ({}),
  ...overrides,
});

const sale = async (
  session: Record<string, unknown>,
  availability: Record<string, unknown> = { available: true, needsSetup: false, reason: "ok" },
): Promise<ReactTestRenderer> => {
  resetTapToPaySessionForTests();
  mockAvailability = availability;
  updateTapToPaySession(session as never);
  const tree = mount(<TapToPaySaleScreen eventId="event-1" saleId="new" rawDraft={DRAFT} />);
  await settle();
  return tree;
};

const setup = async (
  availability: Record<string, unknown>,
  session: Record<string, unknown> = { status: "ready", client: client() },
): Promise<ReactTestRenderer> => {
  resetTapToPaySessionForTests();
  mockAvailability = availability;
  updateTapToPaySession(session as never);
  const tree = mount(<TapToPaySetupScreen eventId="event-1" rawDraft={null} />);
  await settle();
  return tree;
};

/** "Get help" is there, is one real tap, and opens Help & Support. */
const expectHelpOpensSupport = (root: ReactTestInstance): void => {
  const help = pressables(root, "tap-get-help");
  expect(help).toHaveLength(1);
  expect(textOf(help[0] as ReactTestInstance)).toContain("Get help");
  mockPush.mockClear();
  act(() => {
    (help[0] as ReactTestInstance).props.onPress();
  });
  expect(mockPush).toHaveBeenCalledTimes(1);
  // [TEST-MOD #4420] "Get help" opens Support with "A person" selected.
  expect(mockPush).toHaveBeenCalledWith("/account/support?tab=support&mode=person");
};

beforeEach(() => {
  withOs("ios", "18.1");
  mockRole = { rank: 60, isLoading: false };
  mockLive = true;
  mockBrandId = "brand-1";
  mockPush.mockClear();
  mockReplace.mockClear();
});
afterAll(() => withOs("ios", "18.1"));

describe("G1 the awareness splash is Apple's Hero banner", () => {
  const assets = TAP_TO_PAY_AWARENESS as TapToPayAwarenessAssets;
  const owner = async (): Promise<ReactTestRenderer> => {
    mockRole = { rank: BRAND_ROLE_RANK.brand_owner, isLoading: false };
    (AsyncStorage.getItem as jest.Mock).mockReset();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const tree = mount(<TapToPayAwarenessModal />);
    await settle();
    return tree;
  };
  const one = (root: ReactTestInstance, id: string): ReactTestInstance => {
    const found = root.findAll((n) => n.props.testID === id && typeof n.type !== "string");
    expect([id, found.length > 0]).toEqual([id, true]);
    return found[0] as ReactTestInstance;
  };
  const styleOf = (node: ReactTestInstance): Record<string, unknown> => {
    const raw = typeof node.props.style === "function" ? node.props.style({ pressed: false }) : node.props.style;
    return Object.assign({}, ...[raw].flat(3).filter(Boolean));
  };
  const near = (value: unknown, percent: number): void => {
    expect(typeof value).toBe("string");
    expect(String(value).endsWith("%")).toBe(true);
    expect(Math.abs(parseFloat(String(value)) - percent)).toBeLessThan(0.01);
  };

  test("the asset set is on, by default, with the art's own words for VoiceOver", async () => {
    expect(assets).not.toBeNull();
    expect(assets.frame).toEqual({ width: 2160, height: 3840 });
    const { root } = await owner();
    const art = one(root, "tap-awareness-art");
    expect(art.props.accessibilityRole).toBe("image");
    expect(art.props.accessibilityLabel).toBe(
      "Tap to Pay on iPhone. Accept physical debit and credit cards as well as Apple Pay and other digital wallets. Right on your iPhone.",
    );
    expect(art.props.source).toBe(assets.hero);
  });

  test("Get started: exact label, opens setup for this brand, marks seen", async () => {
    const { root } = await owner();
    const cta = one(root, "tap-awareness-get-started");
    expect(textOf(cta).replace(/\s+/g, " ").trim()).toBe("Get started");
    expect(cta.props.accessibilityLabel).toBe("Get started");
    act(() => {
      cta.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith("/account/tap-to-pay?brandId=brand-1");
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("mingla.tapToPay.awarenessSeen.v1.user-1", "1");
    expect(root.findAll((n) => n.props.testID === "tap-awareness-modal")).toHaveLength(0);
  });

  test("Not now: dismisses and marks seen, and never opens setup", async () => {
    const { root } = await owner();
    act(() => {
      one(root, "tap-awareness-not-now").props.onPress();
    });
    expect(mockPush).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).toHaveBeenCalledWith("mingla.tapToPay.awarenessSeen.v1.user-1", "1");
    expect(root.findAll((n) => n.props.testID === "tap-awareness-modal")).toHaveLength(0);
  });

  test("Terms apply. opens Apple's three disclaimers in the app, and Close hides them", async () => {
    const { root } = await owner();
    const terms = one(root, "tap-awareness-terms");
    expect(terms.props.accessibilityRole).toBe("link");
    expect(terms.props.accessibilityLabel).toBe("Terms apply. Show Tap to Pay on iPhone terms");
    expect(root.findAll((n) => n.props.testID === "tap-awareness-terms-sheet")).toHaveLength(0);
    act(() => {
      terms.props.onPress();
    });
    const sheet = textOf(one(root, "tap-awareness-terms-sheet"));
    expect(sheet).toContain("Tap to Pay on iPhone requires a supported payment app and the latest version of iOS.");
    expect(sheet).toContain("https://developer.apple.com/tap-to-pay/regions/");
    expect(sheet).toContain("Apple Pay is a service provided by Apple Payments Services LLC");
    expect(sheet).toContain("is a trademark owned by and used with permission of EMVCo, LLC.");
    expect(sheet).not.toContain("Store and Forward");
    expect(TAP_TO_PAY_DISCLAIMERS).toHaveLength(3);
    act(() => {
      one(root, "tap-awareness-terms-close").props.onPress();
    });
    expect(root.findAll((n) => n.props.testID === "tap-awareness-terms-sheet")).toHaveLength(0);
    // Reading the terms is not a decision: the splash stays and is not marked seen.
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  test("the controls sit at Apple's template positions, as fractions of the image box", async () => {
    const { root } = await owner();
    const cta = styleOf(one(root, "tap-awareness-get-started"));
    near(cta.left, 9.91);
    near(cta.top, 78.8);
    near(cta.minWidth, 26.85);
    near(cta.minHeight, 5.83);
    expect(cta.borderRadius).toBe(999);
    expect(cta.borderWidth).toBe(1);
    const notNow = styleOf(one(root, "tap-awareness-not-now"));
    near(notNow.left, 9.91);
    near(notNow.top, 86.72);
    expect(notNow.minHeight).toBeGreaterThanOrEqual(44);
    const terms = styleOf(one(root, "tap-awareness-terms"));
    near(terms.left, 9.63);
    near(terms.top, 95.78);
    near(terms.width, 18.47);
    near(terms.height, 1.74);
  });

  test("the image box is 9:16 and the terms target reaches 44pt", async () => {
    const { root } = await owner();
    const box = styleOf(root.findAll((n) => n.props.testID === "tap-awareness-box")[0] as ReactTestInstance);
    expect(Math.abs((box.width as number) / (box.height as number) - 9 / 16)).toBeLessThan(0.001);
    const terms = one(root, "tap-awareness-terms");
    const height = ((box.height as number) * assets.terms.height) / assets.frame.height;
    expect(height + terms.props.hitSlop.top + terms.props.hitSlop.bottom).toBeGreaterThanOrEqual(44);
  });

  test("with the assets switched off nothing renders, even for an owner", async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    const tree = mount(<TapToPayAwarenessModal assets={null} />);
    await settle();
    expect(tree.toJSON()).toBeNull();
  });

  test("the web build of the splash imports none of it", () => {
    const web = read("src/components/door/tap/TapToPayAwarenessModal.web.tsx");
    expect(web).not.toMatch(/tapToPayMarketing|assets\/tap-to-pay/);
  });
});

describe("G2 only someone who may accept Apple's terms sees the splash", () => {
  const shown = async (rank: number): Promise<boolean> => {
    mockRole = { rank, isLoading: false };
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    const { root } = mount(<TapToPayAwarenessModal />);
    await settle();
    return root.findAll((n) => n.props.testID === "tap-awareness-modal").length > 0;
  };

  test("the one rule: brand owner and brand admin yes, everyone below no", () => {
    expect(tapToPayMayAcceptTerms(BRAND_ROLE_RANK.brand_owner)).toBe(true);
    expect(tapToPayMayAcceptTerms(BRAND_ROLE_RANK.brand_admin)).toBe(true);
    expect(tapToPayMayAcceptTerms(BRAND_ROLE_RANK.event_manager)).toBe(false);
    expect(tapToPayMayAcceptTerms(BRAND_ROLE_RANK.finance_manager)).toBe(false);
    expect(tapToPayMayAcceptTerms(BRAND_ROLE_RANK.scanner)).toBe(false);
    expect(tapToPayMayAcceptTerms(0)).toBe(false);
  });

  test("an event manager never sees it; a brand admin and owner do", async () => {
    expect(await shown(BRAND_ROLE_RANK.event_manager)).toBe(false);
    expect(await shown(BRAND_ROLE_RANK.brand_admin)).toBe(true);
    expect(await shown(BRAND_ROLE_RANK.brand_owner)).toBe(true);
  });

  test("iPhone only: Android renders nothing even with assets and an owner; iPhone renders", async () => {
    withOs("android", "34");
    expect(await shown(BRAND_ROLE_RANK.brand_owner)).toBe(false);
    withOs("ios", "18.1");
    expect(await shown(BRAND_ROLE_RANK.brand_owner)).toBe(true);
  });

  test("setup and the splash both use the shared rule and restate no rank", () => {
    for (const rel of ["src/components/door/tap/TapToPaySetupScreen.tsx", "src/components/door/tap/TapToPayAwarenessModal.tsx"]) {
      const code = read(rel);
      expect([rel, code.includes('import { tapToPayMayAcceptTerms } from "../../../utils/brandRole";')]).toEqual([rel, true]);
      expect([rel, code.includes("tapToPayMayAcceptTerms(role.rank)")]).toEqual([rel, true]);
      expect([rel, /BRAND_ROLE_RANK/.test(code)]).toEqual([rel, false]);
      expect([rel, /export const tapToPayMayAcceptTerms/.test(code)]).toEqual([rel, false]);
    }
  });
});

describe("G3 iPhone says the full name, Android never says iPhone", () => {
  const screens = async (): Promise<Record<string, string>> => ({
    setupNotAvailable: textOf((await setup({ available: false, needsSetup: false, reason: "paystack" })).root),
    setupNotOnThisPhone: textOf((await setup({ available: false, needsSetup: false, reason: "unsupported_device" })).root),
    saleNotAvailable: textOf((await sale({ status: "ready", client: client() }, { available: false, needsSetup: false, reason: "paystack" })).root),
    saleDidNotStart: textOf((await sale({ status: "error", client: null, errorMessage: null })).root),
    notOnThisPhone: textOf(mount(<TapNotOnThisPhone onUsePayCode={jest.fn()} />).root),
  });

  test("iPhone: each limit and failure title and body names Tap to Pay on iPhone", async () => {
    const text = await screens();
    expect(text.setupNotAvailable).toContain("Tap to Pay on iPhone isn't available here");
    expect(text.saleNotAvailable).toContain("Tap to Pay on iPhone isn't available here");
    expect(text.saleDidNotStart).toContain("Tap to Pay on iPhone didn't start");
    expect(text.notOnThisPhone).toContain("Tap to Pay on iPhone needs iPhone XS or newer"); // #4389 wording
    expect(text.setupNotOnThisPhone).toContain("Tap to Pay on iPhone needs iPhone XS or newer");
    for (const [name, value] of Object.entries(text)) expect([name, BARE_NAME.test(value)]).toEqual([name, false]);
  });

  test("iPhone: the sale's failed results never say a bare Tap to Pay", async () => {
    const results = [
      await sale({ status: "ready", client: client({ collectPaymentMethod: async () => ({ error: { code: "CANCELED" } }) }) }),
      await sale({ status: "ready", client: client({ ensureReaderConnected: async () => ({ error: { nativeErrorCode: 3910 } }) }) }),
      await sale({ status: "ready", client: client({ ensureReaderConnected: async () => ({ error: { code: "STRIPE_API_CONNECTION_ERROR" } }) }) }),
    ];
    for (const tree of results) expect(BARE_NAME.test(textOf(tree.root))).toBe(false);
  });

  test("Android: the same screens never say iPhone", async () => {
    withOs("android", "34");
    const text = await screens();
    expect(text.setupNotAvailable).toContain("Tap to Pay isn't available here");
    expect(text.saleDidNotStart).toContain("Tap to Pay didn't start");
    for (const [name, value] of Object.entries(text)) expect([name, value.includes("iPhone")]).toEqual([name, false]);
  });

  test("no door/tap screen hard-codes the short name in a title", () => {
    const dir = path.join(BIZ_ROOT, "src/components/door/tap");
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".tsx")) continue;
      const code = fs.readFileSync(path.join(dir, file), "utf8");
      expect([file, /title="Tap to Pay|title=\{`\$\{TAP_TO_PAY_SHORT\}/.test(code)]).toEqual([file, false]);
    }
  });
});

describe("G4 every failed state offers Get help, and it opens Help & Support", () => {
  // #4734 SC-18/19 moved the support entry off the Account tab (support now
  // lives with the chats), so this proves "Get help" points at the real Help &
  // Support screen rather than at an Account row.
  test("it opens the real Help & Support route", () => {
    expect(HELP_AND_SUPPORT_ROUTE).toBe("/account/support");
    expect(read("app/account/support.tsx")).toContain("Help & Support");
    expect(read("app/(tabs)/account.tsx")).not.toContain('"/account/support"');
  });

  describe("setup", () => {
    test("Ask an admin", async () => {
      mockRole = { rank: BRAND_ROLE_RANK.scanner, isLoading: false };
      const { root } = await setup({ available: true, needsSetup: true, reason: "ok" });
      expect(textOf(root)).toContain("Ask an admin");
      expectHelpOpensSupport(root);
    });
    // #4389 — the device state says why, never "can't take taps".
    test("not on this phone: says why", async () => {
      const { root } = await setup({ available: false, needsSetup: false, reason: "unsupported_device" });
      expect(textOf(root)).toContain("Tap to Pay on iPhone needs iPhone XS or newer with the latest iOS.");
      expect(textOf(root)).not.toContain("can't take taps");
      expectHelpOpensSupport(root);
    });
    test("Update iOS", async () => {
      const { root } = await setup({ available: false, needsSetup: false, reason: "ios_update_required" });
      expect(textOf(root)).toContain("Update iOS to use Tap to Pay on iPhone");
      expectHelpOpensSupport(root);
    });
    test("not available for this brand", async () => {
      const { root } = await setup({ available: false, needsSetup: false, reason: "paystack" });
      expect(textOf(root)).toContain("isn't available here");
      expectHelpOpensSupport(root);
    });
    test("a setup press that failed", async () => {
      const { root } = await setup(
        { available: true, needsSetup: true, reason: "ok" },
        { status: "ready", client: client({ ensureReaderConnected: async () => ({ error: { code: "STRIPE_API_CONNECTION_ERROR" } }) }) },
      );
      expect(pressables(root, "tap-get-help")).toHaveLength(0);
      await act(async () => {
        pressables(root, "tap-setup-start")[0]?.props.onPress();
        await Promise.resolve();
      });
      await settle();
      expect(textOf(root)).toContain("Couldn't finish setting up Tap to Pay on iPhone");
      expectHelpOpensSupport(root);
    });
  });

  describe("sale", () => {
    const failing: [string, Record<string, unknown>, Record<string, unknown> | undefined, string][] = [
      [
        "declined",
        {
          status: "ready",
          client: client({
            confirmPaymentIntent: async () => ({
              error: { code: "DECLINED_BY_STRIPE_API", paymentIntent: { id: "pi_1", status: "requires_payment_method" } },
            }),
          }),
        },
        undefined,
        "tap-state-declined",
      ],
      [
        "timed out",
        { status: "ready", client: client({ collectPaymentMethod: async () => ({ error: { code: "CARD_READ_TIMED_OUT" } }) }) },
        undefined,
        "tap-state-timed_out",
      ],
      [
        "cancelled",
        { status: "ready", client: client({ collectPaymentMethod: async () => ({ error: { code: "CANCELED" } }) }) },
        undefined,
        "tap-state-cancelled",
      ],
      [
        "card can't be tapped",
        { status: "ready", client: client({ collectPaymentMethod: async () => ({ error: { code: "x", message: "offline_pin_required" } }) }) },
        undefined,
        "tap-state-needs_pin",
      ],
      [
        "reader problem",
        { status: "ready", client: client({ ensureReaderConnected: async () => ({ error: { nativeErrorCode: 3910 } }) }) },
        undefined,
        "tap-state-reader_problem",
      ],
      ["didn't start", { status: "error", client: null, errorMessage: "Couldn't start." }, undefined, "tap-state-terminal_error"],
      [
        "not available here",
        { status: "ready", client: client() },
        { available: false, needsSetup: false, reason: "paystack" },
        "tap-state-not_available",
      ],
      [
        "not on this phone",
        { status: "ready", client: client() },
        { available: false, needsSetup: false, reason: "unsupported_device" },
        "tap-not-on-this-phone",
      ],
      [
        "update iOS",
        { status: "ready", client: client() },
        { available: true, needsSetup: false, reason: "ios_update_required" },
        "tap-state-ios_update_required",
      ],
    ];
    test.each(failing)("%s", async (_name, session, availability, stateId) => {
      const { root } = await sale(session, availability);
      expect(root.findAll((n) => n.props.testID === stateId).length).toBeGreaterThan(0);
      expectHelpOpensSupport(root);
    });

    test("payment didn't start", async () => {
      const edge = jest.requireMock("../../../services/terminal/doorTapEdge") as {
        createDoorTapIntent: jest.Mock;
        DoorTapError: new (code: string, detail?: string | null) => Error;
      };
      edge.createDoorTapIntent.mockRejectedValueOnce(new edge.DoorTapError("door_ticket_capacity_exceeded"));
      const { root } = await sale({ status: "ready", client: client() });
      expect(textOf(root)).toContain("Payment didn't start");
      expectHelpOpensSupport(root);
    });

    test("payment didn't start because tax is added at checkout", async () => {
      const edge = jest.requireMock("../../../services/terminal/doorTapEdge") as {
        createDoorTapIntent: jest.Mock;
        DoorTapError: new (code: string, detail?: string | null) => Error;
      };
      edge.createDoorTapIntent.mockRejectedValueOnce(new edge.DoorTapError("door_tax_added_at_checkout"));
      const { root } = await sale({ status: "ready", client: client() });
      expect(textOf(root)).toContain("Payment didn't start");
      expectHelpOpensSupport(root);
    });

    test("paid offers no Get help", async () => {
      const { root } = await sale({ status: "ready", client: client() });
      expect(root.findAll((n) => n.props.testID === "tap-state-approved").length).toBeGreaterThan(0);
      expect(pressables(root, "tap-get-help")).toHaveLength(0);
    });
  });

  test("the shared screens hide Get help when given nowhere to go (no dead tap)", () => {
    expect(pressables(mount(<TapNotOnThisPhone onUsePayCode={jest.fn()} />).root, "tap-get-help")).toHaveLength(0);
    expect(pressables(mount(<TapUpdateIos onUsePayCode={jest.fn()} />).root, "tap-get-help")).toHaveLength(0);
  });
});

describe("G5 Tap to Pay's entry lives on Home, with Apple's symbol", () => {
  // #4389 HT (Seth approved): the Tap to Pay row moved from Account to the
  // Home card. Account carries no Tap to Pay row; the Home card carries the
  // Tap to Pay symbol (Apple's SF Symbol on iPhone, via TapToPayIcon), and
  // "Get started" opens Apple's awareness splash before setup.
  test("Account has no Tap to Pay row; the Home card uses TapToPayIcon", () => {
    const account = read("app/(tabs)/account.tsx");
    expect(account).not.toMatch(/TapToPayIcon|\/account\/tap-to-pay|label="Tap to Pay/);
    const card = read("src/components/home/HomeTapToPayCard.tsx");
    expect(card).toContain('import { TapToPayIcon } from "../door/tap/TapToPayIcon";');
    expect(card).toContain("<TapToPayIcon size={22} />");
    const home = read("app/(tabs)/home.tsx");
    expect(home).toContain("if (openTapToPayAwareness(currentBrand.id)) return;");
  });
  test("TapToPayIcon on iPhone is Apple's wave.3.right.circle.fill SF Symbol", () => {
    jest.isolateModules(() => {
      jest.doMock("expo-symbols", () => ({
        SymbolView: (props: { name: string; testID?: string }) => {
          const { Text } = jest.requireActual("react-native");
          return React.createElement(Text, { testID: props.testID }, props.name);
        },
      }), { virtual: true });
      const { TapToPayIcon } = require("../tap/TapToPayIcon") as typeof import("../tap/TapToPayIcon");
      const { root } = mount(<TapToPayIcon size={18} />);
      expect(textOf(root)).toContain("wave.3.right.circle.fill");
    });
  });
});

// #4389 (Seth, device: the splash "just opened from nowhere" during brand
// setup). The automatic once-only showing happens only on the Home tab with
// brand setup complete; a host's own request opens it anywhere; the seen flag
// is written only after it was shown.
describe("#4389 the awareness splash never opens by itself outside Home", () => {
  const shownAt = async (pathname: string, complete: boolean): Promise<boolean> => {
    mockPathname = pathname;
    mockSetupComplete = complete;
    mockRole = { rank: BRAND_ROLE_RANK.brand_owner, isLoading: false };
    (AsyncStorage.getItem as jest.Mock).mockReset();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockClear();
    const tree = mount(<TapToPayAwarenessModal />);
    await settle();
    const shown = tree.root.findAll((n) => n.props.testID === "tap-awareness-modal").length > 0;
    act(() => tree.unmount());
    return shown;
  };
  afterEach(() => {
    mockPathname = "/home";
    mockSetupComplete = true;
  });

  test("no auto-show on any setup, bank-setup, door or checkout route (setup complete or not)", async () => {
    for (const path of [
      "/brand/new",
      "/brand/brand-1/setup",
      "/brand/brand-1/connect",
      "/brand/brand-1/payments/onboard",
      "/event/event-1/door/sell",
      "/checkout/event-1",
      "/ari",
    ]) {
      expect([path, await shownAt(path, true)]).toEqual([path, false]);
    }
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });

  test("no auto-show on Home while brand setup is incomplete", async () => {
    expect(await shownAt("/home", false)).toBe(false);
  });

  test("auto-shows once on Home when brand setup is complete", async () => {
    expect(await shownAt("/home", true)).toBe(true);
  });

  test("a host's own request opens it anywhere (setup route, setup incomplete)", async () => {
    mockPathname = "/brand/brand-1/setup";
    mockSetupComplete = false;
    mockRole = { rank: BRAND_ROLE_RANK.brand_owner, isLoading: false };
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue("1");
    const tree = mount(<TapToPayAwarenessModal />);
    await settle();
    expect(tree.root.findAll((n) => n.props.testID === "tap-awareness-modal")).toHaveLength(0);
    act(() => {
      expect(openTapToPayAwareness("brand-1")).toBe(true);
    });
    await settle();
    expect(tree.root.findAll((n) => n.props.testID === "tap-awareness-modal").length).toBeGreaterThan(0);
    act(() => tree.unmount());
  });

  test("the rule: Home only, and only with setup complete", () => {
    expect(tapAwarenessAutoShowAllowed({ pathname: "/home", setupComplete: true })).toBe(true);
    expect(tapAwarenessAutoShowAllowed({ pathname: "/home/", setupComplete: true })).toBe(true);
    expect(tapAwarenessAutoShowAllowed({ pathname: "/home", setupComplete: false })).toBe(false);
    expect(tapAwarenessAutoShowAllowed({ pathname: "/brand/b/setup", setupComplete: true })).toBe(false);
    expect(tapAwarenessAutoShowAllowed({ pathname: null, setupComplete: true })).toBe(false);
  });
});

// #4389 (iPhone 15 recording): Get started for a US brand still in setup led
// to "isn't available here … can't take taps". It now finishes setup first.
describe("#4389 Get started for a brand without a payment account", () => {
  afterEach(() => {
    mockBrandData = { id: "brand-1", displayName: "Door Brand", paymentProvider: "stripe", defaultCurrency: "GBP", stripeStatus: "active", chargesEnabled: true };
  });
  test("opens brand setup at Get paid, not Tap to Pay setup", async () => {
    mockBrandData = { id: "brand-1", displayName: "Door Brand", paymentProvider: "stripe", defaultCurrency: "USD", payoutCountry: "US", stripeStatus: "not_connected" };
    mockPathname = "/home";
    mockSetupComplete = true;
    mockRole = { rank: BRAND_ROLE_RANK.brand_owner, isLoading: false };
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    mockPush.mockClear();
    const tree = mount(<TapToPayAwarenessModal />);
    await settle();
    const cta = tree.root.findAll((n) => n.props.testID === "tap-awareness-get-started" && typeof n.type !== "string")[0];
    act(() => {
      cta?.props.onPress();
    });
    expect(mockPush).toHaveBeenCalledWith("/brand/brand-1/setup?step=pay");
    act(() => tree.unmount());
  });
});
