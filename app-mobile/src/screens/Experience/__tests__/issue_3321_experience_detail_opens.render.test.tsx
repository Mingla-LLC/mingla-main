/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Issue #3321 — opening an experience in the Explorer app must not crash.
 *
 * This MOUNTS the real ConsumerExperienceDetailScreen and runs its whole render
 * body. Every source-string suite beside it stayed green while the screen threw
 * on every open, because none of them executes the component:
 *
 *   1. #2774 read `detail.title` / `detail.coverMediaType` / `detail.coverMediaAlt`
 *      in a file that declares no `detail` → ReferenceError on the first render
 *      past the seed + ticket-loading guards.
 *   2. #1708 put `useState` / `useEffect` / `useMemo` BELOW the ticket-loading
 *      early return → the loading → loaded re-render calls more hooks than the
 *      render before it → React throws "Rendered more hooks than during the
 *      previous render". The ReferenceError hid it; fixing only (1) exposes it.
 *
 * Only the screen's collaborators are stubbed (sheet host, shared components,
 * data hooks, services). The hero label builder is the REAL shared one, so the
 * name assertions read the exact string a screen reader gets.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (the #1486 render step).
 */
import React from "react";

// @ts-expect-error react-test-renderer ships without declarations here.
import type { ReactTestRenderer } from "react-test-renderer";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

type Row = Record<string, unknown>;

const mockState: {
  tickets: { data: Row[] | undefined; isLoading: boolean };
  freshDetail: Row | null;
  cta: Row;
  profile: Row | null;
} = {
  tickets: { data: [], isLoading: false },
  freshDetail: null,
  cta: {},
  profile: null,
};

// [TEST-MOD-APPROVED #3281] the default bar state this suite was written with.
const DEFAULT_CTA: Row = {
  kind: "buy",
  title: "Reserve",
  subline: null,
  tappable: true,
};

// #5022 — the loyalty line has its own suite; here it draws nothing.
jest.mock("../../../components/loyalty/LoyaltyOfferLine", () => ({
  LoyaltyOfferLine: () => null,
  loyaltyLineColors: () => ({}),
}));
jest.mock("react-native", () => {
  const React = require("react");
  const host =
    (name: string) =>
    // eslint-disable-next-line react/display-name
    (props: { children?: unknown }) =>
      React.createElement(name, props, props.children ?? null);
  return {
    __esModule: true,
    ActivityIndicator: host("ActivityIndicator"),
    Pressable: host("Pressable"),
    Text: host("Text"),
    View: host("View"),
    AccessibilityInfo: { announceForAccessibilityWithOptions: () => undefined },
    // [TEST-MOD-APPROVED #1023] The screen keeps the details sheet's on-screen
    // top in an Animated.Value for the full-screen motion's text-safe zone.
    Animated: {
      Value: class {
        setValue(): void {
          // the text-safe zone tracks the sheet; nothing to draw here
        }
        // [TEST-MOD-APPROVED #3281] the glass header's band opacity follows
        // the scroll (usePremiumHeaderSolid); its range is recorded here.
        interpolate(config: Row): Row {
          return { interpolated: config };
        }
      },
    },
    Platform: { OS: "ios", select: (o: Row) => o.ios ?? o.default },
    StyleSheet: {
      create: <T,>(styles: T): T => styles,
      absoluteFillObject: {},
    },
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("expo-haptics", () => ({
  impactAsync: () => Promise.resolve(),
  notificationAsync: () => Promise.resolve(),
  ImpactFeedbackStyle: { Medium: "medium" },
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isSuccess: false, isError: false }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
jest.mock("@mingla/offering-rendering", () => {
  const React = require("react");
  const nothing = () => null;
  return {
    // THE REAL builder — the label under test is the shipped string.
    buildHeroMediaAccessibleLabel: jest.requireActual(
      "../../../../../packages/offering-rendering/heroMediaAccessibility",
    ).buildHeroMediaAccessibleLabel,
    // issue #4921 — the REAL hero-sequence and photo-viewer owners (pure files).
    buildOfferingHeroSequence: jest.requireActual(
      "../../../../../packages/offering-rendering/offeringHeroSequence",
    ).buildOfferingHeroSequence,
    heroGalleryItems: jest.requireActual(
      "../../../../../packages/offering-rendering/offeringHeroSequence",
    ).heroGalleryItems,
    heroPhotoViewerRequest: jest.requireActual(
      "../../../../../packages/offering-rendering/offeringPhotoViewer",
    ).heroPhotoViewerRequest,
    stopPhotoViewerRequest: jest.requireActual(
      "../../../../../packages/offering-rendering/offeringPhotoViewer",
    ).stopPhotoViewerRequest,
    EventCoverMedia: (props: Row) =>
      React.createElement("mock-event-cover-media", props),
    // The real pager mounts `coverNode` as page zero; render it so the primary
    // cover stays findable in gallery mode too.
    CoverGalleryPager: (props: { coverNode?: unknown }) =>
      React.createElement("mock-cover-gallery-pager", props, props.coverNode),
    CoverGalleryRow: nothing,
    ExperienceOfferingBody: nothing,
    OfferingChrome: nothing,
    ThemeEntranceAnimation: nothing,
    // [TEST-MOD-APPROVED #3281] recorded, so the bar's note can be read.
    TripReserveBar: (props: Row) =>
      React.createElement("mock-reserve-bar", props),
    boldFontFamily: () => "System",
    computeOfferingVariant: () => "paid",
    createThemePalette: () => ({
      accent: "#f60",
      accentWash: "#210",
      page: "#111",
      panelBorder: "#222",
      primaryText: "#fff",
      tertiaryText: "#aaa",
    }),
    isOpenDailyExperience: () => false,
    offeringSurfaceStyles: () => ({}),
    resolveOfferingCta: () => mockState.cta,
    resolveTheme: () => ({ fontFamilyValue: "System" }),
    useResponsiveLayout: () => ({ isDesktop: false }),
  };
});
jest.mock("../../../hooks/useConsumerExperienceOfferingData", () => ({
  buildExperienceOfferingDataFromSeed: () => ({ openDaily: false, stops: [] }),
  buildExperienceOfferingBrandFromSeed: () => ({}),
}));
jest.mock("../../../hooks/useConsumerExperienceDetail", () => ({
  useConsumerExperienceDetail: () => ({
    detail: mockState.freshDetail,
    isLoading: false,
    isError: false,
    refetch: () => undefined,
  }),
}));
jest.mock("../../../hooks/useBrandFollow", () => ({
  useBrandFollow: () => ({
    isFollowing: false,
    isPending: false,
    follow: () => Promise.resolve(),
  }),
}));
jest.mock("../../../hooks/useBrandFollowerCount", () => ({
  useBrandFollowerCount: () => ({ data: 1204, isError: false, isPending: false }),
}));
jest.mock("../../../hooks/usePublicEventTickets", () => ({
  usePublicEventTickets: () => mockState.tickets,
}));
jest.mock("../../../hooks/useEventTheme", () => ({
  useEventTheme: () => ({ data: undefined }),
}));
jest.mock("../../../hooks/queryKeys", () => ({
  circleKeys: { all: ["circle"] },
  socialProofKeys: { summary: (id: string) => ["socialProof", id] },
}));
jest.mock("../../../components/ui/Icon", () => ({ Icon: () => null }));
// issue #4921 — gesture-handler / reanimated need a native runtime; the swipe
// surface and the photo viewer are stubbed (their own suites cover them).
jest.mock("../../../components/offering/HeroSwipeSurface", () => ({ HeroSwipeSurface: () => null }));
jest.mock("../../../components/ImageLightbox", () => ({ ImageLightbox: () => null }));
// #4111 Wave D — the organiser row's Follow + Message, stubbed like the
// screen's other collaborators.
jest.mock("../../../components/brandEnquiry/PresentedByFollowAndMessage", () => ({
  PresentedByFollowAndMessage: () => null,
}));
jest.mock("../../../components/ui/BaseBottomSheet", () => {
  const React = require("react");
  return {
    BaseBottomSheet: (props: { children?: unknown }) =>
      React.createElement("mock-sheet", props, props.children ?? null),
    BottomSheetScrollView: (props: { children?: unknown }) =>
      React.createElement("mock-sheet-scroll", props, props.children ?? null),
  };
});
jest.mock("../../../components/EventGuestListSheet", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../components/profile/ViewFriendProfileScreen", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../services/deepLinkService", () => ({
  hasOpenDirectMessageSink: () => false,
  openDirectMessageInApp: () => undefined,
}));
jest.mock("../../../components/expandedCard/TicketCartSheet", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("../../../components/expandedCard/ExperienceOccurrencePicker", () => ({
  ExperienceOccurrencePicker: () => null,
}));
jest.mock("../../../components/expandedCard/ExperienceReservePicker", () => ({
  ExperienceReservePicker: () => null,
}));
jest.mock("../../../theme/useConsumerThemeFont", () => ({
  useConsumerThemeFont: () => undefined,
}));
jest.mock("../../../services/socialProofService", () => ({
  fetchSocialProof: () => Promise.resolve(null),
}));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: () => undefined },
}));
jest.mock("../../../payments/nativeCheckoutFlow", () => ({
  useNativeCheckoutFlow: () => () => Promise.resolve({ outcome: "canceled" }),
}));
jest.mock("../../../payments/useNativeCheckoutRecovery", () => ({
  useNativeCheckoutRecovery: () => undefined,
}));
jest.mock("../../../payments/nativeCheckoutRecovery", () => ({
  captureNativePurchaseCompleted: () => undefined,
}));
jest.mock("../../../payments/explorerCheckoutContact.mjs", () => ({
  resolveExplorerCheckoutContact: () => ({
    normalized: { name: "", email: "", phone: "" },
  }),
}));
jest.mock("../../../components/ui/Toast", () => ({
  toastManager: { show: () => undefined },
}));
jest.mock("../../../store/appStore", () => ({
  useAppStore: (select: (s: Row) => unknown) =>
    select({ user: null, profile: mockState.profile }),
}));
// [TEST-MOD-APPROVED #3281] a fixed rate table (1 USD = N units) for the
// bar's converted note; no network.
jest.mock("../../../services/currencyService", () => ({
  getServableRate: (code: string) =>
    (({ USD: 1, NGN: 1500 }) as Record<string, number>)[code] ?? null,
  convertBetween: (amount: number) => amount,
}));
// #3281 — the shared glass header is recorded; its scroll state is the REAL
// hook, so the solid flip below is the shipped rule.
jest.mock("@mingla/offering-rendering/OfferingPremiumHeader", () => {
  const React = require("react");
  return {
    OfferingPremiumHeader: (props: Row) =>
      React.createElement("mock-premium-header", props),
  };
});
jest.mock("../../../services/weatherService", () => ({
  weatherService: { getWeatherForecast: () => Promise.resolve(null) },
}));
jest.mock("../../../services/contentShareAdapter", () => ({
  shareContent: () => Promise.resolve(),
}));
jest.mock("../../../utils/mutateCuratedCard", () => ({
  estimateTravelMinutes: () => 12,
  haversineKm: () => 4,
}));
// #4630 (retest D-1): /exp/ is a root stack screen outside the
// RecommendationsProvider. The mock behaves like the real module there: the
// strict hook throws, the optional hook returns null. FAILS-ON-REVERT: put the
// strict useRecommendations back in ConsumerExperienceDetailScreen and the
// mount below throws "must be used within a RecommendationsProvider".
jest.mock("../../../contexts/RecommendationsContext", () => ({
  useRecommendations: () => {
    throw new Error("useRecommendations must be used within a RecommendationsProvider");
  },
  useRecommendationsOptional: () => null,
}));
jest.mock("../../../constants/designSystem", () => ({
  glass: { bottomSheet: { snapPoints: ["50%", "90%"] } },
  // #4969: the screen now mounts ExperienceEndedBar, whose styles read these
  // tokens at module load (values match designSystem; only what the bar uses).
  spacing: { sm: 8, md: 16 },
  radius: { xl: 24 },
  colors: { accent: "#eb7825" },
}));
jest.mock("../../../utils/hueFromId", () => ({ hueFromId: () => 20 }));
// #4347 — the screen now formats the converted price through formatters, whose
// locale helper boots the real i18n stack (i18next is not installed in this
// render lane). The locale is all this mount needs from it.
jest.mock("../../../utils/localeUtils", () => ({ getUserLocale: () => "en-US" }));

import ConsumerExperienceDetailScreen from "../ConsumerExperienceDetailScreen";

const COVER = "https://cdn.example.test/experiences/sunset-supper/cover.mp4";

const seed = (overrides: Row = {}): Row => ({
  eventId: "experience-3321",
  brandId: "brand-3321",
  brandSlug: "supper-club",
  brandName: "Supper Club",
  brandProfilePhotoUrl: null,
  eventSlug: "sunset-supper",
  title: "Sunset Supper",
  description: null,
  coverMediaUrl: COVER,
  coverMediaType: "video",
  coverHue: 20,
  timezone: "Europe/London",
  currency: "GBP",
  venueName: null,
  address: null,
  hideAddressUntilTicket: true,
  format: "in-person",
  locationGeo: null,
  partyTypes: [],
  experienceStops: [],
  upcomingOccurrences: [],
  isRecurring: false,
  recurrenceRule: null,
  brandTheme: null,
  ...overrides,
});

const fresh = (overrides: Row = {}): Row => ({
  title: "Sunset Supper",
  coverMediaUrl: COVER,
  coverMediaType: "video",
  coverMediaAlt: "Candlelit table on a rooftop at dusk",
  coverGallery: [],
  occurrences: [],
  isRecurring: false,
  recurrenceRule: null,
  ...overrides,
});

const TICKETS_LOADED = { data: [], isLoading: false };
const TICKETS_LOADING = { data: undefined, isLoading: true };

const element = (card: Row) => (
  <ConsumerExperienceDetailScreen
    seed={card as never}
    onBack={() => undefined}
  />
);

let tree: ReactTestRenderer | null = null;

const mount = async (card: Row): Promise<ReactTestRenderer> => {
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(element(card));
  });
  return tree as unknown as ReactTestRenderer;
};

const coverLabels = (renderer: ReactTestRenderer): unknown[] =>
  renderer.root
    .findAll((node: { type: unknown }) => node.type === "mock-event-cover-media")
    .map((node: { props: Row }) => node.props.accessibleLabel);

let consoleError: jest.SpyInstance;

beforeEach(() => {
  mockState.tickets = TICKETS_LOADED;
  mockState.freshDetail = null;
  mockState.cta = DEFAULT_CTA;
  mockState.profile = null;
  // A render that throws is the failure under test; React's own console
  // report of it would only repeat the thrown error.
  consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  const current = tree as ReactTestRenderer | null;
  if (current !== null) {
    await TestRenderer.act(async () => current.unmount());
  }
  tree = null;
  consoleError.mockRestore();
});

describe("#3321 the Explorer experience detail opens", () => {
  it("renders past the seed and ticket guards when the tickets are already cached", async () => {
    const renderer = await mount(seed());

    expect(coverLabels(renderer)).toEqual([
      "Video cover 1 of 1 for Sunset Supper",
    ]);
  });

  it("survives the first open: tickets loading, then loaded, in one mounted screen", async () => {
    mockState.tickets = TICKETS_LOADING;
    const card = seed();
    const renderer = await mount(card);
    expect(coverLabels(renderer)).toEqual([]);

    mockState.tickets = TICKETS_LOADED;
    await TestRenderer.act(async () => {
      renderer.update(element(card));
    });

    expect(coverLabels(renderer)).toEqual([
      "Video cover 1 of 1 for Sunset Supper",
    ]);
  });
});

describe("#3321 the hero is named for the media it actually shows", () => {
  it("adds the fresh detail's description when it describes the cover on screen", async () => {
    mockState.freshDetail = fresh();

    const renderer = await mount(seed());

    expect(coverLabels(renderer)).toEqual([
      "Video cover 1 of 1 for Sunset Supper: Candlelit table on a rooftop at dusk",
    ]);
  });

  it("never borrows a description written for a different cover", async () => {
    mockState.freshDetail = fresh({
      coverMediaUrl: "https://cdn.example.test/experiences/sunset-supper/new.jpg",
      coverMediaType: "image",
    });

    const renderer = await mount(seed());

    expect(coverLabels(renderer)).toEqual([
      "Video cover 1 of 1 for Sunset Supper",
    ]);
  });

  it("names the title the page shows and the cover type it renders", async () => {
    mockState.freshDetail = fresh({ title: "Sunset Supper (renamed)" });

    const renderer = await mount(
      seed({ title: "Sunset Supper", coverMediaType: "image" }),
    );

    // The seed drives the heading, the sheet name and the <EventCoverMedia>
    // type, so the image hero reads "Photo" under the seed title.
    expect(coverLabels(renderer)).toEqual([
      "Photo 1 of 1 for Sunset Supper: Candlelit table on a rooftop at dusk",
    ]);
  });

  it("hands the gallery pager the same subject, cover type and description", async () => {
    mockState.freshDetail = fresh({
      // The by-slug read disagrees about the type; the pager must still name
      // page zero as the video <EventCoverMedia> is actually playing.
      coverMediaType: "image",
      coverGallery: [
        {
          url: "https://cdn.example.test/experiences/sunset-supper/terrace.jpg",
          type: "image",
          alt: "Terrace",
        },
      ],
    });

    const renderer = await mount(seed());

    const pagers = renderer.root.findAll(
      (node: { type: unknown }) => node.type === "mock-cover-gallery-pager",
    );
    expect(pagers).toHaveLength(1);
    expect(pagers[0].props.heroAccessibilitySubject).toBe("Sunset Supper");
    expect(pagers[0].props.coverMediaType).toBe("video");
    expect(pagers[0].props.coverMediaAlt).toBe(
      "Candlelit table on a rooftop at dusk",
    );
    expect(coverLabels(renderer)).toEqual([
      "Video cover 1 of 2 for Sunset Supper: Candlelit table on a rooftop at dusk",
    ]);
  });
});

const typed = (renderer: ReactTestRenderer, type: string): { props: Row }[] =>
  renderer.root.findAll((node: { type: unknown }) => node.type === type);

describe("#3281 the experience bar's note converts the price the bar shows", () => {
  it("free first option + paid option, dollar viewer: the note converts the paid price", async () => {
    mockState.profile = { currency: "USD" };
    // The real resolver priced the paid option (the free one is first).
    mockState.cta = {
      kind: "buy",
      label: "Reserve",
      price: "From ₦21,000",
      tappable: true,
      priceBasis: { allInMajor: 21000, currency: "NGN" },
    };
    mockState.tickets = {
      data: [
        { id: "kids", name: "Kids", isFree: true, priceGbp: 0, currency: "NGN", visibility: "visible" },
        { id: "adult", name: "Adult", isFree: false, priceGbp: 20000, priceAllInGbp: 21000, currency: "NGN", visibility: "visible" },
      ],
      isLoading: false,
    };

    const renderer = await mount(seed({ currency: "NGN" }));

    const kickers = typed(renderer, "mock-reserve-bar").map((n) => n.props.kicker);
    expect(kickers.length).toBeGreaterThan(0);
    // 21,000 NGN at 1,500 per USD = $14 (this lane's i18n mock prints the
    // currency's code where the app prints "naira").
    for (const kicker of kickers) {
      expect(kicker).toBe("≈ $14 · charged in NGN at checkout");
    }
  });
});

describe("#3281 the experience header turns solid once the cover scrolls away", () => {
  const scrollTo = async (renderer: ReactTestRenderer, y: number): Promise<void> => {
    const scroll = typed(renderer, "mock-sheet-scroll")[0];
    await TestRenderer.act(async () => {
      (scroll.props.onScroll as (e: Row) => void)({ nativeEvent: { contentOffset: { y } } });
    });
  };
  const header = (renderer: ReactTestRenderer): Row => {
    const found = typed(renderer, "mock-premium-header");
    expect(found).toHaveLength(1);
    return found[0].props;
  };
  const layout = async (renderer: ReactTestRenderer, cover: number, viewport: number, content: number) => {
    const scroll = typed(renderer, "mock-sheet-scroll")[0] as unknown as {
      props: Row;
      findAll: (match: (node: { props: Row }) => boolean) => { props: Row }[];
    };
    // The cover spacer is the first view inside the scroll that is measured.
    const spacer = scroll.findAll(
      (node) => node !== scroll && typeof node.props.onLayout === "function",
    )[0];
    await TestRenderer.act(async () => {
      (spacer.props.onLayout as (e: Row) => void)({ nativeEvent: { layout: { height: cover } } });
      (scroll.props.onLayout as (e: Row) => void)({ nativeEvent: { layout: { height: viewport } } });
      (scroll.props.onContentSizeChange as (w: number, h: number) => void)(375, content);
    });
  };

  it("glass over the cover, solid past the threshold, glass again back at the top", async () => {
    const renderer = await mount(seed());
    expect(header(renderer).solid).toBe(false);
    // Unmeasured page: the shared fallback point (300).
    await scrollTo(renderer, 300);
    expect(header(renderer).solid).toBe(false);
    await scrollTo(renderer, 301);
    expect(header(renderer).solid).toBe(true);
    expect(header(renderer).title).toBe("Sunset Supper");
    await scrollTo(renderer, 0);
    expect(header(renderer).solid).toBe(false);
  });

  it("the threshold follows the measured cover and a short page's end", async () => {
    const renderer = await mount(seed());
    // cover 469 − seam 28 − header (0 inset + 56) = 385; content 2000 − 800.
    await layout(renderer, 469, 800, 2000);
    await scrollTo(renderer, 385);
    expect(header(renderer).solid).toBe(false);
    await scrollTo(renderer, 386);
    expect(header(renderer).solid).toBe(true);
    // A short page (max scroll 100) turns solid by its end: 98.
    await scrollTo(renderer, 0);
    await layout(renderer, 469, 800, 900);
    await scrollTo(renderer, 98);
    expect(header(renderer).solid).toBe(false);
    await scrollTo(renderer, 99);
    expect(header(renderer).solid).toBe(true);
  });

  it("the pause control rides in the header, and the loading chrome stays glass", async () => {
    const renderer = await mount(seed());
    const props = header(renderer);
    expect(props.entranceAnimationKey).toBe("experience:experience-3321");
    expect(props.chromeTestID).toBe("orch-1138-consumer-experience-chrome");
    // nothing floats a second pause control over the page
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "..", "ConsumerExperienceDetailScreen.tsx"),
      "utf8",
    ) as string;
    expect(src).not.toContain("styles.motionPause");
    await TestRenderer.act(async () => renderer.unmount());
    tree = null;

    mockState.tickets = TICKETS_LOADING;
    const loading = await mount(seed());
    expect(typed(loading, "mock-premium-header")).toHaveLength(0);
  });
});
