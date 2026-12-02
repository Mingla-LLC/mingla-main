/**
 * META-ORCH-1148 sub-ORCH 2.0 — mobile scroll + bottom-nav clearance contract.
 *
 * Seth device-found: "On the mobile app ... all pages need to scroll and clear
 * the nav menu on the business app." Every Venue Suite module page must be
 * vertically scrollable AND clear the floating bottom nav + safe-area inset.
 *
 * The shell (VenueSuiteShell) is the scroll owner for the Settings + booking
 * ComingSoon modules (plain Views), and DELEGATES scrolling to
 * <VenueListingContent> for Overview (which owns its own ScrollView + clearance).
 * Wrapping Overview in a second outer ScrollView is the nested same-axis scroll
 * bug that broke scrolling on native — so `moduleSelfScrolls('overview')` MUST be
 * true. Issue #2737 adds Reservations to that same single-owner contract so
 * its Agenda SectionList is never nested in the shell ScrollView.
 *
 * Fails-on-revert: pinned against the venue-suite-foundation shell fix commit.
 *  - Revert `moduleSelfScrolls` to always-false → Overview double-wraps → T-A red.
 *  - Revert the clearance to a static `spacing.xxl` (48) → T-C/T-D red (48 < 64px
 *    nav + safe-area, the exact "content hidden behind nav" symptom).
 */

import {
  VENUE_SCROLL_NAV_CLEARANCE,
  moduleSelfScrolls,
  venueScrollBottomPad,
} from "../venueShellScroll";
import { VENUE_MODULES } from "../venueModules";
import type { VenueModule } from "../../../types/venueReservation";

const ALL_MODULES = Object.keys(VENUE_MODULES) as VenueModule[];

describe("META-ORCH-1148 — venue shell scroll + bottom-nav clearance", () => {
  // [TEST-MOD-APPROVED #3655] Settings self-scrolls so Save settings can stick
  // outside the scroll content (shell-wrapped absolute bars scrolled away).
  test("T-A: ONLY Overview + Insights + Reservations self-scroll (so the shell never double-wraps a module's own vertical owner)", () => {
    // Issue #1735 [TEST-MOD-APPROVED #1735]: `insights` joins `overview` as a
    // self-scrolling module (VenueInsightsModule owns its ScrollView +
    // clearance — G-1 binding; same delegation contract, second member). The
    // invariant under test is UNCHANGED: every OTHER module must be
    // shell-scrolled, and a self-scrolling module must never be double-wrapped.
    expect(moduleSelfScrolls("overview")).toBe(true);
    expect(moduleSelfScrolls("insights")).toBe(true);
    expect(moduleSelfScrolls("reservations")).toBe(true);
    expect(moduleSelfScrolls("settings")).toBe(true);
    // TEST-MOD-APPROVED #4490 — Offers owns its scroll (the Entry editor pins its Back/Continue bar).
    expect(moduleSelfScrolls("offers")).toBe(true);
    // TEST-MOD-APPROVED #4490 P4 — Requests (list + detail) and Calendar (week grid) own their scroll.
    expect(moduleSelfScrolls("requests")).toBe(true);
    expect(moduleSelfScrolls("calendar")).toBe(true);
    // TEST-MOD-APPROVED #4490 P6-2 — Members owns its scroll (the plan editor pins Save / Publish).
    expect(moduleSelfScrolls("members")).toBe(true);
    // TEST-MOD-APPROVED #4691 — Rooms (the Stay inventory manager) owns its list and editor scroll.
    expect(moduleSelfScrolls("rooms")).toBe(true);
    for (
      const m of ALL_MODULES.filter(
        (x) =>
          x !== "overview" &&
          x !== "insights" &&
          x !== "reservations" &&
          x !== "settings" &&
          x !== "offers" &&
          x !== "requests" &&
          x !== "calendar" &&
          x !== "members" &&
          x !== "rooms",
      )
    ) {
      expect(moduleSelfScrolls(m)).toBe(false);
    }
  });

  test("T-B: Settings + non-Reservation booking modules remain shell-scrolled", () => {
    // Reservations owns its mode scroll. Booking modules stay shell-owned so
    // they cannot become vertically unreachable. Settings moved to self-scroll
    // in #3655 for the sticky Save bar.
    const shellOwned = ALL_MODULES.filter((m) => !moduleSelfScrolls(m));
    expect(shellOwned).not.toContain("settings");
    expect(shellOwned).toContain("tables");
    expect(shellOwned).toContain("availability");
    expect(shellOwned).toContain("waitlist");
    expect(shellOwned).not.toContain("reservations");
    expect(shellOwned.length).toBeGreaterThanOrEqual(2);
  });

  test("T-C: bottom padding = safe-area inset + the shared nav-clearance constant (last row clears the floating nav)", () => {
    expect(VENUE_SCROLL_NAV_CLEARANCE).toBe(120);
    expect(venueScrollBottomPad(0)).toBe(120);
    expect(venueScrollBottomPad(34)).toBe(154); // iPhone home-indicator inset
    expect(venueScrollBottomPad(48)).toBe(168);
  });

  test("T-D: clearance ALWAYS exceeds the BottomNav primitive height (64px) — no content hidden behind the nav, even with zero inset", () => {
    const BOTTOM_NAV_HEIGHT = 64;
    // Even on a device with no bottom safe-area inset, the pad clears the nav.
    expect(venueScrollBottomPad(0)).toBeGreaterThan(BOTTOM_NAV_HEIGHT);
    // The static `spacing.xxl` (48) the bug shipped with did NOT clear it.
    expect(venueScrollBottomPad(0)).toBeGreaterThan(48);
  });

  test("T-E: pad is monotonic in the inset (bigger safe-area → bigger clearance)", () => {
    expect(venueScrollBottomPad(20)).toBeLessThan(venueScrollBottomPad(40));
  });
});

