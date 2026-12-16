// MINGLA-INVARIANT: I-4764-CREATE-TRIP-OPENS-THE-BUILDER | issue #4764 | Create trip opens straight into the trip builder like Create event: no name-first card; the trip is saved on open, its title field starts empty, a failed start offers Try again, and leaving a new trip unchanged since it OPENED deletes it without asking.
/**
 * #4764 — 16 Dec 2026, Seth: "isn't create a trip supposed to land on the
 * wizard just like the others?" Create event, Create RSVP and Create
 * experience open their wizard on step 1; Create trip put a separate
 * "Name your trip" card first (#4594, 24 Nov), whose keyboard also covered its
 * own field and buttons on Android.
 *
 * Source gate, as in issue1022TripThemePristine.test.ts: the wizard module
 * imports react-native, which the default jest project cannot load. The
 * route's behaviour (create on mount, failed create → Try again) is mounted in
 * app/trip/__tests__/businessRecentTripVisibility.issue2794.implementor.test.tsx.
 *
 * FAILS-ON-REVERT:
 * - bring back TripStartGate or the `if (builderV2) return;` skip in the route;
 * - seed the title field with "Untitled trip" again;
 * - judge "untouched" against the latest (autosaved) trip instead of the trip
 *   as the builder opened it.
 */

import { existsSync, readFileSync } from "fs";
import path from "path";

const root = process.cwd();
const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");

const wizard = (): string => read("src/components/trip/TripCreatorWizard.tsx");
const route = (): string => read("app/trip/[id]/edit.tsx");

describe("#4764 Create trip opens straight into the builder", () => {
  test("the name-first card is gone", () => {
    expect(existsSync(path.join(root, "src/components/trip/TripStartGate.tsx"))).toBe(false);
    expect(route()).not.toContain("TripStartGate");
  });

  test("the route creates the draft on open, whichever builder is on", () => {
    const src = route();
    expect(src).not.toContain("if (builderV2) return;");
    expect(src).toContain("void startDraft(eventId)");
  });

  test("a failed create is said on screen with Try again", () => {
    const src = route();
    expect(src).toContain("setStartFailed(true)");
    expect(src).toContain("isClientOnlyId && startFailed");
    expect(src).toContain('testID="trip-start-retry"');
  });

  test("a failed create is not retried behind the host's back", () => {
    const src = route();
    expect(src).toContain("const attemptKey = `${eventId}#${startAttempt}`;");
    expect(src).not.toContain("tripMigratingIdRef.current = null;");
  });
});

describe("#4764 the trip title starts empty", () => {
  const step1Seed = (): string => {
    const src = wizard();
    const start = src.indexOf("export function tripToStep1Draft(");
    expect(start).toBeGreaterThan(-1);
    return src.slice(start, src.indexOf("\n}", start));
  };

  test("the placeholder title is shown as an empty field", () => {
    expect(step1Seed()).toContain(
      'title: trip.title === TRIP_DRAFT_PLACEHOLDER_TITLE ? "" : trip.title',
    );
  });

  test("an autosave before the host names the trip keeps the placeholder", () => {
    expect(wizard()).toContain("title: step1Draft.title.trim() || TRIP_DRAFT_PLACEHOLDER_TITLE");
  });
});

describe("#4764 untouched means unchanged since the builder opened", () => {
  test("both untouched checks compare with the trip as it opened", () => {
    const src = wizard();
    expect(src).toContain("const openedTripRef = useRef<Trip>(trip);");
    const calls = src.match(/isTripWizardPristine\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      if (call.startsWith("isTripWizardPristine(\n  step1Draft: Step1Draft")) continue;
      expect(call).toContain("openedTripRef.current");
      expect(call).not.toMatch(/,\s*trip\s*,?\s*\)$/);
    }
  });
});
