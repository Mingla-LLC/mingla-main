import {
  FLOATING_ACTION_CLEARANCE,
  scrollPaddingClearOfFloatingAction,
} from "../../../utils/floatingActionClearance";

/**
 * #4238 — small pure rules the Host ads builder shares across its load paths.
 */

/**
 * The platforms a draft starts with. One rule for a fresh ad, a restored
 * draft and a draft that was not found: when nothing was saved, tick every
 * available platform; otherwise keep exactly the saved ones that are still
 * available.
 */
export function initialHostAdConnections<C extends { id: string }>(
  available: readonly C[],
  savedIds: unknown,
): C[] {
  const ids = Array.isArray(savedIds)
    ? savedIds.filter((id): id is string => typeof id === "string")
    : [];
  if (ids.length === 0) return [...available];
  const wanted = new Set(ids);
  const kept = available.filter((item) => wanted.has(item.id));
  return kept.length > 0 ? kept : [...available];
}

/** "Matched on all platforms" only when at least one platform is ticked. */
export function hostAdMatchSubtitle(
  missingNames: string,
  missingCount: number,
  selectedCount: number,
): string {
  if (selectedCount === 0) return "Turn on at least one app to check this";
  return missingCount === 0
    ? "Matched on all platforms"
    : `Not found on ${missingNames}: remove it or turn those platforms off`;
}

/** Height of the floating marketing action button plus a gap above it. */
export const HOST_AD_FLOATING_ACTION_CLEARANCE = FLOATING_ACTION_CLEARANCE;

/**
 * #4238: bottom padding for an ad screen's scroll content, so its last
 * buttons clear the floating bottom nav (the sticky-footer offset) and the
 * floating action button on phones.
 */
export function hostAdScrollBottomPadding(stickyFooterOffset: number): number {
  return scrollPaddingClearOfFloatingAction(stickyFooterOffset);
}

/**
 * #4238 rework 6 (P1-1): Android does not resize the window for the keyboard,
 * so the pinned dock sits behind it and the field being typed in ends up under
 * it. The dock steps aside on Android while the keyboard is open. iOS keeps it.
 */
export function shouldHideHostAdDock(platform: string, keyboardOpen: boolean): boolean {
  return platform === "android" && keyboardOpen;
}

/**
 * #4238 (P3-1, iOS then Android): the keyboard-aware scroll aligns the focused
 * field's caret line above the keyboard, not the helper line under it, so an
 * age error line sat behind the Done bar on both phones. When that line is
 * showing, the field's bottom offset grows by the Done bar the keyboard
 * carries, the caret residual and the clear gap, plus the error line's own
 * footprint (the stack gap above it and its caption line), so field and line
 * both show above the bar. Web has no Done bar. Returns null when the default
 * offset should stand.
 *
 * The caret residuals mirror CARET_LINE_TO_FIELD_BOTTOM in
 * wrappers/SmartScrollView.native.tsx (13.5 iOS, 3.16 Android, measured by #1834).
 */
export const HOST_AD_CARET_BELOW_FIELD: Readonly<Record<"ios" | "android", number>> = {
  ios: 13.5,
  android: 3.16,
};
/** Stack gap (space[4] = 16) plus one caption line (18). */
export const HOST_AD_ERROR_LINE_ROOM = 16 + 18;
export function hostAdErrorLineBottomOffset(
  platform: string,
  doneBarOccupied: number,
  clearance: number,
  errorLineShown: boolean,
): number | null {
  if (!errorLineShown) return null;
  if (platform !== "ios" && platform !== "android") return null;
  return doneBarOccupied + HOST_AD_CARET_BELOW_FIELD[platform] + clearance + HOST_AD_ERROR_LINE_ROOM;
}

/** The router calls the back link needs (expo-router's router fits). */
export type HostAdBackRouter = {
  canGoBack: () => boolean;
  back: () => void;
  replace: (href: never) => void;
};

export const HOST_ADS_LIST_HREF = "/(tabs)/marketing/ads";

/**
 * #4238: "← Ads" / "Back to Ads". After a refresh or a direct link there is
 * no history, and a bare router.back() does nothing, so go to the Ads list.
 */
export function goBackToAds(router: HostAdBackRouter): void {
  if (router.canGoBack()) router.back();
  else router.replace(HOST_ADS_LIST_HREF as never);
}

/**
 * #4238 I-4238-AD-ENDS-BY-LAST-BOOKABLE-MOMENT: an ad on a dated page runs
 * until the last moment anyone can book it, never later. The server refuses a
 * later end (ad-plan create_version); these rules default and cap it first.
 */
export type HostAdScheduleLimit = {
  /**
   * The last day people can book, "YYYY-MM-DD", in the page's own time zone
   * (the viewer's calendar only when the zone is unknown). It is the date
   * field's last selectable day AND the day the sentence names, so the Host
   * is never told "until Mon 7 Dec" by a field that stops at 6 Dec (#4238 P2).
   */
  lastDay: string;
  /** The exact last bookable moment. */
  lastIso: string;
  /** That same day in words, for the sentence ("Sat 6 Dec"). */
  label: string;
  /**
   * The zone the date fields are read in: the page's own IANA zone, or null
   * (the viewer's calendar) when it is unknown. Start and end days are sent
   * as that zone's midnight / end of day, so the fields, the sentence and the
   * server all name the same moments (#4238 r6).
   */
  timezone: string | null;
};

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "YYYY-MM-DD" of an instant in an IANA zone, or null for an unknown zone. */
function dayInZone(date: Date, timezone: string | null | undefined): string | null {
  if (!timezone) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const part = (type: string): string | undefined =>
      parts.find((item) => item.type === type)?.value;
    const year = part("year");
    const month = part("month");
    const day = part("day");
    return year && month && day ? `${year}-${month}-${day}` : null;
  } catch {
    return null;
  }
}

function validZone(timezone: string | null | undefined): string | null {
  if (!timezone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone;
  } catch {
    return null;
  }
}

/** Minutes the zone is ahead of UTC at an instant. */
function zoneOffsetMinutes(utcMillis: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMillis));
  const get = (type: string): number =>
    Number(parts.find((item) => item.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - utcMillis) / 60000);
}

/**
 * #4238 r6: a "YYYY-MM-DD" day's first or last moment, as an ISO instant, in
 * the page's own zone (the viewer's calendar when the zone is unknown). The
 * builder sends start and end through this, so a New York Host on a Lagos
 * series starting 7 Dec starts at Lagos midnight, never New York's.
 */
export function hostAdDayBoundaryIso(
  day: string,
  boundary: "start" | "end",
  timezone?: string | null,
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const zone = validZone(timezone);
  const [hh, mm, ss, ms] = boundary === "start" ? [0, 0, 0, 0] : [23, 59, 59, 999];
  if (!zone) {
    const local = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hh, mm, ss, ms);
    return Number.isNaN(local.getTime()) ? null : local.toISOString();
  }
  const wall = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hh, mm, ss, ms);
  if (!Number.isFinite(wall)) return null;
  // Two passes settle DST edges.
  let instant = wall - zoneOffsetMinutes(wall, zone) * 60000;
  instant = wall - zoneOffsetMinutes(instant, zone) * 60000;
  return new Date(instant).toISOString();
}

/** #4238 r6: the "YYYY-MM-DD" day of an instant in the page's zone (viewer's when unknown), or "". */
export function hostAdDayOf(iso: string | null | undefined, timezone?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return dayInZone(date, validZone(timezone)) ?? localDay(date);
}

/**
 * #4720: the zone the builder's dates are read in. A dated page carries its
 * own zone; a venue or brand page comes back with none, so it reads in the
 * brand's saved zone (`brands.default_timezone`): a Lagos brand sees Lagos
 * days on a New York laptop. Null only when neither is known (the viewer's
 * calendar, as before).
 */
export function hostAdPageZone(
  pageZone: string | null | undefined,
  brandZone: string | null | undefined,
): string | null {
  return validZone(pageZone) ?? validZone(brandZone);
}

/**
 * #4720: should the builder save its draft now? Opening Promote (or a draft
 * link whose row was never saved) and leaving it untouched writes nothing:
 * while no saved row exists, the draft saves only once it differs from the
 * state the builder opened with. The opening state is compared without the
 * fields the screen fills by itself after opening (the apps that work in the
 * chosen countries, the first budget), so those defaults alone never save.
 * Once a row exists every change saves, as before.
 */
export const HOST_AD_DRAFT_AUTOFILLED_KEYS = ["connection_ids", "daily_pay_cents"] as const;

function hostAdDraftComparable(snapshot: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...snapshot };
  for (const key of HOST_AD_DRAFT_AUTOFILLED_KEYS) delete rest[key];
  return JSON.stringify(rest);
}

export function hostAdDraftShouldPersist(input: {
  snapshot: Record<string, unknown>;
  /** The state the builder opened with; null before it is ready. */
  baseline: Record<string, unknown> | null;
  /** A saved row exists (a restored draft, a resumed plan, or any save landed). */
  hasSavedDraft: boolean;
}): boolean {
  if (input.hasSavedDraft) return true;
  if (input.baseline === null) return false;
  return hostAdDraftComparable(input.snapshot) !== hostAdDraftComparable(input.baseline);
}

export function hostAdScheduleLimit(
  page: { last_bookable_at?: string | null; timezone?: string | null } | null | undefined,
  label: (iso: string) => string | null,
): HostAdScheduleLimit | null {
  const iso = page?.last_bookable_at;
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const timezone = validZone(page?.timezone);
  const lastDay = dayInZone(date, timezone) ?? localDay(date);
  return {
    lastDay,
    lastIso: date.toISOString(),
    label: label(iso) ?? lastDay,
    timezone,
  };
}

/** The plain sentence for a start or end past the last bookable day, or null. */
export function hostAdScheduleError(
  startDate: string,
  endDate: string,
  limit: HostAdScheduleLimit | null,
): string | null {
  if (!limit) return null;
  // A start is refused when its day is past the last day, or when that day's
  // first moment (in the page's zone, as it is sent) is not before the last
  // bookable moment — the server refuses start >= last bookable.
  const startIso =
    startDate === "" ? null : hostAdDayBoundaryIso(startDate, "start", limit.timezone);
  if (
    startDate !== "" &&
    (startDate > limit.lastDay ||
      (startIso !== null && Date.parse(startIso) >= Date.parse(limit.lastIso)))
  ) {
    return `Your ad has to start by ${limit.label}, the last day people can book.`;
  }
  if (endDate !== "" && endDate > limit.lastDay) {
    return `Your ad can run until ${limit.label}, the last day people can book. Pick an earlier end date.`;
  }
  return null;
}

/**
 * The end the plan sends: the chosen day's end, but never past the last
 * bookable moment; the last bookable moment when no end is chosen, or when
 * the chosen day IS the last day people can book (it runs to the end of
 * booking, whatever the viewer's own time zone).
 */
export function hostAdScheduleEndIso(
  endIso: string | null,
  limit: HostAdScheduleLimit | null,
  endDay?: string,
): string | null {
  if (!limit) return endIso;
  if (!endIso || (endDay !== undefined && endDay === limit.lastDay)) {
    return limit.lastIso;
  }
  return Date.parse(endIso) > Date.parse(limit.lastIso) ? limit.lastIso : endIso;
}

/**
 * #4238 r6: the start and end the builder sends, both in the page's own zone
 * (the viewer's calendar when no page zone is known): the start day's first
 * moment, and the end day's last moment capped at the last bookable moment.
 * The fields, the sentence and the server then name the same moments.
 */
export function hostAdScheduleIsos(
  startDate: string,
  endDate: string,
  limit: HostAdScheduleLimit | null,
  timezone?: string | null,
): { startsAt: string | null; endsAt: string | null } {
  const zone = limit?.timezone ?? validZone(timezone);
  return {
    startsAt: hostAdDayBoundaryIso(startDate, "start", zone),
    endsAt: hostAdScheduleEndIso(
      hostAdDayBoundaryIso(endDate, "end", zone),
      limit,
      endDate,
    ),
  };
}

/** The Host age range Mingla accepts (whole years, 18 to 65). */
export const HOST_AD_AGE_FLOOR = 18;
export const HOST_AD_AGE_CEILING = 65;

/**
 * #4238 W7 (native P3-5): the age fields use the Input `integer` variant
 * (number pad, no decimal key), but the primitive does not validate, so the
 * builder keeps its own whole-number rule: both ages are whole numbers
 * written as digits only, 18 ≤ min ≤ max ≤ 65. A pasted "21.5", "2e1" or an
 * empty field is refused.
 */
export function hostAdAgeRangeValid(ageMin: string, ageMax: string): boolean {
  const whole = (value: string): number | null =>
    /^\d{1,3}$/.test(value.trim()) ? Number(value.trim()) : null;
  const min = whole(ageMin);
  const max = whole(ageMax);
  if (min === null || max === null) return false;
  return min >= HOST_AD_AGE_FLOOR && max <= HOST_AD_AGE_CEILING && min <= max;
}

/** Width a mark's label may take under the track (s.mark). */
export const HOST_AD_MARK_LABEL_WIDTH = 120;

/**
 * #4238 W7 (native P3-4): two marks stack (the second drops a row) when
 * their labels would touch. Measured in points on the real track width, so
 * a phone track (~330 pt) stacks "Minimum" and "Recommended" where a
 * desktop track would not; before the first layout the old 22% rule holds.
 */
export function hostAdMarksCollide(
  pctA: number,
  pctB: number,
  trackWidth: number,
): boolean {
  const apart = Math.abs(pctA - pctB);
  if (!(trackWidth > 0)) return apart < 22;
  return (apart / 100) * trackWidth < HOST_AD_MARK_LABEL_WIDTH + 8;
}
