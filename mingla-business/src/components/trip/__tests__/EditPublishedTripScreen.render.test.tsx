/**
 * ORCH-1118 [trip from/destination must be pick-validated addresses] —
 * RENDER-PROOF (mingla-tester, RETEST gap-closer).
 *
 * The prior CONDITIONAL PASS left ONE residual: the published-edit screen's
 * runtime behaviour (dropdown mounts on its own path; save gate fires) was only
 * "probable" because the on-sim drive was auth-gated. This test closes that gap
 * with a GENUINE RUNTIME EXECUTION: it mounts the REAL EditPublishedTripScreen
 * via @testing-library/react-native and asserts, at runtime:
 *
 *   a. Both "Departing from" and "Destination" render as AddressInput
 *      (real shared picker — combobox role), proving they MOUNT on the screen's
 *      OWN code path (the basics accordion content), not a dead/blank field and
 *      not the legacy plain TextInput. This kills the dead-tap /
 *      conditional-unmount class (ref: Ari Add-cover dead tap that passed jest
 *      but was unmounted on its own path).
 *
 *   b. Free-text-without-pick into a field nulls its coords AND tapping
 *      "Save changes" does NOT proceed to ChangeSummaryModal (the gate FIRES) —
 *      the inline error + toast show instead. The EMPTY-departure case also
 *      blocks save.
 *
 *   c. The both-validly-picked path DOES proceed (modal opens).
 *
 * The AddressInput chain and the save handler are NOT mocked — only the
 * network/native boundary (supabase invoke, expo-router, safe-area, the
 * non-basics accordion bodies, react-query mutation/hook) is stubbed. The save
 * gate (`handleSavePress` → `destinationLocationValidated` /
 * `departureLocationValidated` → `setModal`) runs for real.
 *
 * Run via the worktree-local render config:
 *   npx jest --config jest.orch1118.render.cjs --runInBand
 *
 * Fails-on-revert: removing the gate in EditPublishedTripScreen.handleSavePress
 * (or reverting the AddressInput swap to a plain TextInput) makes (a) or
 * (b) fail. Verified in the RETEST report.
 */

import React from "react";

// ---- Boundary mocks (network / native only — NOT the picker or the gate) ----

// expo native modules used deep in the chain (Button haptics, picker haptics).
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
  NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
}));

// expo-router: the screen calls useRouter().back()/push()/replace().
jest.mock("expo-router", () => ({
  useRouter: () => ({
    back: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
    canGoBack: () => true,
  }),
}));

// safe-area: deterministic insets.
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

// SmartScrollView + keyboard wrappers → plain pass-throughs (avoid native).
jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = require("react-native");
  return { ScrollView: RN.ScrollView };
});
jest.mock("../../../wrappers/useKeyboardIsVisible", () => ({
  useKeyboardIsVisible: () => false,
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false }),
}));

// react-query mutation + web-purchases hook used at the top of the screen.
const mockUpdateLiveTrip = jest.fn(async (_input: unknown) => ({ ok: true }));
jest.mock("../../../hooks/useTrips", () => ({
  useUpdateLiveTripFields: () => ({
    mutateAsync: (input: unknown) => mockUpdateLiveTrip(input),
    isPending: false,
  }),
}));
jest.mock("../../../hooks/useTripHasWebPurchases", () => ({
  useTripHasWebPurchases: () => false,
}));
// Payment-plan capability is outside this location-picker proof. Keep the
// auth/native boundary out of this dormant render harness while preserving the
// production screen path with capability disabled.
jest.mock("../../../hooks/useTripInstallmentCapability", () => ({
  useTripInstallmentCapability: () => ({ data: false }),
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrand: () => ({ data: null }),
}));
jest.mock("../../theme/ThemeControlRow", () => ({ ThemeControlRow: () => null }));
jest.mock("../../theme/ThemeSheetLazy", () => ({ ThemeSheet: () => null }));

// Trip-change notifier (fire-and-forget network) — no-op.
// #4677 A — the live-edit Organiser Terms gate is unrelated to this harness.
// Stub it at the hook boundary (as with payment-plan capability) so the screen
// does not load AuthContext and its native Google-sign-in dependency.
jest.mock("../../../hooks/useOrganiserTermsPublishGate", () => ({
  useOrganiserTermsPublishGate: () => ({
    blockPaidPublishUntilAccepted: () => false,
    acceptTermsAfterServerRefusal: () => undefined,
    gateElement: null,
  }),
}));
jest.mock("../../../services/tripChangeNotifier", () => ({
  notifyTripChanged: jest.fn(),
  deriveTripChannelFlags: () => ({}),
}));

// supabase service — the AddressInput wrapper imports it for `invoke`.
// We stub invoke so no real geocode network fires; the pick is simulated via
// the picker's onPick prop directly (see helper below), which is the same code
// path a real address suggestion tap takes.
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: jest.fn(async () => ({ data: null, error: null })) } },
}));

// Heavy builder-section bodies + modals: stub to trivial views. The screen
// imports them at module top, so their native deps must not load in this proof.
// ChangeSummaryModal
// is stubbed to surface its `visible` prop via a testID so we can assert the
// gate's downstream effect (modal open / not open) at runtime.
jest.mock("../TripCreatorStep2Itinerary", () => ({ TripCreatorStep2Itinerary: () => null }));
jest.mock("../TripCreatorStep3Inclusions", () => ({ TripCreatorStep3Inclusions: () => null }));
jest.mock("../TripCreatorStep4Pricing", () => ({
  TripCreatorStep4Pricing: () => null,
  // #1486 — EditPublishedTripScreen.tsx also imports makePackageKey from this
  // module (it mints the key for a newly added package row). The mock predates
  // that import, so the screen crashed at mount with "makePackageKey is not a
  // function" — and nothing noticed, because no workflow ran these suites.
  makePackageKey: () => "issue1486-test-package-key",
}));
jest.mock("../TripInclusionChips", () => ({ TripInclusionChips: () => null }));
jest.mock("../TripEarningsCard", () => ({ TripEarningsCard: () => null }));
jest.mock("../EditPublishedTripSettingsAccordion", () => ({
  EditPublishedTripSettingsAccordion: () => null,
}));
jest.mock("../../ui/Stepper", () => ({ Stepper: () => null }));
jest.mock("../InstallmentScheduleDisplay", () => ({ InstallmentScheduleDisplay: () => null }));
jest.mock("../EditPublishedTripIntakeAccordion", () => ({ EditPublishedTripIntakeAccordion: () => null }));
jest.mock("../EditAfterPublishTripBanner", () => ({ EditAfterPublishTripBanner: () => null }));
// #4514: the lazy "Guest questions" row is its own owner (useBrandForms, auth);
// stubbed like the other section children so this proof stays on the screen.
jest.mock("../../forms/formsOwner", () => ({ GuestQuestionsRow: () => null }));
jest.mock("../../ui/LazyCoverPickerSheet", () => ({ CoverPickerSheet: () => null }));
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));

// Native-heavy chrome primitives (Sheet→expo-blur→expo-modules-core, etc.).
// Stubbed to thin RN views that PRESERVE the props the assertions rely on:
//   - Button: onPress + testID + label (the Save button fires the real gate)
//   - Toast: visible + message (assert the error toast text)
// These are unrelated to the picker/gate under proof.
jest.mock("../../ui/Button", () => {
  const RN = require("react-native");
  return {
    Button: ({ label, onPress, testID, disabled }: any) => (
      <RN.Pressable testID={testID} onPress={onPress} disabled={disabled}>
        <RN.Text>{label}</RN.Text>
      </RN.Pressable>
    ),
  };
});
jest.mock("../../ui/Toast", () => {
  const RN = require("react-native");
  return {
    Toast: ({ visible, message }: any) =>
      visible ? <RN.Text>{message}</RN.Text> : null,
  };
});
jest.mock("../../ui/Icon", () => {
  const RN = require("react-native");
  return { Icon: () => <RN.View /> };
});
jest.mock("../../ui/IconChrome", () => {
  const RN = require("react-native");
  return { IconChrome: () => <RN.View /> };
});
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
jest.mock("../../ui/CoverPicker", () => ({ CoverPicker: () => null }));
jest.mock("../../ui/HostDateRangeField", () => ({ HostDateRangeField: () => null }));

jest.mock("../../event/LazyChangeSummaryModal", () => {
  const RN = require("react-native");
  return {
    ChangeSummaryModal: ({
      visible,
      onConfirm,
    }: {
      visible: boolean;
      onConfirm: (reason: string) => void;
    }) =>
      visible ? (
        <RN.Pressable
          testID="change-summary-modal-OPEN"
          onPress={() => onConfirm("Pickup point moved")}
        />
      ) : null,
  };
});

// ---- Imports AFTER mocks ----

// eslint-disable-next-line import/no-unresolved -- provisioned by the dedicated render workflow
import { render, screen, fireEvent, act } from "@testing-library/react-native";
import { EditPublishedTripScreen } from "../EditPublishedTripScreen";
import { AddressInput } from "../../location/AddressInput";
import {
  TRIP_DEPARTURE_PICK_ERROR,
  TRIP_DESTINATION_PICK_ERROR,
} from "../tripLocationValidated";
import type { Trip } from "../../../services/tripsService";

// ---- Fixture: a scheduled trip mirroring the live dirty row "The Sone" -------
// destination = dirty free text (no coords), departure = EMPTY → both invalid.

function makeTrip(overrides: Partial<Trip["businessTrip"]> = {}): Trip {
  return {
    id: "trip-fixture-1",
    brandId: "brand-1",
    brandSlug: "brand-1",
    title: "The Sone",
    description: "A getaway.",
    slug: "the-sone",
    status: "scheduled",
    visibility: "public",
    publishedAt: "2026-06-01T00:00:00Z",
    timezone: "America/New_York",
    coverMediaUrl: null,
    coverMediaType: null,
    businessTrip: {
      startAt: "2026-08-01T00:00:00Z",
      endAt: "2026-08-05T00:00:00Z",
      // dirty destination — typed, never picked (null coords/placeId)
      destinationPlaceId: null,
      destinationLocationText: "Tulum, Quintana Roo, Mexico",
      destinationLat: null,
      destinationLng: null,
      // empty departure (hard-required → invalid)
      departurePlaceId: null,
      departureLocationText: null,
      departureLat: null,
      departureLng: null,
      capacity: 10,
      ...overrides,
    },
    days: [],
    pricingTiers: [
      {
        id: "tier-1",
        eventId: "trip-fixture-1",
        ticketTypeId: "tt-1",
        tierName: "Standard",
        tierMetadata: {},
        priceCents: 50000,
        currency: "USD",
        quantityTotal: 10,
        ticketsRemaining: 10,
        isUnlimited: false,
        installmentSchedule: null,
        description: null, // [TEST-MOD-APPROVED META-ORCH-1174]
      },
    ],
    inclusions: [],
    createdAt: "2026-06-01T00:00:00Z",
    updatedAt: "2026-06-01T00:00:00Z",
    refundPolicy: null,
    bookingDeadline: null,
    bookingsClosed: false,
    bookingsClosedAt: null,
    ticketsSoldCount: 0,
  } as Trip;
}

// The two pickers are tagged via the shared field TextInput's accessibilityLabel
// ("Departing from" / "Destination", role=combobox). We query those.
const DEP_LABEL = "Departing from";
const DEST_LABEL = "Destination";

// A fully-picked trip (both fields confirmed) — for the valid-path case.
function makePickedTrip(): Trip {
  return makeTrip({
    destinationPlaceId: "place-dest",
    destinationLocationText: "Tulum, Quintana Roo, Mexico",
    destinationLat: 20.21,
    destinationLng: -87.46,
    departurePlaceId: "place-dep",
    departureLocationText: "Washington, DC, USA",
    departureLat: 38.9,
    departureLng: -77.03,
  });
}

describe("ORCH-1118 — EditPublishedTripScreen RENDER PROOF (runtime mount)", () => {
  it("(a) MOUNTS both location fields as AddressInput on the basics path (combobox), NOT plain TextInput", async () => {
    await render(<EditPublishedTripScreen trip={makeTrip()} />);

    // The shared AddressInput renders its TextInput with
    // accessibilityRole="combobox". A plain TextInput (the legacy field) has NO
    // combobox role. Exactly two comboboxes present ⇒ both swapped pickers
    // MOUNTED on the basics path (not a dead/blank field, not legacy TextInput).
    const comboboxes = screen.getAllByRole("combobox");
    expect(comboboxes.length).toBe(2);

    // And each is the labelled location field (title/desc/capacity plain
    // TextInputs have no combobox role).
    const dep = screen.getByLabelText(DEP_LABEL);
    const dest = screen.getByLabelText(DEST_LABEL);
    expect(dep.props.accessibilityRole).toBe("combobox");
    expect(dest.props.accessibilityRole).toBe("combobox");

    // The accessibility hint is the shared picker's ("…then pick one.") —
    // proves it is the picker, not a text box.
    expect(dep.props.accessibilityHint).toMatch(/pick one/i);
    expect(dest.props.accessibilityHint).toMatch(/pick one/i);
  });

  it("(b1-gate) free-text destination (no pick) + empty departure → Save GATE BLOCKS (no modal) + toast fires", async () => {
    await render(<EditPublishedTripScreen trip={makeTrip()} />);

    // Sanity: modal not open yet.
    expect(screen.queryByTestId("change-summary-modal-OPEN")).toBeNull();

    // Create a non-empty patch so the GATE (not the "no changes" short-circuit)
    // is what blocks: re-type the destination text (still no pick → null coords).
    await fireEvent.changeText(
      screen.getByLabelText(DEST_LABEL),
      "Tulum, Quintana Roo, Mexico (edited)",
    );

    // Tap the real Save button → runs the real handleSavePress.
    await fireEvent.press(screen.getByTestId("edit-trip-save"));

    // GATE FIRED: change-summary modal did NOT open (no live-update path).
    expect(screen.queryByTestId("change-summary-modal-OPEN")).toBeNull();

    // Toast fired (rendered in the main return, reads `toast` state directly).
    expect(
      screen.getByText(
        "Pick the trip's departure and destination from the suggestions.",
      ),
    ).toBeTruthy();
  });

  // SPEC SC-6/SC-7 require the INLINE field errors to appear on the edit screen
  // after a blocked save. This case proves they DO (the contract). It currently
  // FAILS at runtime because `renderSectionBody`'s useCallback dep array omits
  // `showEditAddressErrors` (EditPublishedTripScreen.tsx ~L1441-1453) → the
  // picker's `error` prop is computed from a STALE closure and never updates
  // after a blocked save. Dead-render path (toast + gate work; inline error
  // does not). See QA finding P1-EDIT-STALE-ERROR. This assertion is the
  // spec-correct expectation and must go green once the dep is added.
  it("(b1-inline-error) blocked save reveals INLINE field errors on BOTH location fields [SPEC SC-6/7]", async () => {
    await render(<EditPublishedTripScreen trip={makeTrip()} />);
    await fireEvent.changeText(
      screen.getByLabelText(DEST_LABEL),
      "Tulum, Quintana Roo, Mexico (edited)",
    );
    await fireEvent.press(screen.getByTestId("edit-trip-save"));

    expect(screen.getByText(TRIP_DESTINATION_PICK_ERROR)).toBeTruthy();
    expect(screen.getByText(TRIP_DEPARTURE_PICK_ERROR)).toBeTruthy();
  });

  it("(b2-gate) destination validly PICKED but departure EMPTY → Save GATE STILL BLOCKS (departure hard-required)", async () => {
    // Destination is a confirmed pick (placeId + coords). Departure is EMPTY.
    const trip = makeTrip({
      destinationPlaceId: "place-dest",
      destinationLocationText: "Tulum, Quintana Roo, Mexico",
      destinationLat: 20.21,
      destinationLng: -87.46,
      // departure left empty/null → hard-required INVALID
    });
    await render(<EditPublishedTripScreen trip={trip} />);

    // Non-empty patch via a benign title edit (does not touch the location gate).
    await fireEvent.changeText(
      screen.getByTestId("trip-step1-title"),
      "The Sone — Summer",
    );

    await fireEvent.press(screen.getByTestId("edit-trip-save"));

    // Even with a validly-picked destination, EMPTY departure blocks. Modal shut.
    expect(screen.queryByTestId("change-summary-modal-OPEN")).toBeNull();
  });

  it("(c) BOTH validly picked → Save PROCEEDS (ChangeSummaryModal opens)", async () => {
    await render(<EditPublishedTripScreen trip={makePickedTrip()} />);

    // Non-empty patch via a benign title edit; both gates pass ⇒ modal opens.
    await fireEvent.changeText(
      screen.getByTestId("trip-step1-title"),
      "The Sone — Summer",
    );

    await fireEvent.press(screen.getByTestId("edit-trip-save"));

    // GATE PASSED: change-summary modal opened.
    expect(screen.getByTestId("change-summary-modal-OPEN")).toBeTruthy();
    // No blocking errors when both are valid.
    expect(screen.queryByText(TRIP_DEPARTURE_PICK_ERROR)).toBeNull();
    expect(screen.queryByText(TRIP_DESTINATION_PICK_ERROR)).toBeNull();
  });
  // #4522 slice 12 — the published edit reuses the create builder's basics
  // (TripCreatorStep1Basics), so the #1363 / #3291 / #4334 address guards the
  // create path pins are the ones this screen runs. This proves the published
  // screen does not strip what the shared field hands it: the tapped row's
  // label and its place id reach the live-update RPC patch.
  it("(d) a picked departure and destination save the tapped label and place id through the live update", async () => {
    mockUpdateLiveTrip.mockClear();
    await render(<EditPublishedTripScreen trip={makeTrip()} />);

    const pickers = screen.UNSAFE_getAllByType(AddressInput);
    expect(pickers.map((p: { props: { accessibilityLabel?: string } }) => p.props.accessibilityLabel)).toEqual([DEP_LABEL, DEST_LABEL]);
    const place = (placeId: string, formattedAddress: string, lat: number, lng: number) => ({
      placeId,
      formattedAddress,
      city: "Somewhere",
      region: null,
      regionCode: null,
      regionCodeFull: null,
      countryCode: "US",
      location: { lat, lng },
      featureType: "address",
    });
    await act(async () => {
      pickers[0].props.onPick(place("place-dep-new", "Union Station, Washington, DC, USA", 38.89, -77.0), "Union Station");
    });
    await act(async () => {
      pickers[1].props.onPick(place("place-dest-new", "Tulum, Quintana Roo, Mexico", 20.21, -87.46), "Tulum Beach Club");
    });

    await fireEvent.press(screen.getByTestId("edit-trip-save"));
    await fireEvent.press(screen.getByTestId("change-summary-modal-OPEN"));

    expect(mockUpdateLiveTrip).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(mockUpdateLiveTrip.mock.calls[0][0]);
    expect(sent).toContain("Union Station");
    expect(sent).toContain("place-dep-new");
    expect(sent).toContain("Tulum Beach Club");
    expect(sent).toContain("place-dest-new");
  });
});
