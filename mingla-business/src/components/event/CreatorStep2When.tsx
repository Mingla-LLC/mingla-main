/**
 * Wizard Step 2 — When (Cycle 4 expansion).
 *
 * 3-mode segmented control replaces the Cycle 3 "Repeats: Once"
 * placeholder per Constitution #8 (subtract before adding):
 *   - Single        → existing date/doors/ends body
 *   - Recurring     → first-occurrence date + doors/ends + preset + termination
 *   - Multi-date    → list builder (2..24 dates) + per-date overrides
 *
 * Timezone is always shared across modes (rendered once at the bottom).
 *
 * Per-date override editor lives in MultiDateOverrideSheet (also opened
 * from PreviewEventView's accordion per Q-5 user steering).
 *
 * No auto-snap on day-of-week mismatch (D-FOR-CYCLE4-5 user-revised) —
 * validator pushes `recurrence.dayMismatch`; user fixes manually.
 * issue #3315 narrows that: a repeat day the organiser has NOT chosen (the
 * "every Monday" seed, or one still matching the old first date) follows the
 * first date when it changes — see `followFirstDate`. A day they chose stays.
 *
 * Per Cycle 4 spec §3.5.
 */

import {
  deleteDateImpact,
  ticketsOnAllDates,
  ticketsOnCurrentDays,
  ticketsWithoutDay,
} from "../../utils/ticketDayScope";
import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper. Per SPEC §7.F.
import { ScrollView } from "../../wrappers/SmartScrollView";
import DateTimePicker, {
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";
import { useTurnoutFocusTarget } from "../intel/useTurnoutFocusTarget";

import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../constants/designSystem";
import {
  type DraftEvent,
  type MultiDateEntry,
  type MultiDateOverrides,
  type RecurrencePreset,
  type RecurrenceRule,
  type SetPos,
  type Weekday,
  type WhenMode,
} from "../../store/draftEventStore"
// issue #2160 — leaf module; see its header for why this is not the store.
const MultiDatePricingModeField = React.lazy(
  () => import("./MultiDatePricingModeField"),
);

import {
  draftMultiDatePricingMode,
  type MultiDatePricingMode,
} from "../../utils/multiDatePricingMode"

import { generateDraftId } from "../../utils/draftEventId";
import {
  followFirstDate,
  formatRecurrenceLabel,
  formatTermination,
  setPosOfIso,
  weekdayOfIso,
  type RecurrenceDayField,
} from "../../utils/recurrenceRule";
import {
  commaAfterWeekday,
  formatLongDate,
  formatShortDate,
  formatSingleDateLine,
  shownMultiDateIndex,
} from "../../utils/eventDateDisplay";
// ORCH-0877 — smart-infer helper for cross-midnight-aware draft commits +
// preview-line wrap visualization.
import { computeEndsAtUtcWithSmartInfer } from "../../utils/eventDateMath";
import {
  formatTimezoneOffset,
  getAllTimezones,
  timezoneCityName,
  timezoneMatchesQuery,
  whenStepTimezoneReference,
} from "../../utils/timezones";

import {
  EXPERIENCE_MIN_NOTICE_OPTIONS,
  EXPERIENCE_SPACING_OPTIONS,
  experienceMinNoticeLabel,
  experienceSpacingLabel,
} from "../../utils/experienceBookingSettings";

import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { dateDropNeedsAction, dateDropTicketNote } from "./dateDropTicketNote";
import { TurnoutForecastCard } from "../intel/TurnoutForecastCard";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/Input";
import { Sheet } from "../ui/Sheet";
// issue #1027 Thread B — the ONE shared visible-native-input for web date/time.
import { DateField } from "../ui/DateField";
import { TimeField } from "../ui/TimeField";
import { WebDateTimeInput } from "../ui/WebDateTimeInput";

import { CreatorStep2WhenRepeatPickerSheet } from "./CreatorStep2WhenRepeatPickerSheet";
import {
  MultiDateOverrideSheet,
  type MultiDateOverrideSavePatch,
} from "./MultiDateOverrideSheet";
import { errorForKey, type StepBodyProps } from "./types";

type PickerMode = "date" | "doorsOpen" | "endsAt" | "untilDate" | null;

// ---- Date/time helpers (component-local, simple) --------------------

// Thin wrapper around the I-14 helper that adds the "Pick a date"
// placeholder path. ISO formatting itself goes through the helper —
// no local duplication.
const formatDateRowLabel = (iso: string | null): string =>
  iso === null ? "Pick a date" : formatLongDate(iso);

const isoFromDate = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const hhmmFromDate = (d: Date): string => {
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
};

const dateFromIso = (iso: string | null): Date => {
  if (iso === null) return new Date();
  const parts = iso.split("-");
  if (parts.length !== 3) return new Date();
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
};

const isDateToday = (iso: string): boolean => {
  const parts = iso.split("-");
  if (parts.length !== 3) return false;
  const target = new Date(
    Number(parts[0]),
    Number(parts[1]) - 1,
    Number(parts[2]),
  );
  const now = new Date();
  return (
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate()
  );
};

const dateFromHhmm = (hhmm: string | null, fallback: string): Date => {
  const d = new Date();
  const src = hhmm ?? fallback;
  const parts = src.split(":");
  d.setHours(Number(parts[0]) || 0, Number(parts[1]) || 0, 0, 0);
  return d;
};

const sortMultiDates = (entries: MultiDateEntry[]): MultiDateEntry[] => {
  return [...entries].sort((a, b) => {
    const aKey = `${a.date}T${a.startTime}`;
    const bKey = `${b.date}T${b.startTime}`;
    return aKey.localeCompare(bKey);
  });
};

const blankOverrides: MultiDateOverrides = {
  title: null,
  description: null,
  venueName: null,
  address: null,
  onlineUrl: null,
};

// issue #1027 Thread B — the old hidden 1x1 opacity-0 pointer-events-none
// <input> + imperative browser-picker bridge (and its per-mode refs) are
// DELETED. Web now renders a real, visible, hit-testable <input> via the shared
// WebDateTimeInput, in place of the Pressable, so the browser opens its own
// picker anchored at the row and dismisses normally (I-PROPOSED-1027-
// WEB-NATIVE-DATE-INPUT). iOS/Android keep the DateTimePicker Sheet/dialog flow.

// Cycle 17d Stage 2 §F.2 — PRESET_OPTS / WEEKDAY_OPTS / SETPOS_OPTS moved
// to ./CreatorStep2WhenRepeatPickerSheet.tsx along with the picker sheet JSX.

// ---- Main component -------------------------------------------------

/**
 * #4420 (round-3 item 12) — time zones never show as slugs. "America/New_York"
 * reads "New York"; the zone id stays the stored value and stays searchable.
 * Kept as an export for existing callers; the shared helper owns the rule.
 */
export const timezoneDisplayName = timezoneCityName;

/**
 * issue #3281 (one-day-left events) — "Sun, 20 Dec", the day as the
 * "Make this a one-day event?" sheet and its toast name it.
 */
export const oneDayLabel = (isoDate: string): string =>
  commaAfterWeekday(formatShortDate(isoDate));

// issue #3281 — read out on a cancelled date's locked edit and remove buttons.
const CANCELLED_DATE_HINT = "This date is cancelled and can't be changed.";

export const CreatorStep2When: React.FC<StepBodyProps> = ({
  showMultiDatePricingMode = false,
  multiDatePricingModeLocked = false,
  draft,
  updateDraft,
  errors,
  showErrors,
  onShowToast,
  // META-ORCH-1059 — experience wizard opts in to the open-ended "Never ends"
  // recurrence option; events leave it false (bounded end required).
  allowNeverEnds = false,
  // issue #3281 Round 1 — experience wizard swaps event-flavoured copy.
  offeringNoun = "event",
  // ORCH-1150 — RSVP wizard locks single-date: hide the mode tabs + render only
  // the single-date body. Default false; event wizard is byte-identical.
  lockSingleDate = false,
  // issue #3281 Round 3 — experience-only booking spacing + minimum notice.
  experienceBooking,
  // issue #3281 (bundle 2) — published edit: who holds tickets, and whether
  // the dates could be read at all.
  editMode,
  datesUnverified = false,
  onRetryDates,
  datesRetrying = false,
  datesRetryFailed = false,
}) => {
  const ticketHolders = editMode?.ticketHolders;
  const noun = offeringNoun === "experience" ? "experience" : "event";
  const opensLabel = offeringNoun === "experience" ? "Opens" : "Doors open";
  const intelDateHighlight = useTurnoutFocusTarget("date");
  // ---- Picker state (date + time + termination-until) ----
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [tempPickerValue, setTempPickerValue] = useState<Date | null>(null);

  // issue #1027 Thread B — web hidden-input refs DELETED. Web rows now render a
  // visible WebDateTimeInput directly (no ref, no imperative picker trigger).

  // ---- Sheet visibilities ----
  const [tzSheetVisible, setTzSheetVisible] = useState<boolean>(false);
  const [tzSearchQuery, setTzSearchQuery] = useState<string>("");
  const [presetSheetVisible, setPresetSheetVisible] = useState<boolean>(false);
  const [terminationSheetVisible, setTerminationSheetVisible] =
    useState<boolean>(false);
  const [addDateSheetVisible, setAddDateSheetVisible] =
    useState<boolean>(false);
  const [overrideSheetEntryId, setOverrideSheetEntryId] = useState<
    string | null
  >(null);

  // ---- AddDateSheet local state ----
  const [addDateValue, setAddDateValue] = useState<string | null>(null);
  const [addDateStartTime, setAddDateStartTime] = useState<string>("21:00");
  const [addDateEndTime, setAddDateEndTime] = useState<string>("03:00");
  const [addDateError, setAddDateError] = useState<string | null>(null);
  const [addDatePickerMode, setAddDatePickerMode] = useState<
    "date" | "start" | "end" | null
  >(null);
  const [addDateTempValue, setAddDateTempValue] = useState<Date | null>(null);

  // ---- Mode-switch confirm ----
  const [pendingMode, setPendingMode] = useState<WhenMode | null>(null);
  // issue #3281 — a switch refused because every date is cancelled.
  const [refusedMode, setRefusedMode] = useState<WhenMode | null>(null);

  // issue #3315 — repeat-day fields the organiser picked THIS session. A field
  // in here is never moved when the first date changes. A ref, not state: it
  // is read only at commit time and must not re-render the step.
  const explicitRepeatDays = useRef<Set<RecurrenceDayField>>(new Set());

  // ---- Multi-date row delete confirm ----
  const [pendingDeleteEntryId, setPendingDeleteEntryId] = useState<
    string | null
  >(null);

  // ---- Errors ----
  const dateError = showErrors ? errorForKey(errors, "date") : undefined;
  const doorsError = showErrors ? errorForKey(errors, "doorsOpen") : undefined;
  const endsError = showErrors ? errorForKey(errors, "endsAt") : undefined;
  const recurrenceError = showErrors
    ? errorForKey(errors, "recurrence")
    : undefined;
  const recurrenceByDayError = showErrors
    ? errorForKey(errors, "recurrence.byDay")
    : undefined;
  const recurrenceByMonthDayError = showErrors
    ? errorForKey(errors, "recurrence.byMonthDay")
    : undefined;
  const recurrenceBySetPosError = showErrors
    ? errorForKey(errors, "recurrence.bySetPos")
    : undefined;
  const recurrenceCountError = showErrors
    ? errorForKey(errors, "recurrence.count")
    : undefined;
  const recurrenceUntilError = showErrors
    ? errorForKey(errors, "recurrence.until")
    : undefined;
  const dayMismatchError = showErrors
    ? errorForKey(errors, "recurrence.dayMismatch")
    : undefined;
  const multiMinError = showErrors
    ? errorForKey(errors, "multiDates.minCount")
    : undefined;
  const multiMaxError = showErrors
    ? errorForKey(errors, "multiDates.maxCount")
    : undefined;

  // ---- Timezone list ----
  // On native there is no Intl.supportedValuesOf, so the list is every IANA
  // zone checked against the runtime (tens of ms on Hermes). Build it the first
  // time the sheet opens — not on every Step 2 mount — and keep it after, so
  // closing the sheet never flashes the empty state.
  const [tzListWanted, setTzListWanted] = useState<boolean>(false);
  const allTimezones = useMemo<string[]>(
    () => (tzListWanted ? getAllTimezones() : []),
    [tzListWanted],
  );
  const filteredTimezones = useMemo<string[]>(() => {
    const q = tzSearchQuery.trim().toLowerCase();
    if (q.length === 0) return allTimezones;
    return allTimezones.filter((tz) => timezoneMatchesQuery(tz, q));
  }, [allTimezones, tzSearchQuery]);
  // Offsets are seasonal: a 6 Nov New York event is GMT-5 even while it is set
  // up in September (GMT-4), so label at the event's own first start, not
  // today. Memoised on the plain date/time strings so an unrelated draft edit
  // recomputes nothing.
  const tzReference = whenStepTimezoneReference(draft, lockSingleDate);
  const tzRefDate = tzReference?.localDate ?? null;
  const tzRefTime = tzReference?.localTime ?? null;
  const tzLabel = useMemo<string>(
    () => {
      const offset = formatTimezoneOffset(
        draft.timezone,
        tzRefDate === null
          ? new Date()
          : { localDate: tzRefDate, localTime: tzRefTime },
      );
      const name = timezoneDisplayName(draft.timezone);
      return offset.length > 0 ? `${name} (${offset})` : name;
    },
    [draft.timezone, tzRefDate, tzRefTime],
  );
  const tzOffsets = useMemo<ReadonlyMap<string, string>>(() => {
    const at =
      tzRefDate === null
        ? new Date()
        : { localDate: tzRefDate, localTime: tzRefTime };
    return new Map(
      allTimezones.map((tz): [string, string] => [
        tz,
        formatTimezoneOffset(tz, at),
      ]),
    );
  }, [allTimezones, tzRefDate, tzRefTime]);

  // ---- Picker handlers ----

  const commitPickerValue = useCallback(
    (mode: PickerMode, d: Date): void => {
      // ORCH-0877 — every commit of date / doorsOpen / endsAt recomputes the
      // smart-inferred UTC end-instant so the draft carries cross-midnight
      // awareness through publish (consumed by liveEventConverter and the
      // server publish RPC which apply the SAME midnight-wrap logic).
      if (mode === "date") {
        const newDate = isoFromDate(d);
        const patch: Partial<DraftEvent> = {
          date: newDate,
          endsAtUtc: computeEndsAtUtcWithSmartInfer(
            newDate,
            draft.doorsOpen,
            draft.endsAt,
            draft.timezone,
          ),
        };
        // issue #3315 — every first-date commit (iOS sheet, Android dialog,
        // web input) lands here, so a repeat day that is still following the
        // date moves with it instead of staying on the "every Monday" seed.
        if (draft.whenMode === "recurring" && draft.recurrenceRule !== null) {
          const followed = followFirstDate(
            draft.recurrenceRule,
            draft.date,
            newDate,
            explicitRepeatDays.current,
          );
          if (followed !== draft.recurrenceRule) patch.recurrenceRule = followed;
        }
        updateDraft(patch);
      } else if (mode === "doorsOpen") {
        const newDoors = hhmmFromDate(d);
        updateDraft({
          doorsOpen: newDoors,
          endsAtUtc: computeEndsAtUtcWithSmartInfer(
            draft.date,
            newDoors,
            draft.endsAt,
            draft.timezone,
          ),
        });
      } else if (mode === "endsAt") {
        const newEnds = hhmmFromDate(d);
        updateDraft({
          endsAt: newEnds,
          endsAtUtc: computeEndsAtUtcWithSmartInfer(
            draft.date,
            draft.doorsOpen,
            newEnds,
            draft.timezone,
          ),
        });
      } else if (mode === "untilDate" && draft.recurrenceRule !== null) {
        updateDraft({
          recurrenceRule: {
            ...draft.recurrenceRule,
            termination: { kind: "until", until: isoFromDate(d) },
          },
        });
      }
    },
    [
      updateDraft,
      draft.recurrenceRule,
      draft.whenMode,
      draft.date,
      draft.doorsOpen,
      draft.endsAt,
      draft.timezone,
    ],
  );

  // issue #1027 Thread B — this handler is now NATIVE-ONLY (iOS Sheet + Android
  // dialog). Web rows render a visible WebDateTimeInput that commits via its own
  // onChange; they never call handleOpenPicker.
  const handleOpenPicker = useCallback(
    (mode: PickerMode): void => {
      // Native (iOS/Android): existing Sheet+spinner / dialog flow.
      let initial: Date;
      if (mode === "date") initial = dateFromIso(draft.date);
      else if (mode === "doorsOpen")
        initial = dateFromHhmm(draft.doorsOpen, "21:00");
      else if (mode === "endsAt") initial = dateFromHhmm(draft.endsAt, "03:00");
      else if (mode === "untilDate") {
        const untilIso =
          draft.recurrenceRule?.termination.kind === "until"
            ? draft.recurrenceRule.termination.until
            : null;
        initial = untilIso !== null ? dateFromIso(untilIso) : new Date();
      } else initial = new Date();
      setTempPickerValue(initial);
      setPickerMode(mode);
    },
    [draft.date, draft.doorsOpen, draft.endsAt, draft.recurrenceRule],
  );

  const handlePickerChange = useCallback(
    (event: DateTimePickerEvent, selected?: Date): void => {
      if (Platform.OS === "android") {
        setPickerMode(null);
        if (event.type === "dismissed" || selected === undefined) return;
        commitPickerValue(pickerMode, selected);
        return;
      }
      if (selected !== undefined) {
        setTempPickerValue(selected);
      }
    },
    [pickerMode, commitPickerValue],
  );

  const handleClosePicker = useCallback((): void => {
    // Done button commits the Sheet's temp value on iOS + Web (both use
    // a Sheet wrap with explicit Done). Android commits per-tap inline
    // and never reaches this handler with a pending temp value.
    if (
      Platform.OS !== "android" &&
      tempPickerValue !== null &&
      pickerMode !== null
    ) {
      commitPickerValue(pickerMode, tempPickerValue);
    }
    setPickerMode(null);
    setTempPickerValue(null);
  }, [pickerMode, tempPickerValue, commitPickerValue]);

  const pickerMinimumDate = useMemo<Date | undefined>(() => {
    if (pickerMode === null) return undefined;
    if (pickerMode === "date") return new Date();
    if (pickerMode === "untilDate") {
      // until must be > first occurrence
      if (draft.date !== null) {
        const firstDay = dateFromIso(draft.date);
        firstDay.setDate(firstDay.getDate() + 1);
        return firstDay;
      }
      return new Date();
    }
    if (pickerMode === "doorsOpen") {
      if (draft.date !== null && isDateToday(draft.date)) return new Date();
      return undefined;
    }
    // ORCH-0877 — endsAt picker accepts any HH:MM. Smart-infer at commit
    // boundary detects cross-midnight (endsAt <= doorsOpen → wrap to next
    // day) and stamps the draft's endsAtUtc accordingly. The wizard preview
    // line above the duration label renders the resulting cross-midnight
    // string so the operator visually confirms before publishing.
    return undefined;
  }, [pickerMode, draft.date, draft.doorsOpen]);

  const durationLabel = useMemo<string | null>(() => {
    if (draft.doorsOpen === null || draft.endsAt === null) return null;
    const dParts = draft.doorsOpen.split(":");
    const eParts = draft.endsAt.split(":");
    const dMins = (Number(dParts[0]) || 0) * 60 + (Number(dParts[1]) || 0);
    const eMins = (Number(eParts[0]) || 0) * 60 + (Number(eParts[1]) || 0);
    let mins = eMins - dMins;
    if (mins <= 0) mins += 24 * 60;
    if (mins === 0) return null;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h === 0) return `${m}m ${noun}`;
    if (m === 0) {
      return offeringNoun === "experience" ? `Open ${h} hours` : `${h}h ${noun}`;
    }
    return offeringNoun === "experience"
      ? `Open ${h}h ${m}m`
      : `${h}h ${m}m ${noun}`;
  }, [draft.doorsOpen, draft.endsAt, noun, offeringNoun]);

  // ORCH-0877 — wizard preview line above the duration label. Renders the
  // canonical formatter output ("Sat 18 May · 10 PM – Sun 19 May · 2 AM" on
  // cross-midnight; "Sat 18 May · 10 PM – 11 PM" same-day) so the operator
  // visually confirms the wrap before publish. Null when any input missing.
  const eventTimeRangeLabel = useMemo<string | null>(() => {
    if (
      draft.date === null ||
      draft.doorsOpen === null ||
      draft.endsAt === null
    ) {
      return null;
    }
    return formatSingleDateLine(
      draft.date,
      draft.doorsOpen,
      draft.endsAt,
      // Pass null for the UTC fields here — wizard preview uses the
      // smart-infer fallback in formatSingleDateLine. The persisted
      // endsAtUtc lives on the draft but doesn't carry the start UTC
      // counterpart, so we let the formatter recompute via time-of-day
      // comparison for visual rendering.
      null,
      null,
      draft.timezone,
    );
  }, [draft.date, draft.doorsOpen, draft.endsAt, draft.timezone]);

  // ---- Mode switching ----
  // applyModeSwitch is the SINGLE entry point that touches whenMode.
  // Never set whenMode directly elsewhere — confirm-on-loss + data
  // preservation logic lives only here.

  const applyModeSwitch = useCallback(
    // issue #3281 — `keep` is the date a multi-date event keeps when it
    // becomes single (removing the second-to-last date); default date 1.
    (from: WhenMode, to: WhenMode, keep?: MultiDateEntry): void => {
      if (from === to) return;

      const patch: Partial<DraftEvent> = { whenMode: to };
      // issue #3315 — a freshly seeded rule has no organiser-picked days yet.
      if (to === "recurring") explicitRepeatDays.current.clear();

      if (from === "single" && to === "recurring") {
        const dow: Weekday =
          draft.date !== null ? weekdayOfIso(draft.date) : "MO";
        patch.recurrenceRule = {
          preset: "weekly",
          byDay: dow,
          termination: { kind: "count", count: 4 },
        };
        patch.multiDates = null;
      } else if (from === "single" && to === "multi_date") {
        if (draft.date !== null) {
          patch.multiDates = [
            {
              id: generateDraftId(),
              date: draft.date,
              startTime: draft.doorsOpen ?? "21:00",
              endTime: draft.endsAt ?? "03:00",
              overrides: { ...blankOverrides },
            },
          ];
        } else {
          patch.multiDates = [];
        }
        patch.recurrenceRule = null;
      } else if (from === "recurring" && to === "single") {
        patch.recurrenceRule = null;
        patch.multiDates = null;
      } else if (from === "recurring" && to === "multi_date") {
        if (draft.date !== null) {
          patch.multiDates = [
            {
              id: generateDraftId(),
              date: draft.date,
              startTime: draft.doorsOpen ?? "21:00",
              endTime: draft.endsAt ?? "03:00",
              overrides: { ...blankOverrides },
            },
          ];
        } else {
          patch.multiDates = [];
        }
        patch.recurrenceRule = null;
      } else if (from === "multi_date" && to === "single") {
        // issue #3281 — never a cancelled date.
        const first = keep ?? draft.multiDates?.[shownMultiDateIndex(draft.multiDates ?? [])];
        if (first !== undefined) {
          patch.date = first.date;
          patch.doorsOpen = first.startTime;
          patch.endsAt = first.endTime;
        }
        patch.recurrenceRule = null;
        patch.multiDates = null;
      } else if (from === "multi_date" && to === "recurring") {
        const first = draft.multiDates?.[shownMultiDateIndex(draft.multiDates ?? [])];
        if (first !== undefined) {
          patch.date = first.date;
          patch.doorsOpen = first.startTime;
          patch.endsAt = first.endTime;
          const dow: Weekday = weekdayOfIso(first.date);
          patch.recurrenceRule = {
            preset: "weekly",
            byDay: dow,
            termination: { kind: "count", count: 4 },
          };
        } else {
          patch.recurrenceRule = {
            preset: "weekly",
            byDay: "MO",
            termination: { kind: "count", count: 4 },
          };
        }
        patch.multiDates = null;
      }
      // issue #3281 — new dates get new ids, so a list keeps only what survives.
      if (to === "multi_date") {
        patch.tickets = ticketsOnCurrentDays(draft.tickets, patch.multiDates ?? []);
      } else if (from === "multi_date") {
        patch.tickets = ticketsOnAllDates(draft.tickets);
      }
      updateDraft(patch);
    },
    [draft, updateDraft],
  );

  const handleModeSwitch = useCallback(
    (target: WhenMode): void => {
      if (target === draft.whenMode) return;

      // issue #3281 — with every date cancelled there is no date to keep, and
      // a cancelled one must never become the event's date.
      const dates = draft.multiDates ?? [];
      if (
        draft.whenMode === "multi_date" &&
        (target === "single" || target === "recurring") &&
        dates.length > 0 &&
        dates.every((e) => e.cancelled === true)
      ) {
        setRefusedMode(target);
        return;
      }

      const isLossy =
        draft.whenMode === "multi_date" &&
        (draft.multiDates?.length ?? 0) > 1 &&
        (target === "single" || target === "recurring");

      if (isLossy) {
        setPendingMode(target);
        return;
      }
      applyModeSwitch(draft.whenMode, target);
    },
    [draft, applyModeSwitch],
  );

  // ---- Recurrence handlers ----

  const handleSelectPreset = useCallback(
    (preset: RecurrencePreset): void => {
      const current = draft.recurrenceRule;
      // Default sensible params per preset
      let byDay: Weekday | undefined =
        current?.byDay ??
        (draft.date !== null ? weekdayOfIso(draft.date) : "MO");
      let byMonthDay: number | undefined = current?.byMonthDay;
      let bySetPos: SetPos | undefined = current?.bySetPos;
      if (preset === "monthly_dom") {
        byDay = undefined;
        byMonthDay =
          byMonthDay ?? Math.min(28, dateFromIso(draft.date).getDate());
        bySetPos = undefined;
      } else if (preset === "monthly_dow") {
        // issue #3315 — seed the week the first date falls in, not always the 1st.
        bySetPos =
          bySetPos ?? (draft.date !== null ? setPosOfIso(draft.date) : 1);
        byMonthDay = undefined;
      } else if (preset === "daily") {
        byDay = undefined;
        byMonthDay = undefined;
        bySetPos = undefined;
      } else {
        byMonthDay = undefined;
        bySetPos = undefined;
      }
      updateDraft({
        recurrenceRule: {
          preset,
          byDay,
          byMonthDay,
          bySetPos,
          termination: current?.termination ?? { kind: "count", count: 4 },
        },
      });
    },
    [draft.recurrenceRule, draft.date, updateDraft],
  );

  const handleSelectByDay = useCallback(
    (w: Weekday): void => {
      if (draft.recurrenceRule === null) return;
      explicitRepeatDays.current.add("byDay");
      updateDraft({
        recurrenceRule: { ...draft.recurrenceRule, byDay: w },
      });
    },
    [draft.recurrenceRule, updateDraft],
  );

  const handleSelectByMonthDay = useCallback(
    (n: number): void => {
      if (draft.recurrenceRule === null) return;
      explicitRepeatDays.current.add("byMonthDay");
      updateDraft({
        recurrenceRule: { ...draft.recurrenceRule, byMonthDay: n },
      });
    },
    [draft.recurrenceRule, updateDraft],
  );

  const handleSelectBySetPos = useCallback(
    (p: SetPos): void => {
      if (draft.recurrenceRule === null) return;
      explicitRepeatDays.current.add("bySetPos");
      updateDraft({
        recurrenceRule: { ...draft.recurrenceRule, bySetPos: p },
      });
    },
    [draft.recurrenceRule, updateDraft],
  );

  const handleSetCount = useCallback(
    (n: number): void => {
      if (draft.recurrenceRule === null) return;
      updateDraft({
        recurrenceRule: {
          ...draft.recurrenceRule,
          termination: { kind: "count", count: n },
        },
      });
    },
    [draft.recurrenceRule, updateDraft],
  );

  const handleTerminationKindToggle = useCallback(
    (kind: "count" | "until" | "never"): void => {
      if (draft.recurrenceRule === null) return;
      if (draft.recurrenceRule.termination.kind === kind) return;
      const next: RecurrenceRule = { ...draft.recurrenceRule };
      if (kind === "count") {
        next.termination = { kind: "count", count: 4 };
      } else if (kind === "never") {
        // META-ORCH-1059 — open-ended recurrence (no count, no until).
        next.termination = { kind: "never" };
      } else {
        // Default until = first occurrence + 30 days
        const start =
          draft.date !== null ? dateFromIso(draft.date) : new Date();
        const until = new Date(start);
        until.setDate(until.getDate() + 30);
        next.termination = { kind: "until", until: isoFromDate(until) };
      }
      updateDraft({ recurrenceRule: next });
    },
    [draft.recurrenceRule, draft.date, updateDraft],
  );

  // ---- Multi-date handlers ----

  const handleOpenAddDateSheet = useCallback((): void => {
    // Default start/end = the first live row's (#3281: never a cancelled
    // one's), or sensible fallback
    const first = draft.multiDates?.find((e) => e.cancelled !== true);
    setAddDateValue(null);
    setAddDateStartTime(first?.startTime ?? draft.doorsOpen ?? "21:00");
    setAddDateEndTime(first?.endTime ?? draft.endsAt ?? "03:00");
    setAddDateError(null);
    setAddDateSheetVisible(true);
  }, [draft.multiDates, draft.doorsOpen, draft.endsAt]);

  const handleConfirmAddDate = useCallback((): void => {
    if (addDateValue === null) {
      setAddDateError("Pick a date.");
      return;
    }
    // No past dates
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (dateFromIso(addDateValue) < today) {
      setAddDateError("Can't add past dates.");
      return;
    }
    // No duplicate date+startTime
    const existing = draft.multiDates ?? [];
    const dupKey = `${addDateValue}T${addDateStartTime}`;
    if (existing.some((e) => `${e.date}T${e.startTime}` === dupKey)) {
      setAddDateError("Already added that date+time.");
      return;
    }
    if (existing.length >= 24) {
      setAddDateError("Maximum is 24 dates.");
      return;
    }
    const newEntry: MultiDateEntry = {
      id: generateDraftId(),
      date: addDateValue,
      startTime: addDateStartTime,
      endTime: addDateEndTime,
      overrides: { ...blankOverrides },
    };
    updateDraft({
      multiDates: sortMultiDates([...existing, newEntry]),
    });
    setAddDateSheetVisible(false);
  }, [
    addDateValue,
    addDateStartTime,
    addDateEndTime,
    draft.multiDates,
    updateDraft,
  ]);

  // issue #3281 (one-day-left events) — removing one of the last two dates
  // asks "Make this a one-day event?" instead of refusing.
  const [oneDayPrompt, setOneDayPrompt] = useState<{
    removed: MultiDateEntry;
    keep: MultiDateEntry;
  } | null>(null);

  const requestDeleteMultiDate = useCallback(
    (entryId: string): void => {
      const existing = draft.multiDates ?? [];
      const removed = existing.find((e) => e.id === entryId);
      // issue #3281 — a cancelled date is locked, and is never the one kept.
      if (removed?.cancelled === true) return;
      const keep = existing.find((e) => e.id !== entryId && e.cancelled !== true);
      if (existing.length === 2 && removed !== undefined && keep !== undefined) {
        setOneDayPrompt({ removed, keep });
        return;
      }
      setPendingDeleteEntryId(entryId);
    },
    [draft.multiDates],
  );

  const handleKeepOneDay = useCallback((): void => {
    if (oneDayPrompt === null) return;
    const { keep } = oneDayPrompt;
    applyModeSwitch("multi_date", "single", keep);
    setOneDayPrompt(null);
    onShowToast(`Now a one-day ${noun} on ${oneDayLabel(keep.date)}. Save to publish.`);
  }, [applyModeSwitch, noun, onShowToast, oneDayPrompt]);

  const handleDeleteMultiDate = useCallback(
    (entryId: string): void => {
      const existing = draft.multiDates ?? [];
      if (existing.length <= 2) {
        // Will be caught by toast in dispatch — orchestrator UX
        // requires we show a clear message to the user.
        setPendingDeleteEntryId(null);
        return;
      }
      updateDraft({
        multiDates: existing.filter((e) => e.id !== entryId),
        // issue #3281 — a deleted date leaves every ticket's list.
        tickets: ticketsWithoutDay(draft.tickets, entryId),
      });
      setPendingDeleteEntryId(null);
    },
    [draft.multiDates, draft.tickets, updateDraft],
  );

  const handleSaveOverride = useCallback(
    (patch: MultiDateOverrideSavePatch): void => {
      if (overrideSheetEntryId === null) return;
      const existing = draft.multiDates ?? [];
      // Auto-sort after the patch — startTime change can re-order rows.
      const next = existing.map((e) =>
        e.id === overrideSheetEntryId
          ? {
              ...e,
              startTime: patch.startTime,
              endTime: patch.endTime,
              overrides: patch.overrides,
            }
          : e,
      );
      updateDraft({ multiDates: sortMultiDates(next) });
      setOverrideSheetEntryId(null);
    },
    [overrideSheetEntryId, draft.multiDates, updateDraft],
  );

  // ---- AddDateSheet picker handlers (separate from main pickers) ----

  // issue #1027 Thread B — NATIVE-ONLY (iOS Sheet + Android dialog). The
  // AddDateSheet web rows render visible WebDateTimeInputs that commit via their
  // own onChange; they never call handleAddDateOpenPicker.
  const handleAddDateOpenPicker = useCallback(
    (mode: "date" | "start" | "end"): void => {
      // Native: existing Sheet/dialog flow.
      let initial: Date;
      if (mode === "date") {
        initial =
          addDateValue !== null ? dateFromIso(addDateValue) : new Date();
      } else if (mode === "start") {
        initial = dateFromHhmm(addDateStartTime, "21:00");
      } else {
        initial = dateFromHhmm(addDateEndTime, "03:00");
      }
      setAddDateTempValue(initial);
      setAddDatePickerMode(mode);
    },
    [addDateValue, addDateStartTime, addDateEndTime],
  );

  const handleAddDatePickerChange = useCallback(
    (event: DateTimePickerEvent, selected?: Date): void => {
      if (Platform.OS === "android") {
        const mode = addDatePickerMode;
        setAddDatePickerMode(null);
        if (event.type === "dismissed" || selected === undefined) return;
        if (mode === "date") setAddDateValue(isoFromDate(selected));
        else if (mode === "start") setAddDateStartTime(hhmmFromDate(selected));
        else if (mode === "end") setAddDateEndTime(hhmmFromDate(selected));
        return;
      }
      if (selected !== undefined) setAddDateTempValue(selected);
    },
    [addDatePickerMode],
  );

  const handleAddDateClosePicker = useCallback((): void => {
    // iOS + Web both Done-commit; Android commits inline via per-change.
    if (
      Platform.OS !== "android" &&
      addDateTempValue !== null &&
      addDatePickerMode !== null
    ) {
      if (addDatePickerMode === "date") {
        setAddDateValue(isoFromDate(addDateTempValue));
      } else if (addDatePickerMode === "start") {
        setAddDateStartTime(hhmmFromDate(addDateTempValue));
      } else if (addDatePickerMode === "end") {
        setAddDateEndTime(hhmmFromDate(addDateTempValue));
      }
    }
    setAddDatePickerMode(null);
    setAddDateTempValue(null);
  }, [addDatePickerMode, addDateTempValue]);

  // ---- Resolve override sheet's entry ----

  // issue #3281 — a cancelled date never opens the sheet.
  const openOverrideSheet = useCallback(
    (entryId: string): void => {
      const entry = (draft.multiDates ?? []).find((e) => e.id === entryId);
      if (entry === undefined || entry.cancelled === true) return;
      setOverrideSheetEntryId(entryId);
    },
    [draft.multiDates],
  );
  const overrideEntry: MultiDateEntry | null =
    overrideSheetEntryId === null
      ? null
      : ((draft.multiDates ?? []).find((e) => e.id === overrideSheetEntryId) ??
        null);
  const overrideEntryIndex: number =
    overrideSheetEntryId === null
      ? 0
      : (draft.multiDates ?? []).findIndex(
          (e) => e.id === overrideSheetEntryId,
        );

  // ---- Date Pressable label per mode ----
  const dateRowLabel =
    draft.whenMode === "recurring" ? "First occurrence" : "Date";

  // ---- Render ----

  // issue #3281 (bundle 2) — the published event's dates could not be read, so
  // the list here would be the published copy, which cannot tell a cancelled
  // night from a live one. Nothing date-shaped is offered until a read works.
  if (datesUnverified && draft.whenMode === "multi_date") {
    return (
      <View style={styles.unverified} testID="issue-3281-dates-unverified">
        <Text style={styles.unverifiedTitle}>{`We couldn't load this ${noun}'s dates`}</Text>
        <Text style={styles.unverifiedBody}>
          {Platform.OS === "web"
            ? "They can't be changed until they load. Try again, or reload the page if this keeps happening."
            : "They can't be changed until they load. Try again in a moment."}
        </Text>
        {datesRetryFailed && !datesRetrying ? (
          <Text style={styles.unverifiedBody} testID="issue-3281-dates-retry-failed">
            Still couldn't load them.
          </Text>
        ) : null}
        {onRetryDates !== undefined ? (
          <Button
            label="Try again"
            variant="secondary"
            size="md"
            onPress={onRetryDates}
            loading={datesRetrying}
            disabled={datesRetrying}
            testID="issue-3281-dates-retry"
          />
        ) : null}
      </View>
    );
  }

  return (
    <View
      style={
        intelDateHighlight
          ? {
              borderColor: color.lineStrong,
              borderWidth: 2,
              borderRadius: radiusTokens.md,
              padding: space[1],
            }
          : undefined
      }
    >
      {/* 3-mode segmented control (replaces Cycle 3 Repeats sheet).
          ORCH-1150 — hidden when lockSingleDate (RSVP wizard, single-date only). */}
      {lockSingleDate ? null : (
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>
            How often does this {noun} happen?
          </Text>
          <View style={styles.segmentRow}>
            <SegmentPill
              label="Single"
              active={draft.whenMode === "single"}
              onPress={() => handleModeSwitch("single")}
            />
            <SegmentPill
              label="Recurring"
              active={draft.whenMode === "recurring"}
              onPress={() => handleModeSwitch("recurring")}
            />
            <SegmentPill
              label="Multi-date"
              active={draft.whenMode === "multi_date"}
              onPress={() => handleModeSwitch("multi_date")}
            />
          </View>
        </View>
      )}

      {/* Mode body */}
      {draft.whenMode === "single" || draft.whenMode === "recurring" ? (
        <>
          {/* Date row (= event date OR first occurrence).
              issue #1027 Thread B — web renders a visible native <input> the
              user clicks directly; native keeps the Pressable → Sheet flow. */}
          <View style={styles.field}>
            <DateField
              label={dateRowLabel}
              accessibilityLabel={`Pick ${dateRowLabel.toLowerCase()}`}
              value={draft.date ?? ""}
              min={isoFromDate(new Date())}
              timeZone={draft.timezone}
              hasError={dateError !== undefined || dayMismatchError !== undefined}
              testID="creator-when-date"
              onChangeValue={(v) => {
                if (v.length === 0) return;
                commitPickerValue("date", dateFromIso(v));
              }}
            />
            {dateError !== undefined ? (
              <Text style={styles.helperError}>{dateError}</Text>
            ) : null}
            {dayMismatchError !== undefined ? (
              <Text style={styles.helperError}>{dayMismatchError}</Text>
            ) : null}
          </View>

          {/* Doors + Ends.
              issue #1027 Thread B — web renders visible native <input type=time>
              controls (the reported "clicking the times does nothing" bug); the
              onChange commits doorsOpen/endsAt to the draft. Native unchanged. */}
          <View style={styles.timeRow}>
            <View style={styles.timeCell}>
              <Text style={styles.fieldLabel}>{opensLabel}</Text>
              {Platform.OS === "web" ? (
                // N136: the shared 24-hour TimeField, not a native time input.
                <TimeField
                  label=""
                  value={draft.doorsOpen ?? ""}
                  accessibilityLabel="Pick door-open time"
                  hasError={doorsError !== undefined}
                  testID="creator-when-doors-web"
                  onChangeValue={(v) => {
                    if (v.length === 0) return;
                    const [h, mm] = v.split(":").map(Number);
                    const next = new Date();
                    next.setHours(h, mm, 0, 0);
                    commitPickerValue("doorsOpen", next);
                  }}
                />
              ) : (
                <Pressable
                  onPress={() => handleOpenPicker("doorsOpen")}
                  accessibilityRole="button"
                  accessibilityLabel="Pick door-open time"
                  style={[
                    styles.pickerRow,
                    doorsError !== undefined && styles.inputError,
                  ]}
                >
                  <Text
                    style={
                      draft.doorsOpen !== null
                        ? styles.pickerValue
                        : styles.pickerPlaceholder
                    }
                  >
                    {draft.doorsOpen ?? "21:00"}
                  </Text>
                </Pressable>
              )}
              {doorsError !== undefined ? (
                <Text style={styles.helperError}>{doorsError}</Text>
              ) : null}
            </View>
            <View style={styles.timeCell}>
              <Text style={styles.fieldLabel}>Ends</Text>
              {Platform.OS === "web" ? (
                <TimeField
                  label=""
                  value={draft.endsAt ?? ""}
                  accessibilityLabel="Pick end time"
                  hasError={endsError !== undefined}
                  testID="creator-when-ends-web"
                  onChangeValue={(v) => {
                    if (v.length === 0) return;
                    const [h, mm] = v.split(":").map(Number);
                    const next = new Date();
                    next.setHours(h, mm, 0, 0);
                    commitPickerValue("endsAt", next);
                  }}
                />
              ) : (
                <Pressable
                  onPress={() => handleOpenPicker("endsAt")}
                  accessibilityRole="button"
                  accessibilityLabel="Pick end time"
                  style={[
                    styles.pickerRow,
                    endsError !== undefined && styles.inputError,
                  ]}
                >
                  <Text
                    style={
                      draft.endsAt !== null
                        ? styles.pickerValue
                        : styles.pickerPlaceholder
                    }
                  >
                    {draft.endsAt ?? "03:00"}
                  </Text>
                </Pressable>
              )}
              {endsError !== undefined ? (
                <Text style={styles.helperError}>{endsError}</Text>
              ) : null}
            </View>
          </View>

          {eventTimeRangeLabel !== null ? (
            <Text style={styles.eventTimeRangeLabel}>
              {eventTimeRangeLabel}
            </Text>
          ) : null}

          {durationLabel !== null ? (
            <View style={styles.durationRow}>
              <Icon name="clock" size={14} color={color.text1} />
              <Text style={styles.durationLabel}>{durationLabel}</Text>
            </View>
          ) : null}
        </>
      ) : null}

      {/* Recurring extra rows */}
      {draft.whenMode === "recurring" ? (
        <>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Repeat pattern</Text>
            <Pressable
              onPress={() => setPresetSheetVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Pick repeat pattern"
              style={[
                styles.pickerRow,
                (recurrenceError !== undefined ||
                  recurrenceByDayError !== undefined ||
                  recurrenceByMonthDayError !== undefined ||
                  recurrenceBySetPosError !== undefined) &&
                  styles.inputError,
              ]}
            >
              <Text
                style={
                  draft.recurrenceRule !== null
                    ? styles.pickerValue
                    : styles.pickerPlaceholder
                }
              >
                {draft.recurrenceRule !== null && draft.date !== null
                  ? formatRecurrenceLabel(draft.recurrenceRule, draft.date)
                  : "Pick a pattern"}
              </Text>
              <Icon name="chevD" size={16} color={color.text3} />
            </Pressable>
            {recurrenceError !== undefined ? (
              <Text style={styles.helperError}>{recurrenceError}</Text>
            ) : null}
            {recurrenceByDayError !== undefined ? (
              <Text style={styles.helperError}>{recurrenceByDayError}</Text>
            ) : null}
            {recurrenceByMonthDayError !== undefined ? (
              <Text style={styles.helperError}>
                {recurrenceByMonthDayError}
              </Text>
            ) : null}
            {recurrenceBySetPosError !== undefined ? (
              <Text style={styles.helperError}>{recurrenceBySetPosError}</Text>
            ) : null}
          </View>

          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Ends</Text>
            <Pressable
              onPress={() => setTerminationSheetVisible(true)}
              accessibilityRole="button"
              accessibilityLabel="Pick recurrence end"
              style={[
                styles.pickerRow,
                (recurrenceCountError !== undefined ||
                  recurrenceUntilError !== undefined) &&
                  styles.inputError,
              ]}
            >
              <Text style={styles.pickerValue}>
                {draft.recurrenceRule !== null
                  ? formatTermination(draft.recurrenceRule)
                  : "4 occurrences"}
              </Text>
              <Icon name="chevD" size={16} color={color.text3} />
            </Pressable>
            {recurrenceCountError !== undefined ? (
              <Text style={styles.helperError}>{recurrenceCountError}</Text>
            ) : null}
            {recurrenceUntilError !== undefined ? (
              <Text style={styles.helperError}>{recurrenceUntilError}</Text>
            ) : null}
            <Text style={styles.helperHint}>
              {allowNeverEnds
                ? "Up to 52 occurrences, a fixed end date, or never ends."
                : `Recurring ${noun}s must end. Up to 52 occurrences or 1 year out.`}
            </Text>
          </View>
        </>
      ) : null}

      {/* Multi-date body */}
      {draft.whenMode === "multi_date" ? (
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Dates</Text>
          {(draft.multiDates ?? []).length === 0 ? (
            <View style={styles.multiDateEmpty}>
              <Text style={styles.multiDateEmptyText}>
                No dates yet. Tap "+ Add date" to start.
              </Text>
            </View>
          ) : (
            <View style={styles.multiDateList}>
              {(draft.multiDates ?? []).map((entry, idx) => {
                // issue #3281 — a cancelled date is shown, labelled and locked
                // (the dates screen's words), and still saved unchanged.
                const locked = entry.cancelled === true;
                return (
                  <View key={entry.id} style={styles.multiDateRow}>
                    <View style={styles.multiDateTextCol}>
                      <Text style={styles.multiDateRowTitle}>
                        {locked
                          ? `${formatDateRowLabel(entry.date)} · cancelled`
                          : formatDateRowLabel(entry.date)}
                      </Text>
                      <Text style={styles.multiDateRowSub}>
                        {entry.startTime} → {entry.endTime}
                        {entry.overrides.title !== null
                          ? ` · "${entry.overrides.title}"`
                          : ""}
                      </Text>
                    </View>
                    <View style={styles.multiDateActionsRow}>
                      <Pressable
                        onPress={() => openOverrideSheet(entry.id)}
                        disabled={locked}
                        accessibilityRole="button"
                        accessibilityLabel={`Edit date ${idx + 1}`}
                        accessibilityState={{ disabled: locked }}
                        accessibilityHint={locked ? CANCELLED_DATE_HINT : undefined}
                        hitSlop={8}
                        style={[
                          styles.multiDateActionBtn,
                          locked ? styles.multiDateActionBtnLocked : null,
                        ]}
                      >
                        <Icon name="edit" size={16} color={color.text3} />
                      </Pressable>
                      <Pressable
                        onPress={() => requestDeleteMultiDate(entry.id)}
                        disabled={locked}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete date ${idx + 1}`}
                        accessibilityState={{ disabled: locked }}
                        accessibilityHint={locked ? CANCELLED_DATE_HINT : undefined}
                        hitSlop={8}
                        style={[
                          styles.multiDateActionBtn,
                          locked ? styles.multiDateActionBtnLocked : null,
                        ]}
                      >
                        <Icon name="trash" size={16} color={color.danger} />
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
          <Pressable
            onPress={handleOpenAddDateSheet}
            accessibilityRole="button"
            accessibilityLabel="Add date"
            style={styles.addDateBtn}
          >
            <Icon name="plus" size={16} color={color.text1} />
            <Text style={styles.addDateLabel}>Add date</Text>
          </Pressable>
          <Text style={styles.helperHint}>
            {(draft.multiDates ?? []).length} of 24 dates · need at least 2 to
            publish.
          </Text>
          {multiMinError !== undefined ? (
            <Text style={styles.helperError}>{multiMinError}</Text>
          ) : null}
          {multiMaxError !== undefined ? (
            <Text style={styles.helperError}>{multiMaxError}</Text>
          ) : null}

          {/* issue #2160 — the multi-day pricing control, LAZILY mounted.
              Same decision #2135 made for MultiDateDayChooser a few files away,
              and for the same measured reason: this block is reachable only on
              a multi-date event, and inlining it put ~2 KB of organiser-only
              copy and styles into the EAGER __common chunk that EVERY visitor —
              including every anonymous buyer who will never see a wizard —
              downloads. Measured with scripts/ci/bundle-attribute.mjs. */}
          {showMultiDatePricingMode && (draft.multiDates?.length ?? 0) > 1 ? (
            <React.Suspense fallback={null}>
              <MultiDatePricingModeField
                pricingModeRaw={draft.multiDatePricingMode}
                tickets={draft.tickets ?? []}
                locked={multiDatePricingModeLocked}
                onChange={(next) =>
                  updateDraft({ multiDatePricingMode: next })
                }
              />
            </React.Suspense>
          ) : null}
        </View>
      ) : null}

      {/* issue #3281 Round 3 — experience booking spacing + minimum notice. */}
      {experienceBooking !== undefined ? (
        <>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Start times every</Text>
            <View
              style={styles.segmentRowWrap}
              accessibilityRole="radiogroup"
              testID="creator-when-spacing"
            >
              {EXPERIENCE_SPACING_OPTIONS.map((m) => {
                const active = experienceBooking.spacingMinutes === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => experienceBooking.onChangeSpacing(m)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                    accessibilityLabel={`Start times every ${experienceSpacingLabel(m)}`}
                    style={[styles.segment, active && styles.segmentActive]}
                  >
                    <Text
                      style={[
                        styles.segmentLabel,
                        active && styles.segmentLabelActive,
                      ]}
                    >
                      {experienceSpacingLabel(m)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.helperHint}>
              Guests pick a start time on this grid inside your opening hours.
            </Text>
          </View>
          <View style={styles.field}>
            <Text style={styles.fieldLabel}>Minimum notice</Text>
            <View
              style={styles.segmentRowWrap}
              accessibilityRole="radiogroup"
              testID="creator-when-min-notice"
            >
              {EXPERIENCE_MIN_NOTICE_OPTIONS.map((m) => {
                const active = experienceBooking.minNoticeMinutes === m;
                return (
                  <Pressable
                    key={m}
                    onPress={() => experienceBooking.onChangeMinNotice(m)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                    accessibilityLabel={`Minimum notice ${experienceMinNoticeLabel(m)}`}
                    style={[styles.segment, active && styles.segmentActive]}
                  >
                    <Text
                      style={[
                        styles.segmentLabel,
                        active && styles.segmentLabelActive,
                      ]}
                    >
                      {experienceMinNoticeLabel(m)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.helperHint}>
              How far ahead of a start time guests must book.
            </Text>
          </View>
        </>
      ) : null}

      {/* Timezone (shared across all modes) */}
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Timezone</Text>
        <Pressable
          onPress={() => {
            setTzListWanted(true);
            setTzSheetVisible(true);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Timezone: ${tzLabel}`}
          style={styles.pickerRow}
        >
          <Text style={styles.pickerValue}>{tzLabel}</Text>
          <Icon name="chevD" size={16} color={color.text3} />
        </Pressable>
        {/* Guest surfaces (public page, consumer app, confirmation emails,
            tickets, RSVP passes) all print times in THIS zone — nothing
            converts to the viewer's zone, so never promise "their local time". */}
        <Text style={styles.helperHint}>
          Guests see times in this time zone.
        </Text>
      </View>

      {/* Date/time picker — iOS Sheet wrap, Android native dialog. On web the
          rows above render visible WebDateTimeInputs and commit via their own
          onChange; this native-only Sheet/dialog never mounts on web
          (Platform.OS gates it to ios/android). */}
      {Platform.OS === "ios" ? (
        <Sheet
          visible={pickerMode !== null}
          onClose={handleClosePicker}
          snapPoint="half"
        >
          <View style={styles.iosPickerSheet}>
            <View style={styles.iosPickerDoneRow}>
              <Button
                label="Done"
                variant="primary"
                size="md"
                onPress={handleClosePicker}
              />
            </View>
            {pickerMode !== null && tempPickerValue !== null ? (
              <View style={styles.iosPickerWrap}>
                <DateTimePicker
                  value={tempPickerValue}
                  mode="time"
                  display="spinner"
                  onChange={handlePickerChange}
                  minimumDate={pickerMinimumDate}
                  is24Hour
                  textColor={color.textStrong}
                  themeVariant="dark"
                  style={styles.iosPicker}
                />
              </View>
            ) : null}
          </View>
        </Sheet>
      ) : Platform.OS === "android" && pickerMode !== null ? (
        <DateTimePicker
          value={
            pickerMode === "doorsOpen"
              ? dateFromHhmm(draft.doorsOpen, "21:00")
              : dateFromHhmm(draft.endsAt, "03:00")
          }
          mode="time"
          display="default"
          onChange={handlePickerChange}
          minimumDate={pickerMinimumDate}
          is24Hour
        />
      ) : null}

      {/* issue #1027 Thread B — the bottom-of-body hidden HTML5 inputs are
          DELETED. Each web row above renders its own visible WebDateTimeInput. */}

      {/* Recurrence preset sheet — Cycle 17d Stage 2 §F.2 extracted */}
      <CreatorStep2WhenRepeatPickerSheet
        visible={presetSheetVisible}
        onClose={() => setPresetSheetVisible(false)}
        recurrenceRule={draft.recurrenceRule}
        onSelectPreset={handleSelectPreset}
        onSelectByDay={handleSelectByDay}
        onSelectByMonthDay={handleSelectByMonthDay}
        onSelectBySetPos={handleSelectBySetPos}
      />

      {/* Termination sheet */}
      <Sheet
        visible={terminationSheetVisible}
        onClose={() => setTerminationSheetVisible(false)}
        snapPoint="half"
      >
        <ScrollView
          contentContainerStyle={styles.sheetContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.sheetTitle}>End recurrence</Text>
          <View style={styles.terminationToggleRow}>
            <Pressable
              onPress={() => handleTerminationKindToggle("count")}
              accessibilityRole="button"
              accessibilityState={{
                selected: draft.recurrenceRule?.termination.kind === "count",
              }}
              accessibilityLabel="End after N occurrences"
              style={[
                styles.terminationSegment,
                draft.recurrenceRule?.termination.kind === "count" &&
                  styles.terminationSegmentActive,
              ]}
            >
              <Text
                style={[
                  styles.terminationSegmentLabel,
                  draft.recurrenceRule?.termination.kind === "count" &&
                    styles.terminationSegmentLabelActive,
                ]}
              >
                After N occurrences
              </Text>
            </Pressable>
            <Pressable
              onPress={() => handleTerminationKindToggle("until")}
              accessibilityRole="button"
              accessibilityState={{
                selected: draft.recurrenceRule?.termination.kind === "until",
              }}
              accessibilityLabel="End on specific date"
              style={[
                styles.terminationSegment,
                draft.recurrenceRule?.termination.kind === "until" &&
                  styles.terminationSegmentActive,
              ]}
            >
              <Text
                style={[
                  styles.terminationSegmentLabel,
                  draft.recurrenceRule?.termination.kind === "until" &&
                    styles.terminationSegmentLabelActive,
                ]}
              >
                On a date
              </Text>
            </Pressable>
            {/* META-ORCH-1059 — experience-only open-ended recurrence. */}
            {allowNeverEnds ? (
              <Pressable
                onPress={() => handleTerminationKindToggle("never")}
                accessibilityRole="button"
                accessibilityState={{
                  selected: draft.recurrenceRule?.termination.kind === "never",
                }}
                accessibilityLabel="Never ends — repeats with no end"
                style={[
                  styles.terminationSegment,
                  draft.recurrenceRule?.termination.kind === "never" &&
                    styles.terminationSegmentActive,
                ]}
              >
                <Text
                  style={[
                    styles.terminationSegmentLabel,
                    draft.recurrenceRule?.termination.kind === "never" &&
                      styles.terminationSegmentLabelActive,
                  ]}
                >
                  Never ends
                </Text>
              </Pressable>
            ) : null}
          </View>

          {draft.recurrenceRule?.termination.kind === "never" ? (
            <Text style={styles.helperHint}>
              This experience repeats with no end date. The next occurrence
              stays bookable; we&apos;ll roll it forward automatically.
            </Text>
          ) : null}

          {draft.recurrenceRule?.termination.kind === "count" ? (
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>
                Number of occurrences (1–52)
              </Text>
              <View style={styles.countInputWrap}>
                <TextInput
                  value={String(draft.recurrenceRule.termination.count)}
                  onChangeText={(v: string) => {
                    const parsed = parseInt(v, 10);
                    if (
                      Number.isFinite(parsed) &&
                      parsed >= 1 &&
                      parsed <= 52
                    ) {
                      handleSetCount(parsed);
                    } else if (v === "") {
                      handleSetCount(1);
                    }
                  }}
                  keyboardType="number-pad"
                  placeholderTextColor={color.text4}
                  style={styles.countInput}
                  accessibilityLabel="Number of occurrences"
                />
              </View>
            </View>
          ) : null}

          {draft.recurrenceRule?.termination.kind === "until" ? (
            <View style={styles.field}>
              <DateField
                label="End on"
                accessibilityLabel="Pick recurrence end date"
                value={draft.recurrenceRule.termination.until}
                min={
                  draft.date !== null
                    ? (() => {
                        const firstDay = dateFromIso(draft.date);
                        firstDay.setDate(firstDay.getDate() + 1);
                        return isoFromDate(firstDay);
                      })()
                    : isoFromDate(new Date())
                }
                timeZone={draft.timezone}
                testID="creator-when-until"
                onChangeValue={(v) => {
                  if (v.length === 0) return;
                  commitPickerValue("untilDate", dateFromIso(v));
                }}
              />
              <Text style={styles.helperHint}>Up to 1 year out.</Text>
            </View>
          ) : null}

          <Pressable
            onPress={() => setTerminationSheetVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Done"
            style={styles.sheetDoneBtn}
          >
            <Text style={styles.sheetDoneLabel}>Done</Text>
          </Pressable>
        </ScrollView>
      </Sheet>

      {/* AddDateSheet (multi-date mode) */}
      <Sheet
        visible={addDateSheetVisible}
        onClose={() => setAddDateSheetVisible(false)}
        snapPoint="half"
      >
        <ScrollView
          contentContainerStyle={styles.sheetContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={styles.sheetTitle}>Add date</Text>

          {/* issue #1027 Thread B — AddDateSheet web rows are visible native
              <input> controls; native keeps the Pressable → inline picker. */}
          <View style={styles.field}>
            <DateField
              label="Date"
              accessibilityLabel="Pick date for new entry"
              value={addDateValue ?? ""}
              min={isoFromDate(new Date())}
              timeZone={draft.timezone}
              testID="creator-adddate-date"
              onChangeValue={(v) => {
                if (v.length === 0) return;
                setAddDateValue(v);
              }}
            />
          </View>

          <View style={styles.timeRow}>
            <View style={styles.timeCell}>
              <Text style={styles.fieldLabel}>Start</Text>
              {Platform.OS === "web" ? (
                <WebDateTimeInput
                  type="time"
                  value={addDateStartTime}
                  ariaLabel="Pick start time"
                  testID="creator-adddate-start-web"
                  onChangeValue={(v) => {
                    if (v.length === 0) return;
                    setAddDateStartTime(v);
                  }}
                />
              ) : (
                <Pressable
                  onPress={() => handleAddDateOpenPicker("start")}
                  accessibilityRole="button"
                  accessibilityLabel="Pick start time"
                  style={styles.pickerRow}
                >
                  <Text style={styles.pickerValue}>{addDateStartTime}</Text>
                </Pressable>
              )}
            </View>
            <View style={styles.timeCell}>
              <Text style={styles.fieldLabel}>End</Text>
              {Platform.OS === "web" ? (
                <WebDateTimeInput
                  type="time"
                  value={addDateEndTime}
                  ariaLabel="Pick end time"
                  testID="creator-adddate-end-web"
                  onChangeValue={(v) => {
                    if (v.length === 0) return;
                    setAddDateEndTime(v);
                  }}
                />
              ) : (
                <Pressable
                  onPress={() => handleAddDateOpenPicker("end")}
                  accessibilityRole="button"
                  accessibilityLabel="Pick end time"
                  style={styles.pickerRow}
                >
                  <Text style={styles.pickerValue}>{addDateEndTime}</Text>
                </Pressable>
              )}
            </View>
          </View>

          {addDateError !== null ? (
            <Text style={styles.helperError}>{addDateError}</Text>
          ) : null}

          <View style={styles.addDateActionRow}>
            <View style={styles.actionCell}>
              <Button
                label="Cancel"
                variant="ghost"
                size="md"
                onPress={() => setAddDateSheetVisible(false)}
                fullWidth
              />
            </View>
            <View style={styles.actionCell}>
              <Button
                label="Add date"
                variant="primary"
                size="md"
                onPress={handleConfirmAddDate}
                fullWidth
              />
            </View>
          </View>
        </ScrollView>

        {/* AddDateSheet inner picker — iOS spinner inline / Android dialog. On
            web the Date/Start/End rows above render visible WebDateTimeInputs;
            this native-only inline picker never mounts on web. */}
        {addDatePickerMode !== null && Platform.OS === "ios" ? (
          <View style={styles.addDateInlinePicker}>
            <View style={styles.iosPickerDoneRow}>
              <Button
                label="Done"
                variant="primary"
                size="md"
                onPress={handleAddDateClosePicker}
              />
            </View>
            {addDateTempValue !== null ? (
              <DateTimePicker
                value={addDateTempValue}
                mode="time"
                display="spinner"
                onChange={handleAddDatePickerChange}
                is24Hour
                textColor={color.textStrong}
                themeVariant="dark"
                style={styles.iosPicker}
              />
            ) : null}
          </View>
        ) : Platform.OS === "android" && addDatePickerMode !== null ? (
          <DateTimePicker
            value={addDateTempValue ?? new Date()}
            mode="time"
            display="default"
            onChange={handleAddDatePickerChange}
            is24Hour
          />
        ) : null}

        {/* issue #1027 Thread B — AddDateSheet hidden HTML5 inputs DELETED; the
            Date/Start/End rows above render visible WebDateTimeInputs on web. */}
      </Sheet>

      {/* Timezone sheet */}
      <Sheet
        visible={tzSheetVisible}
        onClose={() => {
          setTzSheetVisible(false);
          setTzSearchQuery("");
        }}
        snapPoint="full"
      >
        <View style={styles.tzSheetWrap}>
          <Text style={styles.sheetTitle}>Timezone</Text>
          <View style={styles.tzSearchWrap}>
            <Input
              variant="search"
              value={tzSearchQuery}
              onChangeText={setTzSearchQuery}
              placeholder="Search timezones…"
              accessibilityLabel="Search timezones"
              clearable
            />
          </View>
          <ScrollView
            contentContainerStyle={styles.tzListContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
          >
            {filteredTimezones.length === 0 ? (
              <Text style={styles.tzEmptyHint}>
                No timezones match "{tzSearchQuery}".
              </Text>
            ) : (
              filteredTimezones.map((tz) => {
                const active = draft.timezone === tz;
                const offset = tzOffsets.get(tz) ?? "";
                return (
                  <Pressable
                    key={tz}
                    onPress={() => {
                      updateDraft({ timezone: tz });
                      setTzSheetVisible(false);
                      setTzSearchQuery("");
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={`${timezoneDisplayName(tz)}${offset.length > 0 ? ` ${offset}` : ""}${active ? " (selected)" : ""}`}
                    style={[styles.tzRow, active && styles.tzRowActive]}
                  >
                    <View style={styles.tzRowTextCol}>
                      <Text
                        style={[
                          styles.tzRowLabel,
                          active && styles.tzRowLabelActive,
                        ]}
                        numberOfLines={1}
                      >
                        {timezoneDisplayName(tz)}
                      </Text>
                      {offset.length > 0 ? (
                        <Text style={styles.tzRowOffset}>{offset}</Text>
                      ) : null}
                    </View>
                    {active ? (
                      <Icon name="check" size={18} color={color.text1} />
                    ) : null}
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
      </Sheet>

      {/* MultiDateOverrideSheet — shared with Preview accordion */}
      <MultiDateOverrideSheet
        visible={overrideSheetEntryId !== null}
        onClose={() => setOverrideSheetEntryId(null)}
        onSave={handleSaveOverride}
        entry={overrideEntry}
        entryIndex={overrideEntryIndex >= 0 ? overrideEntryIndex : 0}
        parentDraft={draft}
      />

      {/* Mode-switch ConfirmDialog (lossy multi → single/recurring) */}
      <ConfirmDialog
        visible={pendingMode !== null}
        onClose={() => setPendingMode(null)}
        onConfirm={() => {
          if (pendingMode !== null) {
            applyModeSwitch(draft.whenMode, pendingMode);
          }
          setPendingMode(null);
        }}
        title="Switch mode?"
        description={
          (pendingMode === "single"
            ? `You'll keep date ${shownMultiDateIndex(draft.multiDates ?? []) + 1} and lose ${(draft.multiDates?.length ?? 0) - 1} other date(s).`
            : pendingMode === "recurring"
              ? `You'll keep date ${shownMultiDateIndex(draft.multiDates ?? []) + 1}, lose ${(draft.multiDates?.length ?? 0) - 1} other date(s), and convert to a recurring pattern.`
              : "Switch?") +
          // issue #3281 (bundle 2) — never imply the switch saves as-is when
          // tickets are held (or not yet known).
          (dateDropNeedsAction(ticketHolders) ? ` ${dateDropTicketNote(ticketHolders)}` : "")
        }
        confirmLabel="Switch"
        cancelLabel="Cancel"
        destructive
      />

      {/* issue #3281 — every date cancelled: no date to keep */}
      <ConfirmDialog
        visible={refusedMode !== null}
        onClose={() => setRefusedMode(null)}
        onConfirm={() => setRefusedMode(null)}
        title="Can't switch mode"
        description={`Every date of this ${noun} is cancelled, so there's no date to keep as a ${refusedMode === "recurring" ? "recurring" : "one-day"} ${noun}.`}
        confirmLabel="OK"
        cancelLabel="Cancel"
      />

      {/* issue #3281 — removing one of the last two dates */}
      <Sheet
        visible={oneDayPrompt !== null}
        onClose={() => setOneDayPrompt(null)}
        snapPoint="half"
      >
        {oneDayPrompt !== null ? (
          <View style={styles.sheetContent} testID="issue-3281-one-day-sheet">
            <Text style={styles.sheetTitle}>{`Make this a one-day ${noun}?`}</Text>
            <Text style={styles.oneDayBody}>
              {`Removing ${oneDayLabel(oneDayPrompt.removed.date)} leaves only ${oneDayLabel(oneDayPrompt.keep.date)}. Every ticket keeps only ${oneDayLabel(oneDayPrompt.keep.date)}. ${dateDropTicketNote(ticketHolders)}`}
            </Text>
            <View style={styles.oneDayActions}>
              <Button
                label={`Keep ${oneDayLabel(oneDayPrompt.keep.date)} only`}
                variant="primary"
                size="md"
                onPress={handleKeepOneDay}
                fullWidth
                testID="issue-3281-keep-one-day"
              />
              <Button
                label="Cancel"
                variant="ghost"
                size="md"
                onPress={() => setOneDayPrompt(null)}
                fullWidth
                testID="issue-3281-keep-one-day-cancel"
              />
            </View>
          </View>
        ) : null}
      </Sheet>

      {/* Multi-date row delete ConfirmDialog */}
      <ConfirmDialog
        visible={pendingDeleteEntryId !== null}
        onClose={() => setPendingDeleteEntryId(null)}
        onConfirm={() => {
          if (pendingDeleteEntryId !== null) {
            handleDeleteMultiDate(pendingDeleteEntryId);
          }
        }}
        title={
          (draft.multiDates?.length ?? 0) <= 2
            ? "Can't remove this date"
            : "Remove this date?"
        }
        description={
          (draft.multiDates?.length ?? 0) <= 2
            ? `Multi-date ${noun}s need at least 2 dates. Add another date first or switch the ${noun} to Single.`
            : ((pendingDeleteEntryId !== null
                ? deleteDateImpact(draft.tickets, pendingDeleteEntryId)
                : null) ??
              "You'll lose any overrides for this date. This can't be undone.")
        }
        confirmLabel={(draft.multiDates?.length ?? 0) <= 2 ? "OK" : "Remove"}
        cancelLabel="Cancel"
        destructive
      />

      <TurnoutForecastCard surface="when" />
    </View>
  );
};

// ---- Sub-components -------------------------------------------------

interface SegmentPillProps {
  label: string;
  active: boolean;
  onPress: () => void;
}

const SegmentPill: React.FC<SegmentPillProps> = ({
  label,
  active,
  onPress,
}) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityState={{ selected: active }}
    accessibilityLabel={label}
    style={[styles.segment, active && styles.segmentActive]}
  >
    <Text style={[styles.segmentLabel, active && styles.segmentLabelActive]}>
      {label}
    </Text>
  </Pressable>
);

// ---- Styles ---------------------------------------------------------

const styles = StyleSheet.create({
  field: {
    marginBottom: space[4],
  },
  fieldLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "500",
    color: color.text2,
    marginBottom: space[1],
  },
  helperError: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.danger,
    marginTop: space[1],
  },
  helperHint: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
    marginTop: space[1],
  },
  inputError: {
    borderColor: color.danger,
    borderWidth: 1,
  },

  // Segmented control --------------------------------------------------
  segmentRow: {
    flexDirection: "row",
    gap: space[1],
  },
  segmentRowWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[1],
  },
  segment: {
    flex: 1,
    paddingVertical: space[2],
    paddingHorizontal: space[2],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    alignItems: "center",
  },
  segmentActive: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  segmentLabel: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: "500",
    color: color.text1,
  },
  segmentLabelActive: {
    color: color.text1,
    fontWeight: "600",
  },

  // Picker rows --------------------------------------------------------
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingVertical: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  pickerValue: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
  },
  pickerPlaceholder: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text3,
  },

  // Time row -----------------------------------------------------------
  timeRow: {
    flexDirection: "row",
    gap: space[2],
    marginBottom: space[2],
  },
  timeCell: {
    flex: 1,
  },
  durationRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    paddingHorizontal: space[1],
    marginBottom: space[4],
  },
  durationLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text1,
    fontWeight: "500",
  },
  // ORCH-0877 — wizard preview line (above duration row). Per ui-ux-pro-max
  // preflight 2026-05-18: weight 500 (presence over duration but below
  // pickers), neutral semantic.textPrimary (visual cue carried by the
  // weekday-prefix in the string itself, not by color flicker), tight
  // vertical rhythm.
  eventTimeRangeLabel: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
    fontWeight: "500",
    paddingHorizontal: space[1],
    marginTop: space[2],
    marginBottom: space[1],
  },

  // Multi-date list ----------------------------------------------------
  multiDateEmpty: {
    paddingVertical: space[4],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    marginBottom: space[2],
  },
  multiDateEmptyText: {
    fontSize: type.small.fontSize,
    color: color.text3,
    textAlign: "center",
  },
  multiDateList: {
    gap: space[1],
    marginBottom: space[2],
  },
  multiDateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  multiDateTextCol: {
    flex: 1,
    minWidth: 0,
  },
  multiDateRowTitle: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  multiDateRowSub: {
    fontSize: type.caption.fontSize,
    color: color.text2,
    marginTop: 2,
  },
  multiDateActionsRow: {
    flexDirection: "row",
    gap: space[1],
    alignItems: "center",
  },
  multiDateActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: color.fill.tile,
    borderWidth: 1,
    borderColor: color.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  multiDateActionBtnLocked: {
    opacity: 0.4,
  },
  addDateBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space[1],
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
    marginBottom: space[1],
  },
  addDateLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },

  // Picker iOS sheet ---------------------------------------------------
  iosPickerSheet: {
    flex: 1,
    // #4420: the Sheet owns the 20 side padding.
    paddingTop: space[2],
    paddingBottom: space[6],
  },
  iosPickerDoneRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    marginBottom: space[1],
  },
  iosPickerWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iosPicker: {
    width: "100%",
  },

  // Sheet content -----------------------------------------------------
  // #4420 (native run): no side padding here. Sheet's body already pads by
  // SHEET_SIDE_GUTTER, so a second gutter pushed the content to 44pt.
  sheetContent: {
    paddingTop: space[4],
    paddingBottom: space[7],
  },
  sheetTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    marginBottom: space[4],
  },
  // issue #3281 — "Make this a one-day event?" body and stacked one-line buttons.
  oneDayBody: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
    marginBottom: space[5],
  },
  // issue #3281 (bundle 2) — dates that could not be read.
  unverified: {
    gap: space[3],
    paddingVertical: space[2],
  },
  unverifiedTitle: {
    fontSize: type.row.fontSize,
    lineHeight: type.row.lineHeight,
    fontWeight: "600",
    color: color.text1,
  },
  unverifiedBody: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text2,
  },
  oneDayActions: {
    gap: space[3],
  },
  sheetDoneBtn: {
    paddingVertical: space[4],
    alignItems: "center",
    marginTop: space[4],
  },
  sheetDoneLabel: {
    fontSize: type.body.fontSize,
    fontWeight: "600",
    color: color.text1,
  },

  // Count input -------------------------------------------------------
  countInputWrap: {
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  countInput: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
    padding: 0,
  },

  // Termination toggle ------------------------------------------------
  terminationToggleRow: {
    flexDirection: "row",
    gap: space[1],
    marginBottom: space[4],
  },
  terminationSegment: {
    flex: 1,
    paddingVertical: space[2],
    paddingHorizontal: space[2],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    alignItems: "center",
  },
  terminationSegmentActive: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  terminationSegmentLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "500",
    color: color.text1,
  },
  terminationSegmentLabelActive: {
    fontWeight: "700",
  },

  // AddDateSheet ------------------------------------------------------
  addDateActionRow: {
    flexDirection: "row",
    gap: space[2],
    marginTop: space[4],
  },
  actionCell: {
    flex: 1,
  },
  addDateInlinePicker: {
    paddingHorizontal: space[4],
    paddingBottom: space[6],
  },

  // Timezone full-list sheet ------------------------------------------
  tzSheetWrap: {
    flex: 1,
    paddingHorizontal: space[6],
    paddingTop: space[4],
    paddingBottom: space[6],
  },
  tzSearchWrap: {
    marginTop: space[4],
    marginBottom: space[2],
  },
  tzListContent: {
    paddingBottom: space[7],
  },
  tzRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    marginBottom: 2,
  },
  tzRowActive: {
    backgroundColor: color.fill.tabOn,
  },
  tzRowTextCol: {
    flex: 1,
    minWidth: 0,
  },
  tzRowLabel: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text1,
  },
  tzRowLabelActive: {
    fontWeight: "600",
  },
  tzRowOffset: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    marginTop: 2,
  },
  tzEmptyHint: {
    fontSize: type.small.fontSize,
    color: color.text2,
    textAlign: "center",
    paddingVertical: space[6],
  },
});
