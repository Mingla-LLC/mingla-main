/**
 * META-ORCH-1148 sub-ORCH 2.0 — Venue Suite shell scroll/nav-clearance contract.
 *
 * Pure helpers extracted from VenueSuiteShell so the mobile scroll + bottom-nav
 * clearance fix is unit-testable without a full RN render (Seth device-found:
 * "all pages need to scroll and clear the nav menu on the business app").
 *
 *  - `moduleSelfScrolls(module)` — Overview mounts <VenueListingContent>, which
 *    OWNS its own ScrollView (with its own clearance), so the shell must NOT wrap
 *    it in a second outer ScrollView (nested same-axis scroll = the broken
 *    "doesn't scroll" symptom). Settings + the booking ComingSoon render plain
 *    Views, so the shell supplies the scroll container for them. Reservations
 *    owns mode-specific scrolling so its Agenda SectionList is never nested.
 *  - `venueScrollBottomPad(insetsBottom)` — the floating BottomNav clearance:
 *    `insets.bottom + 120`, the shared nav-lock companion-pin pattern used by
 *    every Hub tab (app/(tabs)/hub/events.tsx) and by VenueListingContent in tab
 *    mode, so the last content row clears the nav on native + web-phone.
 */

import type { VenueModule } from "../../types/venueReservation";

/** The floating-BottomNav clearance constant, shared with the Hub tabs. */
export const VENUE_SCROLL_NAV_CLEARANCE = 120;

/**
 * True iff the module brings its own vertical scroll owner (Overview =
 * VenueIntelligenceModule; Insights = VenueInsightsModule, issue #1735;
 * Reservations = its mode-specific SectionList/ScrollView, issue #2737) and
 * therefore the shell must NOT add an outer ScrollView around it (nested
 * same-axis scroll = the broken "doesn't scroll" symptom).
 */
export function moduleSelfScrolls(module: VenueModule): boolean {
  return (
    module === "overview" ||
    module === "insights" ||
    module === "reservations" ||
    // #3655 — Settings owns its ScrollView so the Save settings bar can sit
    // sticky outside the scroll content (shell-wrapped absolute bars scroll away).
    module === "settings" ||
    // #4490 P2 — Offers owns its scroll so the Entry editor can pin its
    // Back / Continue bar under its own scrolling form.
    module === "offers" ||
    // #4490 P4 — Requests (list and detail side by side) and the Calendar
    // (week grid with its own horizontal scroll) own their scroll.
    module === "requests" ||
    module === "calendar" ||
    // #4490 P6 — Members owns its scroll so the plan editor pins Save / Publish.
    module === "members" ||
    // #4691 — Rooms (the Stay inventory manager) owns its list and editor scroll.
    module === "rooms"
  );
}

/**
 * Bottom padding for the shell-owned ScrollView (Settings / ComingSoon) so the
 * last row clears the floating bottom nav + the device safe-area inset.
 */
export function venueScrollBottomPad(insetsBottom: number): number {
  return insetsBottom + VENUE_SCROLL_NAV_CLEARANCE;
}
