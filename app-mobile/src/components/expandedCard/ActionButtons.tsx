import React, { useState, useMemo, useRef, useCallback } from "react";
import { mixpanelService } from "../../services/mixpanelService";
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from "react-native";
import * as Haptics from "expo-haptics";
import { BaseBottomSheet } from "../ui/BaseBottomSheet";
import { Icon } from "../ui/Icon";
import { TrackedTouchableOpacity } from "../TrackedTouchableOpacity";
import { useQueryClient } from "@tanstack/react-query";
import { savedCardKeys } from "../../hooks/queryKeys";
import { CalendarEmbed } from "@mingla/calendar/CalendarField";
import { CalendarActions, useCalendarActionsSlot } from "@mingla/calendar/actionsSlot";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { deviceTimeZone, futureDateTimeBounds, LIGHT_INLINE_CALENDAR_CONFIG, useExplorerCalendarLabels } from "../calendar/explorerInlineCalendar";
import { ExpandedCardData } from "../../types/expandedCardTypes";
// #1703 — relative, like the other card-identity imports in this tree: the CI
// guards import it under plain `node --test` with no `npm install`.
import { savedCardsService } from "../../services/savedCardsService";
import { CalendarService } from "../../services/calendarService";
import { useAppStore } from "../../store/appStore";
import { useCalendarEntries } from "../../hooks/useCalendarEntries";
import { toastManager } from "../ui/Toast";
import { DeviceCalendarService } from "@/src/services/deviceCalendarService";
import { checkAllCuratedStopsOpen } from "../../utils/curatedStopsAvailability";
import {
  buildSingleCardNotSafeMessage,
  checkSingleCardSchedulingAvailability,
} from "../../utils/singleCardAvailability";
import { canonicalDiscoveryPriceFields } from "../../utils/priceTiers";
import { useTranslation } from "react-i18next";
import { PINNED_BAR, PINNED_PRIMARY, SPINE } from "./spineTokens";
import { pinnedPrimaryStyles } from "./pinnedPrimary";
import { useLatchedValue } from "../../store/nativeSurfaceStore";

const toYmd = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const toHm = (d: Date): string => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const noopDone = (): void => undefined;


// META-ORCH-0991 Wave B Batch 4: the iOS date/time picker <Modal> (a flex-end
// white sheet) → fixed ['45%'] BaseBottomSheet snap. Fits the picker spinner
// (height 200) + header; fixed snap (NOT enableDynamicSizing) per the Batch-3
// off-screen lesson. ONLY this modal is converted; the rest of ActionButtons is
// untouched, and the Android native DateTimePicker branch stays as-is.
const DATE_TIME_PICKER_SNAP_POINTS = ['85%'];

interface ActionButtonsProps {
  card: ExpandedCardData;
  onSave: (card: ExpandedCardData) => Promise<void> | void;
  onClose?: () => void;
  isSaved?: boolean;
  userPreferences?: any;
  currentMode?: string;
  onCardRemoved?: (cardId: string) => void; // Callback to remove card from deck
  onScheduleSuccess?: (card: ExpandedCardData) => void; // Callback after successful scheduling
  /**
   * #4832 rework 8 (D2) — the schedule flow and its date picker, owned by the
   * caller. ExpandedCardModal passes one so the picker is a SIBLING of the
   * card's sheet: on iOS the card steps aside while the picker is up, which
   * unmounts this bar, so neither the picker nor the scheduling may live here.
   * Without it (the venue page) the bar owns its own flow and picker.
   */
  scheduleFlow?: CardScheduleFlow;
  /**
   * #1605 wave 4 — the RESERVE slot.
   *
   * The band's third button is supplied by the caller, already gated, because
   * its gate (`venueReservable`) belongs to the modal and is asserted by
   * ORCH-1148's strict-grep guard against the SHEET's gate in the same file. A
   * `bookingOptions.length > 0` gate here would be a DEAD TAP: nothing in this
   * component has ever read `bookingOptions` or invoked `onPurchase`.
   *
   * The BAND'S HEIGHT DOES NOT CHANGE when it is absent — Save and Schedule
   * simply take 176pt each. Same silhouette discipline as the plate.
   */
  reserve?: React.ReactNode;
  /** Called when a gated action is attempted on a curated card by a free user */
  onPaywallRequired?: () => void;
  /** Whether the current user can access curated card actions (save/schedule) */
  canAccessCurated?: boolean;
  /**
   * #4347 wave 2/3 — the bar is PINNED to the bottom of the sheet: Save ·
   * Schedule · Share · one main button (the `reserve` slot: "Reserve a table"
   * or Directions), or for a plan Save · Route all stops · Share · "Schedule
   * this plan". The in-flow band it replaced is gone (the plan was its last
   * user). Call lives on the Details phone row / a stop's More.
   */
  variant?: 'pinned';
  onShare?: () => void;
  shareLabel?: string;
  shareBusy?: boolean;
  shareControlRef?: React.Ref<View>;
  /**
   * #4347 wave 3 — the PLAN's pinned bar: Save plan · Route all stops · Share ·
   * "Schedule this plan". With this label the Schedule action becomes the main
   * button (same paywall, same arrival-time safety check, same picker); the
   * small Schedule button is not drawn.
   */
  primaryScheduleLabel?: string;
  /** A control drawn right after Save (the plan's "Route all stops"). */
  afterSave?: React.ReactNode;
  /** The picker opens on this time when it is still ahead (the plan's chosen start). */
  initialScheduleAt?: Date | null;
}

export type CardScheduleRequest = {
  card: ExpandedCardData;
  isSaved: boolean;
  currentMode: string;
  onCardRemoved?: (cardId: string) => void;
  onScheduleSuccess?: (card: ExpandedCardData) => void;
  onClose?: () => void;
  initialScheduleAt: Date | null;
  /**
   * #4882: the open calendar entry this card was opened from. The Calendar
   * opens a plan's card under the ENTRY's id (CalendarTab `source.id = entry.id`),
   * so a Schedule from there must move that entry, never insert a second one.
   */
  existingEntryId?: string | null;
};

type AvailabilityCheck = { isOpen: boolean; isAssumption: boolean; reason?: string };

export type CardScheduleFlow = {
  /** The picker is up (or asked to be). */
  pickerVisible: boolean;
  /** The picker sheet was mounted once and stays mounted (latched). */
  pickerMounted: boolean;
  selectedDate: Date;
  selectedTime: Date;
  isScheduling: boolean;
  availabilityCheck: AvailabilityCheck | null;
  hasCheckedAvailability: boolean;
  /** Open the picker for this card (the caller has already passed its gates). */
  begin: (request: CardScheduleRequest) => void;
  closePicker: () => void;
  handleCalendarChosen: (next: { date: string; time: string }) => void;
};

/**
 * #4832 rework 8 (D2) — the Schedule flow (picker, safety checks, the calendar
 * write) as one owner that can outlive the action bar. The card it schedules
 * is captured when the picker opens, so the flow finishes even though the bar
 * that opened it is unmounted while the picker is up (on iOS the card's sheet
 * steps aside for it).
 */
export function useCardScheduleFlow(): CardScheduleFlow {
  const { t } = useTranslation(['expanded_details', 'common']);
  const { user } = useAppStore();
  const queryClient = useQueryClient();
  const requestRef = useRef<CardScheduleRequest | null>(null);
  const [isScheduling, setIsScheduling] = useState(false);
  const [pickerVisible, setPickerVisible] = useState(false);
  const pickerMounted = useLatchedValue(pickerVisible ? true : null) === true;
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [selectedTime, setSelectedTime] = useState<Date>(new Date());
  const [, setSelectedDateTime] = useState<Date | null>(null);
  const [availabilityCheck, setAvailabilityCheck] = useState<AvailabilityCheck | null>(null);
  const [hasCheckedAvailability, setHasCheckedAvailability] = useState(false);

  const begin = (request: CardScheduleRequest): void => {
    requestRef.current = request;
    setAvailabilityCheck(null);
    setHasCheckedAvailability(false);
    setSelectedDateTime(null);

    const now = new Date();
    const opening =
      request.initialScheduleAt instanceof Date && request.initialScheduleAt.getTime() > now.getTime() ? request.initialScheduleAt : now;
    setSelectedDate(opening);
    setSelectedTime(opening);
    setPickerVisible(true);
  };
  const closePicker = useCallback((): void => setPickerVisible(false), []);

  // #4523: date and time are chosen together on the shared Mingla calendar, on both
  // platforms. Done commits once; changing month never changes anything.
  const handleCalendarChosen = (next: { date: string; time: string }) => {
    const [y, m, d] = next.date.split("-").map(Number);
    const [h, min] = next.time.split(":").map(Number);
    const combinedDateTime = new Date(y, m - 1, d, h, min, 0, 0);
    setSelectedDate(combinedDateTime);
    setSelectedTime(combinedDateTime);
    setSelectedDateTime(combinedDateTime);
    setPickerVisible(false);
    confirmAndSchedule(combinedDateTime);
  };

  // ORCH-0690 S-7: shared availability + scheduling helper. Replaces duplicated
  // logic in iOS handleTimePickerConfirm and Android time-set branch.
  // - S-4: past-date check at function entry (Constitution #12).
  // - S-5: isAssumption surfacing (Constitution #9 — never silently auto-schedule
  //   on unknown hours; ask the user).
  // - HF-2 fix: closed-place re-prompt preserves selectedDate, only resets
  //   selectedTime, reopens in pickerMode="time".
  const confirmAndSchedule = (combinedDateTime: Date) => {
    const request = requestRef.current;
    if (request === null) {
      console.warn('[ActionButtons] schedule: no card captured (the picker was not opened through begin)');
      return;
    }
    const { card } = request;
    // S-4: past-date check (Constitution #12).
    // OQ-2 resolution: keep picker open in time-mode so user can re-pick on same date.
    if (combinedDateTime.getTime() < Date.now()) {
      Alert.alert(
        t('expanded_details:action_buttons.error_past_date_title'),
        t('expanded_details:action_buttons.error_past_date_message'),
        [
          {
            text: t('expanded_details:action_buttons.cancel'),
            style: 'cancel',
          },
          {
            text: t('expanded_details:action_buttons.choose_another_time'),
            onPress: () => {
              setSelectedDateTime(null);
              setSelectedTime(new Date());
              setPickerVisible(true);
            },
          },
        ],
      );
      return;
    }

    if (Array.isArray(card.stops) && card.stops.length > 0) {
      setAvailabilityCheck(null);
      setHasCheckedAvailability(false);
      proceedWithScheduling(combinedDateTime);
      return;
    }

    const availability = checkSingleCardSchedulingAvailability(card, combinedDateTime);
    setAvailabilityCheck({
      isOpen: availability.isSafeToSchedule,
      isAssumption: false,
      reason: availability.reason,
    });
    setHasCheckedAvailability(true);

    if (availability.isSafeToSchedule) {
      proceedWithScheduling(combinedDateTime);
    } else {
      // HF-2 fix: preserve selectedDate, only reset selectedTime, reopen in time-mode.
      Alert.alert(
        "Not Safe to Schedule",
        buildSingleCardNotSafeMessage(availability),
        [
          {
            text: t('expanded_details:action_buttons.choose_another_time'),
            onPress: () => {
              setAvailabilityCheck(null);
              setHasCheckedAvailability(false);
              setSelectedDateTime(null);
              // S-8: keep selectedDate; only reset selectedTime to now.
              setSelectedTime(new Date());
              setPickerVisible(true);
            },
          },
          { text: t('expanded_details:action_buttons.cancel'), style: 'cancel' },
        ],
      );
    }
  };

  const proceedWithScheduling = async (scheduledDateTime: Date) => {
    const request = requestRef.current;
    if (request === null) {
      console.warn('[ActionButtons] schedule: no card captured (the picker was not opened through begin)');
      return;
    }
    const { card, isSaved, currentMode, onCardRemoved, onScheduleSuccess, onClose } = request;
    if (!user?.id) {
      Alert.alert(t('common:error'), t('expanded_details:action_buttons.error_login'));
      setIsScheduling(false);
      return;
    }

    setIsScheduling(true);
    try {
      if (isNaN(scheduledDateTime.getTime())) {
        Alert.alert(t('expanded_details:action_buttons.schedule_failed_title'), t('expanded_details:action_buttons.error_invalid_date'));
        setIsScheduling(false);
        return;
      }

      // For curated cards: use the same all-stops validator as SavedTab.
      if (card.stops && card.stops.length > 0) {
        const availability = checkAllCuratedStopsOpen(card.stops, scheduledDateTime);

        if (!availability.allOpen) {
          const unavailableList = availability.results
            .filter((result) => !result.isOpen)
            .map((result) => `  • ${result.stopName} — ${result.reason}`)
            .join('\n');

          setIsScheduling(false);
          Alert.alert(
            "Not Safe to Schedule",
            `Mingla could not confirm every stop is open at the time you selected:\n\n${unavailableList}\n\nPlease choose a different time when all stops are confirmed open.`,
            [
              { text: "Change Time", style: "cancel" },
            ]
          );
          return;
        }
      }

      const scheduledDateISO = scheduledDateTime.toISOString();

      // #4882: rescheduling a plan opened from the Calendar moves that plan.
      // Inserting here wrote a second entry under the entry's id (the unique
      // pending index is keyed on card_id, so it never caught it).
      if (request.existingEntryId) {
        const moved = await CalendarService.updateEntry(request.existingEntryId, user.id, {
          scheduled_at: scheduledDateISO,
        });
        queryClient.invalidateQueries({ queryKey: ["calendarEntries", user.id] });
        if (moved.device_calendar_event_id) {
          try {
            await DeviceCalendarService.updateEventOnDeviceCalendar(moved.device_calendar_event_id, {
              startDate: scheduledDateTime,
              endDate: new Date(scheduledDateTime.getTime() + (moved.duration_minutes || 120) * 60_000),
            });
          } catch (deviceCalendarError) {
            console.warn("Failed to move the device calendar event:", deviceCalendarError);
          }
        }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        toastManager.success(
          t('expanded_details:action_buttons.scheduled_toast', { title: card.title }),
          3000,
        );
        if (onScheduleSuccess) {
          onScheduleSuccess(card);
        } else if (onClose) {
          onClose();
        }
        return;
      }

      // Determine source based on current mode
      const source: "solo" | "collaboration" =
        currentMode === "solo" ? "solo" : "collaboration";

      // If the card is saved, remove it from saved_cards table when scheduling
      if (isSaved) {
        try {
          // Use currentMode to determine source instead of card.source

          await savedCardsService.removeCard(user.id, card.id, source);
          // Invalidate savedCards query to refresh the list
          queryClient.invalidateQueries({ queryKey: savedCardKeys.all });
        } catch (error) {
          // Log error but don't block scheduling
          console.error(
            "Error removing card from saved_cards when scheduling:",
            error,
          );
        }
      }

      // Explicitly construct a clean, JSON-serializable card object.
      const sanitizedCard = {
        id: card.id,
        placeId: card.placeId ?? card.id,
        title: card.title,
        category: card.category,
        categoryIcon: card.categoryIcon,
        description: card.description,
        fullDescription: card.fullDescription || card.description,
        image: card.image,
        images: card.images || (card.image ? [card.image] : []),
        rating: card.rating || 0,
        reviewCount: card.reviewCount || 0,
        priceRange: card.priceRange || '',
        ...canonicalDiscoveryPriceFields(card),
        distance: card.distance || '',
        travelTime: card.travelTime || '',
        address: card.address || '',
        openingHours: card.openingHours,
        utcOffsetMinutes: card.utcOffsetMinutes ?? card.utc_offset_minutes ?? null,
        highlights: card.highlights || [],
        tags: card.tags || [],
        matchScore: card.matchScore || 0,
        matchFactors: card.matchFactors || {},
        location: card.location
          ? { lat: card.location.lat, lng: card.location.lng }
          : undefined,
        cardType: card.cardType,
        tagline: card.tagline,
        stops: card.stops,
        totalPriceMin: card.totalPriceMin,
        totalPriceMax: card.totalPriceMax,
        estimatedDurationMinutes: card.estimatedDurationMinutes,
        experienceType: card.experienceType,
        source,
      };

      const record = await CalendarService.addEntryFromSavedCard(
        user.id,
        sanitizedCard,
        scheduledDateISO,
      );

      // Invalidate calendar entries query to refresh after adding to lockedIn
      queryClient.invalidateQueries({ queryKey: ["calendarEntries", user.id] });

      // Add to device calendar
      try {
        const deviceEvent = DeviceCalendarService.createEventFromCard(
          card,
          scheduledDateTime,
          record.duration_minutes || 120,
        );
        await DeviceCalendarService.addEventToDeviceCalendar(deviceEvent);
      } catch (deviceCalendarError) {
        // Don't fail the whole operation if device calendar fails
        console.warn("Failed to add to device calendar:", deviceCalendarError);
      }

      // Track experience scheduled
      mixpanelService.trackExperienceScheduled({
        cardId: card.id,
        cardTitle: card.title,
        category: card.category,
        source,
        scheduledDate: scheduledDateISO,
      });

      // Show success toast + haptic
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toastManager.success(
        t('expanded_details:action_buttons.scheduled_toast', { title: card.title }),
        3000,
      );

      // Remove card from deck if callback is provided
      if (onCardRemoved) {
        onCardRemoved(card.id);
      }

      // Trigger feedback flow or close modal
      if (onScheduleSuccess) {
        onScheduleSuccess(card);
      } else if (onClose) {
        onClose();
      }
    } catch (error: any) {
      console.error("[ActionButtons] Scheduling error:", error);
      const detail = __DEV__ && error?.message ? `\n\nDEV: ${error.message}` : "";
      Alert.alert(
        t('expanded_details:action_buttons.schedule_failed_title'),
        `${t('expanded_details:action_buttons.schedule_failed_body')}${detail}`,
      );
    } finally {
      setIsScheduling(false);
      // Reset availability check state after scheduling completes
      setHasCheckedAvailability(false);
      setAvailabilityCheck(null);
      setSelectedDateTime(null);
    }
  };


  return {
    pickerVisible,
    pickerMounted,
    selectedDate,
    selectedTime,
    isScheduling,
    availabilityCheck,
    hasCheckedAvailability,
    begin,
    closePicker,
    handleCalendarChosen,
  };
}

/** #4832 rework 8 (D2) — a schedule flow's date/time picker: one Mingla calendar sheet (#4523). */
export function SchedulePickerSheet({ flow }: { flow: CardScheduleFlow }): React.ReactElement {
  const { t } = useTranslation(['expanded_details', 'common']);
  const calendarLabels = useExplorerCalendarLabels();
  // #4832 rework 10 (I-4832-SCHEDULE-PICKER-ACTIONS-PINNED) — Clear and Done
  // are the sheet's sticky footer, OUTSIDE the scrolling calendar body, so they
  // are on screen the moment the picker opens however tall the grid and time
  // list are (Android 85% snap: the body outgrew its viewport and Done started
  // below the fold). The calendar still owns the draft and the commit; it
  // publishes its row through the slot. The footer clears the Android nav bar
  // and the iOS home indicator with the bottom inset (sticky footers own it).
  const actions = useCalendarActionsSlot();
  const insets = useSafeAreaInsets();
  const footerInset = useMemo(() => ({ paddingBottom: Math.max(insets.bottom, 16) }), [insets.bottom]);
  // #4523: read the clock on every render so an open picker never offers a slot that has passed.
  const pickBounds = futureDateTimeBounds(new Date(), 15);
  // #4832 rework 7: mounted the first time the picker opens (latched), not
  // with every card. Once mounted it stays mounted and only `visible` flips.
  return (
    <>
      {flow.pickerMounted ? (
        <BaseBottomSheet
          visible={flow.pickerVisible}
          onClose={flow.closePicker}
          snapPoints={DATE_TIME_PICKER_SNAP_POINTS}
          wrapInRNModal
          scrollMode="scroll"
          accessibilityLabel={t('expanded_details:action_buttons.select_date')}
          stickyFooter={
            <View style={[styles.pickerFooter, styles.pickerInset, footerInset]} testID="schedule-picker-footer">
              <CalendarActions state={actions.state} config={LIGHT_INLINE_CALENDAR_CONFIG} />
            </View>
          }
          header={
            <View style={[styles.modalHeader, styles.pickerInset]}>
              <Text style={styles.modalTitle} numberOfLines={1} ellipsizeMode="tail">
                {t('expanded_details:action_buttons.select_date')}
              </Text>
              <View style={styles.modalHeaderButtons}>
                <TrackedTouchableOpacity
                  logComponent="ActionButtons"
                  logId="picker_cancel"
                  style={styles.modalCancelButton}
                  onPress={flow.closePicker}
                >
                  <Text style={styles.modalCancelText}>{t('expanded_details:action_buttons.cancel')}</Text>
                </TrackedTouchableOpacity>
              </View>
            </View>
          }
        >
          {/* #4882: the calendar body had no side inset, so the month arrows,
              the time buttons and the summary touched the screen edges. */}
          <View style={[styles.pickerInset, styles.pickerBody]} testID="schedule-picker-body">
          <CalendarEmbed
            mode="datetime"
            label={t('expanded_details:action_buttons.select_date')}
            value={{ date: toYmd(flow.selectedDate), time: toHm(flow.selectedTime) }}
            onChange={flow.handleCalendarChosen}
            // #4523: today offers only the times still ahead.
            min={pickBounds.min}
            minTime={pickBounds.minTime}
            timeStepMinutes={15}
            timeZone={deviceTimeZone()}
            labels={calendarLabels}
            config={LIGHT_INLINE_CALENDAR_CONFIG}
            testID="schedule-calendar"
            actionsSlot={actions.slot}
            onDone={noopDone}
            onCancel={flow.closePicker}
          />
          </View>
        </BaseBottomSheet>
      ) : null}
    </>
  );
}

export default function ActionButtons(props: ActionButtonsProps): React.ReactElement {
  return props.scheduleFlow
    ? <ActionButtonsBar {...props} flow={props.scheduleFlow} ownsPicker={false} />
    : <ActionButtonsWithOwnSchedule {...props} />;
}

function ActionButtonsWithOwnSchedule(props: ActionButtonsProps): React.ReactElement {
  const flow = useCardScheduleFlow();
  return <ActionButtonsBar {...props} flow={flow} ownsPicker />;
}

function ActionButtonsBar({
  card,
  onSave,
  onClose,
  isSaved = false,
  userPreferences,
  currentMode = "solo",
  onCardRemoved,
  onScheduleSuccess,
  reserve,
  onPaywallRequired,
  canAccessCurated = true,
  variant: _variant = 'pinned',
  onShare,
  shareLabel,
  shareBusy = false,
  shareControlRef,
  primaryScheduleLabel,
  afterSave = null,
  initialScheduleAt = null,
  flow,
  ownsPicker,
}: ActionButtonsProps & { flow: CardScheduleFlow; ownsPicker: boolean }) {
  const { t } = useTranslation(['expanded_details', 'common']);
  const [isSaving, setIsSaving] = useState(false);
  // #4347 rework (V-1) — the SYNCHRONOUS in-flight guard. `isSaving` is state,
  // so two taps in one frame both read it as false before it renders; this ref
  // flips on the first tap, so a double tap is one save (and, on the venue
  // page, one return to the deck).
  const savingRef = useRef(false);

  const { user } = useAppStore();
  const { data: calendarEntries = [] } = useCalendarEntries(user?.id);
  // Check if card is already scheduled
  const isScheduled = useMemo(() => {
    return calendarEntries.some(
      (entry) =>
        (entry.card_id === card.id ||
          entry.card_data?.id === card.id ||
          entry.card_data?.experience_id === card.id) &&
        entry.status === "pending" &&
        !entry.archived_at,
    );
  }, [calendarEntries, card.id]);
  // #4882: the Calendar opens a plan's card under the entry's own id.
  const openCalendarEntryId = useMemo(() => {
    const entry = calendarEntries.find(
      (e) => e.id === card.id && e.status === "pending" && !e.archived_at,
    );
    return entry?.id ?? null;
  }, [calendarEntries, card.id]);

  /**
   * #1605 wave 4 — THE HOURS BLOCK MOVED OUT, AND SO DID THE OPEN/CLOSED BADGE.
   *
   * `PracticalDetailsSection` has ALWAYS accepted an `openingHours` prop and has
   * never rendered it: the hours table actually rendered here, inside the action
   * component, under an orange-tinted "Opening Hours" card. That split is what
   * this wave ends — hours are a practical detail, so they render in Details, and
   * the badge renders next to them.
   */

  // [ORCH-0649 — CONSTITUTION #2] Local parseTimeString + checkPlaceAvailability
  // DELETED. Scheduling-time availability now routes through shared helpers so
  // open/closed/unknown semantics cannot drift between card surfaces.

  // Helper function to generate suggested dates
  const generateSuggestedDates = (dateTimePrefs: any) => {
    const suggestions = [];
    const today = new Date();

    for (let i = 0; i < 3; i++) {
      const futureDate = new Date(today);

      if (dateTimePrefs?.planningTimeframe === "This week") {
        futureDate.setDate(today.getDate() + (i + 1) * 2);
      } else if (dateTimePrefs?.planningTimeframe === "This month") {
        futureDate.setDate(today.getDate() + (i + 1) * 7);
      } else {
        futureDate.setDate(today.getDate() + (i + 1) * 14);
      }

      if (dateTimePrefs?.dayOfWeek === "Weekend") {
        const dayOfWeek = futureDate.getDay();
        if (dayOfWeek !== 0 && dayOfWeek !== 6) {
          futureDate.setDate(futureDate.getDate() + (6 - dayOfWeek));
        }
      }

      let hour = 14;
      if (dateTimePrefs?.timeOfDay === "Morning") hour = 10;
      else if (dateTimePrefs?.timeOfDay === "Evening") hour = 18;

      futureDate.setHours(hour, 0, 0, 0);
      suggestions.push(futureDate.toISOString());
    }

    return suggestions;
  };

  /**
   * #1605 wave 4 — THE BEEN-THERE IMPLEMENTATION THAT LIVED HERE IS DELETED.
   *
   * `handleVisitPress`, its `visitScaleAnim` wrapper, its `mixpanelService
   * .trackExperienceVisited` call, the `isVisited` / `isVisitLoading` /
   * `onVisitPress` / `onRemoveVisitPress` props and the button's three state
   * styles are gone. They were gated on
   *
   *     showVisitButton = isSaved && !hasCalendarEntry && (onVisitPress || onRemoveVisitPress)
   *
   * and `git grep` finds those two props ONLY inside this file. No caller has
   * ever passed either, so the button, its `been_there` / `i_went_here` copy and
   * its `visitService` wiring have never rendered on ANY screen.
   *
   * Deleting it is what makes the control reachable, not what removes it. There
   * is exactly ONE Been-here control in the system and it lives on the plate
   * (`BeenHereControl`), which the expanded hero now mounts — so the control
   * reaches the six entry points that have no collapsed card behind them: Likes,
   * Calendar, chat, both collab sheets and a friend's profile. Wiring this one up
   * instead would have given the sheet a SECOND Been-here, in a different shape,
   * at a different size, with a different state machine, three sections below the
   * first one.
   *
   * Constitution 8: subtract before adding.
   */

  /**
   * #1703 — resolved once, and the ONLY thing that decides whether a Call button
   * exists. A separate `present(card.phone)` test would let the button render
   * for a number the link could not be built from.
   */

  const handleSave = async () => {
    if (isSaving || savingRef.current) {
      return; // Prevent multiple saves
    }

    // Gate: curated card save requires Mingla+
    const isCurated = (card as any).cardType === 'curated' || (card as any).is_curated;
    if (isCurated && !canAccessCurated) {
      onPaywallRequired?.();
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    try {
      await onSave(card);
    } catch (error) {
      console.error('[ActionButtons.handleSave] save failed', error);
      Alert.alert(t('common:error'), t('expanded_details:action_buttons.error_save'));
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleSchedule = () => {
    if (flow.isScheduling || isScheduled || !user?.id) return;

    // Gate: curated card schedule requires Mingla+
    const isCurated = (card as any).cardType === 'curated' || (card as any).is_curated;
    if (isCurated && !canAccessCurated) {
      onPaywallRequired?.();
      return;
    }

    // Always reset and show date/time picker (the flow captures this card).
    flow.begin({ card, isSaved, currentMode, onCardRemoved, onScheduleSuccess, onClose, initialScheduleAt, existingEntryId: openCalendarEntryId });
  };

  /**
   * #1605 wave 4 — SHARE AND "POLICIES & RESERVATIONS" LEFT THIS COMPONENT.
   *
   * Share is on the plate, next to Been-here, because both are IDENTITY actions
   * and the plate is where identity lives.
   *
   * "Policies & Reservations" was a full-width #1f2937 slab gated on
   * `!!card.website` whose handler bailed when `normalizeWebsiteUrl` returned
   * null — a VISIBLE DEAD BUTTON on any non-normalizable website (#1605 bug
   * ledger item 1, Constitution 1). It was a website link wearing a costume, so
   * it is now the Website row in Details, gated on the NORMALIZED url and
   * pre-flighted with `canOpenURL`.
   */

  const { availabilityCheck, isScheduling } = flow;
  const closedMessage =
    flow.hasCheckedAvailability &&
    availabilityCheck &&
    !availabilityCheck.isOpen &&
    !availabilityCheck.isAssumption ? (
      <View style={styles.closedMessageContainer} testID="action-closed-message">
        <Icon name="alert-circle" size={16} color="#9a3412" />
        <Text style={styles.closedMessage}>
          {availabilityCheck.reason ?? t('expanded_details:action_buttons.closed_message')}
        </Text>
      </View>
    ) : null;

  return (
    <View style={styles.pinnedWrap} testID="sheet-action-bar">
      {closedMessage}
      {/* Date/Time Picker Modal: one Mingla calendar sheet (date + time), both platforms (#4523).
          #4832 rework 8 (D2): drawn here only when this bar owns its flow (the
          venue page); in a card it is the card's sibling (SchedulePickerSheet). */}
      {ownsPicker ? <SchedulePickerSheet flow={flow} /> : null}

      {/*
        THE ACTION BAND — slot 3, immediately below the hero, ON BOTH BRANCHES.

        Before this wave the action row was LAST on a single place and MID-SCROLL
        on a curated plan (inside MultiStopPlanView, with Weather, Busyness and
        Timeline rendered BELOW it). There is now one position for the commitment
        actions and it does not depend on what kind of card you opened.

        Height is 92pt and FIXED: 20 + 52 + 20. Whether Reserve renders changes
        the buttons' widths and never the band's height — the same silhouette
        discipline the plate obeys, and the reason the fold below it is a stable
        number the hero can be sized against.

        Save and Schedule carry NO FILL. The indigo #6366F1 Save with a white
        label measured 4.47:1 — below the 4.5 floor, and the only indigo in the
        app. Unfilled, they are identified by a #111827 label at 17.74:1 and a
        #374151 icon at 10.31:1, which is a stronger identification than the fill
        ever was.
      */}
      <View style={styles.pinnedRow}>
        <TrackedTouchableOpacity
          logComponent="ActionButtons"
          logId="save"
          style={[styles.pinnedButton, (isSaving || isSaved) && styles.bandButtonDisabled]}
          onPress={handleSave}
          activeOpacity={0.55}
          disabled={isSaving || isSaved}
          accessibilityRole="button"
          accessibilityState={{ disabled: isSaving || isSaved, selected: isSaved }}
          accessibilityLabel={
            isSaved
              ? t('expanded_details:action_buttons.saved')
              : t('expanded_details:action_buttons.save')
          }
        >
          {isSaving ? (
            <ActivityIndicator size="small" color={SPINE.factValue} />
          ) : (
            <>
              <Icon
                name={isSaved ? 'bookmark' : 'bookmark-outline'}
                size={PINNED_BAR.iconSize}
                color={SPINE.prose}
              />
              <Text
                style={[styles.pinnedLabel, (isSaving || isSaved) && styles.bandLabelDisabled]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
              >
                {isSaved
                  ? t('expanded_details:action_buttons.saved')
                  : t('expanded_details:action_buttons.save')}
              </Text>
            </>
          )}
        </TrackedTouchableOpacity>

        {afterSave}

        {primaryScheduleLabel ? null : (
        <TrackedTouchableOpacity
          logComponent="ActionButtons"
          logId="schedule"
          style={[styles.pinnedButton, (isScheduling || isScheduled) && styles.bandButtonDisabled]}
          onPress={handleSchedule}
          activeOpacity={0.55}
          disabled={isScheduling || isScheduled}
          accessibilityRole="button"
          accessibilityState={{ disabled: isScheduling || isScheduled, selected: isScheduled }}
          accessibilityLabel={
            isScheduled
              ? t('expanded_details:action_buttons.scheduled')
              : t('expanded_details:action_buttons.schedule')
          }
        >
          {isScheduling ? (
            <ActivityIndicator size="small" color={SPINE.factValue} />
          ) : (
            <>
              <Icon
                name={isScheduled ? 'checkmark-circle' : 'calendar-outline'}
                size={PINNED_BAR.iconSize}
                color={SPINE.prose}
              />
              <Text
                style={[
                  styles.pinnedLabel,
                  (isScheduling || isScheduled) && styles.bandLabelDisabled,
                ]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
              >
                {isScheduled
                  ? t('expanded_details:action_buttons.scheduled')
                  : t('expanded_details:action_buttons.schedule')}
              </Text>
            </>
          )}
        </TrackedTouchableOpacity>
        )}

        {onShare ? (
          <View ref={shareControlRef} collapsable={false}>
          <TrackedTouchableOpacity
            logComponent="ActionButtons"
            logId="share"
            style={[styles.pinnedButton, shareBusy && styles.bandButtonDisabled]}
            onPress={onShare}
            activeOpacity={0.55}
            disabled={shareBusy}
            accessibilityRole="button"
            // #4882: always an explicit state. Dropping the prop to undefined left Android's
            // native busy flag set long after the share finished.
            accessibilityState={{ disabled: shareBusy, busy: shareBusy }}
            accessibilityLabel={shareLabel}
          >
            {shareBusy ? (
              <ActivityIndicator size="small" color={SPINE.factValue} />
            ) : (
              <>
                <Icon name="share-outline" size={PINNED_BAR.iconSize} color={SPINE.prose} />
                <Text style={styles.pinnedLabel} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                  {t('cards:sheet.share')}
                </Text>
              </>
            )}
          </TrackedTouchableOpacity>
          </View>
        ) : null}


        {primaryScheduleLabel ? (
          <TrackedTouchableOpacity
            logComponent="ActionButtons"
            logId="schedule_plan"
            testID="sheet-primary-schedule"
            style={[pinnedPrimaryStyles.button, (isScheduling || isScheduled) && styles.bandButtonDisabled]}
            onPress={handleSchedule}
            activeOpacity={0.85}
            disabled={isScheduling || isScheduled}
            accessibilityRole="button"
            accessibilityState={{ disabled: isScheduling || isScheduled, selected: isScheduled }}
            accessibilityLabel={isScheduled ? t('expanded_details:action_buttons.scheduled') : primaryScheduleLabel}
          >
            {isScheduling ? (
              <ActivityIndicator size="small" color={PINNED_PRIMARY.label} />
            ) : (
              <>
                <Icon name={isScheduled ? 'checkmark-circle' : 'calendar-outline'} size={18} color={PINNED_PRIMARY.label} />
                <Text style={pinnedPrimaryStyles.label} numberOfLines={1} maxFontSizeMultiplier={1.2}>
                  {isScheduled ? t('expanded_details:action_buttons.scheduled') : primaryScheduleLabel}
                </Text>
              </>
            )}
          </TrackedTouchableOpacity>
        ) : null}

        {reserve}
      </View>

    </View>
  );
}

const styles = StyleSheet.create({
  bandButtonDisabled: { opacity: 0.4 },
  // #4347 wave 2 — the pinned bar (single place).
  pinnedWrap: {
    paddingHorizontal: PINNED_BAR.paddingH,
    paddingTop: PINNED_BAR.paddingTop,
    borderTopWidth: 1,
    borderTopColor: PINNED_BAR.border,
    backgroundColor: SPINE.paper,
  },
  pinnedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: PINNED_BAR.gap,
  },
  pinnedButton: {
    minWidth: 52,
    height: PINNED_BAR.buttonHeight,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  pinnedLabel: {
    fontSize: PINNED_BAR.labelSize,
    fontWeight: "600",
    color: SPINE.factValue,
  },
  bandLabelDisabled: { color: SPINE.disabledLabel },
  // META-ORCH-0991 Wave B Batch 4: removed the iOS date/time picker <Modal>'s
  // hand-rolled chrome (`modalOverlay` scrim, `backdropTouch`, `modalContent`
  // card). The picker is now a light BaseBottomSheet at ['45%'] with the real
  // gorhom handle + pan-down/backdrop close; only this modal changed.
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#e5e7eb",
  },
  // #4832 rework 10 — the picker's pinned Clear / Done row (calendar styles).
  pickerFooter: {
    paddingTop: 8,
  },
  // #4882: one side inset for the picker's header, body and footer (20 pt,
  // the same as the calendar package's own sheet body).
  pickerInset: {
    paddingHorizontal: 20,
  },
  pickerBody: {
    paddingTop: 8,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "600",
    color: "#111827",
    flex: 1,
    flexShrink: 1,
    marginRight: 8,
  },
  modalHeaderButtons: {
    flexDirection: "row",
    gap: 8,
  },
  modalCancelButton: {
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  modalCancelText: {
    fontSize: 16,
    color: "#6b7280",
  },
  modalConfirmButton: {
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  modalConfirmText: {
    fontSize: 16,
    fontWeight: "600",
    color: "#eb7825",
  },
  dateTimePicker: {
    height: 200,
  },
  /**
   * The scheduling-availability messages keep a tinted panel, and that is the ONE
   * exception in the body. They are SYSTEM MESSAGES about the action the user
   * just attempted, not content sections — the reason the locked-in banner keeps
   * its fill too. Every content section lost its tint; these two did not, because
   * they are not content.
   */
  closedMessageContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#fff7ed",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#eb782566",
    padding: 12,
    marginHorizontal: SPINE.gutter,
    marginBottom: 8,
    gap: 8,
  },
  closedMessage: {
    flex: 1,
    fontSize: 13,
    color: "#9a3412",
    fontWeight: "500",
    lineHeight: 18,
  },
});
