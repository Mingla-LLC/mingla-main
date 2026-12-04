/**
 * #4490 — THE GUEST venue owner: every signed-out guest venue surface #4490
 * added (the public venue page's Entry, Groups, Private hire, By the hour and
 * Plans tabs, the seat map and waitlist form, the checkout and booking pages,
 * the visit pages) in ONE chunk, loaded on intent through
 * `loadVenueGuestScreens` (venueGuestOwner.ts).
 *
 * Why one owner: web export puts any module two lazy chunks share into the
 * eager `__common` chunk. The guest panes and pages share their offer models
 * and guest services, so loading them separately hoisted them into the boot
 * payload every visitor downloads. Importing them statically HERE, reached
 * only through the one loader, keeps them in this chunk.
 *
 * Rules (pinned by venueOwners.issue4490.implementor.test.ts):
 *  - Never import this file statically, and never `import()` a module it
 *    exports from anywhere else: go through `loadVenueGuestScreens`.
 *  - No Host code: nothing here imports the Host venue owner, the Till, the
 *    feature modules or a Host service. A guest on a public venue page never
 *    downloads Host code.
 *  - Anon-safe: no `useAuth` anywhere in this chain (I-anon-buyer-routes).
 */
export { VenueEntryPane } from "../offers/VenueEntryPane";
export { VenueGroupsPane } from "../offers/VenueGroupsPane";
export { VenueHirePane } from "../offers/VenueHirePane";
export { VenueHourPane } from "../offers/VenueHourPane";
export { VenuePlansPane } from "../offers/VenuePlansPane";
// #3729 — the Host's floor (FloorMap) draws with the same renderer; it loads it from here.
export { VenueFloorCanvas, VenueFloorLegend } from "@mingla/brand-rendering/venueFloor/VenueFloorCanvas";
// #3729 — the group, money and choice rules the reservation bar reads once "Pick my table" opens.
export { lostTables, lostTablesPrompt, pickMoneyLines, tableChoice } from "@mingla/brand-rendering/venueFloor/guestTables";
// #3729 — the table refusal words load with the guest chunk, not in the eager bar.
export { tableGuestErrorCopy } from "@mingla/brand-rendering/venueTableErrorCopy";
export { GuestFloorPicker } from "@mingla/brand-rendering/venueFloor/GuestFloorPicker";
export { GuestWaitlistForm } from "../offers/GuestWaitlistForm";
export { fetchGuestTables } from "../../../services/venueTableGuestService";
export { VisitBooking } from "../offers/VisitBooking";
export { VisitMembership } from "../offers/VisitMembership";
export { VisitWaitlist } from "../offers/VisitWaitlist";
export { VisitGuestList } from "../features/guestlist/VisitGuestList";
export { VenueOfferBookRouteScreen } from "./VenueOfferBookRouteScreen";
// The Host's "move a booking" step reads the guest's day times through these.
export { venueOfferGuestService } from "../../../services/venueOfferGuestService";
export { sessionChipsFor } from "@mingla/brand-rendering/venueOffers/hireModel";
