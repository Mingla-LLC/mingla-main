import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(ROOT, relativePath), "utf8");

describe("Issue #1390 Stay guest surface contracts", () => {
  test("canonical venue routes branch Stay without inventing a Hotel route", () => {
    const buyerRoute = read("mingla-business/app/b/[brandSlug]/v/[venueSlug].tsx");
    // [TEST-MOD-APPROVED #1560] — `app-mobile/src/screens/
    // ConsumerPublicVenueScreen.tsx` was DELETED; the consumer venue page is the
    // route below, an adapter over the shared `PublicVenueScreen`. The invariant
    // is unchanged and now holds by construction: the Stay branch is still
    // driven by `venueCategory` off the SAME view, WHICH booking body mounts is
    // decided by the one category profile inside the shared screen, and there is
    // still no invented Hotel route on either surface.
    const consumerRoute = read(
      "app-mobile/app/b/[brandSlug]/v/[venueSlug].tsx",
    );
    expect(buyerRoute).toContain('venue?.venueCategory === "stay"');
    expect(consumerRoute).toContain('venue?.venueCategory === "stay"');
    expect(consumerRoute).toContain("<PublicVenueScreen");
    expect(consumerRoute).toContain('kind === "stay"');
    expect(consumerRoute).not.toContain('const isStay = venue.venueCategory');
    expect(
      fs.existsSync(path.join(ROOT, "mingla-business/app/hotel")),
    ).toBe(false);
    expect(fs.existsSync(path.join(ROOT, "app-mobile/app/hotel"))).toBe(false);
  });

  test("Stay buyer pages keep their own checkout and also load additive venue features", () => {
    const buyerRoute = read("mingla-business/app/b/[brandSlug]/v/[venueSlug].tsx");
    const consumerService = read(
      "app-mobile/src/services/publicVenueService.ts",
    );
    expect(buyerRoute).toContain("const features = featuresQuery.data ?? null");
    expect(buyerRoute).toMatch(
      /usePublicMenus\([\s\S]*?venue !== null && typeof brandSlug === "string"/,
    );
    expect(buyerRoute).toContain(
      "usePublicVenueReservable(\n    venue?.placePoolId ?? null,",
    );
    expect(buyerRoute).toContain(
      "usePublicVenueDiscoveryPrice(\n    venue?.placePoolId ?? null,",
    );
    expect(buyerRoute).not.toMatch(
      /usePublicMenus\([\s\S]{0,220}?venue\.venueCategory !== "stay"/,
    );
    expect(buyerRoute).not.toContain(
      'venue?.venueCategory === "stay" ? null : venue?.placePoolId',
    );
    // Consumer native gains the same feature tabs in Explorer W3. Until then,
    // its existing service still skips restaurant-only reads for a Stay.
    expect(consumerService).toMatch(
      /row\.venue_category === "stay"[\s\S]*?Promise\.resolve\(\{ data: \[\], error: null \}\)/,
    );
    expect(consumerService).toContain(
      'row.place_pool_id === null || row.venue_category === "stay"',
    );
  });

  test("Stay host settings and Spaces expose the feature seam without merging inventory", () => {
    // #4691 — hotels open in the venue layout: Settings holds both the Venue
    // type and features tab and the Stay rules tab, and Rooms is a venue module.
    const shell = read(
      "mingla-business/src/components/venue/VenueSettingsModule.tsx",
    );
    const nav = read("mingla-business/src/components/venue/venueModules.ts");
    const spaces = read(
      "mingla-business/src/components/venue/features/VenueSpacesModule.tsx",
    );
    const hostRoute = read("mingla-business/app/venue/[venueId]/index.tsx");

    expect(shell).toContain("Venue type and features");
    expect(shell).toContain("<LazyVenueTypeAndFeaturesPanel");
    expect(shell).toContain('{ key: "stay", label: "Stay rules" }');
    expect(shell).toContain("<LazyStayRulesSettings");
    expect(nav).toContain('["rooms", rooms],');
    expect(spaces).toContain(
      "Rooms and places you sell as stays are separate. Don't add the same",
    );
    expect(spaces).toContain('testID="venue-spaces-stay-separation"');
    expect(hostRoute).toContain('initialModule={initialModule ?? "overview"}');
    expect(hostRoute).toContain("onModuleChange={handleModuleChange}");
  });

  test("web uses connected-account Payment Element while native uses wallet-complete PaymentSheet", () => {
    const webPayment = read(
      "mingla-business/src/components/stay/StayStripePayment.web.tsx",
    );
    expect(webPayment).toContain("@stripe/stripe-js");
    expect(webPayment).toContain('elements.create("payment")');
    expect(webPayment).toContain("stripeAccount: session.stripeAccountId");
    expect(webPayment).not.toContain("@stripe/react-stripe-js");
    expect(webPayment).not.toContain("@stripe/stripe-react-native");

    for (
      const file of [
        "app-mobile/src/components/stay/ConsumerStayGuestExperience.tsx",
        "app-mobile/app/stay/[groupId].tsx",
      ]
    ) {
      const nativePayment = read(file);
      expect((nativePayment.match(/initPaymentSheet\(/g) ?? [])).toHaveLength(1);
      expect(nativePayment).toContain("stripeAccountId: payment.stripeAccountId");
      expect(nativePayment).toContain("applePay:");
      expect(nativePayment).toContain("cartItems:");
      expect(nativePayment).toContain("googlePay:");
      expect(nativePayment).toContain("currencyCode: payment.currencyCode");
    }
  });

  test("Stay booking and Payment Element remain off the shared buyer-web boot path", () => {
    // [TEST-MOD-APPROVED #1559] — the buyer-web venue BODY moved to
// `packages/brand-rendering/PublicVenueScreen.tsx` (a pure move: render parity
// proven by publicVenueRenderParity.issue1559.happy.test.tsx). These assertions
// follow the code; the contract each one pins is unchanged. The React.lazy boundary
    // deliberately stayed app-side (#1550 R4) — the shared screen is forbidden
    // from containing one, which is asserted below and in i-1047.
    const venuePage = read("mingla-business/app/b/[brandSlug]/v/[venueSlug].tsx");
    const sharedScreen = read("packages/brand-rendering/PublicVenueScreen.tsx");
    const buyerStay = read(
      "mingla-business/src/components/stay/BuyerStayGuestExperience.tsx",
    );
    const renderingBarrel = read("packages/brand-rendering/index.ts");
    expect(venuePage).toContain("React.lazy(() =>");
    expect(venuePage).toContain(
      'import("../../../../src/components/stay/BuyerStayGuestExperience")',
    );
    expect(venuePage).not.toContain(
      'import { BuyerStayGuestExperience } from "../../../../src/components/stay/BuyerStayGuestExperience"',
    );
    // Comments stripped: the screen's header EXPLAINS why it holds no lazy
    // boundary, and that prose must not satisfy (or trip) the rule.
    const sharedScreenCode = sharedScreen
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
    expect(sharedScreenCode.length).toBeGreaterThan(5000);
    expect(sharedScreenCode).not.toContain("React.lazy");
    expect(sharedScreenCode).not.toContain("StayGuestExperience");
    expect(renderingBarrel).not.toContain(
      'from "./StayGuestBooking"',
    );
    expect(renderingBarrel).not.toContain(
      'from "./StayReservationDetail"',
    );
    expect(renderingBarrel).not.toContain('from "./stayGuest"');
    expect(buyerStay).toContain("React.lazy(() =>");
    expect(buyerStay).toContain('import("./StayStripePayment")');
    expect(buyerStay).not.toContain(
      'import { StayStripePayment } from "./StayStripePayment"',
    );
  });

  test("reservation management exposes lifecycle, receipt, refunds, and accessible actions", () => {
    const detail = read(
      "packages/brand-rendering/StayReservationDetail.tsx",
    );
    expect(detail).toContain("Reservation receipt");
    expect(detail).toContain("Refund in progress");
    expect(detail).toContain("stay_refund_succeeded");
    expect(detail).toContain(
      'accessibilityRole={lineCanCancel ? "checkbox" : undefined}',
    );
    expect(detail).toContain("Preview cancellation");
    expect(detail).toContain("Confirm cancellation");
    const calendar = read(
      "app-mobile/src/components/activity/CalendarTab.tsx",
    );
    // #4265: stays are one kind of row in the Calendar agenda model; the
    // agenda opens the same Stay reservation route.
    const agendaModel = read(
      "app-mobile/src/components/activity/calendarAgendaModel.ts",
    );
    expect(calendar).toContain("useMyStayReservations");
    expect(agendaModel).toContain('kind: "stay"');
    expect(calendar).toContain("`/stay/${row.group.groupId}`");
  });

  test("Stay analytics contain no guest contact fields", () => {
    const sources = [
      read("mingla-business/src/components/stay/BuyerStayGuestExperience.tsx"),
      read("mingla-business/app/stay/[groupId].tsx"),
      read("app-mobile/src/components/stay/ConsumerStayGuestExperience.tsx"),
      read("app-mobile/app/stay/[groupId].tsx"),
    ].join("\n");
    for (
      const event of [
        "stay_quote_succeeded",
        "stay_request_submitted",
        "stay_payment_started",
        "stay_payment_completed",
        "stay_payment_failed",
        "stay_group_viewed",
        "stay_cancellation_previewed",
        "stay_cancellation_completed",
        "stay_cancellation_failed",
      ]
    ) {
      expect(sources).toContain(event);
    }
    expect(sources).not.toMatch(
      /postHogService\.capture\([\s\S]{0,300}(guest_email|guest_phone)/,
    );
  });
});
