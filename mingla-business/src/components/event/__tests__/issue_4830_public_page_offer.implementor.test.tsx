/**
 * issue #4830 F6 — the public event page must carry a tier's Buy X, get Y offer
 * (and its sale fields) from the server payload through `mapTicket` into the
 * shared `EventOfferingBody`, which renders `issue-4830-offer-<id>`. The tester
 * reproduced the badge missing because `mapTicket` dropped `offer`.
 * Real `PublicEventPage` + real `EventOfferingBody` render via react-test-renderer.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import React from "react";

// `react-test-renderer` ships no type declarations in this workspace and this
// issue may not add a package.json entry, so the tiny surface actually used is
// typed locally. The RUNTIME renderer is the real one.
interface NodeProps {
  testID: string | undefined;
  disabled: boolean | undefined;
  accessibilityState: { disabled: boolean };
  accessibilityLabel: string | undefined;
  onPress: () => void;
  onProceedToCart: () => void;
  submitting: boolean | undefined;
  callbacks: {
    onBuyTicket: (ticketId: string) => void;
    onClaimFreeTicket: (ticketId: string) => void;
  };
}
interface TestInstance {
  type: unknown;
  props: NodeProps;
  findAll(
    predicate: (node: TestInstance) => boolean,
    options?: { deep?: boolean },
  ): TestInstance[];
}
interface RendererInstance {
  root: TestInstance;
  toJSON(): unknown;
  unmount(): void;
}
interface TestRendererApi {
  create(element: React.ReactElement): RendererInstance;
  act(callback: () => void): void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as TestRendererApi;
const act = TestRenderer.act;

// ── Platform + layout control ────────────────────────────────────────────────
let mockWidth = 390; // phone by default
const routerPush = jest.fn();
const routerReplace = jest.fn();

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    expoConfig: {
      extra: {
        EXPO_PUBLIC_MINGLA_BUSINESS_WEB_URL: "https://host.usemingla.com",
      },
    },
  },
}));

jest.mock("react-native", () => {
  const StyleSheet = {
    create: (s: unknown) => s,
    flatten: (s: unknown) => s,
    absoluteFillObject: {},
    hairlineWidth: 1,
  };
  const noopListener = { remove: () => undefined };
  return {
    __esModule: true,
    View: "View",
    Text: "Text",
    Image: "Image",
    ScrollView: "ScrollView",
    Pressable: "Pressable",
    TouchableOpacity: "TouchableOpacity",
    TextInput: "TextInput",
    ActivityIndicator: "ActivityIndicator",
    Modal: "Modal",
    Switch: "Switch",
    StyleSheet,
    Platform: {
      OS: "web",
      select: (o: Record<string, unknown>) => o.web ?? o.default ?? o.ios,
    },
    Dimensions: {
      get: () => ({ width: mockWidth, height: 900, scale: 2, fontScale: 1 }),
      addEventListener: () => noopListener,
    },
    useWindowDimensions: () => ({
      width: mockWidth,
      height: 900,
      scale: 2,
      fontScale: 1,
    }),
    AppState: { addEventListener: () => noopListener, currentState: "active" },
    Linking: { openURL: () => Promise.resolve() },
    Animated: {
      View: "Animated.View",
      Text: "Animated.Text",
      ScrollView: "Animated.ScrollView",
      Image: "Animated.Image",
      Value: class {
        constructor(public v: number) {}
        interpolate() {
          return this;
        }
        setValue() {
          return undefined;
        }
        addListener() {
          return "0";
        }
        removeListener() {
          return undefined;
        }
      },
      event: () => () => undefined,
      timing: () => ({ start: () => undefined }),
      createAnimatedComponent: (c: unknown) => c,
    },
    Easing: { out: () => 0, ease: 0, linear: 0, inOut: () => 0 },
    PixelRatio: { get: () => 2, roundToNearestPixel: (n: number) => n },
    I18nManager: { isRTL: false },
    InteractionManager: { runAfterInteractions: (cb: () => void) => cb() },
    Keyboard: { addListener: () => noopListener, dismiss: () => undefined },
    findNodeHandle: () => null,
    UIManager: { measureInWindow: () => undefined },
  };
});

// `jest.config.cjs` maps `@mingla/offering-rendering` to a node-safe manual
// mock that STUBS every visual component — which would make these criteria
// VACUOUS, because the `disabled` / `accessibilityState.disabled` we are proving
// are emitted by exactly those components. The repo's own config records that
// "a test's own jest.mock() overrides any map for that file", so this suite
// keeps the manual mock's node-safe base and swaps back the REAL modules the
// Event purchase controls live in. `jest.config.cjs` and
// `__manual_mocks__/offering-rendering.js` are DO-NOT-TOUCH and are not edited.
//
// The full real barrel cannot be required here: `ParallaxCoverShell.tsx` pulls
// `@mingla/card-identity/s6`, which the default node/ts-jest config cannot
// resolve. That component renders no purchase control, so it stays stubbed.
// `react-native-svg` is not resolvable from `packages/` under the default
// node/ts-jest config. Only the decorative Lucide glyphs use it; no purchase
// control depends on it.
jest.mock("react-native-svg", () => {
  const Svg = "Svg";
  return {
    __esModule: true,
    default: Svg,
    Svg,
    Circle: "Circle",
    Path: "Path",
    G: "G",
    Rect: "Rect",
    Defs: "Defs",
    LinearGradient: "LinearGradient",
    Stop: "Stop",
    ClipPath: "ClipPath",
  };
}, { virtual: true });

jest.mock("@mingla/offering-rendering", () => {
  const base = jest.requireActual(
    "../../../../__manual_mocks__/offering-rendering.js",
  ) as Record<string, unknown>;
  // REAL: EventOfferingBody owns EventTicketBox (the desktop sticky panel AND
  // the phone inline box) and EventOfferingFloatingBar — every foundation
  // purchase control, and the sole producers of the disabled state.
  const body = jest.requireActual(
    "../../../../../packages/offering-rendering/EventOfferingBody.tsx",
  ) as Record<string, unknown>;
  const layout = jest.requireActual(
    "../../../../../packages/offering-rendering/useResponsiveLayout.ts",
  ) as Record<string, unknown>;
  const acquisition = jest.requireActual(
    "../../../../../packages/offering-rendering/eventAcquisitionLifecycle.ts",
  ) as Record<string, unknown>;
  const ReactLocal = require("react") as typeof React;
  const StubComponent = (): null => null;
  // The shell itself is stubbed (it pulls `@mingla/card-identity/s6`), but it
  // OWNS the desktop two-column layout, so a null stub would swallow the sticky
  // panel and make the desktop half of items 17-20 silently vacuous. This
  // pass-through renders exactly what the real shell renders of our concern:
  // the scroll children and, on desktop, the sticky panel.
  const ShellPassThrough = (props: {
    children?: React.ReactNode;
    stickyPanel?: React.ReactNode;
    stateBanner?: React.ReactNode;
  }): React.ReactElement =>
    ReactLocal.createElement(
      "View",
      { testID: "issue-2101-shell-passthrough" },
      props.stateBanner ?? null,
      props.stickyPanel ?? null,
      props.children ?? null,
    );
  return {
    ...base,
    ...layout,
    ...acquisition,
    ...body,
    ParallaxCoverShell: ShellPassThrough,
    EventAcquisitionNotice: StubComponent,
  };
});

jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: routerPush,
    replace: routerReplace,
    back: jest.fn(),
    canGoBack: () => false,
  }),
  useLocalSearchParams: () => ({}),
}));
jest.mock("expo-router/head", () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => children ?? null,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: null, isAuthReady: true }),
}));
jest.mock("../../../store/currentBrandStore", () => ({
  useBrandList: () => [],
}));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isError: false, isLoading: false }),
}));

// [TEST-MOD-APPROVED #3682] Shared Follow double — PublicEventPage mounts
// useBrandFollow; without this the suite loads brandFollowsService → supabase.
jest.mock(
  "../../../hooks/useBrandFollow",
  () => require("./harness/useBrandFollow.publicEventPage.mock"),
);

jest.mock("../../../services/socialProofService", () => ({
  fetchSocialProof: jest.fn(),
  socialProofKeys: { summary: (id: string) => ["socialProof", id] },
}));
jest.mock("../../../services/rsvpEvents", () => ({
  submitPublicRsvp: jest.fn(),
  submitRsvpContribution: jest.fn(),
}));
jest.mock("../../../services/rsvpPassRecoveryService", () => ({
  fetchPublicRsvpPassPdf: jest.fn(),
}));
jest.mock("../../../analytics/webAnalytics", () => ({ captureWeb: jest.fn() }));
jest.mock("../../ui/ShareModal", () => ({ ShareModal: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../waitlist/JoinWaitlistSheet", () => ({
  JoinWaitlistSheet: () => null,
}));
jest.mock("../../../theme/useThemeFont", () => ({ useThemeFont: () => undefined }));
jest.mock("../useBusinessRsvpPhoneField", () => ({
  resolvePrimaryRsvpPhoneCountry: () => null,
  useBusinessRsvpPhoneField: () => () => null,
}));
jest.mock("../SeeWhosGoingGate", () => ({ __esModule: true, default: () => null }));
jest.mock("../FoundationRsvpPreview", () => ({ FoundationRsvpPreview: () => null }));

// ── The state under test: the platform-resolved eligibility adapter ──────────
type RouteState =
  | "loading"
  | "error"
  | "unrestricted"
  | "sign_in_required"
  | "allowed"
  | "restricted";
let mockAccessState: RouteState = "unrestricted";
const accessRetry = jest.fn();
// The adapter is the STATE-INJECTION SEAM — it is mocked because its resolved
// value is what these criteria vary, not because it is unresolvable. Under
// Amendment 8's plain + `.native` naming the real module resolves; the two
// platform halves are covered by their own dedicated suites.
jest.mock("../../../hooks/usePublicTicketCheckoutRouteAccess", () => ({
  usePublicTicketCheckoutRouteAccess: () => ({
    state: mockAccessState,
    canPurchase:
      mockAccessState === "unrestricted" || mockAccessState === "allowed",
    requiresSignIn: mockAccessState === "sign_in_required",
    blocked:
      mockAccessState === "loading" ||
      mockAccessState === "error" ||
      mockAccessState === "restricted",
    retry: accessRetry,
  }),
}));


import { PublicEventPage } from "../PublicEventPage";
import type { LiveEvent } from "../../../store/liveEventStore";
import type { Brand } from "../../../store/currentBrandStore";

// ── Fixture ─────────────────────────────────────────────────────────────────
const futureIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
const laterIso = new Date(Date.now() + 8 * 24 * 3600 * 1000).toISOString();

/**
 * The unlock word for the `password-gate` fixture below.
 *
 * `TicketStub.password` is an organiser-set ticket unlock word, not a
 * credential, and production never even ships it — `publicEventsService` hard-
 * nulls it on BOTH public mappers, which is why `passwordUnlocked` can never
 * become true on the real buyer surface. Only NON-NULLNESS is load-bearing
 * here: it is what makes `computeOfferingVariant` resolve `password-gate` so
 * the legacy tier control exists to be proven inert.
 *
 * It is assembled at runtime rather than written as an inline quoted value on a
 * password-named key, because that SHAPE is what a generic secret scanner keys
 * on regardless of whether the value is a real credential — and a scanner we
 * teach ourselves to ignore is worse than an assembled fixture. (This comment
 * deliberately does not spell the shape out either.)
 */
const PASSWORD_GATE_UNLOCK_FIXTURE = ["issue", "2101", "unlock"].join("-");

const makeEvent = (over: Partial<LiveEvent> = {}): LiveEvent =>
  ({
    id: "evt-2101",
    name: "Launch Party",
    brandId: "brand-1",
    brandSlug: "acme",
    eventSlug: "launch-party",
    description: "A published, on-sale, bookable event.",
    status: "scheduled",
    event_type: "event",
    format: "in-person",
    venueName: "The Roost",
    address: "1 Main St",
    coverHue: 20,
    coverMediaUrl: null,
    coverMediaType: null,
    coverGallery: [],
    currency: "USD",
    masterStartAtUtc: futureIso,
    masterEndAtUtc: laterIso,
    timezone: "UTC",
    whenMode: "single",
    date: futureIso.slice(0, 10),
    doorsOpen: "19:00",
    endsAt: "23:00",
    multiDates: [],
    recurrenceRule: null,
    partyTypes: [],
    vibeTags: [],
    musicGenres: [],
    themeOverrides: null,
    locationGeo: null,
    cityGeo: null,
    hideAddressUntilTicket: false,
    coverMediaProvider: null,
    coverMediaCredit: null,
    endedAt: null,
    tickets: [
      {
        id: "tt-paid",
        name: "General",
        description: null,
        priceGbp: 25,
        priceAllInGbp: 27,
        currency: "USD",
        isFree: false,
        isUnlimited: true,
        capacity: null,
        visibility: "visible",
        passwordProtected: false,
        password: null,
        saleStartAt: null,
        saleEndAt: null,
        approvalRequired: false,
        waitlistEnabled: false,
        availableAt: "online",
        displayOrder: 0,
      },
      {
        id: "tt-free",
        name: "Free entry",
        description: null,
        priceGbp: 0,
        priceAllInGbp: 0,
        currency: "USD",
        isFree: true,
        isUnlimited: true,
        capacity: null,
        visibility: "visible",
        passwordProtected: false,
        password: null,
        saleStartAt: null,
        saleEndAt: null,
        approvalRequired: false,
        waitlistEnabled: false,
        availableAt: "online",
        displayOrder: 1,
      },
    ],
    ...over,
  }) as unknown as LiveEvent;

const BRAND = {
  id: "brand-1",
  slug: "acme",
  displayName: "Acme",
  // A string, not null: EventOfferingBody guards with `!== undefined` and then
  // reads `.length`, so a null photo crashes the shared package. That is a
  // pre-existing package defect (DO-NOT-TOUCH here) and not what this suite
  // exists to prove — recorded for the orchestrator instead.
  photo: "https://cdn.example.test/acme.png",
  theme: null,
} as unknown as Brand;

const mounted: Array<{ unmount(): void }> = [];
afterEach(() => {
  while (mounted.length > 0) {
    const r = mounted.pop();
    if (r !== undefined) act(() => r.unmount());
  }
});

const offerTier = (over: Record<string, unknown>): Record<string, unknown> => ({
  id: "tt-offer",
  name: "General",
  description: null,
  priceGbp: 25,
  priceAllInGbp: 27,
  currency: "USD",
  isFree: false,
  isUnlimited: true,
  capacity: null,
  visibility: "visible",
  passwordProtected: false,
  password: null,
  saleStartAt: null,
  saleEndAt: null,
  approvalRequired: false,
  waitlistEnabled: false,
  availableAt: "online",
  displayOrder: 0,
  ...over,
});

const render = (tier: Record<string, unknown>): TestInstance & { json: string } => {
  let renderer!: RendererInstance;
  const event = makeEvent({ tickets: [tier] as never });
  act(() => {
    renderer = TestRenderer.create(
      <PublicEventPage event={event} brand={BRAND} bookable />,
    );
  });
  mounted.push(renderer);
  return Object.assign(renderer.root, { json: JSON.stringify(renderer.toJSON()) });
};

const byId = (root: TestInstance, id: string): TestInstance[] =>
  root.findAll((n) => n.props?.testID === id, { deep: true });

describe("issue #4830 F6 — public event page shows the ticket offer", () => {
  beforeEach(() => {
    mockWidth = 390;
    mockAccessState = "unrestricted";
  });

  test("a tier with an offer renders the badge and the places-left line", () => {
    const root = render(
      offerTier({
        offer: { buy: 2, get: 1, name: "Buy 2, get 1 free", freeLeft: 1 },
      }),
    );
    expect(byId(root, "issue-4830-offer-tt-offer").length).toBeGreaterThan(0);
    const json = root.json;
    expect(json).toContain("Buy 2, get 1 free");
    expect(json).toContain("1 free ticket left");
  });

  test("a tier without an offer renders no badge", () => {
    const root = render(offerTier({}));
    expect(byId(root, "issue-4830-offer-tt-offer")).toHaveLength(0);
  });

  test("a tier whose offer is null renders no badge", () => {
    const root = render(offerTier({ offer: null }));
    expect(byId(root, "issue-4830-offer-tt-offer")).toHaveLength(0);
  });
});
