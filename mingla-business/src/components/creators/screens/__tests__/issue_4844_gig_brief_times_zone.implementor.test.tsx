/**
 * #4844 — a Lagos host typed 6 PM for "Video needed by" on a venue gig and the
 * gig showed 7 PM: the server read the typed time as UTC, and the form never
 * said which zone its times are in.
 *
 * WHAT RUNS: the real brief screen. The listing fetch and the program params
 * are stand-ins so each case can set the event's zone and the brand's zone.
 * Under "Video needed by" the form now says the zone the server reads typed
 * times in (issue_4844_listing_zone): the event's zone for an event listing,
 * then the brand's default zone, then UTC.
 *
 * FAILS-ON-REVERT: delete the `Times are …` line from GigBriefEditorScreen
 * and every case fails (no such line on the timing step).
 *
 *   cd mingla-business && npx jest --maxWorkers=2 \
 *     src/components/creators/screens/__tests__/issue_4844_gig_brief_times_zone.implementor.test.tsx
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mockLeaf(name: string) {
  const R = jest.requireActual<typeof React>("react");
  return (props: Record<string, unknown>) => R.createElement(name, props, props.children as React.ReactNode);
}

type MockListing = { kind: "event" | "venue"; title: string; startDay: string | null; cityName: string | null; timezone: string | null };
const mockSetup: {
  listingKind: "event" | "venue";
  brandZone: string | undefined;
  listing: MockListing;
} = {
  listingKind: "venue",
  brandZone: "Africa/Lagos",
  listing: { kind: "venue", title: "Rooftop", startDay: null, cityName: "Lagos", timezone: null },
};

jest.mock("expo-router", () => ({
  useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock("../../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../ui/showAlert", () => ({ showAlert: jest.fn() }));
jest.mock("../../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../programs/useProgramParams", () => ({
  useProgramParams: () => ({
    brandId: "brand-harmattan",
    params: { listingKind: mockSetup.listingKind, listingId: "listing-1" },
    brand: { id: "brand-harmattan", displayName: "Harmattan Club", slug: "harmattan-club", defaultTimezone: mockSetup.brandZone },
    currency: "NGN",
  }),
}));
jest.mock("../../../programs/ProgramKit", () => ({
  Chip: mockLeaf("mock-chip"),
  FieldError: mockLeaf("mock-field-error"),
  ListGroup: mockLeaf("mock-list-group"),
  ListRow: mockLeaf("mock-list-row"),
  Muted: mockLeaf("mock-muted"),
  ProgramLoading: mockLeaf("mock-loading"),
  ProgramScreen: mockLeaf("mock-program-screen"),
  SectionLabel: mockLeaf("mock-section-label"),
  Segmented: mockLeaf("mock-segmented"),
  SheetBody: mockLeaf("mock-sheet-body"),
}));
jest.mock("../../../programs/ProgramSheet", () => ({ ProgramSheet: () => null }));
jest.mock("../../../programs/TimeField", () => ({ TimeField: mockLeaf("mock-time") }));
jest.mock("../../../ui/Button", () => ({ Button: mockLeaf("mock-button") }));
jest.mock("../../../ui/Stepper", () => ({ Stepper: mockLeaf("mock-stepper") }));
jest.mock("../../../ui/DateField", () => ({ DateField: mockLeaf("mock-date") }));
jest.mock("../../../ui/NumberStepper", () => ({ NumberStepper: mockLeaf("mock-number") }));
jest.mock("../../../ui/Input", () => ({ Input: mockLeaf("mock-input") }));
jest.mock("../../../marketing/marketingSubNavTabs", () => ({ blastHubHref: () => "/(tabs)/marketing/creators" }));
jest.mock("../../../../services/creatorGigsService", () => ({
  creatorGigsService: { hostHome: async () => ({ gigs: [] }), saveGig: jest.fn() },
  fetchGigCities: async () => [{ id: "city-lagos", name: "Lagos", country: "Nigeria" }],
}));
jest.mock("../../../../services/promoteListingService", () => ({
  fetchPromoteListing: async () => mockSetup.listing,
  matchCity: (cities: { id: string; name: string }[], name: string | null) => cities.find((c) => c.name === name) ?? null,
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { resetToastStoreForTest } from "../../../ui/toastStore";
import { unsavedWork } from "../../../../hooks/useUnsavedChangesGuard";
const GigBriefEditor = (require("../GigBriefEditorScreen") as typeof import("../GigBriefEditorScreen")).default;

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
type Renderer = { root: Node; unmount(): void };
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): Renderer;
  act(cb: () => void | Promise<void>): Promise<void>;
};

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await TestRenderer.act(async () => {
      await Promise.resolve();
    });
  }
}
const input = (r: Renderer, label: string): Node =>
  r.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onChangeText === "function")[0]!;
const type = async (r: Renderer, label: string, text: string): Promise<void> =>
  TestRenderer.act(async () => {
    (input(r, label).props.onChangeText as (v: string) => void)(text);
  });

/** Opens the brief, fills step 1 and goes to "Timing and pay". */
async function openTiming(): Promise<Renderer> {
  let r!: Renderer;
  await TestRenderer.act(async () => {
    r = TestRenderer.create(<GigBriefEditor />);
  });
  await settle();
  await type(r, "Gig title", "A night out on the roof");
  await type(r, "Public brief", "Show a relaxed evening with music, drinks and the view across the city.");
  // The footer is a ProgramScreen prop (not a rendered child of the stand-in).
  const screen = r.root.findAll((n) => n.type === "mock-program-screen")[0]!;
  const next = screen.props.footer as React.ReactElement<{ label?: string; onPress?: () => void }>;
  expect(next.props.label).toBe("Next: timing and pay");
  await TestRenderer.act(async () => {
    next.props.onPress?.();
  });
  await settle();
  expect(r.root.findAll((n) => n.props.accessibilityLabel === "Video needed by time").length).toBeGreaterThan(0);
  return r;
}
const zoneLines = (r: Renderer): string[] =>
  r.root
    .findAll((n) => n.type === "mock-muted" && typeof n.props.children === "string" && (n.props.children as string).startsWith("Times are "))
    .map((n) => n.props.children as string);

beforeEach(async () => {
  await AsyncStorage.clear();
  unsavedWork.screens = 0;
  resetToastStoreForTest();
});

describe("#4844 the brief says which zone its times are in", () => {
  test("a venue gig reads in the brand's zone: Lagos time", async () => {
    mockSetup.listingKind = "venue";
    mockSetup.brandZone = "Africa/Lagos";
    mockSetup.listing = { kind: "venue", title: "Rooftop", startDay: null, cityName: "Lagos", timezone: null };
    const r = await openTiming();
    expect(zoneLines(r)).toEqual(["Times are Lagos time."]);
    await TestRenderer.act(async () => r.unmount());
  });

  test("an event gig reads in the event's own zone, over the brand's", async () => {
    mockSetup.listingKind = "event";
    mockSetup.brandZone = "Africa/Lagos";
    mockSetup.listing = { kind: "event", title: "Rooftop night", startDay: "2027-01-10", cityName: "Lagos", timezone: "America/New_York" };
    const r = await openTiming();
    expect(zoneLines(r)).toEqual(["Times are New York time."]);
    await TestRenderer.act(async () => r.unmount());
  });

  test("an event with no zone falls back to the brand's; no zone at all is UTC", async () => {
    mockSetup.listingKind = "event";
    mockSetup.brandZone = "Africa/Lagos";
    mockSetup.listing = { kind: "event", title: "Rooftop night", startDay: "2027-01-10", cityName: "Lagos", timezone: null };
    const r = await openTiming();
    expect(zoneLines(r)).toEqual(["Times are Lagos time."]);
    await TestRenderer.act(async () => r.unmount());

    mockSetup.listingKind = "venue";
    mockSetup.brandZone = undefined;
    mockSetup.listing = { kind: "venue", title: "Rooftop", startDay: null, cityName: "Lagos", timezone: null };
    const r2 = await openTiming();
    expect(zoneLines(r2)).toEqual(["Times are UTC."]);
    await TestRenderer.act(async () => r2.unmount());
  });
});
