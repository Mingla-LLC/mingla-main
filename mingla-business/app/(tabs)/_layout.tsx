/**
 * (tabs) layout — renders the active tab via `<Slot />` and our custom
 * glass `BottomNav` capsule below it.
 *
 * Per DEC-073: was 3 fixed tabs (Home / Events / Account). Updated to
 * 4 tabs in ORCH-0815-B (Cycle B5 — Marketing Hub, DEC-149 dual-surface).
 * Updated to current 5 tabs in ORCH-0826 (Mingla Host 1.2 M0): the
 * "Events" tab was renamed to "Hub" with three sub-routes (events /
 * experiences / trips). The Hub tab id is `hub`; the `detectActiveTab`
 * logic resolves nested routes (`/hub/events`, `/hub/experiences`, etc.)
 * via the existing `startsWith(prefix + "/")` clause.
 */

import React, { Suspense, useEffect, useMemo } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { Redirect, Slot, useRouter, usePathname } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BottomNav } from "../../src/components/ui/BottomNav";
import type { BottomNavTab } from "../../src/components/ui/BottomNav";
// ORCH-0885-A: DesktopCanvas wraps Slot children. On native + narrow web
// (<1024px) it's a passthrough Fragment — zero layout cost. On web ≥1024px
// it paints the Tier-1 ambient gradient + centres content inside a
// max-width 640px column. Per SPEC_ORCH-0885-A §3.
import { DesktopCanvas } from "../../src/components/ui/DesktopCanvas";
import { isTabVisible } from "../../src/config/featureFlags";
import { tabsNavigatorSettings } from "../../src/config/tabsNavigatorSettings";
import { rememberAriHostScreen } from "../../src/config/routes";
import { color, space } from "../../src/constants/designSystem";
import {
  BOTTOM_NAV_WRAP_MIN_PADDING_BOTTOM,
  BOTTOM_NAV_WRAP_PADDING_TOP,
} from "../../src/components/ui/bottomNavMetrics";
import { useHubCreatorStore } from "../../src/store/hubCreatorStore";
import { useResponsiveLayout } from "../../src/hooks/useResponsiveLayout";
// ORCH-1055 (META-ORCH-1048 sub-F): rank-aware tab filtering. The TABS
// array below is the registered superset; the actual visible set is
// derived per-render from the caller's rank on the current brand. A
// rank-10 scanner sees Home + Account only (no Hub / Ari / Blast). The
// per-action `MIN_RANK` chokepoint in `permissionGates.ts` still gates
// destructive actions inside surviving surfaces; RLS remains the ultimate
// safety net.
import { useAuth } from "../../src/context/AuthContext";
import { useCurrentBrandRole } from "../../src/hooks/useCurrentBrandRole";
import { useCurrentBrandRecovery } from "../../src/hooks/useCurrentBrandRecovery";
import {
  useCurrentBrandStore,
  useCurrentBrandHasHydrated,
} from "../../src/store/currentBrandStore";
import {
  isFocusedRouteWithoutTabBar,
  shouldShowTabBar,
  visibleTabsForRank,
} from "../../src/utils/navTabGate";
// #4304 part 3 — First Home with Ari: until a host has made something, the
// nav is Ari + Account and Ari is the landing tab.
import { useFirstRunStage } from "../../src/hooks/useFirstRunStage";
import { useCreatorAccount } from "../../src/hooks/useCreatorAccount";
import { FirstRunStageContext } from "../../src/context/FirstRunStageContext";
import { TabBarVisibilityContext } from "../../src/context/TabBarVisibilityContext";
import { useFirstRunStore } from "../../src/store/firstRunStore";
import {
  FIRST_RUN_BRAND_WIZARD_ROUTE,
  firstRunCreateTarget,
  firstRunRedirect,
  firstRunShowsTabBar,
  firstRunVisibleTabs,
  isFirstRunLocked,
} from "../../src/utils/firstRunState";

import { CommandPaletteHost } from "../../src/components/ui/CommandPaletteHost";
import { GlobalSearchSheetHost } from "../../src/components/ui/GlobalSearchSheetHost";

// ORCH-0826: tab id `events` became `hub` (Events, Experiences, Trips).
// `marketing` keeps its id so every `/(tabs)/marketing/*` route resolves; its
// label is "Blast".
// #4420 B5: Account left the tab bar (it is the top-bar profile button; the
// /(tabs)/account route stays, so deep links keep working). Create sits in the
// centre and opens the UniversalCreatorSheet; it is gated at event_manager
// (40) in navTabGate, like every create.
const TABS: BottomNavTab[] = [
  { id: "home", icon: "home", label: "Home" },
  { id: "hub", icon: "calendar", label: "Hub" },
  { id: "create", icon: "plus", label: "Create" },
  { id: "ari", icon: "ari", label: "Ari" },
  { id: "marketing", icon: "send", label: "Blast" },
];

const LazyUniversalCreatorSheet = React.lazy(async () => {
  const mod = await import("../../src/components/ui/UniversalCreatorSheet");
  return { default: mod.UniversalCreatorSheet };
});

const DEFAULT_TAB_ID = "home";
// #4304 — while first-run is locked the highlighted default is Ari. Routing
// is explicit (see firstRunRedirect); the #4237 Slot fallback stays "home".
const FIRST_RUN_DEFAULT_TAB_ID = "ari";

// #4237: the Slot's fallback screen must be the tab the nav highlights by
// default; see src/config/tabsNavigatorSettings.ts.
export const unstable_settings = tabsNavigatorSettings;

export default function TabsLayout(): React.ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  // #3355 Wave C (C2): Ari's next message says which screen the host was on.
  // The shell stays mounted under pushed screens, and usePathname is global.
  useEffect(() => {
    rememberAriHostScreen(pathname);
  }, [pathname]);
  const insets = useSafeAreaInsets();
  const { isWideDesktop } = useResponsiveLayout();

  // ORCH-1055: derive visible tabs from the caller's rank on the current
  // brand. While the role query is loading (rank defaults to 0 in the
  // hook's pending state) we render the safer scanner-shape (Home + Account)
  // to avoid a one-frame flash of brand-management tabs to a scanner. The
  // full set hydrates on the next render once the query resolves.
  const currentBrandId = useCurrentBrandStore((s) => s.currentBrandId);
  const { rank } = useCurrentBrandRole(currentBrandId);

  // ORCH-1100 Wave 1A (RC-1) — do NOT collapse to the rank-0 (Home + Account)
  // shape while the active brand is still being RESOLVED. Under multi-tab
  // auth-lock contention the persisted `currentBrandId` is null on the first
  // frame(s) before the store rehydrates / the recovery hook lands a brand. The
  // old code read that transient null as rank 0 → 2-tab nav (the degraded-shell
  // symptom). We treat "session present + brand pointer not yet resolved + store
  // not hydrated OR recovery still resolving" as a LOADING state and keep the
  // full tab set until resolution settles. Once a real brand id exists the role
  // query governs the rank (scanner-safe behaviour preserved); a genuinely
  // brandless signed-in user falls through to rank 0 only AFTER resolution.
  const { isAuthReady } = useAuth();
  const hasBrandHydrated = useCurrentBrandHasHydrated();
  const { isResolving: brandResolving } = useCurrentBrandRecovery();
  const brandPointerPending =
    isAuthReady &&
    currentBrandId === null &&
    (!hasBrandHydrated || brandResolving);

  // #4304 — pending (brands, roles or the "anything made?" answer still
  // loading) keeps the rank-derived set above, so the reduced first-run set
  // never flashes while things load.
  const firstRun = useFirstRunStage();
  const firstRunLocked = isFirstRunLocked(firstRun.stage);
  // #4304 — Help & Support (outside the tabs) mirrors the reduced nav from
  // here instead of loading the gate a second time (bundle-baseline-movement).
  const setLockedNavUserId = useFirstRunStore((s) => s.setLockedNavUserId);
  useEffect(() => {
    setLockedNavUserId(firstRunLocked ? firstRun.userId : null);
  }, [firstRun.userId, firstRunLocked, setLockedNavUserId]);
  const creatorAccount = useCreatorAccount();
  const firstRunDisplayName = creatorAccount.data?.display_name ?? null;

  const visibleTabs = useMemo(
    () =>
      firstRunVisibleTabs(
        visibleTabsForRank(TABS, brandPointerPending ? Number.MAX_SAFE_INTEGER : rank).filter(
          (tab) => isTabVisible(tab.id),
        ),
        TABS.filter((tab) => isTabVisible(tab.id)),
        firstRun.stage,
      ),
    [rank, brandPointerPending, firstRun.stage],
  );

  // #4764 — a locked host who may create (Create survived the rank gate).
  const firstRunCanCreateNow =
    firstRunLocked && visibleTabs.some((tab) => tab.id === "create");
  const firstRunContext = useMemo(
    () => ({
      stage: firstRun.stage,
      userId: firstRun.userId,
      displayName: firstRunDisplayName,
      canCreate: firstRunCanCreateNow,
    }),
    [firstRun.stage, firstRun.userId, firstRunDisplayName, firstRunCanCreateNow],
  );

  const activeId = useMemo(() => {
    // ORCH-0815-B: nested tab routes resolve to parent tab id.
    const lower = pathname.toLowerCase();
    const match = visibleTabs.find((tab) => {
      const prefix = `/${tab.id}`;
      return lower === prefix || lower.startsWith(`${prefix}/`);
    });
    return match?.id ?? (firstRunLocked ? FIRST_RUN_DEFAULT_TAB_ID : DEFAULT_TAB_ID);
  }, [pathname, visibleTabs, firstRunLocked]);

  // #4304 — any link, push, email or #4237 Slot fallback that lands a locked
  // host on Home goes to Ari instead. Home is never mounted for them.
  const firstRunTarget = firstRunRedirect(pathname, firstRun.stage);
  // Brands known, only "anything made?" outstanding: hold Home behind a
  // neutral loader so a host about to land on Ari never sees Home first.
  const holdHome =
    firstRun.awaitingContent && firstRunRedirect(pathname, "no_brand") !== null;

  // Focused authoring surfaces hide the mobile bottom capsule so the route's
  // own sticky footer is not covered. Desktop web keeps the left rail visible
  // as persistent app chrome.
  // #4420 B5: the phone tab bar hides when fewer than 2 destinations remain
  // (a scanner, a first-run host); Account is then the profile button.
  const hideBottomNav =
    (isFocusedRouteWithoutTabBar(pathname) && !isWideDesktop) ||
    (!isWideDesktop &&
      !shouldShowTabBar(visibleTabs) &&
      !firstRunShowsTabBar(firstRun.stage, visibleTabs));

  const handleChange = (id: string): void => {
    // Expo Router resolves /(tabs)/<id> to /<id> at runtime.
    router.push(`/(tabs)/${id}` as never);
  };

  // #4420 B5: Create goes through hubCreatorStore. On a Hub route the Hub
  // layout consumes the request (it owns its sheet); anywhere else the shell
  // mounts the same UniversalCreatorSheet.
  const creatorRequested = useHubCreatorStore((s) => s.isOpen);
  const openCreator = useHubCreatorStore((s) => s.open);
  const closeCreator = useHubCreatorStore((s) => s.close);
  // #4764 — a host with no brand yet creates the brand first.
  const handleCreate = (): void => {
    if (firstRunCreateTarget(firstRun.stage) === "brand_wizard") {
      router.push(FIRST_RUN_BRAND_WIZARD_ROUTE as never);
      return;
    }
    openCreator();
  };
  const lowerPath = pathname.toLowerCase();
  const onHubRoute = lowerPath === "/hub" || lowerPath.startsWith("/hub/");

  return (
    <FirstRunStageContext.Provider value={firstRunContext}>
    {/* #4579/#4572 — screens read whether the tab bar is really drawn. */}
    <TabBarVisibilityContext.Provider value={!hideBottomNav}>
    <View style={styles.host}>
      <DesktopCanvas>
        {/* ORCH-1320 (biz Account-tab Apple crash) — FINDING, do not "disable the
            tab-transition animation" here: tab switches render the focused route
            INSIDE this <Slot/>. expo-router resolves <Slot/> to SlotNavigator
            (backed by StackRouter), which renders ONLY the focused route via
            `descriptors[...].render()` — there is NO react-native-screens
            <ScreenStack> and NO `animation` prop on the tap-Account path. The
            concurrent Fabric commit the crash log shows
            (`uiManagerDidFinishTransaction`) is the plain React reconciliation of
            the Slot route swap (unmount Home subtree → mount Account subtree),
            intrinsic to switching tabs and not disable-able without breaking
            navigation. The deterministic crash fix is therefore de-worklet-ing
            the BottomNav spotlight (Fix A.1 — remove the concurrent Reanimated
            worklet), NOT disabling a non-existent tab animation (OQ-1 RESOLVED).
            DO NOT set the ROOT <Stack> (app/_layout.tsx) to animation:"none" —
            that is OFF the crash path and would kill all root push animations
            (auth→tabs, checkout, partner routes), a broad UX regression. See
            I-PROPOSED-1320-NO-WORKLET-ON-TAB-COMMIT-PATH. */}
        {firstRunTarget !== null ? (
          <Redirect href={firstRunTarget as never} />
        ) : holdHome ? (
          <View
            style={styles.firstRunHold}
            accessibilityRole="progressbar"
            accessibilityLabel="Loading"
            testID="first-run-hold"
          >
            <ActivityIndicator color={color.text1} />
          </View>
        ) : (
          <Slot />
        )}
      </DesktopCanvas>
      {hideBottomNav ? null : (
        <View
          pointerEvents="box-none"
          style={[
            styles.navWrap,
            {
              paddingBottom: Math.max(insets.bottom, BOTTOM_NAV_WRAP_MIN_PADDING_BOTTOM),
              paddingTop: BOTTOM_NAV_WRAP_PADDING_TOP,
            },
          ]}
        >
          <BottomNav
            tabs={visibleTabs}
            active={activeId}
            onChange={handleChange}
            onCreate={handleCreate}
            sidebarCreate={firstRunCanCreateNow}
          />
        </View>
      )}
      {creatorRequested && !onHubRoute ? (
        <Suspense fallback={null}>
          <LazyUniversalCreatorSheet visible onClose={closeCreator} />
        </Suspense>
      ) : null}
      {/* ORCH-1093: keep desktop command UI out of phone route entry. */}
      {Platform.OS === "web" && isWideDesktop ? <CommandPaletteHost /> : null}
      {/* META-ORCH-1073 Sub-A: the global search sheet — single mount,
          reachable from every default-cluster screen on all surfaces
          (native bottom sheet / narrow-web bottom sheet / wide-desktop
          centred card, resolved by the Sheet primitive). */}
      <Suspense fallback={null}>
        <GlobalSearchSheetHost />
      </Suspense>
    </View>
    </TabBarVisibilityContext.Provider>
    </FirstRunStageContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
    // App canvas — shows through the safe-area zone behind the floating nav
    // so the home-indicator area blends seamlessly with the dark theme. The
    // BottomNav is a floating capsule positioned absolute on top.
    backgroundColor: color.canvas,
  },
  firstRunHold: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  navWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space[4],
  },
});
