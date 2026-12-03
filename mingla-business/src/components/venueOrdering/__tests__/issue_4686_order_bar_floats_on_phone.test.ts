/**
 * issue #4686 — on a phone, a venue's order bar floats at the bottom of the
 * menu, above "Privacy & ad choices", so a guest always sees their total.
 *
 * The bug: the ordering slot drew its own `position: fixed` dock, but the
 * venue page's scroller carries a transform, which makes the scroller the
 * containing block for fixed children. The bar landed under the floating tabs
 * and scrolled away with the menu.
 *
 * The fix: on phone and tablet web the slot hands its bar to the page
 * (`onOrderBarChange`), and the page draws it in its sticky bottom bar, the one
 * "Book a table" uses on the other tabs.
 *
 *   P-1 who draws the bar: the page on phone/tablet web; the slot on desktop
 *       web (menu column) and native (pane flow).
 *   P-2 what the page gets: the slot's own words, an empty basket with no
 *       button, a total only once the server priced it, and null while no
 *       bar shows.
 *   P-3 the wiring: the route passes the hand-off to the lazy ordering
 *       surface, the slot draws nothing of its own once it hands off, and the
 *       page draws a button-less bar and adds no extra clearance for it.
 *
 * Fails-on-revert: dropping the route's `onOrderBarChange`, drawing the fixed
 * dock on a phone again, reporting on desktop, or falling back to "Book a
 * table" for an empty basket fails here.
 */
import { readFileSync } from "fs";
import { join } from "path";

import {
  venueOrderBarHandedToPage,
  venueOrderBarReport,
  venueOrderingBarCopy,
} from "../../../../../packages/brand-rendering/venueOrdering/VenueOrderingStickyBar";

const REPO = join(__dirname, "../../../../..");
const read = (rel: string): string => readFileSync(join(REPO, rel), "utf8");

describe("issue #4686 — the phone order bar floats above the privacy strip", () => {
  test("P-1 the page draws the bar on phone and tablet web only", () => {
    expect(venueOrderBarHandedToPage({ platform: "web", isDesktop: false })).toBe(true);
    expect(venueOrderBarHandedToPage({ platform: "web", isDesktop: true })).toBe(false);
    expect(venueOrderBarHandedToPage({ platform: "ios", isDesktop: false })).toBe(false);
    expect(venueOrderBarHandedToPage({ platform: "android", isDesktop: false })).toBe(false);
  });

  test("P-2 a priced basket hands the page its count, total and View order", () => {
    const onPress = jest.fn();
    const bar = venueOrderBarReport({
      shown: true,
      count: 1,
      totalCents: 10000,
      currency: "NGN",
      spotLabel: "Lagoon Table 2",
      onPress,
    });
    const copy = venueOrderingBarCopy({
      count: 1,
      totalCents: 10000,
      currency: "NGN",
      spotLabel: "Lagoon Table 2",
    });
    expect(bar).not.toBeNull();
    expect(bar?.title).toBe(copy.title);
    expect(bar?.title).toMatch(/^1 item · /);
    expect(bar?.subtitle).toBe("Lagoon Table 2 · pay on your phone");
    expect(bar?.ctaLabel).toBe("View order");
    expect(bar?.enabled).toBe(true);
    expect(bar?.ctaAccessibilityLabel).toBe(copy.spoken);
    bar?.onPress();
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  test("P-2 an unpriced basket shows no total (the server prices it, never the bar)", () => {
    const bar = venueOrderBarReport({
      shown: true,
      count: 3,
      totalCents: null,
      currency: null,
      spotLabel: "Lagoon Table 2",
      onPress: () => undefined,
    });
    expect(bar?.title).toBe("3 items");
    expect(bar?.ctaLabel).toBe("View order");
  });

  test("P-2 an empty basket still shows the bar, with no button", () => {
    const bar = venueOrderBarReport({
      shown: true,
      count: 0,
      totalCents: null,
      currency: null,
      spotLabel: "Lagoon Table 2",
      onPress: () => undefined,
    });
    expect(bar).toEqual(
      expect.objectContaining({
        title: "Order for Lagoon Table 2",
        subtitle: "Add something to start",
        ctaLabel: null,
      }),
    );
    expect(bar?.ctaAccessibilityLabel).toBeUndefined();
  });

  test("P-2 no bar while ordering is off or the order is open", () => {
    expect(
      venueOrderBarReport({
        shown: false,
        count: 2,
        totalCents: 20000,
        currency: "NGN",
        onPress: () => undefined,
      }),
    ).toBeNull();
  });

  test("P-3 the route hands the page's bar to the lazy ordering surface", () => {
    const route = read("mingla-business/app/b/[brandSlug]/v/[venueSlug].tsx");
    const surface = route.slice(route.indexOf("<LazyOrderingSurface"));
    const props = surface.slice(0, surface.indexOf("/>"));
    expect(props).toMatch(/onOrderBarChange=\{context\.onOrderBarChange\}/);
  });

  test("P-3 the slot draws no fixed dock of its own once it hands off", () => {
    const slots = read("mingla-business/src/components/venueOrdering/BuyerVenueOrderingSlots.tsx");
    const bar = slots.slice(slots.indexOf("export const BuyerVenueOrderingBar"));
    expect(bar).toMatch(/venueOrderBarHandedToPage\(\{ platform: Platform\.OS, isDesktop \}\)/);
    expect(bar).toMatch(/if \(!shown \|\| handsOff\) return null;/);
    expect(bar).toMatch(/onOrderBarChange\(reportRef\.current\)/);
    expect(bar).toMatch(/return \(\) => onOrderBarChange\(null\)/);
  });

  test("P-3 the page draws a button-less bar and adds no clearance for a handed bar", () => {
    const screen = read("packages/brand-rendering/PublicVenueScreen.tsx");
    expect(screen).toMatch(/ctaLabel: string \| null;/);
    // An empty basket must not borrow the venue's "Book a table".
    expect(screen).toMatch(
      /ctaLabel=\{reservationTabBar !== null \? reservationTabBar\.ctaLabel : reserveVerb\}/,
    );
    const clearance = screen.slice(screen.indexOf("const reserveBarClearance"));
    expect(clearance.slice(0, clearance.indexOf(";"))).toMatch(/menuTabOrderBar === null &&/);
  });
});
