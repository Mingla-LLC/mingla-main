/**
 * #4764 tester adversarial (uncommitted). Walks EVERY rank through the real
 * stage derivation + the real rank gate + the real first-run tab filter, and
 * proves: any host who ends up locked on Ari always has a manual Create, the
 * phone bar is drawn for them, and Create goes to a destination their rank
 * accepts. No mocks.
 */
import { describe, expect, test } from "@jest/globals";

import { BRAND_ROLE_RANK, NO_MEMBERSHIP_RANK } from "../brandRole";
import { shouldShowTabBar, visibleTabsForRank } from "../navTabGate";
import {
  type FirstRunInput,
  deriveFirstRunStage,
  firstRunCanCreate,
  firstRunCreateTarget,
  firstRunGreeting,
  firstRunShowsTabBar,
  firstRunVisibleTabs,
  isFirstRunLocked,
} from "../firstRunState";

// Mirror of app/(tabs)/_layout.tsx TABS (ids are what the gates read).
const TABS = [
  { id: "home", icon: "home", label: "Home" },
  { id: "hub", icon: "calendar", label: "Hub" },
  { id: "create", icon: "plus", label: "Create" },
  { id: "ari", icon: "ari", label: "Ari" },
  { id: "marketing", icon: "send", label: "Blast" },
] as const;

const base: FirstRunInput = {
  signedIn: true,
  storeHydrated: true,
  homeUnlocked: false,
  brandsFetched: true,
  brandCount: 1,
  brandResolving: false,
  hasCurrentBrand: true,
  roleLoading: false,
  rank: 60,
  contentFound: false,
  contentKnown: true,
};

const RANKS = [
  NO_MEMBERSHIP_RANK,
  BRAND_ROLE_RANK.venue_staff,
  BRAND_ROLE_RANK.scanner,
  BRAND_ROLE_RANK.marketing_manager,
  BRAND_ROLE_RANK.finance_manager,
  BRAND_ROLE_RANK.event_manager,
  BRAND_ROLE_RANK.brand_admin,
  BRAND_ROLE_RANK.brand_owner,
];

function navFor(input: FirstRunInput) {
  const stage = deriveFirstRunStage(input);
  const rankTabs = visibleTabsForRank([...TABS], input.rank);
  const tabs = firstRunVisibleTabs(rankTabs, [...TABS], stage);
  return { stage, tabs, ids: tabs.map((t) => t.id) };
}

describe("#4764 adversarial: every locked host can create by hand", () => {
  test.each(RANKS)("brand exists, nothing made, rank %p", (rank) => {
    const { stage, tabs, ids } = navFor({ ...base, rank });
    if (!isFirstRunLocked(stage)) {
      // Not locked: today's rank tabs, untouched.
      expect(ids).toEqual(visibleTabsForRank([...TABS], rank).map((t) => t.id));
      return;
    }
    expect(stage).toBe("empty_brand");
    expect(rank).toBeGreaterThanOrEqual(BRAND_ROLE_RANK.event_manager);
    expect(ids).toEqual(["ari", "create"]);
    // Phone bar drawn even though Create alone is not a destination.
    expect(shouldShowTabBar(tabs)).toBe(false);
    expect(firstRunShowsTabBar(stage, tabs)).toBe(true);
    expect(firstRunCreateTarget(stage)).toBe("creator_sheet");
    const copy = firstRunGreeting({
      brandName: "Harmattan Club",
      remembered: null,
      canCreate: firstRunCanCreate(stage, visibleTabsForRank([...TABS], rank)),
    });
    expect(copy.manualLabel).toBe("Set it up myself");
    expect(copy.chips).toHaveLength(5);
  });

  test.each(RANKS)("no brand yet, rank %p: Ari + Create, Create opens the wizard", (rank) => {
    const { stage, tabs, ids } = navFor({
      ...base,
      brandCount: 0,
      hasCurrentBrand: false,
      rank,
    });
    expect(stage).toBe("no_brand");
    expect(ids).toEqual(["ari", "create"]);
    expect(firstRunShowsTabBar(stage, tabs)).toBe(true);
    expect(firstRunCreateTarget(stage)).toBe("brand_wizard");
  });

  test("finance manager (30) on an empty brand is not locked (Q1) and keeps rank tabs", () => {
    const { stage, ids } = navFor({ ...base, rank: BRAND_ROLE_RANK.finance_manager });
    expect(stage).toBe("not_applicable");
    expect(ids).not.toContain("create");
    expect(ids).toContain("home");
  });

  test("content probe error fails open, never locks, never offers the locked Create", () => {
    const { stage, ids } = navFor({
      ...base,
      contentError: true,
      contentKnown: false,
    });
    expect(isFirstRunLocked(stage)).toBe(false);
    expect(ids).toContain("home");
  });

  test("unlocked / pending stages never show the first-run bar override", () => {
    for (const stage of ["unlocked", "pending", "not_applicable"] as const) {
      expect(firstRunShowsTabBar(stage, [...TABS])).toBe(false);
      expect(firstRunCanCreate(stage, [...TABS])).toBe(false);
    }
  });

  test("greeting manual chip absent when the host cannot create", () => {
    const copy = firstRunGreeting({ brandName: "Lantern Room", remembered: null, canCreate: false });
    expect(copy.manualLabel).toBeNull();
    const dflt = firstRunGreeting({ brandName: "Lantern Room", remembered: null });
    expect(dflt.manualLabel).toBeNull();
  });
});
