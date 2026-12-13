/**
 * #4304 part 3 — First Home with Ari: the stage, the tabs, the Home redirect
 * and the greeting copy.
 *
 * fails-on-revert: make `firstRunVisibleTabs` return the rank set unchanged, or
 * `firstRunRedirect` return null, or drop the `homeUnlocked` early return in
 * `deriveFirstRunStage`, and the matching block goes red.
 */
import fs from "fs";
import path from "path";

jest.mock("@react-native-async-storage/async-storage", () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: async (k: string) => {
        store.delete(k);
      },
    },
  };
});

import {
  deriveFirstRunStage,
  emptyBrandChips,
  firstRunCanCreate,
  firstRunCreateTarget,
  firstRunGreeting,
  firstRunRedirect,
  firstRunShowsTabBar,
  firstRunVisibleTabs,
  isFirstRunLocked,
  NO_BRAND_PLACEHOLDER,
  stickyFirstRunStage,
  type FirstRunInput,
} from "../firstRunState";
import { visibleTabsForRank } from "../navTabGate";
import { BRAND_ROLE_RANK } from "../brandRole";
import { useFirstRunStore } from "../../store/firstRunStore";
import { useAriSeedStore } from "../../store/ariSeedStore";

const firstRunStateSource = fs.readFileSync(path.resolve(__dirname, "../firstRunState.ts"), "utf8");

const TABS = [
  { id: "home", icon: "home", label: "Home" },
  { id: "hub", icon: "calendar", label: "Hub" },
  { id: "create", icon: "plus", label: "Create" },
  { id: "ari", icon: "sparkle", label: "Ari" },
  { id: "marketing", icon: "send", label: "Blast" },
  { id: "account", icon: "user", label: "Account" },
] as const;
type Tab = (typeof TABS)[number];

const base: FirstRunInput = {
  signedIn: true,
  storeHydrated: true,
  homeUnlocked: false,
  brandsFetched: true,
  brandCount: 1,
  brandResolving: false,
  hasCurrentBrand: true,
  roleLoading: false,
  rank: BRAND_ROLE_RANK.brand_owner,
  contentFound: false,
  contentKnown: true,
};

const ids = (tabs: readonly { id: string }[]): string[] => tabs.map((t) => t.id);
const tabsFor = (stage: ReturnType<typeof deriveFirstRunStage>, rank: number): string[] =>
  ids(
    firstRunVisibleTabs(
      visibleTabsForRank(TABS as unknown as Tab[], rank),
      TABS as unknown as Tab[],
      stage,
    ),
  );

describe("#4304 deriveFirstRunStage", () => {
  it("State A: signed in, brands fetched, zero brands", () => {
    expect(deriveFirstRunStage({ ...base, brandCount: 0, hasCurrentBrand: false })).toBe("no_brand");
  });

  it("State B: an owner's brand with nothing made", () => {
    expect(deriveFirstRunStage(base)).toBe("empty_brand");
  });

  it("State C: any draft or listing unlocks, even before roles load", () => {
    expect(deriveFirstRunStage({ ...base, contentFound: true })).toBe("unlocked");
    expect(
      deriveFirstRunStage({ ...base, contentFound: true, roleLoading: true, contentKnown: false }),
    ).toBe("unlocked");
  });

  it("once Home appeared it stays, even with no content left", () => {
    expect(
      deriveFirstRunStage({ ...base, homeUnlocked: true, contentFound: false, brandCount: 0 }),
    ).toBe("unlocked");
  });

  it("loading never reads as first run (no flash of the reduced tabs)", () => {
    expect(deriveFirstRunStage({ ...base, signedIn: false })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, storeHydrated: false, brandCount: 0 })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, brandsFetched: false, brandCount: 0 })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, brandResolving: true, brandCount: 0 })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, roleLoading: true })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, hasCurrentBrand: false })).toBe("pending");
    expect(deriveFirstRunStage({ ...base, contentKnown: false })).toBe("pending");
  });

  it("a failed probe fails open to today's screens", () => {
    expect(
      deriveFirstRunStage({ ...base, contentKnown: false, contentError: true }),
    ).toBe("not_applicable");
  });

  it("staff on someone else's brand keep their screens", () => {
    for (const rank of [
      BRAND_ROLE_RANK.scanner,
      BRAND_ROLE_RANK.venue_staff,
      BRAND_ROLE_RANK.marketing_manager,
    ]) {
      expect(deriveFirstRunStage({ ...base, rank })).toBe("not_applicable");
    }
    // #4764 Q1: a finance manager (30) cannot create, so first-run skips them.
    expect(deriveFirstRunStage({ ...base, rank: BRAND_ROLE_RANK.finance_manager })).toBe(
      "not_applicable",
    );
    expect(deriveFirstRunStage({ ...base, rank: BRAND_ROLE_RANK.event_manager })).toBe(
      "empty_brand",
    );
  });

  it("only A and B lock", () => {
    expect(isFirstRunLocked("no_brand")).toBe(true);
    expect(isFirstRunLocked("empty_brand")).toBe(true);
    for (const s of ["pending", "unlocked", "not_applicable"] as const) {
      expect(isFirstRunLocked(s)).toBe(false);
    }
  });
});

describe("#4304 the lock holds through a re-resolve (no flash of the full tabs)", () => {
  it("A → (brand created, loading) → B keeps a locked stage throughout", () => {
    let step = stickyFirstRunStage(null, "no_brand", "u1");
    expect(step.stage).toBe("no_brand");
    step = stickyFirstRunStage(step.lock, "pending", "u1");
    expect(step.stage).toBe("no_brand");
    step = stickyFirstRunStage(step.lock, "empty_brand", "u1");
    expect(step.stage).toBe("empty_brand");
  });
  it("a resolved unlock, a sign-out or another account clears it", () => {
    const locked = stickyFirstRunStage(null, "empty_brand", "u1").lock;
    expect(stickyFirstRunStage(locked, "unlocked", "u1")).toEqual({ stage: "unlocked", lock: null });
    expect(stickyFirstRunStage(locked, "pending", null)).toEqual({ stage: "pending", lock: null });
    expect(stickyFirstRunStage(locked, "pending", "u2")).toEqual({ stage: "pending", lock: null });
  });
  it("a cold start with nothing remembered stays pending", () => {
    expect(stickyFirstRunStage(null, "pending", "u1")).toEqual({ stage: "pending", lock: null });
  });
});

describe("#4304 tab visibility per stage and rank", () => {
  // #4764: Account is not a tab any more; a locked host who may create sees
  // Ari first, then Create.
  it("A: rank-0 host sees Ari + Create, Ari first", () => {
    expect(tabsFor("no_brand", 0)).toEqual(["ari", "create"]);
  });
  it("B: owner and event manager see Ari + Create", () => {
    expect(tabsFor("empty_brand", BRAND_ROLE_RANK.brand_owner)).toEqual(["ari", "create"]);
    expect(tabsFor("empty_brand", BRAND_ROLE_RANK.brand_admin)).toEqual(["ari", "create"]);
    expect(tabsFor("empty_brand", BRAND_ROLE_RANK.event_manager)).toEqual(["ari", "create"]);
  });
  it("B: a rank that cannot create gets no Create (no dead tap)", () => {
    expect(tabsFor("empty_brand", BRAND_ROLE_RANK.finance_manager)).toEqual(["ari"]);
    expect(firstRunCanCreate("empty_brand", [{ id: "home" }])).toBe(false);
    expect(firstRunCanCreate("no_brand", [])).toBe(true);
    expect(firstRunCanCreate("unlocked", [{ id: "create" }])).toBe(false);
    expect(firstRunCanCreate("pending", [{ id: "create" }])).toBe(false);
  });
  it("the phone bar shows for a locked host with Create, never otherwise", () => {
    expect(firstRunShowsTabBar("no_brand", [{ id: "ari" }, { id: "create" }])).toBe(true);
    expect(firstRunShowsTabBar("empty_brand", [{ id: "ari" }, { id: "create" }])).toBe(true);
    expect(firstRunShowsTabBar("empty_brand", [{ id: "ari" }])).toBe(false);
    expect(firstRunShowsTabBar("unlocked", [{ id: "ari" }, { id: "create" }])).toBe(false);
    expect(firstRunShowsTabBar("not_applicable", [{ id: "create" }])).toBe(false);
  });
  it("Create goes to the brand wizard with no brand, the creator sheet otherwise", () => {
    expect(firstRunCreateTarget("no_brand")).toBe("brand_wizard");
    expect(firstRunCreateTarget("empty_brand")).toBe("creator_sheet");
    expect(firstRunCreateTarget("unlocked")).toBe("creator_sheet");
  });
  it("the manual label is on the greeting only when the host can create; chips stay five", () => {
    const withCreate = firstRunGreeting({ brandName: "Harmattan Club", remembered: null, canCreate: true });
    const without = firstRunGreeting({ brandName: "Harmattan Club", remembered: null, canCreate: false });
    expect(withCreate.manualLabel).toBe("Set it up myself");
    expect(without.manualLabel).toBeNull();
    expect(firstRunGreeting({ brandName: null, remembered: null }).manualLabel).toBeNull();
    expect(withCreate.chips).toHaveLength(5);
    expect(withCreate.chips.map((c) => c.label)).not.toContain("Set it up myself");
  });
  it("C and pending: the existing role rules, unchanged", () => {
    expect(tabsFor("unlocked", BRAND_ROLE_RANK.brand_owner)).toEqual([
      "home",
      "hub",
      "create",
      "ari",
      "marketing",
      "account",
    ]);
    expect(tabsFor("pending", BRAND_ROLE_RANK.brand_owner)).toEqual([
      "home",
      "hub",
      "create",
      "ari",
      "marketing",
      "account",
    ]);
    expect(tabsFor("not_applicable", BRAND_ROLE_RANK.scanner)).toEqual(["home", "account"]);
    expect(tabsFor("not_applicable", BRAND_ROLE_RANK.venue_staff)).toEqual(["home", "account"]);
    expect(tabsFor("unlocked", BRAND_ROLE_RANK.marketing_manager)).toEqual([
      "home",
      "marketing",
      "account",
    ]);
  });
});

describe("#4304 Home redirect while locked", () => {
  it("sends /home (links, pushes, the #4237 fallback) to Ari", () => {
    expect(firstRunRedirect("/home", "no_brand")).toBe("/(tabs)/ari");
    expect(firstRunRedirect("/home/", "empty_brand")).toBe("/(tabs)/ari");
    expect(firstRunRedirect("/HOME", "empty_brand")).toBe("/(tabs)/ari");
  });
  it("never moves anyone else, or a locked host off another screen", () => {
    expect(firstRunRedirect("/home", "unlocked")).toBeNull();
    expect(firstRunRedirect("/home", "pending")).toBeNull();
    expect(firstRunRedirect("/home", "not_applicable")).toBeNull();
    expect(firstRunRedirect("/ari", "no_brand")).toBeNull();
    expect(firstRunRedirect("/account", "no_brand")).toBeNull();
    expect(firstRunRedirect("/event/create", "empty_brand")).toBeNull();
  });
});

describe("#4304 greeting copy and chips", () => {
  // [TEST-MOD-APPROVED #4572] Replaces the two State A assertions ("A: first
  // name, brand-first body, six chips" and "A: never greets by an email
  // address"). #4572 item 16: the no-brand page is the setup card only, so
  // State A has no headline, paragraph or pills to pin. What is pinned now is
  // that none of them can come back, and that State B (below) is unchanged.
  it("A: the no-brand state has no greeting copy and no pills", () => {
    expect(firstRunStateSource).not.toMatch(/NO_BRAND_CHIPS/);
    expect(firstRunStateSource).not.toMatch(/Let's get your account ready/);
    expect(firstRunStateSource).not.toMatch(/It takes about 3 minutes/);
    expect(firstRunStateSource).not.toMatch(/I host events|I run experiences|I run trips|I run a venue|What is Mingla\?/);
    // The greeting builder serves State B only (its args carry no stage).
    expect(firstRunStateSource).not.toMatch(/stage:\s*"no_brand"\s*\|\s*"empty_brand";\s*displayName/);
    expect(NO_BRAND_PLACEHOLDER).toBe("Tell Ari about your business…");
  });

  it("B: names the brand, five chips, ticketed event primary by default", () => {
    const copy = firstRunGreeting({
      brandName: "Wythe Hospitality",
      remembered: null,
      setupComplete: true,
    });
    expect(copy.headline).toBe("Wythe Hospitality is set up. What are you hosting first?");
    expect(copy.body).toBe(
      "Tell me the idea in a sentence. I'll draft it, and you check it before anything goes public.",
    );
    expect(copy.chips.map((c) => c.label)).toEqual([
      "An event with tickets",
      "A free RSVP",
      "An experience",
      "A trip",
      "A venue page",
    ]);
    expect(copy.chips.filter((c) => c.primary).map((c) => c.id)).toEqual(["events"]);
  });

  it("B: what the host said in A becomes the primary chip", () => {
    expect(emptyBrandChips("venue").filter((c) => c.primary).map((c) => c.id)).toEqual(["venue"]);
    expect(emptyBrandChips("about").filter((c) => c.primary).map((c) => c.id)).toEqual(["events"]);
  });
});

describe("#4304 firstRunStore", () => {
  beforeEach(() => useFirstRunStore.getState().reset());

  it("unlock is per account and survives until sign-out", () => {
    useFirstRunStore.getState().markUnlocked("u1");
    expect(useFirstRunStore.getState().unlockedUserIds).toEqual({ u1: true });
    useFirstRunStore.getState().reset();
    expect(useFirstRunStore.getState().unlockedUserIds).toEqual({});
  });

  it("the Ari seed is handed over exactly once", () => {
    useAriSeedStore.getState().setSeed("Draft my Friday party");
    expect(useAriSeedStore.getState().takeSeed()).toBe("Draft my Friday party");
    expect(useAriSeedStore.getState().takeSeed()).toBeNull();
  });

  it("sign-out clears it (Constitution #6)", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../clearAllStores.ts"), "utf8");
    expect(src).toMatch(/useFirstRunStore\.getState\(\)\.reset\(\)/);
    expect(src).toMatch(/useAriSeedStore\.getState\(\)\.reset\(\)/);
  });
});

describe("#4304 wiring", () => {
  const layout = fs.readFileSync(
    path.resolve(__dirname, "../../../app/(tabs)/_layout.tsx"),
    "utf8",
  );
  it("the (tabs) layout filters tabs and redirects Home by the first-run stage", () => {
    expect(layout).toMatch(/firstRunVisibleTabs\(/);
    expect(layout).toMatch(/firstRunRedirect\(pathname, firstRun\.stage\)/);
    expect(layout).toMatch(/<Redirect href=\{firstRunTarget as never\} \/>/);
    expect(layout).toMatch(/FIRST_RUN_DEFAULT_TAB_ID : DEFAULT_TAB_ID/);
  });
});
