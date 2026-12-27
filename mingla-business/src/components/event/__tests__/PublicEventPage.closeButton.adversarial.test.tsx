/**
 * ORCH-0961 adversarial gate — callback behavior, not source shape.
 *
 * [TEST-MOD-APPROVED ORCH-1138] — ORCH-1138 Leg 2 moved the close/share chrome
 * from the adapter's own IconChrome row into the shared PublicEventPage's
 * FOUNDATION mode (ParallaxCoverShell's OfferingChrome), driven by the SAME
 * `callbacks.onClose`/`onShare`. So the close-callback drive now goes through the
 * shared page's `callbacks.onClose` (not a standalone IconChrome node), and the
 * adapter now imports `@mingla/offering-rendering` (useResponsiveLayout) + the new
 * `./EventReserveBar`. The BEHAVIORAL coverage (router.back / brand+root fallback /
 * founder public route) is UNCHANGED — only the chrome SOURCE shape moved. The
 * obsolete `hideFloatingChrome`/IconChrome assertions were dropped.
 *
 * This tester-owned adversarial test transpiles + evaluates the adapter boundary
 * with mocked deps, extracts the shared-page callback props, and invokes the
 * actual close handlers with router spies across the fallback branches.
 */

import React from "react";
import { readFileSync } from "fs";
import path from "path";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

type RouterMock = {
  canGoBack: ReturnType<typeof jest.fn>;
  back: ReturnType<typeof jest.fn>;
  replace: ReturnType<typeof jest.fn>;
  push: ReturnType<typeof jest.fn>;
};

type ElementNode = {
  type?: unknown;
  props?: {
    accessibilityLabel?: string;
    callbacks?: {
      onClose?: () => void;
      onShare?: () => void;
    };
    onPress?: () => void;
    viewerRole?: string;
    hideFloatingChrome?: boolean;
    palette?: unknown;
    onToggleMute?: () => void;
    onClose?: () => void;
    onShare?: () => void;
    children?: ElementNode | ElementNode[] | string | null;
  };
};

const mockStateSetters: jest.Mock[] = [];
let mockRouter: RouterMock;
let mockUser: unknown = null;
let mockUserBrands: Array<{ id: string }> = [];

jest.mock("react", () => {
  const actual = jest.requireActual<typeof React>("react");
  return {
    ...actual,
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
    useState: (initial: unknown) => {
      const setter = jest.fn();
      mockStateSetters.push(setter);
      return [typeof initial === "function" ? initial() : initial, setter];
    },
    // ORCH-1062 [TEST-MOD-APPROVED ORCH-1062] — the adapter grew top-level
    // useEffect/useRef calls (returnBannerHandledRef, lastRsvpContactRef, the
    // return-banner effect). This suite evaluates PublicEventPage as a plain
    // function (not a React render) to extract + drive its close callbacks, so —
    // exactly as useState/useMemo/useCallback are already stubbed above — stub
    // useEffect to a no-op and useRef to a plain box. The BEHAVIORAL close-handler
    // coverage (router.back / brand+root fallback) is derived from props/memo, not
    // effect state, so this changes nothing about what the assertions verify.
    useEffect: () => undefined,
    useRef: (initial: unknown) => ({ current: initial }),
  };
});

jest.mock("react-native", () => ({
  Platform: { OS: "web", select: (o: { default?: unknown }) => o.default },
  StyleSheet: { create: (styles: unknown) => styles },
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  Linking: { openURL: () => Promise.resolve() },
}));

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  // ORCH-1062 [TEST-MOD-APPROVED ORCH-1062] — the adapter added
  // useLocalSearchParams (return-banner query read); stub it to empty params so
  // the standalone evaluation resolves. Irrelevant to the close-callback branches.
  useLocalSearchParams: () => ({}),
}));

jest.mock("expo-router/head", () => "Head");

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

// ORCH-1062 [TEST-MOD-APPROVED ORCH-1062] — MERGED the two prior
// jest.mock("@mingla/offering-rendering") calls into one factory. Two jest.mock
// registrations for the same module do NOT merge — the second (useResponsiveLayout
// only) silently clobbered the first (resolveTheme/createThemePalette/…), so the
// adapter's resolveTheme call threw once the phone-input boundary was cleared.
// The single factory now exports every runtime value the adapter destructures,
// including the post-ORCH-1167 EventOfferingFloatingBar/EventTicketBox +
// buildStaticMapUrl. Behavior under test (close callbacks) is unaffected.
jest.mock(
  "@mingla/offering-rendering",
  () => ({
    PublicEventPage: "SharedPublicEventPage",
    // ORCH-1117 — the adapter pulls the shared theme + offering-CTA helpers.
    // ORCH-1138 Leg 2 — + createThemePalette + boldFontFamily for FOUNDATION mode.
    resolveTheme: () => ({
      color: "#eb7825",
      foregroundColor: "#ffffff",
      fontFamilyValue: undefined,
    }),
    resolveOfferingCta: () => ({
      kind: "buy",
      label: "Buy ticket",
      price: "£25",
      tappable: true,
    }),
    computeOfferingVariant: () => "published",
    createThemePalette: () => ({
      page: "#0c0e12",
      accent: "#eb7825",
      accentText: "#fff",
      primaryText: "#fff",
      secondaryText: "#ccc",
      tertiaryText: "#999",
      panel: "#111",
      panelStrong: "#222",
      panelBorder: "#333",
      card: "#1a1a1a",
      cutoutBorder: "#444",
      glass: "#000",
      glassTint: "dark",
      accentWash: "#332211",
    }),
    boldFontFamily: () => undefined,
    buildStaticMapUrl: () => "https://map.test/static.png",
    // ORCH-1138 Leg 2 — the adapter composes the Direction-A foundation: it pulls
    // useResponsiveLayout from @mingla/offering-rendering (and, post-ORCH-1167, the
    // shared EventOfferingFloatingBar + EventTicketBox from the same package).
    useResponsiveLayout: () => ({ isDesktop: false, isWeb: true }),
    EventOfferingFloatingBar: "EventOfferingFloatingBar",
    EventTicketBox: "EventTicketBox",
  }),
  { virtual: true },
);

jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: mockUser }),
}));

jest.mock("../../../store/currentBrandStore", () => ({
  useBrandList: () => mockUserBrands,
}));

jest.mock("../../../utils/eventDateDisplay", () => ({
  formatDraftDateLine: () => "May 30",
  formatDraftDateSubline: () => "7:00 PM",
  formatDraftDatesList: () => ["May 30, 7:00 PM"],
}));

jest.mock("../../../utils/eventCoverMediaRules", () => ({
  isLegacyUnsafeEventCoverVideoUrl: () => false,
}));

jest.mock("../../../types/eventCoverProvider", () => ({
  eventCoverProviderCreditLabel: () => null,
}));

jest.mock("../../ui/ShareModal", () => ({
  ShareModal: "ShareModal",
}));

jest.mock("../../ui/Toast", () => ({
  Toast: "Toast",
}));

jest.mock("../../ui/IconChrome", () => ({
  IconChrome: "IconChrome",
}));

jest.mock("../../waitlist/JoinWaitlistSheet", () => ({
  JoinWaitlistSheet: "JoinWaitlistSheet",
}));

const makeRouter = (canGoBack: boolean): RouterMock => ({
  canGoBack: jest.fn(() => canGoBack),
  back: jest.fn(),
  replace: jest.fn(),
  push: jest.fn(),
});

const eventFixture = (brandSlug: string) => ({
  id: "event-1",
  brandId: "brand-1",
  name: "Launch Night",
  description: "A public event",
  brandSlug,
  eventSlug: "launch-night",
  status: "scheduled",
  endedAt: null,
  format: "in-person",
  venueName: "Mingla Hall",
  address: "10 Test Street",
  hideAddressUntilTicket: false,
  coverHue: 210,
  coverMediaUrl: null,
  coverMediaType: null,
  coverMediaProvider: null,
  coverMediaCredit: null,
  currency: "GBP",
  tickets: [
    {
      id: "ticket-1",
      name: "General",
      description: null,
      priceGbp: 20,
      currency: "GBP",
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
  ],
});

const brandFixture = (slug: string) => ({
  id: "brand-1",
  slug,
  displayName: "Live Brand",
});

const childrenOf = (node: ElementNode): ElementNode[] => {
  const children = node.props?.children;
  const list = Array.isArray(children)
    ? children
    : children !== null && typeof children === "object"
      ? [children]
      : [];
  // Conditional JSX (`cond ? <X/> : null`) leaves nulls in the children array.
  return list.filter(
    (child): child is ElementNode =>
      child !== null && typeof child === "object",
  );
};

const findNode = (
  node: ElementNode,
  predicate: (candidate: ElementNode) => boolean,
): ElementNode | null => {
  if (node == null) return null;
  if (predicate(node)) return node;
  for (const child of childrenOf(node)) {
    const found = findNode(child, predicate);
    if (found !== null) return found;
  }
  return null;
};

const renderPublicEventPage = (
  event: ReturnType<typeof eventFixture>,
  brand: ReturnType<typeof brandFixture> | null,
): ElementNode => {
  const ts = require("typescript") as typeof import("typescript");
  const source = readFileSync(
    path.join(process.cwd(), "src/components/event/PublicEventPage.tsx"),
    "utf8",
  );
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
    },
  });
  const moduleRef: { exports: Record<string, unknown> } = { exports: {} };
  const customRequire = (request: string): unknown => {
    switch (request) {
      case "react":
      case "react-native":
      case "expo-router":
      case "expo-router/head":
      case "react-native-safe-area-context":
      case "@mingla/offering-rendering":
      // [TEST-MOD-APPROVED #1023] Harness registration only: the gradient-aware
      // accent helpers, real; no close assertion changed.
      case "@mingla/offering-rendering/themeAccentStyle":
      // issue #4420 audit — the desktop bar's flyer-column dock (pure).
      case "@mingla/offering-rendering/offeringFrameMetrics":
      // [TEST-MOD-APPROVED #3281] Harness registration only: the waitlist
      // bar's tier picker (pure); no close assertion changed.
      case "@mingla/offering-rendering/waitlistTicket":
        return require(request);
      case "./FoundationEventPreview":
        return { FoundationEventPreview: "FoundationEventPreview" };
      // [TEST-MOD-APPROVED #4063] The claim-only purchase preface is unrelated
      // to close navigation; this evaluator only needs its pure boundary.
      case "./prePurchaseAppBox":
        return { SHOW_PRE_PURCHASE_APP_BOX: true };
      // ORCH-1062 [TEST-MOD-APPROVED ORCH-1062] — deps the adapter added after
      // this evaluator was last written. @mingla/phone-input is a proven web-safe
      // dep (already shipping in buyer-web checkout); the rest are stubbed like the
      // existing boundary stubs so the module evaluates without pulling native
      // barrels. None affect the close-callback behavior under test.
      case "./FoundationRsvpPreview":
        return { FoundationRsvpPreview: "FoundationRsvpPreview" };
      // [TEST-MOD-APPROVED #3440] Root review issuecomment-5690363981:
      // additive registration for this non-RSVP close-only fixture. Recovery
      // remains real in the dedicated RSVP suites; accidental use here is loud.
      case "./useRsvpGuestRecovery":
        return {
          useRsvpGuestRecovery: (
            _eventId: string,
            _userId: string | null,
            enabled: boolean,
          ) => {
            if (enabled)
              throw new Error(
                "RSVP recovery is outside the close-button harness",
              );
            return {
              restoredRsvp: null,
              recoveryNotice: null,
              onResolved: () => {
                throw new Error(
                  "RSVP acceptance is outside the close-button harness",
                );
              },
            };
          },
        };
      case "./useBusinessRsvpPhoneField":
        return {
          resolvePrimaryRsvpPhoneCountry: () => "US",
          useBusinessRsvpPhoneField: () => () => null,
        };
      case "@mingla/phone-input":
        return {
          PhoneInput: "PhoneInput",
          COUNTRIES: [],
          getCountryByCode: () => undefined,
        };
      case "../../utils/phone":
        return { composeE164: () => "" };
      case "@mingla/card-identity/phone.mjs":
        return { resolveUserPhoneE164: () => null };
      case "../ui/Icon":
        return { Icon: "Icon" };
      case "../../analytics/webAnalytics":
        return { captureWeb: () => undefined };
      case "../../services/rsvpEvents":
        return {
          submitPublicRsvp: () => Promise.resolve(),
          submitRsvpContribution: () => Promise.resolve(),
        };
      // [TEST-MOD-APPROVED ORCH-1447] PublicEventPage now lazy-loads the
      // platform-split pass recovery service after a successful RSVP. The close
      // callback cases never invoke it, so this evaluator only needs the boundary.
      case "../../services/rsvpPassRecoveryService":
        return {
          fetchPublicRsvpPassPdf: () =>
            Promise.resolve({ filename: "rsvp-pass.pdf", blob: {} }),
        };
      case "../../services/socialProofService":
        return {
          fetchSocialProof: () => Promise.resolve(null),
          socialProofKeys: {
            all: ["social-proof"],
            summary: (eventId: string) => ["social-proof", eventId],
          },
        };
      case "@tanstack/react-query":
        return {
          useQuery: () => ({
            data: null,
            isLoading: false,
            isError: false,
            error: null,
          }),
        };
      case "../../constants/publicUrls":
        return {
          checkoutPublicPath: (eventId: string) => `/checkout/${eventId}`,
          eventOgImageUrl: () => "https://example.test/og.png",
          eventPublicUrl: ({
            brandSlug,
            eventSlug,
          }: {
            brandSlug: string;
            eventSlug: string;
          }) => `https://host.usemingla.com/e/${brandSlug}/${eventSlug}`,
        };
      case "../../constants/designSystem":
        return { spacing: { md: 16 } };
      case "../../context/AuthContext":
        return { useAuth: () => ({ user: mockUser }) };
      case "../../store/currentBrandStore":
        return { useBrandList: () => mockUserBrands };
      case "../../utils/ticketDayOffer":
        return {
          removedTicketsNotice: () => "",
          ticketDayView: () => ({ dayScopeLabel: null, offChosenDays: false }),
        };
      case "../../utils/eventDateDisplay":
        return {
          formatDraftDateLine: () => "May 30",
          formatDraftDateSubline: () => "7:00 PM",
          formatDraftDatesList: () => ["May 30, 7:00 PM"],
          formatEventDoorsTimes: () => ({ open: null, close: null }),
        };
      case "../../utils/eventCoverMediaRules":
        return { isLegacyUnsafeEventCoverVideoUrl: () => false };
      // [TEST-MOD-APPROVED #1968] Public web sharing is outside this close-only
      // harness; register its dependency so the navigation callbacks can run.
      case "../../utils/shareCanonicalPublicPageOnWeb":
        return {
          shareCanonicalPublicPageOnWeb: () => Promise.resolve("shared"),
        };
      // [TEST-MOD-APPROVED #2399] Dependency registration only. Day recovery
      // is outside this close-only harness; fail loudly if a close path ever
      // starts invoking it instead of silently simulating recovery behavior.
      case "../../utils/publicEventDayRecovery":
        return {
          retryCanonicalDayTruth: () => {
            throw new Error("day recovery is outside the close-button harness");
          },
        };
      case "../../types/eventCoverProvider":
        return { eventCoverProviderCreditLabel: () => null };
      case "../ui/ShareModal":
        return { ShareModal: "ShareModal" };
      case "../ui/Toast":
        return { Toast: "Toast" };
      case "../ui/IconChrome":
        return { IconChrome: "IconChrome" };
      case "../waitlist/JoinWaitlistSheet":
        return { JoinWaitlistSheet: "JoinWaitlistSheet" };
      // ORCH-1117 — the adapter mounts the floating Buy bar.
      case "../offering/FloatingOfferingBar":
        return { FloatingOfferingBar: "FloatingOfferingBar" };
      // ORCH-1117 — pre-existing ORCH-1083 dependency the evaluator didn't stub
      // (this adversarial test was already red on origin/main before ORCH-1117).
      case "../../theme/useThemeFont":
        return { useThemeFont: () => undefined };
      // [TEST-MOD-APPROVED #2101] Harness registration only — no assertion
      // changes. The close-callback contract is unrelated to checkout
      // eligibility, so the adapter is pinned to its legacy pass-through and
      // the notice renders nothing; every close assertion below is untouched.
      case "../../hooks/usePublicTicketCheckoutRouteAccess":
        return {
          usePublicTicketCheckoutRouteAccess: () => ({
            state: "unrestricted",
            canPurchase: true,
            requiresSignIn: false,
            blocked: false,
            retry: () => undefined,
          }),
        };
      case "./TicketCheckoutAccessNotice":
        return { TicketCheckoutAccessNotice: () => null };
      // [TEST-MOD-APPROVED #2468] Harness registration only — ADDITION, no
      // assertion changed. maps-deep-link-coordinates moved the "open in maps"
      // URL out of this adapter and into the one shared builder, so the adapter
      // now imports the host effect. The close-callback contract is unrelated;
      // every close assertion below is untouched.
      case "../../utils/openMapsTarget":
        return { openMapsTarget: () => undefined };
      // [TEST-MOD-APPROVED #2508] Harness registration only — ADDITION, no
      // assertion changed. maps-app-chooser gives the venue card a copy-address
      // button, whose clipboard write is a host effect the adapter imports
      // beside the maps one. The close-callback contract is unrelated; every
      // close assertion below is untouched.
      case "../../utils/copyAddressText":
        return { copyAddressText: () => Promise.resolve() };
      // [TEST-MOD-APPROVED #3187] Harness registration only — ADDITION, no
      // assertion changed. A page opened from a shared link now reports the
      // recipient's destination action through this bridge (a no-op anywhere
      // else). The close-callback contract is unrelated; every close assertion
      // below is untouched.
      case "../../analytics/shareDestination":
        return { recordShareDestination: () => false };
      // [TEST-MOD-APPROVED #4037] Harness registration only — ADDITION, no
      // assertion changed (approved by Seth in chat 2026-10-21). The page now
      // records aggregate host traffic (page view + CTAs) through this module;
      // the close-callback contract is unrelated.
      case "../../services/offeringEngagementCapture":
        return {
          captureOfferingPageView: async () => undefined,
          captureOfferingCta: async () => undefined,
        };
      // [TEST-MOD-APPROVED #3284] Harness registration only — ADDITION, no
      // assertion changed. The adapter now reads its refund-terms default (the
      // pure three-state reader's UNKNOWN state, which renders nothing) from the
      // package by deep specifier. The real module is returned; the close-callback
      // contract is unrelated and every close assertion below is untouched.
      case "@mingla/offering-rendering/offeringRefundPolicy":
        return jest.requireActual(
          "@mingla/offering-rendering/offeringRefundPolicy",
        );
      // Harness registration only — ADDITION, no assertion changed. The public
      // RSVP page keeps an anonymous guest's accepted reply for the tab (pure
      // snapshot reader, returned real) and renders its RSVP status pill from a
      // sibling component. Both are outside the close-callback contract.
      case "@mingla/offering-rendering/rsvpGuestSnapshot":
        return jest.requireActual(
          "@mingla/offering-rendering/rsvpGuestSnapshot",
        );
      // Harness registration only (#3281) — the pure "every date cancelled"
      // rule, returned real. Outside the close-callback contract.
      case "@mingla/offering-rendering/noDateOnSale":
        return jest.requireActual("@mingla/offering-rendering/noDateOnSale");
      // Harness registration only (#3281 one-day-left events) — the pure
      // date-schedule helpers (the "one live date" rule), returned real.
      // Outside the close-callback contract.
      case "@mingla/offering-rendering/eventDateSchedule":
        return jest.requireActual("@mingla/offering-rendering/eventDateSchedule");
      case "./RsvpStatusBanner":
        return { RsvpStatusBanner: "RsvpStatusBanner" };
      // [TEST-MOD-APPROVED #3682] Harness registration only — ADDITION, no
      // assertion changed. Wave 2.3 mounted FollowButton on the presented-by
      // chip; the close-callback contract is unrelated and every close
      // assertion below is untouched.
      case "@mingla/brand-rendering/FollowButton":
        return { FollowButton: () => null };
      // [TEST-MOD-APPROVED #3682] Harness registration only — ADDITION, no
      // assertion changed. Wave 2.4 wires useBrandFollow for the presented-by
      // chip state; the close-callback contract is unrelated and every close
      // assertion below is untouched.
      case "../../hooks/useBrandFollow":
        return require("./harness/useBrandFollow.publicEventPage.mock");
      // [TEST-MOD-APPROVED #3682] Harness registration only — follower totals
      // do not participate in the close callback; every close assertion stays.
      case "../../hooks/useBrandFollowerCount":
        return {
          useBrandFollowerCount: () => ({
            data: undefined,
            isPending: false,
            isError: false,
          }),
        };
      // [TEST-MOD-APPROVED #3682] Harness registration only — ADDITION, no
      // assertion changed. #3782 mounted SimpleConfirmDialog for unfollow /
      // follow confirm; the close-callback contract is unrelated and every
      // close assertion below is untouched.
      case "../ui/SimpleConfirmDialog":
        return { SimpleConfirmDialog: () => null };
      // [TEST-MOD-APPROVED #4420] Harness registration only — Add to calendar
      // (built only from real times) is outside this close-callback contract.
      case "@mingla/offering-rendering/offeringCalendar.cjs":
        return { offeringCalendarEntry: () => null, offeringCalendarLocation: () => null };
      case "./useAddToCalendar":
        return { useAddToCalendar: () => ({ open: () => undefined, chooser: null }) };
      // #3281 S6 Harness registration only — ADDITION, no assertion changed.
      // The public add-ons slot is off (the switch defaults off), so the
      // RSVP add-on read and picker never load in this close-callback contract.
      case "../addOns/publicAddOnsSlot":
        return { publicAddOnsSlot: null, publicAddOnsPickSlot: () => null };
      // #4572 7c: the page no longer imports buyerClaimCopy (the approval
      // toast is gone); the registration stays harmless for older trees.
      case "../../constants/buyerClaimCopy":
        return { BUYER_CLAIM_COPY: {} };
      // [TEST-MOD-APPROVED #4063] Harness registration only — app-download
      // targeting is outside this close-callback contract.
      case "../../services/guestFunnelLink":
        return {
          detectClientPlatform: () => "other",
          openExternal: jest.fn(),
          resolveGuestFunnelTarget: () => ({
            ctaUrl: "https://usemingla.com/download",
          }),
        };
      // #4111 Harness registration only — ADDITION, no assertion changed. The
      // organiser row now pairs Follow with Message; messaging is outside the
      // close-callback contract, so the controller reports "unavailable".
      // #5022 — the loyalty line has its own suite; here it draws nothing.
      case "../buyer/BuyerLoyaltyLine":
        return { default: () => null };
      case "../brandContact/PresentedByActions":
        return {
          PresentedByActions: ({ follow }: { follow: unknown }) => follow,
        };
      case "../brandContact/useBrandMessage":
        return {
          useBrandMessage: () => ({
            available: false,
            replyMinutes: null,
            open: () => undefined,
            overlays: null,
          }),
          viewerNameFromUser: () => null,
        };
      // #4541 Harness registration only — ADDITION, no assertion changed. The
      // RSVP questions read and its helpers are outside the close-callback
      // contract; the fixture is a ticketed event, so the read stays disabled.
      case "@mingla/offering-rendering/rsvpBrandForm":
        return {
          carryOverRsvpAnswers: () => ({}),
          isRsvpFormErrorCode: () => false,
          rsvpFormMissingRequiredIds: () => [],
        };
      case "../../services/publicRsvpBrandForm":
        return { fetchPublicRsvpBrandForm: async () => null };
      case "../checkout/intake/publicRsvpFormKeys":
        return {
          publicRsvpFormKeys: {
            forEvent: (eventId: string) => ["brand-forms", "public-rsvp", eventId],
          },
        };
      // #4656 Harness registration only — ADDITION, no assertion changed. The
      // chip-in request id comes from the one secure id owner; outside the
      // close-callback contract.
      case "../../lib/secureId":
        return { newUuid: () => "00000000-0000-4000-8000-000000000000" };
      // Harness registration only (#5022) — a row's layout, returned real.
      // Outside the close-callback contract.
      case "@mingla/offering-rendering/WordRow":
        return jest.requireActual("@mingla/offering-rendering/WordRow");
      default:
        throw new Error(`Unexpected PublicEventPage dependency: ${request}`);
    }
  };
  const evaluator = new Function(
    "require",
    "exports",
    "module",
    transpiled.outputText,
  );
  evaluator(customRequire, moduleRef.exports, moduleRef);
  const PublicEventPage = moduleRef.exports.PublicEventPage as (props: {
    event: ReturnType<typeof eventFixture>;
    brand: ReturnType<typeof brandFixture> | null;
  }) => ElementNode;
  return PublicEventPage({ event, brand });
};

// ORCH-1138 Leg 2 — the published/sold-out/pre-sale/past page now renders
// FoundationEventPreview (the FOUNDATION page, app layer); cancelled/password-gate
// still render SharedPublicEventPage (legacy). The close/share/mute chrome is on
// whichever renders. The scheduled fixtures here resolve to FoundationEventPreview.
const getPageNode = (tree: ElementNode): ElementNode => {
  const node = findNode(
    tree,
    (candidate) =>
      candidate.type === "FoundationEventPreview" ||
      candidate.type === "SharedPublicEventPage",
  );
  expect(node).not.toBeNull();
  return node as ElementNode;
};
// Both nodes carry onClose/onShare: FoundationEventPreview as direct props,
// SharedPublicEventPage via callbacks. Resolve the close handler from either.
const closeHandlerOf = (node: ElementNode): (() => void) | undefined =>
  (node.props as { onClose?: () => void }).onClose ??
  node.props?.callbacks?.onClose;
const shareHandlerOf = (node: ElementNode): (() => void) | undefined =>
  (node.props as { onShare?: () => void }).onShare ??
  node.props?.callbacks?.onShare;

// ORCH-1138 Leg 2 — the close affordance now lives in the shared page's
// FOUNDATION chrome (ParallaxCoverShell OfferingChrome), driven by
// `callbacks.onClose`. The adapter no longer renders a standalone IconChrome row,
// so the close drive goes through the shared page's onClose callback.
const driveClose = (tree: ElementNode): void => {
  const onClose = closeHandlerOf(getPageNode(tree));
  expect(typeof onClose).toBe("function");
  onClose?.();
};

describe("ORCH-0961 — PublicEventPage close callback adversarial coverage", () => {
  beforeEach(() => {
    jest.resetModules();
    mockStateSetters.length = 0;
    mockUser = null;
    mockUserBrands = [];
    mockRouter = makeRouter(false);
  });

  test("deep-link close falls back to the live brand slug when brand is populated", () => {
    const tree = renderPublicEventPage(
      eventFixture("frozen-brand"),
      brandFixture("live-brand"),
    );

    driveClose(tree);

    expect(mockRouter.canGoBack).toHaveBeenCalledTimes(1);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/b/live-brand");
  });

  test("deep-link close falls back to event.brandSlug when brand is null", () => {
    const tree = renderPublicEventPage(eventFixture("frozen-brand"), null);

    driveClose(tree);

    expect(mockRouter.canGoBack).toHaveBeenCalledTimes(1);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/b/frozen-brand");
  });

  test("deep-link close falls back to root when no public brand slug exists", () => {
    const tree = renderPublicEventPage(eventFixture(""), null);

    driveClose(tree);

    expect(mockRouter.canGoBack).toHaveBeenCalledTimes(1);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/");
  });

  test("history close uses router.back without replacing the URL", () => {
    mockRouter = makeRouter(true);
    const tree = renderPublicEventPage(
      eventFixture("frozen-brand"),
      brandFixture("live-brand"),
    );

    driveClose(tree);

    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  test("buyer-web adapter renders the FOUNDATION page with palette + chrome handlers (ORCH-1138 Leg 2)", () => {
    const tree = renderPublicEventPage(
      eventFixture("frozen-brand"),
      brandFixture("live-brand"),
    );
    const page = getPageNode(tree);

    // ORCH-1138 Leg 2 — a scheduled event renders FoundationEventPreview (the
    // FOUNDATION page, composed in the app layer to avoid the package cycle). The
    // adapter passes the resolved `palette` + the cover-video `onToggleMute`
    // handler + the close/share handlers, so the shell owns the single
    // X·Share·Mute chrome. Reverting the FOUNDATION render drops back to the legacy
    // stacked page with no themed chrome.
    expect(page.type).toBe("FoundationEventPreview");
    expect(page.props?.palette).toBeDefined();
    expect(typeof page.props?.onToggleMute).toBe("function");
    expect(typeof shareHandlerOf(page)).toBe("function");
  });

  test("founder public route keeps public close fallback instead of hub replacement", () => {
    mockUser = { id: "founder-1" };
    mockUserBrands = [{ id: "brand-1" }];
    const tree = renderPublicEventPage(
      eventFixture("frozen-brand"),
      brandFixture("live-brand"),
    );

    driveClose(tree);

    // ORCH-1138 Leg 2 — the founder-on-public-route close still uses the public
    // brand fallback (NOT the hub), regardless of which page node renders.
    expect(mockRouter.replace).toHaveBeenCalledWith("/b/live-brand");
    expect(mockRouter.replace).not.toHaveBeenCalledWith("/(tabs)/hub/events");
  });
});
