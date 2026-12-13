/**
 * #4304 part 3 — First Home with Ari: the one owner of "which first-run stage
 * is this host in?".
 *
 *   - `no_brand`     (State A) signed in, brand list fetched, zero brands.
 *   - `empty_brand`  (State B) the host runs the current brand (rank >= 40, #4764)
 *                    and none of their brands has a draft or listing yet
 *                    (event, experience, RSVP, trip or venue page).
 *   - `unlocked`     (State C) something has been made, or Home has already
 *                    appeared for this account once (it never disappears).
 *   - `not_applicable` staff on someone else's brand (scanner, venue staff,
 *                    marketing manager) keep their own screens unchanged.
 *   - `pending`      anything still loading. Callers MUST treat pending as the
 *                    existing (non first-run) behaviour so the reduced tab set
 *                    never flashes while brands or drafts load.
 *
 * Pure: no React, no stores. `useFirstRunStage` feeds it.
 */

import { BRAND_ROLE_RANK } from "./brandRole";

export type FirstRunStage =
  | "pending"
  | "no_brand"
  | "empty_brand"
  | "unlocked"
  | "not_applicable";

export interface FirstRunInput {
  /** Auth settled and a user is signed in. */
  signedIn: boolean;
  /** The persisted first-run store has rehydrated (Constitution #14). */
  storeHydrated: boolean;
  /** Home has already appeared for this account (persisted flag). */
  homeUnlocked: boolean;
  /** Brand list query has fetched at least once. */
  brandsFetched: boolean;
  brandCount: number;
  /** Persisted brand pointer not hydrated, or recovery still resolving. */
  brandResolving: boolean;
  /** A current brand record is selected. */
  hasCurrentBrand: boolean;
  /** Role query for the current brand is still loading. */
  roleLoading: boolean;
  /** Caller rank on the current brand. */
  rank: number;
  /** True as soon as ANY signal proves a draft or listing exists. */
  contentFound: boolean;
  /** Every content source has answered (so "no content" is trustworthy). */
  contentKnown: boolean;
  /**
   * The content probe failed. Fail open to today's screens (never lock a host
   * out of Home on a network error) and never persist an unlock from it.
   */
  contentError?: boolean;
}

export function deriveFirstRunStage(input: FirstRunInput): FirstRunStage {
  if (!input.signedIn || !input.storeHydrated) return "pending";
  if (input.homeUnlocked) return "unlocked";
  if (!input.brandsFetched || input.brandResolving) return "pending";
  if (input.brandCount === 0) return "no_brand";
  // Content anywhere wins as soon as it is seen — no need to wait for roles.
  if (input.contentFound) return "unlocked";
  // Brands exist but none is selected yet: recovery is about to pick one.
  if (!input.hasCurrentBrand || input.roleLoading) return "pending";
  // Scanners, venue staff and marketing managers keep today's screens.
  // #4764 Q1: a host who cannot create (finance manager, 30) has no manual
  // path to offer, so they keep today's screens instead of a locked Ari.
  if (input.rank < BRAND_ROLE_RANK.event_manager) return "not_applicable";
  if (input.contentError === true && !input.contentKnown) return "not_applicable";
  if (!input.contentKnown) return "pending";
  return "empty_brand";
}

export function isFirstRunLocked(stage: FirstRunStage): boolean {
  return stage === "no_brand" || stage === "empty_brand";
}

export interface StickyLock {
  userId: string;
  stage: "no_brand" | "empty_brand";
}

/**
 * A locked host stays locked through a re-resolve (State A → B: the new
 * brand's role and "anything made?" answer load). Without this the full tab
 * set would flash between the two reduced ones. Only a resolved answer, a
 * sign-out or another account clears it.
 */
export function stickyFirstRunStage(
  previous: StickyLock | null,
  derived: FirstRunStage,
  userId: string | null,
): { stage: FirstRunStage; lock: StickyLock | null } {
  if (derived === "no_brand" || derived === "empty_brand") {
    return {
      stage: derived,
      lock: userId !== null ? { userId, stage: derived } : null,
    };
  }
  if (derived !== "pending" || userId === null) {
    return { stage: derived, lock: null };
  }
  if (previous !== null && previous.userId === userId) {
    return { stage: previous.stage, lock: previous };
  }
  return { stage: derived, lock: null };
}

/** Tabs a locked host sees, in this order. */
export const FIRST_RUN_TAB_IDS = ["ari", "create"] as const;

/** The landing tab while first-run is locked (#4237: route explicitly). */
export const FIRST_RUN_LANDING_ROUTE = "/(tabs)/ari";

/**
 * #4764 — a locked host who may create always has a manual Create. No brand
 * (rank 0, there is no membership yet): Create opens the brand wizard, which
 * any signed-in host may use. A brand exists: only a rank that passes the
 * Create gate sees it, so the tap never lands on a refusal.
 */
export function firstRunCanCreate<T extends { id: string }>(
  stage: FirstRunStage,
  rankVisibleTabs: readonly T[],
): boolean {
  if (stage === "no_brand") return true;
  if (stage === "empty_brand") {
    return rankVisibleTabs.some((tab) => tab.id === "create");
  }
  return false;
}

export function firstRunVisibleTabs<T extends { id: string }>(
  rankVisibleTabs: readonly T[],
  allTabs: readonly T[],
  stage: FirstRunStage,
): T[] {
  if (!isFirstRunLocked(stage)) return [...rankVisibleTabs];
  const canCreate = firstRunCanCreate(stage, rankVisibleTabs);
  return FIRST_RUN_TAB_IDS.filter((id) => id !== "create" || canCreate)
    .map((id) => allTabs.find((tab) => tab.id === id))
    .filter((tab): tab is T => tab !== undefined);
}

/**
 * #4764 — the phone bar normally needs 2+ destinations (Create does not
 * count). A locked host with Create shows it anyway: Ari + the Create ember.
 */
export function firstRunShowsTabBar<T extends { id: string }>(
  stage: FirstRunStage,
  tabs: readonly T[],
): boolean {
  return isFirstRunLocked(stage) && tabs.some((tab) => tab.id === "create");
}

export type FirstRunCreateTarget = "brand_wizard" | "creator_sheet";

/** The brand wizard route a brandless host's Create opens. */
export const FIRST_RUN_BRAND_WIZARD_ROUTE = "/brand/new";

/** Where Create goes: no brand yet means the wizard, otherwise the sheet. */
export function firstRunCreateTarget(stage: FirstRunStage): FirstRunCreateTarget {
  return stage === "no_brand" ? "brand_wizard" : "creator_sheet";
}

/**
 * Where a pathname must go while first-run is locked, or null to stay.
 * Only Home (and the bare tabs root) is redirected: links, pushes, emails and
 * old bookmarks all land there.
 */
export function firstRunRedirect(
  pathname: string,
  stage: FirstRunStage,
): string | null {
  if (!isFirstRunLocked(stage)) return null;
  const lower = pathname.toLowerCase().replace(/\/+$/, "");
  if (lower === "/home" || lower.startsWith("/home/") || lower === "") {
    return FIRST_RUN_LANDING_ROUTE;
  }
  return null;
}

/** What the host told Ari they host, carried from State A into State B. */
export type FirstRunIntent =
  | "brand"
  | "events"
  | "rsvp"
  | "experiences"
  | "trips"
  | "venue"
  | "about";

export interface FirstRunChip {
  id: FirstRunIntent;
  label: string;
  primary?: boolean;
}

export const EMPTY_BRAND_CHIPS: readonly FirstRunChip[] = [
  { id: "events", label: "An event with tickets", primary: true },
  { id: "rsvp", label: "A free RSVP" },
  { id: "experiences", label: "An experience" },
  { id: "trips", label: "A trip" },
  { id: "venue", label: "A venue page" },
];

/** State B chips, with the kind remembered from State A promoted to primary. */
export function emptyBrandChips(
  remembered: FirstRunIntent | null,
): FirstRunChip[] {
  const match =
    remembered !== null &&
    EMPTY_BRAND_CHIPS.some((chip) => chip.id === remembered);
  return EMPTY_BRAND_CHIPS.map((chip) => ({
    ...chip,
    primary: match ? chip.id === remembered : chip.primary === true,
  }));
}

/**
 * #4572 item 16 — the no-brand page is the setup card and the composer, and
 * nothing else: no headline, no paragraph, no pills. Only the composer's
 * placeholder is words the screen still needs.
 */
export const NO_BRAND_PLACEHOLDER = "Tell Ari about your business…";

export interface FirstRunGreetingCopy {
  headline: string;
  body: string;
  placeholder: string;
  chips: FirstRunChip[];
  /**
   * #4764 — the manual path: one more chip that opens the creator by hand and
   * sends nothing to Ari. Not part of `chips` (those are Ari intents). Null
   * when the host cannot create.
   */
  manualLabel: string | null;
}

export const FIRST_RUN_MANUAL_LABEL = "Set it up myself";

/** State B's greeting (a brand exists, nothing made yet). State A has none. */
export function firstRunGreeting(args: {
  brandName: string | null | undefined;
  remembered: FirstRunIntent | null;
  /**
   * #4389 — brand_readiness(brand_setup).complete for this brand. Only a
   * complete setup may be called "set up"; anything else (unknown, loading,
   * 2 of 4, free events only) says the brand was created and what is next.
   */
  setupComplete?: boolean;
  /** #4764 — see `firstRunCanCreate`. */
  canCreate?: boolean;
}): FirstRunGreetingCopy {
  const brand = (args.brandName ?? "").trim() || "Your brand";
  const setupComplete = args.setupComplete === true;
  return {
    headline: setupComplete
      ? `${brand} is set up. What are you hosting first?`
      : `${brand} was created. What are you hosting first?`,
    body: setupComplete
      ? "Tell me the idea in a sentence. I'll draft it, and you check it before anything goes public."
      : "Next, finish setup to take payments. Or tell me the idea in a sentence and I'll draft it for you to check.",
    placeholder: "e.g. Rooftop party, 15 Nov",
    chips: emptyBrandChips(args.remembered),
    manualLabel: args.canCreate === true ? FIRST_RUN_MANUAL_LABEL : null,
  };
}

/**
 * #4572 item 16 (P2-1): the two-column card needs room beside the Conversations
 * pane. At the 1024 px wide-desktop breakpoint the Ari pane is far narrower than
 * the window, so the card is chosen by the measured pane width, not by the
 * window breakpoint alone. Below the floor (or before the pane is measured) a
 * wide desktop gets the stacked web card.
 */
export const WIDE_SETUP_CARD_MIN_PANE_PX = 640;

export function noBrandSetupCardLayout(input: {
  isWideDesktop: boolean;
  isWeb: boolean;
  paneWidth: number | null;
}): "phone" | "web" | "wide" {
  if (input.isWideDesktop) {
    return input.paneWidth !== null && input.paneWidth >= WIDE_SETUP_CARD_MIN_PANE_PX
      ? "wide"
      : "web";
  }
  return input.isWeb ? "web" : "phone";
}
