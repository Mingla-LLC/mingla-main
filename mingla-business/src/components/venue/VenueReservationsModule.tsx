import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { loadVenueHostScreens } from "./host/venueHostOwner";
import {
  AccessibilityInfo,
  ActivityIndicator,
  findNodeHandle,
  Platform,
  SectionList,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  SectionList as SectionListType,
  ViewToken,
} from "react-native";
import { AlertTriangle } from "lucide-react-native";

import {
  radius,
  reservationCalendarLayout,
  color,
  space,
  materials,
  type,
} from "../../constants/designSystem";
import { useCurrentBrandRole } from "../../hooks/useCurrentBrandRole";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useVenueAvailabilityConfig } from "../../hooks/useVenueAvailability";
import {
  useCreateReservation,
  useTransitionReservation,
  useVenueReservations,
} from "../../hooks/useVenueReservations";
import { useVenueTables } from "../../hooks/useVenueTables";
import { BRAND_ROLE_RANK } from "../../utils/brandRole";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { ReservationCalendarToolbar } from "./ReservationCalendarToolbar";
import {
  ReservationListTablesSwitch,
  ReservationTablesView,
} from "./ReservationTablesView";
import {
  defaultMinuteOfDay,
  stepMinuteOfDay,
  tableSlotsAt,
  venueMinuteOfDay,
} from "./reservationTableSlots";
import {
  reservationTableIds,
  reservationTablesLabel,
} from "./features/floor/floorModel";
import { ReservationCard } from "./ReservationCard";
import type { FocusableReservationEntry } from "./ReservationCard";
import { ReservationCreateSheet } from "./ReservationCreateSheet";
import { ReservationDetailSheet } from "./ReservationDetailSheet";
import {
  cancelRefundsGuest,
  lateRefusalMessage,
  paidCancelErrorMessage,
  transitionErrorMessage,
} from "./reservationPaidCancelNote";
import { ReservationMonthView } from "./ReservationMonthView";
import { ReservationWeekView } from "./ReservationWeekView";
import { ACTION_TARGET } from "./reservationViews";
import { VenueHubEmptyState } from "./VenueHubEmptyState";
import {
  addCalendarDays,
  calendarRange,
  calendarWeek,
  formatCalendarDay,
  formatCalendarPeriod,
  formatReservationTime,
  groupReservationsByVenueDay,
  moveCalendarPeriod,
  projectReservations,
  reservationScopeCounts,
  resolveVenueTimeZone,
  venueDayKeyForInstant,
  venueTodayKey,
} from "./reservationCalendarModel";
import type {
  ReservationCalendarMode,
  ReservationStatusScope,
} from "./reservationCalendarModel";
import type {
  Reservation,
  ReservationAction,
  ReservationCreateInput,
} from "../../types/venueReservation";

const MANAGER_PLUS_RANK = BRAND_ROLE_RANK.event_manager;

const SCOPE_COPY: Record<ReservationStatusScope, string> = {
  active: "active reservations",
  waitlist: "waitlisted reservations",
  completed: "completed reservations",
  no_shows: "no-shows",
  canceled: "canceled reservations",
};

interface AgendaSection {
  dayKey: string;
  data: Reservation[];
}

interface FocusableAgendaHeader {
  focus?: () => void;
}

interface PendingAgendaNavigation {
  requestId: number;
  dayKey: string;
  sectionIndex: number | null;
  retryCount: number;
  phase:
    | "initial"
    | "exact-attempt"
    | "awaiting-native-scroll"
    | "awaiting-list-progress"
    | "awaiting-target-viewability"
    | "stalled";
  exactAttemptFailed: boolean;
  exactAttemptSucceeded: boolean;
  coarseOriginOffset: number | null;
  nativeScrollSequence: number | null;
  viewabilitySignatureAtCoarse: string;
  lastFailure: {
    highestMeasuredFrameIndex: number;
    contentOffsetY: number;
  } | null;
}

interface AgendaScrollFailure {
  index: number;
  highestMeasuredFrameIndex: number;
  averageItemLength: number;
}

const MAX_AGENDA_SCROLL_RETRIES = 2;

// #4490 P5 — the live floor loads only when the Floor view is opened.
const LazyVenueFloorLive = React.lazy(async () => {
  return { default: (await loadVenueHostScreens()).VenueFloorLive };
});

const LazyToast = React.lazy(async () => {
  const mod = await import("../ui/Toast");
  return { default: mod.Toast };
});

export interface VenueReservationsModuleProps {
  brandId: string | null;
  venueId?: string | null;
  scrollBottomPad?: number;
  testID?: string;
  /** #4490 P5 — "Edit layout" on the floor opens Spaces › Tables for that space. */
  onEditFloor?: (spaceId: string) => void;
  /**
   * #4490 R4J-N25 — the screen heading. A host that names this destination
   * differently (a Stay calls it "Table reservations") passes its name; the
   * ordinary venue shell keeps the default.
   */
  title?: string;
  /**
   * #4490 R4J-N20 — when true the heading, calendar toolbar and view switch
   * scroll WITH the list (inside the one scroll owner: the Agenda's
   * SectionList header, or the first child of the mode ScrollView) instead of
   * sitting fixed above it. For a host whose own chrome above this screen
   * leaves the list no height on a phone (the Stay pill band). Still exactly
   * one vertical scroll owner, never a nested one (#2737). Default false:
   * the ordinary venue shell is unchanged.
   */
  chromeScrollsWithList?: boolean;
  /**
   * #4490 P5 — the live floor needs Floor plan on. The suite shell already
   * owns the venue_features read (one owner per truth) and passes the answer
   * down, so this module never imports the features hook (and its auth
   * context) itself. Default false: no Floor view.
   */
  floorPlanOn?: boolean;
}

export function VenueReservationsModule({
  brandId,
  venueId = null,
  scrollBottomPad = 0,
  testID,
  onEditFloor,
  title = "Reservations",
  chromeScrollsWithList = false,
  floorPlanOn = false,
}: VenueReservationsModuleProps): React.ReactElement {
  const { rank } = useCurrentBrandRole(brandId);
  const canMutate = rank >= MANAGER_PLUS_RANK;
  const { isWideDesktop } = useResponsiveLayout();

  const reservationsQuery = useVenueReservations(brandId, venueId);
  const tablesQuery = useVenueTables(brandId, venueId);
  const availabilityQuery = useVenueAvailabilityConfig(brandId, venueId);
  const create = useCreateReservation(brandId, venueId);
  const transition = useTransitionReservation(brandId, venueId);

  const resolvedZone = useMemo(
    () => resolveVenueTimeZone(availabilityQuery.data?.ianaTimezone),
    [availabilityQuery.data?.ianaTimezone],
  );
  const todayKey = venueTodayKey(resolvedZone.timeZone);
  const [anchorDate, setAnchorDate] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [desktopMode, setDesktopMode] =
    useState<ReservationCalendarMode>("week");
  const [scope, setScope] = useState<ReservationStatusScope>("active");
  // #4420 (R8 P15) — List | Tables. Tables shows who holds each table at one
  // time on the selected day; `tableMinute` null = the opening default.
  const [listView, setListView] = useState<"list" | "tables" | "floor">("list");
  // #4490 P5 — the live floor needs Floor plan on (read by the shell).
  const floorOn = floorPlanOn;
  const [tableMinute, setTableMinute] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [selected, setSelected] = useState<Reservation | null>(null);
  // #3391 — why the last lifecycle action was refused, shown in the sheet.
  const [actionError, setActionError] = useState<string | null>(null);
  // #5022: which opening of which booking is on screen, so an answer that comes
  // back late can tell whether it still belongs there.
  const openRef = useRef<{ id: string } | null>(null);
  // Bookings with a change on its way. Each is held by itself: one slow answer
  // never locks another booking, and reopening the same one stays locked.
  const sendingRef = useRef<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  // Changes that failed after their sheet was closed, told one at a time.
  const [lateRefusals, setLateRefusals] = useState<readonly string[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [agendaNavigationVersion, setAgendaNavigationVersion] = useState(0);
  const retryInFlightRef = useRef(false);
  const agendaRef = useRef<SectionListType<Reservation, AgendaSection> | null>(
    null,
  );
  const agendaHeaderRefs = useRef<Record<string, FocusableAgendaHeader | null>>(
    {},
  );
  const reservationEntryRefs = useRef<
    Record<string, FocusableReservationEntry | null>
  >({});
  const selectedInvokerIdRef = useRef<string | null>(null);
  const pendingAgendaNavigationRef = useRef<PendingAgendaNavigation | null>(
    null,
  );
  const agendaNavigationSequenceRef = useRef(0);
  const activeAgendaAttemptRef = useRef<number | null>(null);
  const readyAgendaHeadersRef = useRef<Set<string>>(new Set());
  const viewableAgendaDaysRef = useRef<Set<string>>(new Set());
  const agendaContentOffsetRef = useRef(0);
  const agendaProgressSequenceRef = useRef(0);
  const agendaMountedRef = useRef(true);

  const effectiveMode: ReservationCalendarMode = isWideDesktop
    ? desktopMode
    : "agenda";
  const effectiveAnchor = anchorDate ?? todayKey;
  const effectiveSelectedDay = selectedDay ?? todayKey;
  const range = useMemo(
    () => calendarRange(effectiveAnchor, effectiveMode),
    [effectiveAnchor, effectiveMode],
  );

  const tableNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const table of tablesQuery.data ?? []) map.set(table.id, table.name);
    return map;
  }, [tablesQuery.data]);

  const tableDisplayFor = useCallback(
    (reservation: Reservation): { text: string; a11y: string } | null => {
      const ids = reservationTableIds(reservation);
      if (ids.length === 0) return null;
      const unavailable = { text: "Table unavailable", a11y: "Table unavailable" };
      if (tablesQuery.isLoading) {
        return { text: "Loading table…", a11y: "Loading table…" };
      }
      if (tablesQuery.isError) return unavailable;
      const names: string[] = [];
      for (const id of ids) {
        const name = tableNameById.get(id);
        if (name === undefined) return unavailable;
        names.push(name);
      }
      return reservationTablesLabel(names, { max: 4 });
    },
    [tableNameById, tablesQuery.isError, tablesQuery.isLoading],
  );

  const reservations = useMemo(
    () => reservationsQuery.data ?? [],
    [reservationsQuery.data],
  );
  const visible = useMemo(
    () =>
      projectReservations(reservations, range, scope, resolvedZone.timeZone),
    [range, reservations, resolvedZone.timeZone, scope],
  );
  const grouped = useMemo(
    () => groupReservationsByVenueDay(visible, resolvedZone.timeZone),
    [resolvedZone.timeZone, visible],
  );
  const agendaSections = useMemo<AgendaSection[]>(
    () =>
      range.days.flatMap((day) => {
        const dayReservations = grouped.get(day.key) ?? [];
        return dayReservations.length > 0 || day.key === effectiveSelectedDay
          ? [{ dayKey: day.key, data: dayReservations }]
          : [];
      }),
    [effectiveSelectedDay, grouped, range.days],
  );
  const effectiveTableMinute =
    tableMinute ??
    defaultMinuteOfDay(
      effectiveSelectedDay === todayKey,
      venueMinuteOfDay(new Date().toISOString(), resolvedZone.timeZone),
    );
  const tableZones = useMemo(
    () =>
      listView === "tables"
        ? tableSlotsAt({
            tables: tablesQuery.data ?? [],
            reservations,
            dayKey: effectiveSelectedDay,
            minuteOfDay: effectiveTableMinute,
            timeZone: resolvedZone.timeZone,
            turnTimes: availabilityQuery.data?.turnTimes ?? null,
          })
        : [],
    [
      availabilityQuery.data?.turnTimes,
      effectiveSelectedDay,
      effectiveTableMinute,
      listView,
      reservations,
      resolvedZone.timeZone,
      tablesQuery.data,
    ],
  );
  const counts = useMemo(
    () => reservationScopeCounts(reservations, range, resolvedZone.timeZone),
    [range, reservations, resolvedZone.timeZone],
  );
  const stripDays = useMemo(() => {
    const week = calendarWeek(effectiveAnchor);
    return week.days.map((day) => ({
      key: day.key,
      weekday: formatCalendarDay(day.key, { weekday: "short" }),
      dayNumber: formatCalendarDay(day.key, { day: "numeric" }),
      count: grouped.get(day.key)?.length ?? 0,
      fullLabel: formatCalendarDay(day.key, {
        weekday: "long",
        month: "long",
        day: "numeric",
      }),
      isToday: day.key === todayKey,
    }));
  }, [effectiveAnchor, grouped, todayKey]);

  const handleSave = useCallback(
    (input: ReservationCreateInput): void => {
      create.mutate(input, { onSuccess: () => setCreateOpen(false) });
    },
    [create],
  );

  const closeDetail = useCallback((): void => {
    const invokingId = selectedInvokerIdRef.current;
    openRef.current = null;
    setSelected(null);
    setActionError(null);
    if (invokingId === null) return;
    const restore = (): void => {
      reservationEntryRefs.current[invokingId]?.focus?.();
    };
    if (typeof requestAnimationFrame === "function")
      requestAnimationFrame(restore);
    else setTimeout(restore, 0);
  }, []);

  const tellRefusal = useCallback(
    (message: string): void =>
      setLateRefusals((waiting) => (waiting.includes(message) ? waiting : [...waiting, message])),
    [],
  );
  const { mutateAsync: sendTransition } = transition;
  const handleAction = useCallback(
    async (reservation: Reservation, action: ReservationAction): Promise<void> => {
      const { id } = reservation;
      if (sendingRef.current.has(id)) return;
      const markSending = (on: boolean): void => {
        const next = new Set(sendingRef.current);
        if (on) next.add(id);
        else next.delete(id);
        sendingRef.current = next;
        setSending(next);
      };
      // #3391 — cancelling a paid, unseated booking refunds the guest in full.
      const refundsGuest =
        action === "cancel" && cancelRefundsGuest(reservation);
      const toStatus = ACTION_TARGET[action];
      const opening = openRef.current;
      setActionError(null);
      markSending(true);
      try {
        // Its own promise: callbacks given to `mutate` are dropped when another
        // booking's change starts before this one is answered.
        const { refund } = await sendTransition({
          reservationId: id,
          toStatus,
          refundsGuest,
        });
        if (openRef.current?.id !== id) return;
        if (openRef.current !== opening || (refundsGuest && refund !== null)) {
          // Stay open: on a paid cancel so the host sees the refund, and on a
          // booking closed and opened again so it shows what became of it.
          setSelected({ ...reservation, status: toStatus, refund: refund ?? reservation.refund });
          return;
        }
        closeDetail();
      } catch (error) {
        if (openRef.current?.id !== id) {
          // The short date the week view uses: the long one is too long here.
          const at = reservation.reservedFor;
          const day = formatCalendarDay(venueDayKeyForInstant(at, resolvedZone.timeZone), { month: "short", day: "numeric" });
          const late = lateRefusalMessage(
            reservation.guestName,
            `${day}, ${formatReservationTime(at, resolvedZone.timeZone)}`,
          );
          tellRefusal(late);
          return;
        }
        if (!refundsGuest) {
          setActionError(transitionErrorMessage(error));
          return;
        }
        const code = (error as { code?: unknown } | null)?.code ?? null;
        setActionError(
          paidCancelErrorMessage(typeof code === "string" ? code : null),
        );
      } finally {
        markSending(false);
      }
    },
    [closeDetail, resolvedZone.timeZone, sendTransition, tellRefusal],
  );

  const dismissLateRefusal = useCallback(
    (): void => setLateRefusals((waiting) => waiting.slice(1)),
    [],
  );

  const handleRetry = useCallback(async (): Promise<void> => {
    if (retryInFlightRef.current || reservationsQuery.isFetching) return;
    retryInFlightRef.current = true;
    setRetrying(true);
    try {
      await reservationsQuery.refetch();
    } finally {
      retryInFlightRef.current = false;
      setRetrying(false);
    }
  }, [reservationsQuery]);

  const movePeriod = useCallback(
    (direction: -1 | 1): void => {
      const nextAnchor = moveCalendarPeriod(
        effectiveAnchor,
        effectiveMode,
        direction,
      );
      setAnchorDate(nextAnchor);
      setSelectedDay(
        effectiveMode === "month"
          ? nextAnchor
          : addCalendarDays(effectiveSelectedDay, direction * 7),
      );
    },
    [effectiveAnchor, effectiveMode, effectiveSelectedDay],
  );

  const showInitialSkeleton =
    reservationsQuery.isLoading ||
    (availabilityQuery.isLoading && availabilityQuery.data === undefined);
  const hasStaleData = reservationsQuery.isError && reservations.length > 0;
  const hasBlockingError =
    reservationsQuery.isError && reservations.length === 0;
  const timezoneDegraded =
    availabilityQuery.isError ||
    availabilityQuery.data === null ||
    resolvedZone.degraded;

  const beginAgendaNavigation = useCallback((dayKey: string): void => {
    const requestId = agendaNavigationSequenceRef.current + 1;
    agendaNavigationSequenceRef.current = requestId;
    pendingAgendaNavigationRef.current = {
      requestId,
      dayKey,
      sectionIndex: null,
      retryCount: 0,
      phase: "initial",
      exactAttemptFailed: false,
      exactAttemptSucceeded: false,
      coarseOriginOffset: null,
      nativeScrollSequence: null,
      viewabilitySignatureAtCoarse: "",
      lastFailure: null,
    };
    activeAgendaAttemptRef.current = null;
    setAgendaNavigationVersion((version) => version + 1);
  }, []);

  const selectOverflowDay = useCallback(
    (dayKey: string): void => {
      beginAgendaNavigation(dayKey);
      setAnchorDate(dayKey);
      setSelectedDay(dayKey);
      setDesktopMode("agenda");
    },
    [beginAgendaNavigation],
  );

  const selectAgendaDay = useCallback(
    (dayKey: string): void => {
      beginAgendaNavigation(dayKey);
      setAnchorDate(dayKey);
      setSelectedDay(dayKey);
    },
    [beginAgendaNavigation],
  );

  const selectReservation = useCallback((reservation: Reservation): void => {
    selectedInvokerIdRef.current = reservation.id;
    openRef.current = { id: reservation.id };
    setSelected(reservation);
    setActionError(null);
  }, []);

  const entryRefFor = useCallback(
    (reservationId: string) =>
      (node: FocusableReservationEntry | null): void => {
        reservationEntryRefs.current[reservationId] = node;
      },
    [],
  );

  const focusAgendaHeader = useCallback((dayKey: string): void => {
    const header = agendaHeaderRefs.current[dayKey];
    if (Platform.OS === "web") header?.focus?.();
    else {
      const handle = findNodeHandle(header as never);
      if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
  }, []);

  const completeAgendaNavigationIfReady = useCallback(
    (requestId: number): void => {
      const pending = pendingAgendaNavigationRef.current;
      if (
        pending === null ||
        pending.requestId !== requestId ||
        !pending.exactAttemptSucceeded ||
        !viewableAgendaDaysRef.current.has(pending.dayKey) ||
        !readyAgendaHeadersRef.current.has(pending.dayKey)
      ) {
        return;
      }
      focusAgendaHeader(pending.dayKey);
      activeAgendaAttemptRef.current = null;
      pendingAgendaNavigationRef.current = null;
    },
    [focusAgendaHeader],
  );

  const requestExactAgendaNavigation = useCallback(
    (requestId: number): void => {
      if (!agendaMountedRef.current) return;
      const pending = pendingAgendaNavigationRef.current;
      if (
        pending === null ||
        pending.requestId !== requestId ||
        pending.sectionIndex === null
      ) {
        return;
      }
      const list = agendaRef.current;
      if (list === null) return;
      pending.phase = "exact-attempt";
      pending.exactAttemptFailed = false;
      pending.exactAttemptSucceeded = false;
      activeAgendaAttemptRef.current = requestId;
      list.scrollToLocation({
        animated: false,
        itemIndex: 1,
        sectionIndex: pending.sectionIndex,
        viewOffset: 0,
        viewPosition: 0,
      });
      const current = pendingAgendaNavigationRef.current;
      if (
        current === null ||
        current.requestId !== requestId ||
        current.exactAttemptFailed
      ) {
        return;
      }
      current.exactAttemptSucceeded = true;
      current.phase = "awaiting-target-viewability";
      activeAgendaAttemptRef.current = null;
      completeAgendaNavigationIfReady(requestId);
    },
    [completeAgendaNavigationIfReady],
  );

  const scheduleInitialAgendaNavigation = useCallback(
    (requestId: number): void => {
      const run = (): void => requestExactAgendaNavigation(requestId);
      if (typeof requestAnimationFrame === "function")
        requestAnimationFrame(run);
      else setTimeout(run, 0);
    },
    [requestExactAgendaNavigation],
  );

  const handleAgendaHeaderLayout = useCallback(
    (dayKey: string): void => {
      agendaProgressSequenceRef.current += 1;
      const pending = pendingAgendaNavigationRef.current;
      if (pending?.dayKey !== dayKey || pending.sectionIndex === null) return;
      if (
        pending.phase === "awaiting-list-progress" &&
        pending.nativeScrollSequence !== null &&
        agendaProgressSequenceRef.current > pending.nativeScrollSequence
      ) {
        requestExactAgendaNavigation(pending.requestId);
        return;
      }
      completeAgendaNavigationIfReady(pending.requestId);
    },
    [completeAgendaNavigationIfReady, requestExactAgendaNavigation],
  );

  const handleAgendaHeaderRef = useCallback(
    (dayKey: string, node: FocusableAgendaHeader | null): void => {
      agendaHeaderRefs.current[dayKey] = node;
      if (node === null) {
        readyAgendaHeadersRef.current.delete(dayKey);
        return;
      }
      readyAgendaHeadersRef.current.add(dayKey);
      const pending = pendingAgendaNavigationRef.current;
      if (pending?.dayKey === dayKey) {
        completeAgendaNavigationIfReady(pending.requestId);
      }
    },
    [completeAgendaNavigationIfReady],
  );

  const handleAgendaScrollFailure = useCallback(
    ({
      index,
      averageItemLength,
      highestMeasuredFrameIndex,
    }: AgendaScrollFailure): void => {
      const pending = pendingAgendaNavigationRef.current;
      if (
        pending === null ||
        pending.sectionIndex === null ||
        activeAgendaAttemptRef.current !== pending.requestId
      ) {
        return;
      }
      pending.exactAttemptFailed = true;
      pending.exactAttemptSucceeded = false;
      activeAgendaAttemptRef.current = null;

      const contentOffsetY = agendaContentOffsetRef.current;
      if (
        pending.lastFailure !== null &&
        highestMeasuredFrameIndex <=
          pending.lastFailure.highestMeasuredFrameIndex &&
        contentOffsetY === pending.lastFailure.contentOffsetY
      ) {
        pending.phase = "stalled";
        return;
      }
      pending.lastFailure = { highestMeasuredFrameIndex, contentOffsetY };
      if (pending.retryCount >= MAX_AGENDA_SCROLL_RETRIES) {
        pending.phase = "stalled";
        return;
      }

      pending.retryCount += 1;
      const responder = agendaRef.current?.getScrollResponder();
      if (responder === undefined) {
        pending.phase = "stalled";
        return;
      }
      pending.coarseOriginOffset = contentOffsetY;
      pending.nativeScrollSequence = null;
      pending.viewabilitySignatureAtCoarse = [...viewableAgendaDaysRef.current]
        .sort()
        .join("|");
      pending.phase = "awaiting-native-scroll";
      responder.scrollTo({
        animated: false,
        x: 0,
        y: Math.max(0, index * averageItemLength),
      });
    },
    [],
  );

  const handleAgendaScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      agendaProgressSequenceRef.current += 1;
      const nextOffset = event.nativeEvent.contentOffset.y;
      agendaContentOffsetRef.current = nextOffset;
      const pending = pendingAgendaNavigationRef.current;
      if (
        pending === null ||
        pending.phase !== "awaiting-native-scroll" ||
        pending.coarseOriginOffset === null ||
        nextOffset === pending.coarseOriginOffset
      ) {
        return;
      }
      pending.nativeScrollSequence = agendaProgressSequenceRef.current;
      pending.phase = "awaiting-list-progress";
    },
    [],
  );

  const handleAgendaViewableItemsChanged = useCallback(
    ({ viewableItems }: { viewableItems: ViewToken[] }): void => {
      agendaProgressSequenceRef.current += 1;
      const nextViewableDays = new Set<string>();
      for (const token of viewableItems) {
        if (token.isViewable === false) continue;
        const section = (token as ViewToken & { section?: AgendaSection })
          .section;
        if (section !== undefined) nextViewableDays.add(section.dayKey);
      }
      viewableAgendaDaysRef.current = nextViewableDays;

      const pending = pendingAgendaNavigationRef.current;
      if (pending === null) return;
      if (
        pending.phase === "awaiting-list-progress" &&
        pending.nativeScrollSequence !== null &&
        agendaProgressSequenceRef.current > pending.nativeScrollSequence &&
        [...nextViewableDays].sort().join("|") !==
          pending.viewabilitySignatureAtCoarse
      ) {
        requestExactAgendaNavigation(pending.requestId);
        return;
      }
      completeAgendaNavigationIfReady(pending.requestId);
    },
    [completeAgendaNavigationIfReady, requestExactAgendaNavigation],
  );

  useEffect(() => {
    const pending = pendingAgendaNavigationRef.current;
    if (pending === null) return;
    if (effectiveMode !== "agenda") {
      activeAgendaAttemptRef.current = null;
      pendingAgendaNavigationRef.current = null;
      return;
    }
    const sectionIndex = agendaSections.findIndex(
      (section) => section.dayKey === pending.dayKey,
    );
    if (sectionIndex < 0) {
      activeAgendaAttemptRef.current = null;
      pendingAgendaNavigationRef.current = null;
      return;
    }
    pending.sectionIndex = sectionIndex;
    scheduleInitialAgendaNavigation(pending.requestId);
  }, [
    agendaNavigationVersion,
    agendaSections,
    effectiveMode,
    scheduleInitialAgendaNavigation,
  ]);

  useEffect(() => {
    agendaMountedRef.current = true;
    return () => {
      agendaMountedRef.current = false;
      activeAgendaAttemptRef.current = null;
      pendingAgendaNavigationRef.current = null;
    };
  }, []);

  const periodLabel = formatCalendarPeriod(effectiveAnchor, effectiveMode);
  const selectedTableNames: string[] =
    selected === null || selected === undefined
      ? []
      : reservationTableIds(selected).flatMap((id) => {
          const name = tableNameById.get(id);
          return name === undefined ? [] : [name];
        });

  // R4J-N20 — the heading, toolbar, view switch and banners. Either fixed
  // above the scroll owner (default) or inside it (`chromeScrollsWithList`).
  const chrome = (
    <>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
        </View>
        {canMutate ? (
          <Button
            label="New"
            onPress={() => setCreateOpen(true)}
            variant="primary"
            size="sm"
            leadingIcon="plus"
            style={styles.newButtonTarget}
            testID="venue-reservations-new"
          />
        ) : null}
      </View>

      <ReservationCalendarToolbar
        isWideDesktop={isWideDesktop}
        mode={effectiveMode}
        periodLabel={periodLabel}
        selectedDayKey={effectiveSelectedDay}
        days={stripDays}
        scope={scope}
        scopeCounts={counts}
        onModeChange={setDesktopMode}
        onPrevious={() => movePeriod(-1)}
        onNext={() => movePeriod(1)}
        onToday={() => {
          beginAgendaNavigation(todayKey);
          setAnchorDate(todayKey);
          setSelectedDay(todayKey);
        }}
        onDaySelect={selectAgendaDay}
        onScopeChange={setScope}
      />

      <ReservationListTablesSwitch
        value={listView === "floor" && !floorOn ? "list" : listView}
        onChange={setListView}
        full={!isWideDesktop}
        showFloor={floorOn}
      />

      {timezoneDegraded ? (
        <View
          style={styles.warningBanner}
          accessibilityRole="alert"
          testID="reservation-calendar-timezone-warning"
        >
          <AlertTriangle size={18} color={color.warning} />
          <Text style={styles.warningText}>
            Venue timezone unavailable — showing UTC.
          </Text>
        </View>
      ) : null}

      {hasStaleData ? (
        <View style={styles.errorBanner} accessibilityRole="alert">
          <Text style={styles.errorBannerText}>
            Couldn&apos;t refresh. Showing the last update.
          </Text>
          <Button
            label="Retry"
            onPress={handleRetry}
            variant="secondary"
            size="md"
            loading={reservationsQuery.isFetching || retrying}
            testID="reservation-calendar-stale-retry"
          />
        </View>
      ) : null}
    </>
  );
  const scrollChrome = chromeScrollsWithList ? (
    <View style={styles.scrollChrome} testID="venue-reservations-scroll-chrome">
      {chrome}
    </View>
  ) : null;

  return (
    <View style={styles.host} testID={testID ?? "venue-reservations-module"}>
      {chromeScrollsWithList ? null : chrome}

      {listView === "floor" && floorOn ? (
        <ScrollView
          style={styles.scrollBody}
          contentContainerStyle={[
            styles.modeScrollContent,
            { paddingBottom: space[6] + scrollBottomPad },
          ]}
          showsVerticalScrollIndicator={false}
          testID="reservation-floor-scroll"
        >
          {scrollChrome}
          <React.Suspense fallback={<ActivityIndicator />}>
          <LazyVenueFloorLive
            brandId={brandId}
            venueId={venueId}
            dayKey={effectiveSelectedDay}
            isToday={effectiveSelectedDay === todayKey}
            timeZone={resolvedZone.timeZone}
            onOpenReservation={(id) => {
              const found = reservations.find((r) => r.id === id);
              if (found !== undefined) selectReservation(found);
            }}
            onRefusal={tellRefusal}
            onEditLayout={onEditFloor}
          />
          </React.Suspense>
        </ScrollView>
      ) : listView === "tables" && !showInitialSkeleton && !hasBlockingError ? (
        <ScrollView
          style={styles.scrollBody}
          contentContainerStyle={[
            styles.modeScrollContent,
            { paddingBottom: space[6] + scrollBottomPad },
          ]}
          showsVerticalScrollIndicator={false}
          testID="reservation-tables-scroll"
        >
          {scrollChrome}
          <ReservationTablesView
            zones={tableZones}
            minuteOfDay={effectiveTableMinute}
            onStepTime={(delta) =>
              setTableMinute(stepMinuteOfDay(effectiveTableMinute, delta))
            }
            timeZone={resolvedZone.timeZone}
            onSelect={selectReservation}
          />
        </ScrollView>
      ) : !showInitialSkeleton &&
      !hasBlockingError &&
      visible.length > 0 &&
      effectiveMode === "agenda" ? (
        <SectionList
          ref={agendaRef}
          sections={agendaSections}
          keyExtractor={(reservation) => reservation.id}
          stickySectionHeadersEnabled
          style={[styles.scrollBody, isWideDesktop ? styles.agendaWide : null]}
          contentContainerStyle={[
            styles.agendaContent,
            { paddingBottom: space[6] + scrollBottomPad },
          ]}
          testID="reservation-calendar-agenda"
          ListHeaderComponent={scrollChrome}
          renderSectionHeader={({ section }) => (
            <View
              ref={(node) => {
                handleAgendaHeaderRef(
                  section.dayKey,
                  node as unknown as FocusableAgendaHeader | null,
                );
              }}
              onLayout={() => handleAgendaHeaderLayout(section.dayKey)}
              accessible
              accessibilityRole="header"
              tabIndex={Platform.OS === "web" ? -1 : undefined}
              style={styles.dayHeader}
              testID={`reservation-agenda-header-${section.dayKey}`}
            >
              <Text style={styles.dayHeaderTitle}>
                {formatCalendarDay(section.dayKey, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </Text>
              <Text style={styles.dayHeaderCount}>
                {section.data.length} booking
                {section.data.length === 1 ? "" : "s"}
              </Text>
            </View>
          )}
          renderItem={({ item }) => (
            <ReservationCard
              reservation={item}
              tableDisplay={tableDisplayFor(item)}
              timeZone={resolvedZone.timeZone}
              onPress={selectReservation}
              entryRef={entryRefFor(item.id)}
            />
          )}
          renderSectionFooter={({ section }) =>
            section.data.length === 0 ? (
              <Text style={styles.dayEmpty}>
                No {SCOPE_COPY[scope]} on this day.
              </Text>
            ) : null
          }
          ItemSeparatorComponent={() => (
            <View style={styles.agendaRowSeparator} />
          )}
          SectionSeparatorComponent={() => (
            <View style={styles.agendaGroupSeparator} />
          )}
          onScroll={handleAgendaScroll}
          scrollEventThrottle={16}
          onViewableItemsChanged={handleAgendaViewableItemsChanged}
          onScrollToIndexFailed={handleAgendaScrollFailure}
        />
      ) : (
        <ScrollView
          style={styles.scrollBody}
          contentContainerStyle={[
            styles.modeScrollContent,
            { paddingBottom: space[6] + scrollBottomPad },
          ]}
          showsVerticalScrollIndicator={false}
          testID="reservation-calendar-mode-scroll"
        >
          {scrollChrome}
          {showInitialSkeleton ? (
            <CalendarSkeleton mode={effectiveMode} />
          ) : hasBlockingError ? (
            <GlassCard
              variant="base"
              style={styles.stateCard}
              contentStyle={styles.stateCardContent}
              testID="reservation-calendar-error"
            >
              <AlertTriangle size={28} color={color.danger} />
              <Text style={styles.stateTitle}>
                Couldn&apos;t load reservations.
              </Text>
              <Button
                label="Try again"
                onPress={handleRetry}
                variant="secondary"
                size="md"
                loading={reservationsQuery.isFetching || retrying}
                testID="reservation-calendar-error-retry"
              />
            </GlassCard>
          ) : visible.length === 0 ? (
            <VenueHubEmptyState
              icon="reservations"
              title={`No ${SCOPE_COPY[scope]} ${
                effectiveMode === "month" ? "this month" : "this week"
              }.`}
              body={`Try another date${canMutate ? " or add a reservation" : ""}.`}
              actionLabel={canMutate ? "New reservation" : undefined}
              onAction={canMutate ? () => setCreateOpen(true) : undefined}
              testID="reservation-calendar-empty"
              actionTestID="reservation-calendar-empty-add"
            />
          ) : effectiveMode === "week" ? (
            <ReservationWeekView
              days={range.days}
              grouped={grouped}
              todayKey={todayKey}
              timeZone={resolvedZone.timeZone}
              tableDisplayFor={tableDisplayFor}
              onSelect={selectReservation}
              entryRefFor={entryRefFor}
            />
          ) : effectiveMode === "month" ? (
            <ReservationMonthView
              days={range.days}
              grouped={grouped}
              todayKey={todayKey}
              timeZone={resolvedZone.timeZone}
              tableDisplayFor={tableDisplayFor}
              onSelect={selectReservation}
              onOverflow={selectOverflowDay}
              entryRefFor={entryRefFor}
            />
          ) : null}
        </ScrollView>
      )}

      <ReservationCreateSheet
        venueId={venueId}
        visible={createOpen}
        onClose={() => setCreateOpen(false)}
        brandId={brandId}
        onSave={handleSave}
        saving={create.isPending}
      />
      <ReservationDetailSheet
        visible={selected !== null}
        onClose={closeDetail}
        reservation={selected}
        tableNames={selectedTableNames}
        timeZone={resolvedZone.timeZone}
        onAction={handleAction}
        acting={selected !== null && sending.has(selected.id)}
        actionError={actionError}
      />
      {lateRefusals.length > 0 ? (
        <React.Suspense fallback={null}>
          <LazyToast
            visible
            kind="error"
            message={lateRefusals[0]}
            onDismiss={dismissLateRefusal}
            testID="venue-reservations-late-refusal"
          />
        </React.Suspense>
      ) : null}
    </View>
  );
}

function CalendarSkeleton({
  mode,
}: {
  mode: ReservationCalendarMode;
}): React.ReactElement {
  const rowCount = mode === "month" ? 12 : mode === "week" ? 7 : 4;
  return (
    <View style={styles.skeleton} accessibilityLabel="Loading reservations">
      <View style={styles.skeletonHeader} />
      {Array.from({ length: rowCount }, (_, index) => (
        <View key={index} style={styles.skeletonRow} />
      ))}
    </View>
  );
}

const warningFill =
  Platform.OS === "android" ? color.solidTint.warning : color.warningTint;
const errorFill =
  Platform.OS === "android" ? color.solidTint.error : color.errorTint;

const styles = StyleSheet.create({
  host: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: space[4],
    paddingTop: space[4],
    gap: space[4],
  },
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space[4],
  },
  headerText: {
    flex: 1,
    minWidth: 220,
    gap: 2,
  },
  title: {
    ...type.h1,
    color: color.text1,
  },
  newButtonTarget: {
    minHeight: reservationCalendarLayout.entryMinTarget,
    justifyContent: "center",
  },
  warningBanner: {
    minHeight: reservationCalendarLayout.entryMinTarget,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.warning,
    backgroundColor: warningFill,
  },
  warningText: {
    ...type.small,
    color: color.text1,
    flex: 1,
  },
  errorBanner: {
    minHeight: reservationCalendarLayout.entryMinTarget,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.danger,
    backgroundColor: errorFill,
  },
  errorBannerText: {
    ...type.small,
    color: color.text1,
    flex: 1,
    minWidth: 200,
  },
  stateCard: {
    width: "100%",
    alignSelf: "stretch",
  },
  stateCardContent: {
    maxWidth: 560,
    width: "100%",
    alignSelf: "center",
    alignItems: "center",
    gap: space[2],
  },
  stateTitle: {
    ...type.h1,
    color: color.text1,
    textAlign: "center",
  },
  // R4J-N20 — the chrome block inside the scroll owner keeps the host's
  // 16pt rhythm between its rows and before the list.
  scrollChrome: {
    gap: space[4],
    paddingBottom: space[4],
  },
  scrollBody: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    alignSelf: "flex-start",
  },
  agendaWide: {
    maxWidth: reservationCalendarLayout.agendaMaxWidth,
  },
  agendaContent: {
    flexGrow: 1,
  },
  modeScrollContent: {
    flexGrow: 1,
  },
  dayHeader: {
    minHeight: 36,
    paddingHorizontal: space[1],
    paddingVertical: space[2],
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    backgroundColor: materials.pane.solidFill,
  },
  dayHeaderTitle: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
  },
  dayHeaderCount: {
    ...type.caption,
    color: color.text2,
  },
  dayEmpty: {
    ...type.small,
    color: color.text2,
    paddingHorizontal: space[1],
  },
  agendaRowSeparator: {
    height: space[2],
  },
  agendaGroupSeparator: {
    height: space[6],
  },
  skeleton: {
    gap: space[2],
  },
  skeletonHeader: {
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
  },
  skeletonRow: {
    minHeight: reservationCalendarLayout.agendaRowMinHeight,
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
});

export default VenueReservationsModule;
