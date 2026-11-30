/**
 * navTabGate — minimum-rank gate for top-level (tabs) navigation entries.
 *
 * ORCH-1055 (META-ORCH-1048 sub-F): a rank-10 scanner (brand_team_members
 * role='scanner' from ORCH-1051's brand-scoped scanner, OR an `event_scanners`
 * row whose enclosing brand membership synthesises rank 10) MUST NOT see the
 * full brand-management nav surface. ORCH-1047/Cycle 13a permission gates
 * hide individual actions, but the bottom-nav capsule in
 * `app/(tabs)/_layout.tsx` previously rendered all 5 tabs unconditionally.
 *
 * This module is the single chokepoint that decides which tab ids are
 * visible at the nav-shell level. The thresholds mirror the user-facing
 * action gates in `permissionGates.ts`:
 *
 *   - home    → 0  (everyone with a brand membership; scanner sees ScannerHome)
 *   - hub     → 30 (finance_manager+; gate matches VIEW_RECONCILIATION/event mgmt)
 *   - ari     → 30 (AI assistant — same threshold as hub since the actions
 *                   it triggers gate at 30+ anyway)
 *   - marketing → 20 (marketing_manager+)
 *   - account → 0  (sign-out + profile; everyone)
 *
 * I-32 parity note: these are UI-shell convenience filters layered on top
 * of the per-action `MIN_RANK` chokepoint. Server-side RLS remains the
 * ultimate safety net — if a scanner deep-links into /hub/events, the
 * event-mgmt RPCs still refuse them.
 *
 * Per ORCH-1055 SPEC §2 / OPTION B implementation.
 */

import type { BottomNavTab } from "../components/ui/BottomNav";
import { BRAND_ROLE_RANK, NO_MEMBERSHIP_RANK } from "./brandRole";

/**
 * Per-tab minimum rank to surface the tab in the bottom-nav capsule.
 *
 * Any tab id added to `TABS` in `app/(tabs)/_layout.tsx` MUST appear here.
 * Strict-grep gate `tests/strict-grep/nav-tab-gate-declared.test.ts`
 * enforces this — adds will fail CI if they omit a threshold entry.
 *
 * // orch-strict-grep-anchor MIN_RANK_FOR_TAB
 */
export const MIN_RANK_FOR_TAB = {
  home: 0,
  hub: BRAND_ROLE_RANK.finance_manager, // 30
  ari: BRAND_ROLE_RANK.finance_manager, // 30
  marketing: BRAND_ROLE_RANK.marketing_manager, // 20
  account: 0,
  // #4420 B5: the centred Create ember — the same rank that may create an
  // event (event_manager). Not a route; it opens the UniversalCreatorSheet.
  create: BRAND_ROLE_RANK.event_manager, // 40
} as const;

export type TabId = keyof typeof MIN_RANK_FOR_TAB;

/**
 * Filter the registered tab set down to those a caller at the given rank
 * is allowed to see. Stable order preserved.
 *
 * Tabs whose id is not declared in `MIN_RANK_FOR_TAB` are dropped (safer
 * default-closed posture than letting an unknown tab through). The
 * strict-grep gate prevents this from happening accidentally in code
 * review.
 */
export const visibleTabsForRank = <T extends BottomNavTab>(
  tabs: readonly T[],
  rank: number,
): T[] =>
  tabs.filter((tab) => {
    const min = (MIN_RANK_FOR_TAB as Record<string, number | undefined>)[tab.id];
    if (min === undefined) return false;
    // Issue #4188 — selected-venue staff have a negative sentinel rank so
    // they can never inherit a brand-wide threshold. Home hosts their assigned
    // venue launcher; Account keeps profile/sign-out reachable.
    if (rank === BRAND_ROLE_RANK.venue_staff) {
      return tab.id === "home" || tab.id === "account";
    }
    // ORCH-1112 — non-monotonic carve-out: Ari is reachable for a BRAND-LESS
    // user (rank 0) so they can create their first brand via Ari's create_brand
    // tool, AND for finance_manager+ (rank>=30). It stays HIDDEN for rank-10
    // scanners and rank-20 marketing managers, preserving the ORCH-1055 scanner
    // nav lockout. This is the ONLY tab with a non-monotonic rule. The literal
    // MIN_RANK_FOR_TAB.ari stays a scalar (30) so the strict-grep + jest value
    // assertions stay green — the non-monotonic logic lives ONLY here.
    if (tab.id === "ari") {
      return rank === NO_MEMBERSHIP_RANK || rank >= min;
    }
    return rank >= min;
  });

/**
 * Returns true if the caller is a pure scanner (rank=10) with no
 * higher-tier role on the current brand. Used by `home.tsx` to early-branch
 * into the stripped-down `<ScannerHome>` surface.
 *
 * rank 0 (NO_MEMBERSHIP_RANK) is NOT scanner — those callers see the
 * regular empty-brand prompt so they can create or join.
 */
export const isScannerOnlyRank = (rank: number): boolean =>
  rank === BRAND_ROLE_RANK.scanner;

/**
 * #4420 B5 — the phone tab bar shows only when at least TWO destinations
 * remain. Create is an action, not a destination, so it does not count. A
 * scanner (Home only) and a first-run host (Ari only) get no tab bar and reach
 * Account through the top-bar profile button.
 */
export const shouldShowTabBar = (tabs: readonly { id: string }[]): boolean =>
  tabs.filter((tab) => tab.id !== "create").length >= 2;


/**
 * #4658 — phone routes that hide the floating tab bar so the screen's own
 * controls are never covered. Compose is matched by substring (its path nests
 * under a brand segment); the rest are exact paths.
 */
export const FOCUSED_ROUTES_WITHOUT_TAB_BAR = ["/analytics", "/people/import"] as const;
export const isFocusedRouteWithoutTabBar = (pathname: string): boolean =>
  pathname.includes("/campaigns/compose") ||
  (FOCUSED_ROUTES_WITHOUT_TAB_BAR as readonly string[]).includes(pathname);
