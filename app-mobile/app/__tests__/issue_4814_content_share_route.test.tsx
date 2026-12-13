/* eslint-disable @typescript-eslint/no-require-imports */
// MINGLA-INVARIANT: I-4814-DECK-KINDS-OPEN-IN-DECK | issue #4814 | A place or curated content share never renders the standalone /s/ screen while signed in; it opens as the expanded card on the deck, or is saved to resume after sign-in and onboarding.
/**
 * #4814 (RC-1, RC-4a) — the /s/<code> route hands a place or curated share to
 * the deck instead of rendering its own read-only screen.
 *
 *   signed in  → sharedCardArrivalStore.open({...}) and leave for `/`
 *   signed out → save `{url:'/s/<code>?resume=1', router:true}` and leave for `/`
 *   ?resume=1  → arrival 'resume'
 *   event      → router.replace(webPath), unchanged
 *   410        → the existing "This share has ended" error, unchanged
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS-ON-REVERT: delete the `place`/`curated` hand-off branch in
 * app/s/[code].tsx and the place cases render the standalone screen (the store
 * stays empty and no replace to `/` happens).
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const CODE = "Aa0Bb1Cc2Dd3Ee4F";
const mockRouter = { replace: jest.fn(), dismissTo: jest.fn(), canDismiss: jest.fn(() => false), push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) };
let mockParams: Record<string, string> = { code: CODE };
let mockSession: { user: { id: string } } | null = { user: { id: "viewer-1" } };
const mockStorage: Record<string, string> = {};
let mockRead: () => Promise<unknown> = async () => ({});
let mockProfile: { id: string; has_completed_onboarding: boolean } | null = { id: "viewer-1", has_completed_onboarding: true };
let mockRemoteOnboarded = true;

jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => mockRouter,
}));
jest.mock("@mingla/sharing", () => ({
  isShortShareCode: (v: unknown) => typeof v === "string" && /^[0-9A-Za-z]{16}$/.test(v),
  buildSharePortraitUrl: () => "https://usemingla.com/og/s/x/v1-r2.jpg",
  cleanHttpsUrl: (v: unknown) => v,
  selectPreviewFacts: () => [],
}), { virtual: true });
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    setItem: jest.fn(async (k: string, v: string) => { mockStorage[k] = v; }),
    getItem: jest.fn(async (k: string) => mockStorage[k] ?? null),
  },
}));
jest.mock("../../src/services/contentShareService", () => {
  class ContentShareReadError extends Error {
    code: string;
    constructor(mockCode: string) { super(mockCode); this.code = mockCode; }
  }
  return { ContentShareReadError, readContentShare: () => mockRead() };
});
jest.mock("../../src/services/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: mockSession } }) } },
}));
jest.mock("../../src/utils/authCleanup", () => ({ DEFERRED_DEEPLINK_KEY: "mingla_deferred_deeplink" }));
jest.mock("../../src/store/appStore", () => ({ useAppStore: { getState: () => ({ profile: mockProfile }) } }));
jest.mock("../../src/services/profileAccessService", () => ({
  readMyProfile: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { has_completed_onboarding: mockRemoteOnboarded }, error: null }) }) }),
}));
jest.mock("../../src/services/mixpanelService", () => ({ mixpanelService: { track: jest.fn() } }));
jest.mock("../../src/services/appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../../src/services/contentShareAttribution", () => ({ persistContentShareAttribution: jest.fn(async () => undefined) }));
jest.mock("../../src/services/publicParityNativeAdapter", () => ({
  resolveExplorerContentShareDestination: (_code: string, kind: string, destination: { webPath?: string }) =>
    kind === "place" || kind === "curated" ? null : destination.webPath ?? null,
}));
jest.mock("../../src/components/InAppBrowserProvider", () => ({ useOpenInMingla: () => ({ open: jest.fn() }) }));

const ContentShareRoute = require("../s/[code]").default;
const { useSharedCardArrivalStore } = require("../../src/store/sharedCardArrivalStore");
const { ContentShareReadError } = require("../../src/services/contentShareService");

const share = (kind: string, extra: Record<string, unknown> = {}) => ({
  state: "active", gone: false, shortCode: CODE, version: 3,
  facts: { schemaVersion: "1", kind, title: "Lantern Room" },
  media: null, destination: { kind, ...extra }, publicDetails: null,
  sharedBy: { firstName: "Ada", avatarUrl: null },
});

const flush = async () => {
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await TestRenderer.act(async () => { await Promise.resolve(); });
  }
};
const mounted: import("react-test-renderer").ReactTestRenderer[] = [];
const mount = async () => {
  let root: import("react-test-renderer").ReactTestRenderer | null = null;
  await TestRenderer.act(async () => { root = TestRenderer.create(<ContentShareRoute />); });
  mounted.push(root!);
  await flush();
  return root!;
};
const allText = (root: import("react-test-renderer").ReactTestRenderer): string =>
  root.root.findAll((n) => typeof n.props?.children === "string").map((n) => n.props.children as string).join(" | ");

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { code: CODE };
  mockSession = { user: { id: "viewer-1" } };
  mockProfile = { id: "viewer-1", has_completed_onboarding: true };
  mockRemoteOnboarded = true;
  for (const k of Object.keys(mockStorage)) delete mockStorage[k];
  useSharedCardArrivalStore.getState().clear();
});
afterEach(() => {
  while (mounted.length > 0) { const r = mounted.pop()!; TestRenderer.act(() => r.unmount()); }
});

describe("#4814 /s/<code> route", () => {
  it("signed in: a place opens on the deck, never the standalone screen", async () => {
    mockRead = async () => share("place");
    const root = await mount();
    expect(useSharedCardArrivalStore.getState().pending).toEqual({
      code: CODE, kind: "place", sharedBy: { firstName: "Ada", avatarUrl: null }, arrival: "direct",
    });
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
    expect(allText(root)).not.toContain("Lantern Room");
    expect(mockStorage.mingla_deferred_deeplink).toBeUndefined();
  });

  it("signed in on top of the shell: dismisses back to it", async () => {
    mockRouter.canDismiss.mockReturnValue(true);
    mockRead = async () => share("curated");
    await mount();
    expect(useSharedCardArrivalStore.getState().pending?.kind).toBe("curated");
    expect(mockRouter.dismissTo).toHaveBeenCalledWith("/");
    expect(mockRouter.replace).not.toHaveBeenCalled();
    mockRouter.canDismiss.mockReturnValue(false);
  });

  it("?resume=1 gives arrival 'resume'", async () => {
    mockParams = { code: CODE, resume: "1" };
    mockRead = async () => share("place");
    await mount();
    expect(useSharedCardArrivalStore.getState().pending?.arrival).toBe("resume");
  });

  it("signed out: saves the link to resume after sign-in and leaves for /", async () => {
    mockSession = null;
    mockRead = async () => share("place");
    const root = await mount();
    const saved = JSON.parse(mockStorage.mingla_deferred_deeplink);
    expect(saved).toEqual({ url: `/s/${CODE}?resume=1`, ts: expect.any(Number), router: true });
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
    expect(allText(root)).not.toContain("Lantern Room");
  });

  it("signed in but still onboarding: saves the link (survives a restart) instead of opening", async () => {
    mockProfile = { id: "viewer-1", has_completed_onboarding: false };
    mockRead = async () => share("place");
    await mount();
    expect(JSON.parse(mockStorage.mingla_deferred_deeplink)).toEqual({ url: `/s/${CODE}?resume=1`, ts: expect.any(Number), router: true });
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
  });

  it("cold start with no profile loaded yet: one read decides", async () => {
    mockProfile = null;
    mockRemoteOnboarded = false;
    mockRead = async () => share("place");
    await mount();
    expect(mockStorage.mingla_deferred_deeplink).toBeDefined();
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
    for (const k of Object.keys(mockStorage)) delete mockStorage[k];
    mockRemoteOnboarded = true;
    await mount();
    expect(useSharedCardArrivalStore.getState().pending?.arrival).toBe("direct");
    expect(mockStorage.mingla_deferred_deeplink).toBeUndefined();
  });

  it("an event still replaces to its own page", async () => {
    mockRead = async () => share("event", { webPath: "/e/harmattan-club/night" });
    await mount();
    expect(mockRouter.replace).toHaveBeenCalledWith("/e/harmattan-club/night");
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
  });

  // #4832 rework 4 (Constitution rule 1): the read-failure page is never a dead end.
  it("a failed read offers Close: back where the person came from, or the deck on a cold open", async () => {
    mockRead = async () => { throw new ContentShareReadError("temporarily_unavailable"); };
    const root = await mount();
    expect(allText(root)).toContain("This share is temporarily unavailable");
    const close = root.root.findAll((node) => node.props.accessibilityLabel === "Close shared link" && typeof node.props.onPress === "function")[0];
    expect(close).toBeDefined();
    expect(allText(root)).toContain("Close");
    mockRouter.canGoBack.mockReturnValueOnce(false);
    await TestRenderer.act(async () => { close.props.onPress(); });
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
    mockRouter.canGoBack.mockReturnValueOnce(true);
    await TestRenderer.act(async () => { close.props.onPress(); });
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it("a gone share shows the existing error", async () => {
    mockRead = async () => { throw new ContentShareReadError("gone"); };
    const root = await mount();
    expect(allText(root)).toContain("This share has ended");
    expect(useSharedCardArrivalStore.getState().pending).toBeNull();
  });
});
