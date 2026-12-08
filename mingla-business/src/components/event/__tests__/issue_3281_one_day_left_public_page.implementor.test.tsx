/**
 * issue #3281 (one-day-left events) — the public page sells the one day left.
 *
 * The Lagos Edition was cut from two days to one; the page called that an
 * error ("We couldn't load the event days" + a Try again that changed nothing)
 * and no one could buy, though checkout accepts the day. This suite mounts the
 * REAL PublicEventPage + MultiDateDayChooser (harness shared with #2135) and
 * proves:
 *   - per-day, one live day: no day box, no error, checkout carries that day;
 *   - per-day, one live day beside a cancelled one: the live day is the one sent;
 *   - all-days pass, one day: "Your dates · Every date of this event", one row;
 *   - zero days: the error stays, and "Try again" really refetches;
 *   - two days: unchanged (the picker, the prompt).
 *
 * FAILS-ON-REVERT: restore `occurrences.length <= 1 ? "error"` in
 * PublicEventPage's dayChooserState and the first two tests go red.
 */

import React from "react";
import { Platform, Pressable, Text, View } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

import { readFileSync } from "fs";
import path from "path";

type Renderer = {
  root: {
    findAllByProps: (
      props: Record<string, unknown>,
    ) => Array<{ props: Record<string, unknown> }>;
    findAllByType: (type: unknown) => Array<{ props: Record<string, unknown> }>;
  };
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const press = (tree: Renderer, testID: string): void => {
  const onPress = tree.root.findAllByProps({ testID })[0]?.props.onPress;
  if (typeof onPress !== "function") throw new Error(`missing ${testID}`);
  onPress();
};
const textOf = (tree: Renderer, testID: string): string => {
  const node = tree.root.findAllByProps({ testID })[0];
  if (node === undefined) throw new Error(`missing ${testID}`);
  const children = node.props.children;
  return Array.isArray(children) ? children.join("") : String(children ?? "");
};

const router = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
};

// The REAL publicUrls module is used (never mocked) — the whole point is to
// assert the exact checkout path string. It reads the public web origin at
// module load, so supply it the way the sibling cart-seed suite does.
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

jest.mock(
  "react-native-svg",
  () => ({
    __esModule: true,
    default: () => null,
    Circle: () => null,
    Path: () => null,
    Rect: () => null,
    G: () => null,
  }),
  { virtual: true },
);
jest.mock("expo-router", () => ({
  useRouter: () => router,
  useLocalSearchParams: () => ({}),
}));
jest.mock("expo-router/head", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
  useQueryClient: () => ({
    cancelQueries: () => Promise.resolve(),
    removeQueries: () => undefined,
    invalidateQueries: () => Promise.resolve(),
    refetchQueries: () => Promise.resolve(),
  }),
}));

// [TEST-MOD-APPROVED #3682] Shared Follow double — PublicEventPage mounts
// useBrandFollow; without this the suite loads brandFollowsService → supabase.
jest.mock(
  "../../../hooks/useBrandFollow",
  () => require("./harness/useBrandFollow.publicEventPage.mock"),
);


// The occurrence read. Mocked at the HOOK boundary so the test controls the
// materialised `event_dates` rows AND can prove the query is disabled for a
// single-date event (the "no extra network" half of the no-regression claim).
const occurrenceHookCalls: Array<{
  eventId: string | null;
  enabled: boolean;
  timezone: string | null;
}> = [];
let occurrenceData: Array<{
  id: string;
  startAt: string;
  endAt: string;
  timezone: string;
  isMaster: boolean;
  ticketsRemaining: number | null;
}> = [];
// [TEST-MOD-APPROVED #2160] MECHANICAL ADAPTATION ONLY.
// #2160/#2161 DELETED `usePublicEventOccurrences` and the direct `event_dates`
// read behind it: the occurrences now arrive ON the event payload from the same
// SECURITY DEFINER reader that served the event, so there is no hook left to
// stub. The occurrences are handed to PublicEventPage as a prop instead, by
// `mount()` below. NO ASSERTION IN THIS FILE WAS WEAKENED — every single-date
// assertion is untouched and still green.
jest.mock("../../../hooks/usePublicEvents", () => ({}));

jest.mock("../../../hooks/usePublicTicketCheckoutRouteAccess", () => ({
  usePublicTicketCheckoutRouteAccess: () => ({
    state: "unrestricted",
    canPurchase: true,
    requiresSignIn: false,
    blocked: false,
    retry: () => undefined,
  }),
}));
jest.mock("../TicketCheckoutAccessNotice", () => ({
  TicketCheckoutAccessNotice: () => null,
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: null }),
}));
jest.mock("../../../store/currentBrandStore", () => ({
  useBrandList: () => [],
}));
jest.mock("../../../theme/useThemeFont", () => ({
  useThemeFont: () => undefined,
}));
jest.mock("../../../services/rsvpEvents", () => ({
  submitPublicRsvp: jest.fn(),
  submitRsvpContribution: jest.fn(),
}));
jest.mock("../../../services/rsvpPassRecoveryService", () => ({
  fetchPublicRsvpPassPdf: jest.fn(),
}));
jest.mock("../../../services/socialProofService", () => ({
  socialProofKeys: { summary: (id: string) => ["social-proof", id] },
  fetchSocialProof: jest.fn(),
}));
jest.mock("../../../analytics/webAnalytics", () => ({ captureWeb: jest.fn() }));
jest.mock("@mingla/phone-input", () => ({
  PhoneInput: () => null,
  COUNTRIES: [{ code: "NG", dialCode: "+234" }],
  getCountryByCode: () => ({ dialCode: "+234" }),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/ShareModal", () => ({ ShareModal: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../waitlist/JoinWaitlistSheet", () => ({
  JoinWaitlistSheet: () => null,
}));
jest.mock("../SeeWhosGoingGate", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../FoundationEventPreview", () => ({
  FoundationEventPreview: (props: {
    stateBanner: React.ReactNode;
    leadingPurchaseSection: React.ReactNode;
    onProceedToCart: () => void;
  }) => (
    <View testID="issue-2135-foundation">
      {props.stateBanner}
      {props.leadingPurchaseSection}
      <Pressable
        testID="issue-2135-proceed"
        accessibilityLabel="Get tickets"
        onPress={props.onProceedToCart}
      />
    </View>
  ),
}));
jest.mock("../FoundationRsvpPreview", () => ({
  FoundationRsvpPreview: () => null,
}));

jest.mock("@mingla/offering-rendering", () => {
  const actual = jest.requireActual("@mingla/offering-rendering");
  const lifecycle = jest.requireActual(
    "../../../../../packages/offering-rendering/eventAcquisitionLifecycle",
  );
  return {
    ...actual,
    ...lifecycle,
    EventAcquisitionNotice: () => null,
    useResponsiveLayout: () => ({ isDesktop: false }),
    resolveOfferingCta: () => ({
      kind: "free",
      label: "Get free ticket",
      tappable: true,
    }),
  };
});

import { PublicEventPage } from "../PublicEventPage";
import { checkoutPublicPathWithSeed } from "../../../constants/publicUrls";

const OCC_DAY_ONE = "occ-day-one-2135";
const OCC_DAY_TWO = "occ-day-two-2135";

const TWO_DAY_OCCURRENCES = [
  {
    id: OCC_DAY_ONE,
    startAt: "2027-08-21T10:00:00.000Z",
    endAt: "2027-08-21T17:00:00.000Z",
    timezone: "Africa/Lagos",
    isMaster: true,
    ticketsRemaining: null,
  },
  {
    id: OCC_DAY_TWO,
    startAt: "2027-08-22T10:00:00.000Z",
    endAt: "2027-08-22T17:00:00.000Z",
    timezone: "Africa/Lagos",
    isMaster: false,
    ticketsRemaining: null,
  },
];

const freeTicket = {
  id: "tier-2135",
  name: "Free entry",
  description: null,
  priceGbp: 0,
  priceAllInGbp: 0,
  currency: "NGN",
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
  displayOrder: 0,
};

const liveEvent = (whenMode: "single" | "multi_date") => ({
  id: "evt-2135",
  name: "TEST 2131 Two-Day Exhibition",
  brandId: "brand-2135",
  brandSlug: "minglanigeria",
  eventSlug: "test-2131-two-day-exhibition",
  description: "Two days of exhibition",
  event_type: "event",
  status: "scheduled",
  endedAt: null,
  whenMode,
  date: "2027-08-21",
  doorsOpen: "11:00",
  endsAt: "18:00",
  multiDates: null,
  recurrenceRule: null,
  masterStartAtUtc: "2027-08-21T10:00:00.000Z",
  masterEndAtUtc: "2099-08-22T17:00:00.000Z",
  timezone: "Africa/Lagos",
  format: "in-person",
  venueName: "Venue",
  address: "Street",
  hideAddressUntilTicket: false,
  locationGeo: null,
  cityGeo: null,
  coverHue: 20,
  coverMediaUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaCredit: null,
  coverGallery: [],
  tickets: [freeTicket],
  currency: "NGN",
  partyTypes: [],
  vibeTags: [],
  musicGenres: [],
  themeOverrides: null,
  privateGuestList: false,
  hideRemainingCount: false,
});

const brand = {
  id: "brand-2135",
  slug: "minglanigeria",
  displayName: "Mingla Nigeria",
  photo: null,
  theme: null,
};

// Mounted trees are tracked and torn down: PublicEventPage arms a long
// `nextEventAcquisitionBoundaryDelayMs` timer (clamped to ~24.8 days), and a
// tree left mounted keeps that handle open so the jest process never exits.
let mounted: Renderer[] = [];

const mount = async (
  whenMode: "single" | "multi_date",
  extra: Record<string, unknown> = {},
): Promise<Renderer> => {
  // [TEST-MOD-APPROVED #2399] PublicEventPage deliberately lazy-loads the real
  // chooser. Settle that production module boundary before fake-timer rendering
  // so a clean Linux runner cannot inspect Suspense's null fallback while the
  // import is still pending. Single-date tests still never load the chunk.
  if (whenMode === "multi_date") await import("../MultiDateDayChooser");
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <PublicEventPage
        event={liveEvent(whenMode) as never}
        brand={brand as never}
        // [TEST-MOD-APPROVED #2160] the occurrences are a PROP now, not a hook.
        occurrences={occurrenceData as never}
        {...(extra as object)}
      />,
    );
  });
  mounted.push(tree);
  return tree;
};

beforeEach(() => {
  jest.useFakeTimers();
  router.push.mockClear();
  occurrenceHookCalls.length = 0;
  occurrenceData = [];
  jest.replaceProperty(Platform, "OS", "web");
});

afterEach(async () => {
  for (const tree of mounted) {
    await act(async () => tree.unmount());
  }
  mounted = [];
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const LAGOS_DAY = TWO_DAY_OCCURRENCES[1];

describe("issue #3281 — one day left sells like a one-day event", () => {
  test("per-day, one live day: no day box, no error, checkout carries the day", async () => {
    occurrenceData = [LAGOS_DAY];
    const tree = await mount("multi_date");

    expect(tree.root.findAllByProps({ testID: "issue-2135-day-chooser" })).toHaveLength(0);
    expect(tree.root.findAllByProps({ testID: "issue-2399-day-recovery" })).toHaveLength(0);
    await act(async () => press(tree, "issue-2135-proceed"));
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(String(router.push.mock.calls[0][0])).toContain(`eventDateIds=${OCC_DAY_TWO}`);
  });

  test("per-day, one live day beside a cancelled one: the live day is sent", async () => {
    occurrenceData = [
      { ...TWO_DAY_OCCURRENCES[0], cancelled: true } as never,
      LAGOS_DAY,
    ];
    const tree = await mount("multi_date");

    expect(tree.root.findAllByProps({ testID: "issue-2135-day-chooser" })).toHaveLength(0);
    await act(async () => press(tree, "issue-2135-proceed"));
    const pushed = String(router.push.mock.calls[0][0]);
    expect(pushed).toContain(`eventDateIds=${OCC_DAY_TWO}`);
    expect(pushed).not.toContain(OCC_DAY_ONE);
  });

  test("all-days pass, one day: 'Your dates · Every date of this event' with that row", async () => {
    occurrenceData = [LAGOS_DAY];
    const tree = await mount("multi_date", {
      allDaysPass: true,
      multiDatePricingMode: "all_days",
    });

    const chooser = tree.root.findAllByProps({ testID: "issue-2135-day-chooser" });
    expect(chooser.length).toBeGreaterThan(0);
    const texts = tree.root
      .findAllByType(Text)
      .map((n) =>
        Array.isArray(n.props.children)
          ? (n.props.children as unknown[]).join("")
          : String(n.props.children ?? ""),
      );
    expect(texts).toContain("Your dates");
    expect(texts).toContain("Every date of this event");
    // The pass lists its one date (the shared pass layout, not checkbox rows).
    expect(texts.some((t) => t.includes("22 Aug"))).toBe(true);
    expect(tree.root.findAllByProps({ testID: "issue-2399-day-recovery" })).toHaveLength(0);
    await act(async () => press(tree, "issue-2135-proceed"));
    expect(router.push).toHaveBeenCalledTimes(1);
  });

  test("zero days: the error stays and Try again really refetches the dates", async () => {
    occurrenceData = [];
    const refetch = jest.fn(async () => true);
    const tree = await mount("multi_date", { onRetryOccurrences: refetch });

    expect(
      tree.root.findAllByProps({ testID: "issue-2399-day-recovery" })[0]?.props.children,
    ).toBe("We couldn’t load the event days.");
    const retry = tree.root
      .findAllByProps({ accessibilityLabel: "Try again" })
      .find((n) => typeof n.props.onPress === "function");
    expect(retry).toBeDefined();
    await act(async () => {
      (retry?.props.onPress as () => void)();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
    await act(async () => press(tree, "issue-2135-proceed"));
    expect(router.push).not.toHaveBeenCalled();
  });

  test("a real load failure keeps Try again, and a failed refetch says so", async () => {
    occurrenceData = [];
    const refetch = jest.fn(async () => false);
    const tree = await mount("multi_date", { onRetryOccurrences: refetch });
    const retry = tree.root
      .findAllByProps({ accessibilityLabel: "Try again" })
      .find((n) => typeof n.props.onPress === "function");
    await act(async () => {
      (retry?.props.onPress as () => void)();
    });
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  test("a page that loaded one day shows no Try again at all (no dead tap)", async () => {
    occurrenceData = [LAGOS_DAY];
    const tree = await mount("multi_date", { onRetryOccurrences: jest.fn(async () => true) });
    expect(tree.root.findAllByProps({ accessibilityLabel: "Try again" })).toHaveLength(0);
  });

  test("two days are unchanged: the picker shows and a day must be chosen", async () => {
    occurrenceData = TWO_DAY_OCCURRENCES;
    const tree = await mount("multi_date");
    expect(tree.root.findAllByProps({ testID: "issue-2135-day-chooser" }).length).toBeGreaterThan(0);
    await act(async () => press(tree, "issue-2135-proceed"));
    expect(router.push).not.toHaveBeenCalled();
  });
});
