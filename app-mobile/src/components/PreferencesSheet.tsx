import React, { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from "react";
import {
  Text,
  View,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  StatusBar,
  Platform,
  Alert,
  Animated,
  Easing,
  AccessibilityInfo,
  Switch,
  LayoutAnimation,
} from "react-native";
import * as Haptics from 'expo-haptics';
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { SCREEN_WIDTH, SCREEN_HEIGHT } from "../utils/responsive";
import { KeyboardAwareScrollView } from "./ui/KeyboardAwareScrollView";
import { Icon } from './ui/Icon';
import { PreferencesService } from "../services/preferencesService";
import { locationService } from "../services/locationService";
import { offlineService } from "../services/offlineService";
import { enhancedLocationService } from '../services/enhancedLocationService';
import { logAppsFlyerEvent } from "../services/appsFlyerService";
import { useBoardSession } from "../hooks/useBoardSession";
import { usePreferencesData } from "../hooks/usePreferencesData";
import {
  geocodingService,
  AutocompleteSuggestion,
  LocationSearchUnavailableError,
} from "../services/geocodingService";
// ORCH-1361 [location-suggestions] — PlaceDetails is the shared retrieve shape
// the multi-row field emits on pick; the host stores custom_lat/custom_lng
// from details.location and (#4334) the Google place id.
import { type PlaceDetails } from "./location/AddressInput";
import { useQueryClient } from "@tanstack/react-query";
import { mixpanelService } from "../services/mixpanelService";
import { useAppStore } from "../store/appStore";
import { normalizePreferencesForSave } from "../utils/preferencesConverter";
import { toastManager } from "./ui/Toast";

/**
 * #4334 retest N-5 — said INLINE under the location field (a toast renders
 * behind this sheet's modal on iOS). geocodingService already reported the
 * proxy code to Sentry.
 */
export const LOCATION_SEARCH_UNAVAILABLE_COPY =
  'Location search is unavailable right now. Try again, or turn on Use my location.';
import { useTranslation } from 'react-i18next';

import {
  ExperienceTypesSection,
  CategoriesSection,
  PlacesOnMinglaSection,
  TravelModeSection,
  LoadingShimmer,
} from "./PreferencesSheet/PreferencesSections";
// #4490 Explorer W6b: "Places on Mingla" venue-type chips.
import { placesOnMinglaKeys, useHostedVenueTypes } from '../hooks/useHostedVenueTypes';
import { useUserLocation } from '../hooks/useUserLocation';
import { VENUE_TYPE_LABELS } from '@mingla/brand-rendering/venueTypeLabels';
import {
  TravelLimitSection,
  LocationInputSection,
} from "./PreferencesSheet/PreferencesSectionsAdvanced";
import { MultiDayCalendar } from './ui/MultiDayCalendar';
import { ToggleSection } from './PreferencesSheet/ToggleSection';
import { useFeatureGate } from '../hooks/useFeatureGate';
import { CustomPaywallScreen } from './CustomPaywallScreen';
import type { GatedFeature } from '../hooks/useFeatureGate';
import { normalizeCategoryArray, VENUE_TYPE_ICONS } from '../utils/categoryUtils';
import { colors } from '../constants/designSystem';
// META-ORCH-0991 Wave C — the `visible`-prop bottom-sheet path now renders
// inside the shared gorhom primitive (header + scrolling body + sticky Apply
// footer) so all 5 sections scroll and the Apply CTA is reachable. The legacy
// inline full-screen path (visible undefined, from app/index.tsx) is unchanged.
import { BaseBottomSheet } from './ui/BaseBottomSheet';

type DateOptionId = 'today' | 'this_weekend' | 'pick_dates';
export type PreferencesSheetFocusSection = 'travel' | 'location' | 'categories' | 'dates';

// META-ORCH-0991 Wave C — tall fixed snap for the bottom-sheet path. The old
// RN-Modal sheet was SHEET_HEIGHT ≈ SCREEN_HEIGHT * 0.88 (status-bar inset
// trimmed off the top); ['90%'] preserves that near-full-height feel as a true
// swipe-down sheet. Fixed (not enableDynamicSizing) per the playbook §2
// off-screen lesson.
const PREFERENCES_SNAP_POINTS = ['90%'];

const DATE_OPTIONS: { id: DateOptionId; labelKey: string }[] = [
  { id: 'today', labelKey: 'date_options.today' },
  { id: 'this_weekend', labelKey: 'date_options.this_weekend' },
  { id: 'pick_dates', labelKey: 'date_options.pick_dates' },
];

interface PreferencesSheetProps {
  visible?: boolean;
  /** #4832 — this sheet's id in nativeSurfaceStore, so its parent can keep it mounted until its window has gone. */
  surfaceId?: string;
  onClose?: () => void;
  onSave?: (preferences: any) => Promise<boolean | void> | boolean | void;
  accountPreferences?: {
    currency: string;
    measurementSystem: "Metric" | "Imperial";
  };
  // Collaboration mode props — when provided, loads/saves participant prefs into
  // collaboration_sessions.participant_prefs JSONB (the old board_session_preferences
  // table was removed; per-participant prefs now flow through ORCH-0902's
  // pg_aggregate_collab_prefs).
  sessionId?: string;
  sessionName?: string;
  viewParticipantId?: string;
  initialFocusSection?: PreferencesSheetFocusSection;
}

// Experience Types — 7 curated types (kebab-case IDs match edge function)
// Ordered for visual compactness — short labels paired on same row
const experienceTypes = [
  { id: "romantic",      label: "Romantic",       icon: "heart" },
  { id: "first-date",    label: "First Date",    icon: "sparkles" },
  { id: "group-fun",     label: "Group Fun",      icon: "people" },
  { id: "adventurous",   label: "Adventurous",   icon: "compass-outline" },
  { id: "picnic-dates",  label: "Picnic Dates",   icon: "sandwich" },
  { id: "take-a-stroll", label: "Take a Stroll",  icon: "walk-outline" },
];

// ORCH-0434: 8 categories — ordered for visual compactness (short labels paired)
// ORCH-0597 (Slice 5): split "Brunch, Lunch & Casual" into two chips — "Brunch" + "Casual".
// ORCH-0598 (Slice 6): split "Movies & Theatre" into two chips — "Movies" + "Theatre".
// 10 chips total. Balanced 5×2 grid. Theatre uses lucide Drama glyph via 'theater' name.
const categories = [
  { id: 'play',                label: 'Play',                   icon: 'game-controller-outline' },
  { id: 'icebreakers',         label: 'Icebreakers',            icon: 'sparkles' },
  { id: 'nature',              label: 'Nature & Views',         icon: 'trees' },
  { id: 'drinks_and_music',    label: 'Drinks & Music',         icon: 'wine-outline' },
  { id: 'creative_arts',       label: 'Creative & Arts',        icon: 'color-palette-outline' },
  { id: 'movies',              label: 'Movies',                 icon: 'film-new' },
  { id: 'theatre',             label: 'Theatre',                icon: 'theater' },
  { id: 'brunch',              label: 'Brunch',                 icon: 'coffee' },
  { id: 'casual_food',         label: 'Casual',                 icon: 'utensils-crossed' },
  { id: 'upscale_fine_dining', label: 'Fine Dining',            icon: 'chef-hat' },
  // ORCH-1062 Part 2: three quality-grounded "vibe" categories promoted to
  // user-pickable pills (Romantic/Lively/Scenic). Appended as a contiguous trio
  // per DESIGN §3 — preserves the shipped 10-pill order byte-for-byte; the
  // existing flexWrap grid handles the new row. Glyphs (heart-pulse / flame /
  // tree-pine) are distinct from the Romantic INTENT heart, icebreakers sparkles,
  // and nature trees, and all three already exist in Icon.tsx ICON_MAP.
  { id: 'romantic',            label: 'Romantic',               icon: 'heart-pulse' },
  { id: 'lively',              label: 'Lively',                 icon: 'flame' },
  { id: 'scenic',              label: 'Scenic',                 icon: 'tree-pine' },
];

// Travel modes matching database constraint
const travelModes = [
  { id: "walking", label: "Walk", icon: "walk-outline" },
  { id: "biking", label: "Bike", icon: "bicycle-outline" },
  { id: "transit", label: "Bus", icon: "bus-outline" },
  { id: "driving", label: "Drive", icon: "car-outline" },
];

// ORCH-0434: Date option mappings (DB ↔ UI)
const DATE_OPTION_TO_DB: Record<DateOptionId, string> = {
  today: 'today',
  this_weekend: 'this_weekend',
  pick_dates: 'pick_dates',
};

const DB_TO_DATE_OPTION: Record<string, DateOptionId> = {
  today: 'today',
  this_weekend: 'this_weekend',
  pick_dates: 'pick_dates',
  // Legacy compat
  now: 'today',
  'this-weekend': 'this_weekend',
  weekend: 'this_weekend',
  'pick-a-date': 'pick_dates',
  custom: 'pick_dates',
};

export default function PreferencesSheet({
  visible,
  surfaceId,
  onClose,
  onSave,
  accountPreferences,
  sessionId,
  sessionName,
  viewParticipantId,
  initialFocusSection,
}: PreferencesSheetProps) {
  const user = useAppStore((state) => state.user);
  const { profile, setProfile } = useAppStore();
  const queryClient = useQueryClient();
  const { t } = useTranslation(['common', 'preferences']);

  // Feature gating
  const { canAccess } = useFeatureGate();
  const [showPaywall, setShowPaywall] = useState(false);
  const [paywallFeature, setPaywallFeature] = useState<GatedFeature>('custom_starting_point');
  const insets = useSafeAreaInsets();
  // Only load preferences data if modal is visible
  const {
    preferences: loadedPreferences,
    isLoading: preferencesLoading,
    isCollaborationMode,
    updateBoardPreferences,
  } = usePreferencesData(user?.id, sessionId, !!visible);
  const boardSessionResult = useBoardSession(sessionId);
  const viewedParticipantPrefs = viewParticipantId
    ? ((boardSessionResult?.session as any)?.participant_prefs?.[viewParticipantId] ?? null)
    : null;
  const viewedParticipant = viewParticipantId
    ? ((boardSessionResult?.session as any)?.participants ?? []).find((participant: any) => participant.user_id === viewParticipantId)
    : null;
  const viewedParticipantName =
    viewedParticipant?.profiles?.first_name?.trim?.() ||
    viewedParticipant?.profiles?.display_name?.trim?.() ||
    'Participant';
  const isEditable = !viewParticipantId;
  const effectiveLoadedPreferences = viewParticipantId ? viewedParticipantPrefs : loadedPreferences;
  const effectiveIsCollaborationMode = isCollaborationMode || !!viewParticipantId;

  // ORCH-0444: Guard — close preferences sheet if the collab session is deleted while open.
  // When the session is deleted, RecommendationsContext.onSessionLost switches to solo,
  // which changes currentMode, which eventually unmounts the collab UI. But the modal
  // may still be visible during the transition. This guard closes it immediately.
  useEffect(() => {
    if (visible && sessionId && !viewParticipantId && !preferencesLoading && isCollaborationMode === false) {
      // sessionId was provided (we're in collab mode) but usePreferencesData says we're NOT
      // in collab mode — means the session was deleted or became unavailable. Close.
      onClose?.();
    }
  }, [visible, sessionId, viewParticipantId, preferencesLoading, isCollaborationMode, onClose]);

  // ORCH-0446: Reset form state when sessionId changes to prevent stale state leaking
  // between sessions. Without this, switching from Session A to Session B would show
  // Session A's categories in Session B's preferences sheet.
  const prevSessionIdRef = useRef(sessionId);
  const prevViewParticipantIdRef = useRef(viewParticipantId);
  useEffect(() => {
    if (prevSessionIdRef.current !== sessionId || prevViewParticipantIdRef.current !== viewParticipantId) {
      setSelectedIntents([]);
      setSelectedCategories([]);
      setSelectedDateOption('today');
      setSelectedDates([]);
      setSelectedDate(null);
      setIntentToggle(true);
      setCategoryToggle(true);
      setTravelMode('walking');
      setConstraintValue(30);
      setSearchLocation('');
      setInitialPreferences(null);
      prevSessionIdRef.current = sessionId;
      prevViewParticipantIdRef.current = viewParticipantId;
    }
  }, [sessionId, viewParticipantId]);

  // Experience Types (Intents)
  const [selectedIntents, setSelectedIntents] = useState<string[]>([]);

  // Toggle states
  const [intentToggle, setIntentToggle] = useState<boolean>(true);
  const [categoryToggle, setCategoryToggle] = useState<boolean>(true);

  // Categories
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);

  // Refs for synchronous access in toggle callbacks (avoids stale closure bug)
  const selectedIntentsRef = useRef(selectedIntents);
  selectedIntentsRef.current = selectedIntents;
  const selectedCategoriesRef = useRef(selectedCategories);
  selectedCategoriesRef.current = selectedCategories;

  // Selection limit messages
  const [minSelectionMessage, setMinSelectionMessage] = useState(false);

  // Date & Time — ORCH-0434: simplified to 3 options + multi-day calendar
  const [selectedDateOption, setSelectedDateOption] =
    useState<DateOptionId | null>('today');
  const [selectedDates, setSelectedDates] = useState<string[]>([]);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);

  // Travel Mode
  const [travelMode, setTravelMode] = useState<string>("walking");

  // Travel Limit
  const constraintType = 'time' as const;
  const [constraintValue, setConstraintValue] = useState<number | "">(30);


  // Starting Point
  const [useLocation, setUseLocation] = useState<"gps" | "search">("gps");
  const [searchLocation, setSearchLocation] = useState<string>("");
  const [useGpsLocation, setUseGpsLocation] = useState<boolean>(true);
  const [selectedCoords, setSelectedCoords] = useState<{ lat: number; lng: number } | null>(null);
  // #4334 (spec v2 A2/A3) — the Google place id behind selectedCoords, saved as
  // custom_location_place_id so the anchor's coordinates can be refreshed.
  // Null for GPS and for anchors saved before #4334 (left untouched).
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const selectedPlaceIdRef = useRef(selectedPlaceId);
  selectedPlaceIdRef.current = selectedPlaceId;
  const searchLocationRef = useRef(searchLocation);
  searchLocationRef.current = searchLocation;
  const selectedCoordsRef = useRef(selectedCoords);
  selectedCoordsRef.current = selectedCoords;
  // Backup for custom location before GPS toggle clears it (P1-06)
  const savedCustomLocation = useRef<{
    text: string;
    coords: { lat: number; lng: number } | null;
    placeId: string | null;
  }>({ text: '', coords: null, placeId: null });
  const [isRequestingLocation, setIsRequestingLocation] = useState(false);

  // Auto-reset to GPS if user no longer has custom starting point access (downgrade)
  useEffect(() => {
    if (!canAccess('custom_starting_point') && !useGpsLocation) {
      setUseGpsLocation(true);
      setSearchLocation('');
      setSelectedCoords(null);
      setSelectedPlaceId(null);
    }
  }, [canAccess, useGpsLocation]);

  // ORCH-1365 [location-search-relevance] — the device-proximity path for the
  // custom-location field is RETIRED (corrective to ORCH-1361). The field is
  // explicitly a "search a place you are NOT at" field (separate GPS toggle), so
  // resolving the device anchor and biasing the search toward it BURIED the target
  // place for a non-local user (a London-region user searching "lekki nigeria"
  // got London POIs, not Lekki, Lagos — evidence/ORCH-1365 §3). The field now
  // routes through the `places` search mode (place-type filter + trailing-country
  // strip + country ISO bias) which ranks the real place #1 WITHOUT proximity, so
  // the `getLastKnownLocation` effect + `proximity` state are removed. The shared
  // multi-row field still owns its own suggest→retrieve state machine (the old
  // host suggestion state remains GONE). Business venue-name search is untouched
  // (INV-3 / ORCH-1079). enhancedLocationService is still used elsewhere (the GPS
  // deck toggle at handleGpsToggle), so its import stays.
  const locationSectionRef = useRef<View>(null);
  const locationSectionY = useRef<number>(0);
  // #4334 N-5 — the inline "search is unavailable" message (not a toast).
  const [locationUnavailable, setLocationUnavailable] = useState(false);
  const categoriesSectionRef = useRef<View>(null);
  const categoriesSectionY = useRef<number>(0);
  const travelSectionRef = useRef<View>(null);
  const travelSectionY = useRef<number>(0);
  const lastFocusedVisibleRef = useRef(false);

  // Loading states
  const [isSaving, setIsSaving] = useState(false);

  const isSavingRef = useRef(false);
  const isInternalUpdate = useRef(false);
  const scrollRef = useRef<any>(null);

  // Sequential section stagger animation (ORCH-0434 Phase 6B)
  const [reduceMotion, setReduceMotion] = useState(false);
  const sectionAnims = useRef(
    Array.from({ length: 5 }, () => new Animated.Value(0))
  ).current;

  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
  }, []);

  useEffect(() => {
    if (!visible) {
      lastFocusedVisibleRef.current = false;
      return;
    }
    if (lastFocusedVisibleRef.current || !initialFocusSection) return;
    lastFocusedVisibleRef.current = true;

    const targetY =
      initialFocusSection === 'travel'
        ? travelSectionY.current
        : initialFocusSection === 'categories'
          ? categoriesSectionY.current
          : locationSectionY.current;
    setTimeout(() => {
      scrollRef.current?.scrollTo?.({ y: Math.max(0, targetY - 16), animated: true });
    }, 250);
  }, [initialFocusSection, visible]);

  useEffect(() => {
    if (visible && !preferencesLoading) {
      if (reduceMotion) {
        sectionAnims.forEach(anim => anim.setValue(1));
        return;
      }
      // Reset
      sectionAnims.forEach(anim => anim.setValue(0));
      // Stagger: 80ms between each section, 300ms duration
      const delays = [0, 70, 140, 210, 280];
      const timers = delays.map((delay, i) =>
        setTimeout(() => {
          Animated.timing(sectionAnims[i], {
            toValue: 1,
            duration: 300,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }).start();
        }, delay)
      );
      return () => timers.forEach(clearTimeout);
    } else if (!visible) {
      sectionAnims.forEach(anim => anim.setValue(0));
    }
  }, [visible, preferencesLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track initial preferences for change detection
  const [initialPreferences, setInitialPreferences] = useState<any>(null);

  // Default preferences — ORCH-0434: no budget/time slots
  const defaultPreferences = {
    selectedIntents: [] as string[],
    selectedCategories: [] as string[],
    selectedDateOption: 'today' as DateOptionId,
    selectedDates: [] as string[],
    selectedDate: null as Date | null,
    travelMode: 'driving',
    constraintType: 'time' as const,
    constraintValue: 75,
    searchLocation: '',
    intentToggle: true,
    categoryToggle: true,
  };

  // Initialize state from loaded preferences
  useEffect(() => {
    if (!effectiveLoadedPreferences || preferencesLoading || !visible) {
      return;
    }

    if (effectiveIsCollaborationMode) {
      // Narrow type: in collab mode, preferences come from BoardSessionPreferences
      const prefs = effectiveLoadedPreferences as import('../hooks/useBoardSession').BoardSessionPreferences;
      // Load from board session preferences — intents and categories are separate DB columns
      const collabIntents = Array.isArray(prefs.intents) ? prefs.intents : [];
      setSelectedIntents(collabIntents);
      const collabCats = normalizeCategoryArray(
        Array.isArray(prefs.categories) ? prefs.categories : []
      );
      setSelectedCategories(collabCats);
      if (prefs.travel_mode) {
        setTravelMode(prefs.travel_mode);
      }
      // travel_constraint_type is always 'time' — no need to load from DB
      if (prefs.travel_constraint_value !== undefined) {
        setConstraintValue(prefs.travel_constraint_value);
      }
      // Load toggle states
      setIntentToggle(typeof prefs.intent_toggle === 'boolean' ? prefs.intent_toggle : true);
      setCategoryToggle(typeof prefs.category_toggle === 'boolean' ? prefs.category_toggle : true);
      // Load date_option — handle legacy values (ORCH-0434)
      let loadedDateOption: DateOptionId = 'today';
      if (prefs.date_option) {
        loadedDateOption = DB_TO_DATE_OPTION[prefs.date_option] || 'today';
        setSelectedDateOption(loadedDateOption);
      }
      // Load selected dates (multi-day calendar)
      const loadedDates = Array.isArray(prefs.selected_dates) ? prefs.selected_dates : [];
      setSelectedDates(loadedDates);
      if (prefs.datetime_pref) {
        const date = new Date(prefs.datetime_pref);
        if (!isNaN(date.getTime())) {
          setSelectedDate(date);
        }
      }
      // Load location: prefer structured use_gps_location flag, fall back to heuristic (ORCH-0319)
      if (typeof prefs.use_gps_location === 'boolean') {
        const isGps = prefs.use_gps_location;
        setUseGpsLocation(isGps);
        setUseLocation(isGps ? 'gps' : 'search');
        if (!isGps && prefs.custom_location) {
          setSearchLocation(prefs.custom_location);
        } else if (prefs.location) {
          setSearchLocation(prefs.location);
        }
      } else if (prefs.location) {
        // Legacy fallback: guess from location format
        const savedLocation = prefs.location;
        setSearchLocation(savedLocation);
        const isCoordinates = /^-?\d+\.?\d*,\s*-?\d+\.?\d*$/.test(savedLocation);
        setUseLocation(isCoordinates ? 'gps' : 'search');
        setUseGpsLocation(isCoordinates);
      }
      // Restore saved coordinates (ORCH-0319)
      if (prefs.custom_lat != null && prefs.custom_lng != null) {
        setSelectedCoords({
          lat: prefs.custom_lat,
          lng: prefs.custom_lng,
        });
      }

      setInitialPreferences({
        selectedIntents: collabIntents,
        selectedCategories: collabCats,
        selectedDateOption: loadedDateOption,
        selectedDates: loadedDates,
        intentToggle: typeof prefs.intent_toggle === 'boolean' ? prefs.intent_toggle : true,
        categoryToggle: typeof prefs.category_toggle === 'boolean' ? prefs.category_toggle : true,
        selectedDate: prefs.datetime_pref
          ? new Date(prefs.datetime_pref)
          : null,
        travelMode: prefs.travel_mode || "walking",
        constraintType: 'time' as const,
        constraintValue: prefs.travel_constraint_value || 30,
        searchLocation: prefs.custom_location || prefs.location || "",
      });
    } else {
      // Load from solo preferences — intents and categories are separate DB columns
      const soloIntents = Array.isArray((effectiveLoadedPreferences).intents) ? (effectiveLoadedPreferences).intents : [];
      setSelectedIntents(soloIntents);
      const soloCats = normalizeCategoryArray(
        Array.isArray(effectiveLoadedPreferences.categories) ? effectiveLoadedPreferences.categories : []
      );
      setSelectedCategories(soloCats);

      if (effectiveLoadedPreferences.travel_mode) {
        setTravelMode(effectiveLoadedPreferences.travel_mode);
      }

      // travel_constraint_type is always 'time' — no need to load from DB
      if (effectiveLoadedPreferences.travel_constraint_value !== undefined && effectiveLoadedPreferences.travel_constraint_value !== null) {
        setConstraintValue(effectiveLoadedPreferences.travel_constraint_value);
      }

      // Load toggle states
      setIntentToggle(typeof effectiveLoadedPreferences.intent_toggle === 'boolean' ? effectiveLoadedPreferences.intent_toggle : true);
      setCategoryToggle(typeof effectiveLoadedPreferences.category_toggle === 'boolean' ? effectiveLoadedPreferences.category_toggle : true);

      // Load date option — ORCH-0434: new 3-option system with legacy compat
      if (effectiveLoadedPreferences.date_option) {
        setSelectedDateOption(DB_TO_DATE_OPTION[effectiveLoadedPreferences.date_option] || 'today');
      }

      // Load selected dates (multi-day calendar)
      const soloLoadedDates = Array.isArray(effectiveLoadedPreferences.selected_dates) ? effectiveLoadedPreferences.selected_dates : [];
      setSelectedDates(soloLoadedDates);

      if (effectiveLoadedPreferences.datetime_pref) {
        const date = new Date(effectiveLoadedPreferences.datetime_pref);
        if (!isNaN(date.getTime())) {
          setSelectedDate(date);
        }
      }

      const gpsFlag = (effectiveLoadedPreferences).use_gps_location ?? true;
      setUseGpsLocation(gpsFlag);

      if (!gpsFlag && (effectiveLoadedPreferences).custom_location) {
        setSearchLocation((effectiveLoadedPreferences).custom_location);
        setUseLocation("search");
        // Restore saved coordinates so they persist through re-saves
        // without requiring the user to re-select the address.
        if ((effectiveLoadedPreferences).custom_lat != null && (effectiveLoadedPreferences).custom_lng != null) {
          setSelectedCoords({
            lat: (effectiveLoadedPreferences).custom_lat,
            lng: (effectiveLoadedPreferences).custom_lng,
          });
          setSelectedPlaceId(
            (effectiveLoadedPreferences as { custom_location_place_id?: string | null })
              .custom_location_place_id ?? null,
          );
        }
      }

      setInitialPreferences({
        selectedIntents: soloIntents,
        selectedCategories: soloCats,
        selectedDateOption: effectiveLoadedPreferences.date_option
          ? DB_TO_DATE_OPTION[effectiveLoadedPreferences.date_option] || 'today'
          : 'today',
        selectedDates: soloLoadedDates,
        intentToggle: typeof effectiveLoadedPreferences.intent_toggle === 'boolean' ? effectiveLoadedPreferences.intent_toggle : true,
        categoryToggle: typeof effectiveLoadedPreferences.category_toggle === 'boolean' ? effectiveLoadedPreferences.category_toggle : true,
        selectedDate: effectiveLoadedPreferences.datetime_pref
          ? new Date(effectiveLoadedPreferences.datetime_pref)
          : null,
        travelMode: effectiveLoadedPreferences.travel_mode || "walking",
        constraintType: 'time' as const,
        constraintValue: effectiveLoadedPreferences.travel_constraint_value || 30,
        searchLocation: (effectiveLoadedPreferences).custom_location || "",
      });
    }
  }, [effectiveLoadedPreferences, preferencesLoading, visible, effectiveIsCollaborationMode]);

  // All categories always visible — curated pills are independent of category pills
  const filteredCategories = categories;

  // #4490 Explorer W6b: the venue types bookable on Mingla within this travel
  // limit, around the location being edited (GPS: the device's last known
  // place; custom: the picked place). Hidden while loading, on error and when
  // empty; nothing else in the sheet waits for it.
  const deviceLocation = useUserLocation(user?.id, "solo");
  const venueTypeLocation = useMemo(() => {
    if (!useGpsLocation) return selectedCoords;
    const lat = deviceLocation.data?.lat;
    const lng = deviceLocation.data?.lng;
    return typeof lat === "number" && typeof lng === "number" ? { lat, lng } : null;
  }, [useGpsLocation, selectedCoords, deviceLocation.data?.lat, deviceLocation.data?.lng]);
  const hostedVenueTypes = useHostedVenueTypes(venueTypeLocation, travelMode, constraintValue, !!visible);
  // #4490 W6 fix 1 (W6-N5): a saved type not offered here stays visible
  // (selected) so it can be removed; see placesOnMinglaKeys.
  const placesOnMinglaTypes = useMemo(
    () => placesOnMinglaKeys(hostedVenueTypes.isError ? undefined : hostedVenueTypes.data, selectedCategories).map((key) => ({
      key,
      label: VENUE_TYPE_LABELS[key],
      icon: VENUE_TYPE_ICONS[key] ?? 'location',
    })),
    [hostedVenueTypes.data, hostedVenueTypes.isError, selectedCategories],
  );

  // Memoized callbacks — side effects kept outside updater to stay StrictMode-safe
  const handleIntentToggle = useCallback((id: string) => {
    if (!isEditable) return;
    // ORCH-1314 [preferences-sheet-curated-paywall-dead-gate] Change 3 — a locked
    // free user tapping an experience-type pill presents the curated paywall
    // instead of selecting. Short-circuits BEFORE any state mutation. The
    // read-only guard above (isEditable) still wins for participant-view.
    if (!canAccess('curated_cards')) {
      setPaywallFeature('curated_cards');
      setShowPaywall(true);
      return;
    }
    let blocked = false;
    setSelectedIntents((prev) => {
      if (prev.includes(id)) {
        // Can't deselect last one if categories section can't cover us
        const categoriesCanCover = categoryToggle && selectedCategoriesRef.current.length > 0;
        if (prev.length === 1 && !categoriesCanCover) {
          blocked = true;
          return prev;
        }
        return prev.filter(i => i !== id);
      }
      return [...prev, id];
    });
    if (blocked) {
      setMinSelectionMessage(true);
      setTimeout(() => setMinSelectionMessage(false), 2500);
    }
  }, [categoryToggle, isEditable, canAccess]);

  const handleCategoryToggle = useCallback((id: string) => {
    if (!isEditable) return;
    let blocked = false;
    setSelectedCategories((prev) => {
      if (prev.includes(id)) {
        // Can't deselect last one if intents section can't cover us
        const intentsCanCover = intentToggle && selectedIntentsRef.current.length > 0;
        if (prev.length === 1 && !intentsCanCover) {
          blocked = true;
          return prev;
        }
        return prev.filter((c) => c !== id);
      }
      return [...prev, id];
    });
    if (blocked) {
      setMinSelectionMessage(true);
      setTimeout(() => setMinSelectionMessage(false), 2500);
    }
  }, [intentToggle, isEditable]);

  // ORCH-0434: Date option handler (simplified — 3 options, no time slots)
  const handleDateOptionChange = useCallback((option: DateOptionId) => {
    if (!isEditable) return;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedDateOption(option);
    if (option !== 'pick_dates') {
      setSelectedDates([]);
    }
  }, [isEditable]);

  // ORCH-0434: Toggle handlers with mutual exclusion guard
  const handleIntentToggleChange = useCallback((newValue: boolean) => {
    if (!isEditable) return;
    // ORCH-1314 [preferences-sheet-curated-paywall-dead-gate] Change 2 — the
    // curated section is ON by default, so the always-visible Switch is a primary
    // entry point. A locked free user tapping it presents the curated paywall
    // instead of silently flipping. Short-circuits BEFORE any state mutation.
    if (!canAccess('curated_cards')) {
      setPaywallFeature('curated_cards');
      setShowPaywall(true);
      return;
    }
    if (!newValue && !categoryToggle) {
      toastManager.warning(t('preferences:experience_types.min_message'), 2000);
      return;
    }
    setIntentToggle(newValue);
  }, [categoryToggle, isEditable, t, canAccess]);

  const handleCategoryToggleChange = useCallback((newValue: boolean) => {
    if (!isEditable) return;
    if (!newValue && !intentToggle) {
      toastManager.warning(t('preferences:categories.min_message'), 2000);
      return;
    }
    setCategoryToggle(newValue);
  }, [intentToggle, isEditable, t]);

  // ORCH-1361 — plain setter. The shared AddressInput owns the
  // suggest→retrieve list + debounce; while the user types there is no resolved
  // location, so selectedCoords is cleared (a pick re-sets it via onPick).
  const handleLocationInputChange = useCallback((text: string) => {
    if (!isEditable) return;
    setLocationUnavailable(false);
    setSearchLocation(text);
    setSelectedCoords(null);
    setSelectedPlaceId(null);
  }, [isEditable]);

  const handleClearLocation = useCallback(() => {
    if (!isEditable) return;
    setLocationUnavailable(false);
    setSearchLocation('');
    setSelectedCoords(null);
    setSelectedPlaceId(null);
  }, [isEditable]);

  // ORCH-1361 — the shared field fires onPick with the retrieved PlaceDetails
  // (structured coords + formatted address); store them as the custom starting
  // point. The field's own retrieve step already validated the feature.
  const handlePickLocation = useCallback((details: PlaceDetails) => {
    if (!isEditable) return;
    setLocationUnavailable(false);
    setSearchLocation(details.formattedAddress);
    const loc = details.location;
    if (loc && Math.abs(loc.lat) <= 90 && Math.abs(loc.lng) <= 180) {
      setSelectedCoords({ lat: loc.lat, lng: loc.lng });
      setSelectedPlaceId(details.placeId || null);
    } else {
      setSelectedCoords(null);
      setSelectedPlaceId(null);
    }
  }, [isEditable]);

  const handleGpsToggle = useCallback((value: boolean) => {
    setLocationUnavailable(false);
    if (!isEditable) return;
    setUseGpsLocation(value);
    if (value) {
      // Save custom location before clearing so toggle-off can restore it
      savedCustomLocation.current = {
        text: searchLocationRef.current,
        coords: selectedCoordsRef.current,
        placeId: selectedPlaceIdRef.current,
      };
      setSearchLocation('');
      setSelectedCoords(null);
      setSelectedPlaceId(null);
    } else {
      // Restore previously saved custom location
      setSearchLocation(savedCustomLocation.current.text);
      setSelectedCoords(savedCustomLocation.current.coords);
      setSelectedPlaceId(savedCustomLocation.current.placeId);
    }
  }, [isEditable, user?.id, setProfile]);

  const hasChanges = useMemo(() => {
    if (!initialPreferences) return true;

    const arraysEqual = (a: any[], b: any[]) => {
      if (a.length !== b.length) return false;
      const sortedA = [...a].sort();
      const sortedB = [...b].sort();
      return sortedA.every((val, idx) => val === sortedB[idx]);
    };

    const datesEqual = (a: Date | null, b: Date | null) => {
      if (a === null && b === null) return true;
      if (a === null || b === null) return false;
      return a.getTime() === b.getTime();
    };

    if (!arraysEqual(selectedIntents, initialPreferences.selectedIntents)) return true;
    if (!arraysEqual(selectedCategories, initialPreferences.selectedCategories)) return true;
    if (selectedDateOption !== initialPreferences.selectedDateOption) return true;
    if (!arraysEqual([...selectedDates].sort(), [...(initialPreferences.selectedDates || [])].sort())) return true;
    if (intentToggle !== initialPreferences.intentToggle) return true;
    if (categoryToggle !== initialPreferences.categoryToggle) return true;
    if (!datesEqual(selectedDate, initialPreferences.selectedDate)) return true;
    if (travelMode !== initialPreferences.travelMode) return true;
    if (constraintValue !== initialPreferences.constraintValue) return true;
    if (searchLocation !== initialPreferences.searchLocation) return true;

    return false;
  }, [
    initialPreferences,
    selectedIntents,
    selectedCategories,
    selectedDateOption,
    selectedDates,
    selectedDate,
    intentToggle,
    categoryToggle,
    travelMode,
    constraintValue,
    searchLocation,
  ]);

  // ORCH-0434: Form completion logic — location + date + pills + travel
  const isFormComplete = useMemo(() => {
    // Location: GPS is always valid. Custom text can be auto-resolved on Apply.
    const hasLocation = useGpsLocation || searchLocation.trim().length > 0;

    // Every toggled-ON section must have at least 1 selection
    const intentsOk = !intentToggle || selectedIntents.length > 0;
    const categoriesOk = !categoryToggle || selectedCategories.length > 0;
    // At least one toggle must be ON
    const atLeastOneToggle = intentToggle || categoryToggle;
    const hasPills = intentsOk && categoriesOk && atLeastOneToggle;

    const hasDate = selectedDateOption !== null;
    const hasDateDetails = selectedDateOption === 'pick_dates'
      ? selectedDates.length > 0
      : true;

    const hasTravel = typeof constraintValue === 'number' && constraintValue >= 5;

    return hasLocation && hasPills && hasDate && hasDateDetails && hasTravel;
  }, [useGpsLocation, searchLocation, selectedCoords,
      intentToggle, categoryToggle, selectedIntents, selectedCategories,
      selectedDateOption, selectedDates, constraintValue]);

  // Per-section warnings — shown as orange pills on incomplete sections
  const sectionWarnings = useMemo(() => {
    if (isFormComplete) return { location: null, when: null, intents: null, categories: null, travelMode: null, travelLimit: null };
    const hasLocation = useGpsLocation || searchLocation.trim().length > 0;
    return {
      location: !hasLocation ? "Add a starting point" : null,
      when: selectedDateOption === null ? "Pick a date"
        : (selectedDateOption === 'pick_dates' && selectedDates.length === 0) ? "Select dates"
        : null,
      intents: (intentToggle && selectedIntents.length === 0) ? "Pick an experience" : null,
      categories: (categoryToggle && selectedCategories.length === 0) ? "Pick a category" : null,
      travelMode: null, // travel mode always has a default
      travelLimit: (typeof constraintValue !== 'number' || constraintValue < 5) ? "Set travel distance" : null,
    };
  }, [isFormComplete, useGpsLocation, searchLocation, selectedCoords,
      selectedDateOption, selectedDates,
      intentToggle, selectedIntents, categoryToggle, selectedCategories,
      constraintValue]);

  const ctaHintText = useMemo(() => {
    if (isFormComplete) return null;
    // Show first incomplete section's warning as the CTA hint
    return sectionWarnings.location
      || sectionWarnings.when
      || sectionWarnings.intents
      || sectionWarnings.categories
      || sectionWarnings.travelLimit
      || "Almost there";
  }, [isFormComplete, sectionWarnings]);

  const countChanges = useCallback((): number => {
    if (!initialPreferences) return 1;

    let changes = 0;

    const arraysEqual = (a: any[], b: any[]) => {
      if (a.length !== b.length) return false;
      const sortedA = [...a].sort();
      const sortedB = [...b].sort();
      return sortedA.every((val, idx) => val === sortedB[idx]);
    };

    if (!arraysEqual(selectedIntents, initialPreferences.selectedIntents))
      changes++;
    if (!arraysEqual(selectedCategories, initialPreferences.selectedCategories))
      changes++;
    if (selectedDateOption !== initialPreferences.selectedDateOption) changes++;
    if (!arraysEqual([...selectedDates].sort(), [...(initialPreferences.selectedDates || [])].sort())) changes++;
    if (intentToggle !== initialPreferences.intentToggle) changes++;
    if (categoryToggle !== initialPreferences.categoryToggle) changes++;

    const datesEqual = (a: Date | null, b: Date | null) => {
      if (a === null && b === null) return true;
      if (a === null || b === null) return false;
      return a.getTime() === b.getTime();
    };
    if (!datesEqual(selectedDate, initialPreferences.selectedDate)) changes++;

    if (travelMode !== initialPreferences.travelMode) changes++;
    if (constraintValue !== initialPreferences.constraintValue) changes++;
    if (searchLocation !== initialPreferences.searchLocation) changes++;

    return changes;
  }, [
    initialPreferences,
    selectedIntents,
    selectedCategories,
    selectedDateOption,
    selectedDates,
    selectedDate,
    intentToggle,
    categoryToggle,
    travelMode,
    constraintValue,
    searchLocation,
  ]);

  const handleReset = useCallback(() => {
    if (!isEditable) return;
    mixpanelService.trackPreferencesReset(isCollaborationMode);
    setSelectedIntents(defaultPreferences.selectedIntents);
    setSelectedCategories(defaultPreferences.selectedCategories);
    setSelectedDateOption(defaultPreferences.selectedDateOption);
    setSelectedDates(defaultPreferences.selectedDates);
    setSelectedDate(defaultPreferences.selectedDate);
    setIntentToggle(defaultPreferences.intentToggle);
    setCategoryToggle(defaultPreferences.categoryToggle);
    setTravelMode(defaultPreferences.travelMode);
    setConstraintValue(defaultPreferences.constraintValue);
    setSearchLocation(defaultPreferences.searchLocation);
  }, [isCollaborationMode, isEditable]);

  const handleApplyPreferences = useCallback(async () => {
    if (!isEditable) return;
    if (isSavingRef.current) return;
    isSavingRef.current = true;

    let effectiveSearchLocation = searchLocation;
    let effectiveSelectedCoords = selectedCoords;
    let effectivePlaceId = selectedPlaceId;

    // ORCH-0943 Fix B1: typed custom-location text must resolve to coords before
    // either solo or collab save can proceed. State updates below are only for UI;
    // payload construction uses these local variables to avoid React batching staleness.
    if (
      !useGpsLocation &&
      searchLocation.trim().length > 0 &&
      effectiveSelectedCoords === null
    ) {
      let resolvedSuggestion: AutocompleteSuggestion | null = null;
      let resolvedCoords: { lat: number; lng: number } | null = null;

      try {
        const results = await geocodingService.autocomplete(searchLocation);
        resolvedSuggestion = results[0] ?? null;
        if (resolvedSuggestion) {
          const coords = resolvedSuggestion.location ?? null;
          if (coords && Math.abs(coords.lat) <= 90 && Math.abs(coords.lng) <= 180) {
            resolvedCoords = coords;
          }
        }
      } catch (err) {
        // #4334 A3.4 — search is DOWN, which is not "no match": say so and save
        // nothing. geocodingService reported the proxy code to Sentry.
        isSavingRef.current = false;
        if (!(err instanceof LocationSearchUnavailableError)) {
          console.warn('[ORCH-0943] auto-resolve failed', err);
        }
        // #4334 N-5 — inline under the field, scrolled into view; a toast here
        // renders behind the sheet's modal on iOS.
        // #4334 R3-3 — Lock It In sits at the bottom of the sheet, so on a small
        // phone the message appears above the visible area: scroll the sheet's
        // own scroller (bound below via scrollProps.ref) up to it, and announce
        // it so a screen-reader user hears it wherever focus is.
        setLocationUnavailable(true);
        scrollRef.current?.scrollTo?.({ y: Math.max(0, locationSectionY.current - 16), animated: true });
        AccessibilityInfo.announceForAccessibility(LOCATION_SEARCH_UNAVAILABLE_COPY);
        return;
      }

      if (!resolvedSuggestion || !resolvedCoords) {
        isSavingRef.current = false;
        toastManager.warning('Tap a suggestion to set your location.', 3000);
        return;
      }

      effectiveSearchLocation =
        resolvedSuggestion.fullAddress ||
        resolvedSuggestion.displayName ||
        searchLocation.trim();
      effectiveSelectedCoords = resolvedCoords;
      effectivePlaceId = resolvedSuggestion.placeId ?? null;
      setSearchLocation(effectiveSearchLocation);
      setSelectedCoords(effectiveSelectedCoords);
      setSelectedPlaceId(effectivePlaceId);
    }

    const customLocationValue = useGpsLocation
      ? null
      : effectiveSearchLocation || null;

    // Normalize location fields for consistency
    const normalized = normalizePreferencesForSave({
      date_option: selectedDateOption ? DATE_OPTION_TO_DB[selectedDateOption] : null,
      datetime_pref: selectedDate ? selectedDate.toISOString() : null,
      use_gps_location: useGpsLocation,
      custom_location: customLocationValue,
    });

    const finalCategories = selectedCategories;
    const finalIntents = selectedIntents;

    // ORCH-0434: Clean payload — no budget, price tiers, or time slots
    const preferences = {
      selectedIntents: finalIntents,
      selectedCategories: finalCategories,
      dateOption: selectedDateOption,
      selectedDates,
      selectedDate: normalized.datetime_pref || selectedDate?.toISOString(),
      travelMode,
      constraintType,
      constraintValue,
      useLocation,
      searchLocation: effectiveSearchLocation,
      useGpsLocation: normalized.use_gps_location ?? useGpsLocation,
      custom_location: normalized.custom_location ?? customLocationValue,
      custom_lat: effectiveSelectedCoords?.lat ?? null,
      custom_lng: effectiveSelectedCoords?.lng ?? null,
      // #4334 A2/A3 — the Google place id of a picked or typed custom location;
      // null with GPS on.
      custom_location_place_id: useGpsLocation ? null : (effectivePlaceId ?? null),
      intentToggle,
      categoryToggle,
    };

    // === ORCH-0446: Two close behaviors ===
    // Collab: save first, close on success, error if fails (sheet stays open)
    // Solo: close immediately, fire-and-forget save (existing behavior preserved)
    if (!isCollaborationMode) {
      onClose?.();
    }

    // Save + invalidate
    (async () => {
      try {
        if (isCollaborationMode) {
          // PARITY: This is the SOLE preference sheet for both solo and collab modes.
          // CollaborationPreferences.tsx was deleted (ORCH-0316) — this file is the single source of truth.

          // Resolve GPS coordinates for collab persistence (ORCH-0394).
          // Solo passes location inline in API body (resolved at query time by useUserLocation).
          // Collab MUST persist coords to DB because the server aggregates multiple participants'
          // preferences server-side and can't access the device's GPS.
          let collabLat: number | null = effectiveSelectedCoords?.lat ?? null;
          let collabLng: number | null = effectiveSelectedCoords?.lng ?? null;

          if (useGpsLocation && collabLat == null) {
            try {
              const gps = await enhancedLocationService.getCurrentLocation();
              if (gps) {
                collabLat = gps.latitude;
                collabLng = gps.longitude;
              }
            } catch {
              // GPS failed — save without coords. Server fallback chain provides defense-in-depth.
            }
          }

          // ORCH-0434: Clean collab save — no budget, price tiers, time slots
          const rawDbPrefs: any = {
            categories: finalCategories,
            intents: finalIntents,
            travel_mode: travelMode,
            travel_constraint_type: 'time' as const,
            travel_constraint_value:
              typeof constraintValue === "number" ? constraintValue : 30,
            datetime_pref: selectedDate ? selectedDate.toISOString() : null,
            date_option: selectedDateOption
              ? DATE_OPTION_TO_DB[selectedDateOption]
              : 'today',
            selected_dates: selectedDates.length > 0 ? selectedDates : null,
            use_gps_location: useGpsLocation,
            custom_location: customLocationValue,
            custom_lat: collabLat,
            custom_lng: collabLng,
            intent_toggle: intentToggle,
            category_toggle: categoryToggle,
          };

          const dbPrefs = normalizePreferencesForSave(rawDbPrefs);

          if (effectiveSearchLocation) {
            (dbPrefs as Record<string, unknown>).location = effectiveSearchLocation;
          }

          await updateBoardPreferences(dbPrefs);
          // ORCH-0446: Collab save succeeded — close sheet now
          if (isCollaborationMode) {
            onClose?.();
          }
        } else {
          // ORCH-0904 (2026-05-21): solo-mode GPS snapshot at Apply — mirrors the
          // collab branch's pattern at lines 861-871. Without this, the deck refetch
          // reads useUserLocation's 5-min-stale React Query cache and anchors to
          // pre-move coordinates while user is mobile (e.g. driving). See
          // Mingla_Artifacts/reports/INVESTIGATION_ORCH-0904_SOLO_MODE_STALE_GPS.md.
          let soloFreshGpsLat: number | null = null;
          let soloFreshGpsLng: number | null = null;
          if (useGpsLocation && selectedCoords?.lat == null) {
            try {
              const gps = await enhancedLocationService.getCurrentLocation();
              if (gps) {
                soloFreshGpsLat = gps.latitude;
                soloFreshGpsLng = gps.longitude;
              }
            } catch {
              // GPS failed — proceed without fresh coords. `useUserLocation` will
              // fall through to its existing 13s timeout + last-known fallback chain.
            }
          }
          if (onSave) {
            await Promise.resolve(
              onSave({
                ...preferences,
                freshGpsLat: soloFreshGpsLat,
                freshGpsLng: soloFreshGpsLng,
              }),
            );
          }
        }
        // ORCH-0699 D-OBS-4: Record EFFECTIVE counts/arrays so analytics match
        // what the deck actually receives. Raw counts misled "% users who picked
        // X" reports — we kept attributing pills the deck never saw because the
        // toggle gate (introduced in this same fix) makes hidden-section pills
        // invisible to the deck. Use LOCAL intentToggle/categoryToggle state
        // (lines 206-207), NOT userPrefs.* — at save time, local state is the
        // source of truth (cache hasn't been written yet).
        // Diagnostic fields (OQ-3) preserve raw counts + toggle bools so PMs
        // can see opt-out rate and section-disable behavior in Mixpanel.
        const effectiveCategoriesAnalytics = categoryToggle ? finalCategories : [];
        const effectiveIntentsAnalytics = intentToggle ? finalIntents : [];

        logAppsFlyerEvent('preferences_updated', {
          is_collaboration: isCollaborationMode,
          categories_count: effectiveCategoriesAnalytics.length,
          intents_count: effectiveIntentsAnalytics.length,
        });
        mixpanelService.trackPreferencesUpdated({
          isCollaborationMode,
          changesCount: effectiveCategoriesAnalytics.length + effectiveIntentsAnalytics.length,
          intents: effectiveIntentsAnalytics,
          categories: effectiveCategoriesAnalytics,
          travelMode,
          constraintType: 'time',
          constraintValue: typeof constraintValue === 'number' ? constraintValue : 30,
          dateOption: selectedDateOption ?? null,
          // ORCH-0699 D-OBS-4 diagnostic fields (OQ-3) — raw vs effective + toggle state
          intent_toggle_on: intentToggle,
          category_toggle_on: categoryToggle,
          categories_raw_count: finalCategories.length,
          intents_raw_count: finalIntents.length,
        });
      } catch (error) {
        console.warn("[PreferencesSheet] Save failed:", error);
        if (isCollaborationMode) {
          // ORCH-0446 R8.4: Sheet stays open for collab — user can retry or dismiss
          toastManager.error("Couldn't save. Check your connection and try again.", 4000);
          isSavingRef.current = false;
          return;
        }
        toastManager.error(t('preferences:sheet.save_error'), 4000);
      }

      // RELIABILITY: DO NOT add invalidateQueries here. AppHandlers.handleSavePreferences
      // already handles via: (1) optimistic cache set, (2) preferencesRefreshKey bump,
      // (3) deck history reset on hash change. Adding invalidateQueries(["userPreferences"])
      // causes a RACE: server refetch returns OLD prefs (DB write hasn't completed) and
      // overwrites the optimistic cache. This was the root cause of "wrong cards after
      // preference change" bug.

    })();

    isSavingRef.current = false;
    setIsSaving(false);
  }, [
    selectedIntents,
    selectedCategories,
    selectedDateOption,
    selectedDates,
    selectedDate,
    intentToggle,
    categoryToggle,
    travelMode,
    constraintType,
    constraintValue,
    useLocation,
    searchLocation,
    useGpsLocation,
    selectedCoords,
    selectedPlaceId,
    isCollaborationMode,
    isEditable,
    updateBoardPreferences,
    user?.id,
    queryClient,
    onSave,
    onClose,
  ]);

  // ── META-ORCH-0991 Wave C: header / body / footer split ───────────────────
  // The 5 sections are rendered as the BODY, the title as the HEADER slot, and
  // the Apply/Reset row as the sticky FOOTER slot, so the gorhom
  // BottomSheetScrollView owns the scroll (the old KeyboardAwareScrollView, a
  // raw RN <ScrollView>, defeated gorhom's content-size + pan→scroll handoff and
  // refused to scroll past ~3 of 5 sections). The legacy inline path (visible
  // undefined) re-wraps the SAME body in the original KeyboardAwareScrollView +
  // absolute footer so its full-screen behavior is byte-identical.
  const headerContent = (
    <View style={styles.header}>
      <View style={styles.titleContainer}>
        {!isEditable ? (
          <>
            <Text style={styles.subtitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
              {viewedParticipantName}'s picks (read-only)
            </Text>
            <Text style={styles.sessionBannerHint}>View-only session preferences</Text>
          </>
        ) : isCollaborationMode && sessionName ? (
          <>
            <Text style={styles.subtitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
              {t('preferences:sheet.session_vibes', { name: sessionName })}
            </Text>
            {/* ORCH-0446 R4.2: Session banner — visual indicator of collab mode */}
            <Text style={styles.sessionBannerHint}>Your picks for this session</Text>
          </>
        ) : (
          <Text style={styles.title}>{t('preferences:sheet.title')}</Text>
        )}
      </View>
    </View>
  );

  const bodyContent = (
    <>
          {/* 1. Starting Point — moved to top (ORCH-0434) */}
          <Animated.View style={{
            opacity: sectionAnims[0],
            transform: [{ translateY: sectionAnims[0].interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
          }}>
          <View
            ref={locationSectionRef}
            style={[
              styles.section,
              { marginTop: 20 },
              !isEditable && styles.readOnlySection,
              (initialFocusSection === 'location' || initialFocusSection === 'dates') && styles.focusedSection,
            ]}
            onLayout={(event) => {
              const { y } = event.nativeEvent.layout;
              locationSectionY.current = y;
            }}
          >
            <Text style={styles.sectionTitle}>Where should we look, and when?</Text>

            <LocationInputSection
              searchLocation={searchLocation}
              onLocationInputChange={handleLocationInputChange}
              onClearLocation={handleClearLocation}
              onPickLocation={handlePickLocation}
              hasSelected={selectedCoords != null}
              useGpsLocation={useGpsLocation}
              onToggleGps={handleGpsToggle}
              isLocked={!canAccess('custom_starting_point')}
              onLockedTap={() => {
                if (!isEditable) return;
                setPaywallFeature('custom_starting_point');
                setShowPaywall(true);
              }}
            />
            {locationUnavailable && !useGpsLocation ? (
              <View
                style={styles.sectionWarningPill}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                testID="preferences-location-unavailable"
              >
                <Text style={styles.sectionWarningText}>{LOCATION_SEARCH_UNAVAILABLE_COPY}</Text>
              </View>
            ) : null}
            {sectionWarnings.location && (
              <View style={styles.sectionWarningPill}>
                <Text style={styles.sectionWarningText}>{sectionWarnings.location}</Text>
              </View>
            )}

            {/* Date option pills — today / this weekend / pick dates */}
            <View style={styles.datePillsRow}>
              {DATE_OPTIONS.map(option => {
                const isSelected = selectedDateOption === option.id;
                return (
                  <TouchableOpacity
                    key={option.id}
                    onPress={() => handleDateOptionChange(option.id)}
                    style={[
                      styles.datePill,
                      isSelected && styles.datePillSelected,
                    ]}
                    activeOpacity={0.7}
                    disabled={!isEditable}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected, disabled: !isEditable }}
                    accessibilityLabel={t(`preferences:${option.labelKey}`)}
                  >
                    <Text
                      style={[
                        styles.datePillText,
                        isSelected && styles.datePillTextSelected,
                      ]}
                    >
                      {t(`preferences:${option.labelKey}`)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {selectedDateOption === 'pick_dates' && (
              <View style={styles.calendarWrapper}>
                <MultiDayCalendar
                  selectedDates={selectedDates}
                  onDatesChange={isEditable ? setSelectedDates : () => {}}
                />
              </View>
            )}

            {sectionWarnings.when && (
              <View style={styles.sectionWarningPill}>
                <Text style={styles.sectionWarningText}>{sectionWarnings.when}</Text>
              </View>
            )}
          </View>

          </Animated.View>

          {/* 2. Intents (with toggle) */}
          <Animated.View style={{
            opacity: sectionAnims[1],
            transform: [{ translateY: sectionAnims[1].interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
          }}>
          <ToggleSection
            title="See curated experiences?"
            isOn={intentToggle}
            onToggle={handleIntentToggleChange}
            disabled={!categoryToggle || !isEditable}
            warning={sectionWarnings.intents}
          >
            <ExperienceTypesSection
              experienceTypes={experienceTypes}
              selectedIntents={selectedIntents}
              onIntentToggle={handleIntentToggle}
              minMessage={minSelectionMessage}
              // ORCH-1314 Change 1 — wire the curated gate to the real signal. Was
              // a dead hardcoded false that hid the lock banner and made the curated
              // paywall unreachable for free users. `canAccess` is Mingla+-only for
              // `curated_cards` (tierLimits.ts) — policy unchanged.
              isCuratedLocked={!canAccess('curated_cards')}
              onLockedTap={() => {
                if (!isEditable) return;
                setPaywallFeature('curated_cards');
                setShowPaywall(true);
              }}
            />
          </ToggleSection>

          </Animated.View>

          {/* 3. Categories (with toggle) */}
          <Animated.View style={{
            opacity: sectionAnims[2],
            transform: [{ translateY: sectionAnims[2].interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
          }}>
          <View
            ref={categoriesSectionRef}
            onLayout={(event) => {
              categoriesSectionY.current = event.nativeEvent.layout.y;
            }}
            style={[
              !isEditable && styles.readOnlySection,
              initialFocusSection === 'categories' && styles.focusedSection,
            ]}
          >
          <ToggleSection
            title="See popular options?"
            isOn={categoryToggle}
            onToggle={handleCategoryToggleChange}
            disabled={!intentToggle || !isEditable}
            warning={sectionWarnings.categories}
          >
            <CategoriesSection
              filteredCategories={filteredCategories}
              selectedCategories={selectedCategories}
              onCategoryToggle={handleCategoryToggle}
              minMessage={minSelectionMessage}
            />
            {placesOnMinglaTypes.length > 0 ? (
              <PlacesOnMinglaSection
                title={t('preferences:places_on_mingla_title', 'Places on Mingla')}
                types={placesOnMinglaTypes}
                selectedCategories={selectedCategories}
                onCategoryToggle={handleCategoryToggle}
              />
            ) : null}
          </ToggleSection>
          </View>

          </Animated.View>

          {/* 4. How are you rolling? */}
          <Animated.View style={{
            opacity: sectionAnims[3],
            transform: [{ translateY: sectionAnims[3].interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
          }}>
          <View
            ref={travelSectionRef}
            style={[
              styles.section,
              !isEditable && styles.readOnlySection,
              initialFocusSection === 'travel' && styles.focusedSection,
            ]}
            onLayout={(event) => {
              travelSectionY.current = event.nativeEvent.layout.y;
            }}
          >
            <Text style={styles.sectionTitle}>How are you rolling?</Text>
            <TravelModeSection
              travelModes={travelModes}
              travelMode={travelMode}
              onTravelModeChange={isEditable ? setTravelMode : () => {}}
            />
          </View>
          </Animated.View>

          {/* 5. How far? */}
          <Animated.View style={{
            opacity: sectionAnims[4],
            transform: [{ translateY: sectionAnims[4].interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
          }}>
          <View style={[styles.section, !isEditable && styles.readOnlySection]}>
            <Text style={styles.sectionTitle}>How far?</Text>
            <TravelLimitSection
            constraintValue={constraintValue}
            onConstraintValueChange={(text) => {
              if (!isEditable) return;
              const numericValue = text.replace(/[^0-9]/g, "");
              if (numericValue === "") {
                setConstraintValue("");
                return;
              }
              const val = Number(numericValue);
              // Accept any value while typing — validation happens in isFormComplete (>= 5)
              if (val <= 120) {
                setConstraintValue(val);
              }
            }}
            onFocus={() => {
              if (!isEditable) return;
              // Force scroll to bottom so keyboard doesn't cover the input
              // The KeyboardAwareScrollView auto-scrolls on keyboard show,
              // but this ensures it works when keyboard is already open
              setTimeout(() => {
                scrollRef.current?.scrollToEnd?.({ animated: true });
              }, 300);
            }}
          />
            {sectionWarnings.travelLimit && (
              <View style={styles.sectionWarningPill}>
                <Text style={styles.sectionWarningText}>{sectionWarnings.travelLimit}</Text>
              </View>
            )}
          </View>
          </Animated.View>
    </>
  );

  const footerContent = isEditable ? (
    <View style={styles.footerButtonsContainer}>
      <TouchableOpacity
        onPress={handleApplyPreferences}
        style={[
          styles.applyButton,
          (isSaving || !isFormComplete || !hasChanges) && styles.applyButtonDisabled,
        ]}
        disabled={isSaving || !isFormComplete || !hasChanges}
        accessibilityLabel={ctaHintText ?? (hasChanges ? `${t('preferences:sheet.lock_it_in')}, ${countChanges()} changes` : t('preferences:sheet.lock_it_in'))}
        accessibilityState={{ disabled: isSaving || !isFormComplete || !hasChanges }}
      >
        {isSaving ? (
          <View style={styles.buttonLoadingContainer}>
            <ActivityIndicator size="small" color="#ffffff" />
            <Text style={styles.applyButtonText}>{t('preferences:sheet.saving')}</Text>
          </View>
        ) : (
          <Text style={styles.applyButtonText}>
            {!isFormComplete && ctaHintText
              ? ctaHintText
              : isFormComplete && !hasChanges
                ? "No changes to save"
                : hasChanges
                  ? t('preferences:sheet.lock_it_in_count', { count: countChanges() })
                  : t('preferences:sheet.lock_it_in')}
          </Text>
        )}
      </TouchableOpacity>
      <TouchableOpacity
        onPress={handleReset}
        style={styles.resetButton}
        disabled={isSaving}
      >
        <Text style={styles.resetButtonText}>{t('preferences:sheet.start_over')}</Text>
      </TouchableOpacity>
    </View>
  ) : null;

  // ORCH-1315 [preferences-custom-location-paywall-not-firing] — the preferences
  // sheet renders inside a BaseBottomSheet `wrapInRNModal` RN-Modal window. A bare
  // nested <CustomPaywallScreen> RN Modal will NOT reliably present over the sheet
  // on iOS (F-1: modal-over-modal race → the paywall silently never appears), which
  // broke BOTH the custom-location (GPS) and curated toggles. `presentInline` makes
  // this single shared element render as an in-window overlay instead, so it
  // z-stacks inside the sheet's Modal window and actually appears. It is routed
  // through BaseBottomSheet's VIEWPORT-FIXED `overlay` slot below (sheet path) — a
  // sibling of the gorhom sheet, NOT a scroll child — so it covers the visible
  // sheet at any scroll offset. See I-PROPOSED-1315-PAYWALL-PRESENTS-FROM-SHEET.
  const paywall = (
    <CustomPaywallScreen
      isVisible={showPaywall}
      onClose={() => setShowPaywall(false)}
      userId={user?.id ?? ''}
      feature={paywallFeature}
      presentInline
    />
  );

  // Legacy inline body (full-screen, visible undefined): re-wraps the same body
  // in the original SafeAreaView + KeyboardAwareScrollView + absolute footer so
  // its behavior is byte-identical to before this conversion.
  const legacyInlineContent = (
    <>
      <SafeAreaView style={styles.container} edges={[]}>
        <StatusBar barStyle="dark-content" />
        {headerContent}
        <View style={{ flex: 1 }}>
          <KeyboardAwareScrollView
            ref={scrollRef}
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {bodyContent}
          </KeyboardAwareScrollView>
          {isEditable && (
            <View style={[styles.footer, { paddingBottom: 48 }]}>
              {footerContent}
            </View>
          )}
        </View>
      </SafeAreaView>
      {paywall}
    </>
  );

  // ── Bottom-sheet path (visible prop supplied) ─────────────────────────────
  // META-ORCH-0991 Wave C: shared gorhom BaseBottomSheet. Tall fixed snap
  // (['90%'], matching the old SHEET_HEIGHT ≈ 88% + status-bar inset).
  //
  // ROOT-CAUSE NOTE (why the prior 4 attempts couldn't scroll): the title, the
  // 5 sections, AND the Apply/Reset footer are ALL rendered as DIRECT children
  // of scrollMode="scroll" (gorhom's own BottomSheetScrollView) — we do NOT use
  // the primitive's `header` / `stickyFooter` slots here. Those slots wrap the
  // BottomSheetScrollView inside an intermediate flexed <BottomSheetView>, which
  // makes the scrollable a non-direct descendant of <BottomSheet> and breaks
  // gorhom's content-pan→scroll handoff (sim-proven: with a `header` slot the
  // body would not scroll past ~3 of 5 sections; as direct scroll children it
  // scrolls top-to-bottom and Apply is reachable). The "Your Vibe" title and the
  // Apply/Reset row therefore scroll WITH the content (acceptable — the prior
  // RN-Modal sheet also scrolled the title via KeyboardAwareScrollView).
  //
  // wrapInRNModal z-stacks above the floating GlassBottomNav / chat input (the
  // sheet mounts from app/index.tsx + MessageInterface/CollabDeckSheet, all over
  // the tab bar). Pan-down + backdrop-press close via onClose. Android
  // hardware-back is wired by the RN-Modal wrap. Stock gorhom motion. Cream
  // canvas (#fff9f5) preserved via backgroundStyle.
  if (typeof visible !== "undefined") {
    return (
      <>
        <BaseBottomSheet
          visible={!!visible}
          surfaceId={surfaceId}
          onClose={() => onClose?.()}
          theme="light"
          snapPoints={PREFERENCES_SNAP_POINTS}
          scrollMode="scroll"
          wrapInRNModal
          keyboardBehavior="interactive"
          keyboardBlurBehavior="restore"
          android_keyboardInputMode="adjustResize"
          // #4334 R3-5 — typing lifts the sheet by the keyboard height; without a
          // cap the grabber rode into the status bar. Same cap as the city sheet
          // (#3872 W5.1): stop just below the safe area.
          topInset={Math.max(0, insets.top) + 8}
          accessibilityLabel={t('preferences:sheet.title')}
          backgroundStyle={styles.sheetBackground}
          scrollProps={{
            // #4334 R3-3 — bind the sheet's scroller so scrollRef.scrollTo works
            // in sheet mode too (it was bound only in the legacy inline body).
            ref: scrollRef,
            contentContainerStyle: styles.sheetScrollContent,
            keyboardShouldPersistTaps: 'handled',
            showsVerticalScrollIndicator: false,
          }}
          // ORCH-1315: the paywall renders through BaseBottomSheet's VIEWPORT-FIXED
          // `overlay` slot — a sibling of the gorhom sheet INSIDE the same
          // wrapInRNModal window, NOT a scroll child. As a scroll child (the prior
          // placement) its absolute overlay was positioned relative to the scroll
          // CONTENT, so it scrolled off-screen when the sheet was scrolled down
          // before a gated tap (P1 geometry bug). The slot is viewport-relative, so
          // the presentInline overlay + its close control always cover the visible
          // sheet at any scroll offset. Fixes presentation for BOTH toggles (shared
          // showPaywall state). I-PROPOSED-1315-PAYWALL-PRESENTS-FROM-SHEET.
          overlay={paywall}
        >
          {preferencesLoading ? (
            <LoadingShimmer />
          ) : (
            <>
              {headerContent}
              {bodyContent}
              {isEditable && (
                <View style={[styles.footer, styles.sheetFooter, { paddingBottom: Math.max(insets.bottom, 16) + 12 }]}>
                  {footerContent}
                </View>
              )}
            </>
          )}
        </BaseBottomSheet>
      </>
    );
  }

  // Legacy inline rendering (full-screen)
  if (preferencesLoading) {
    return (
      <View style={styles.overlayContainer}>
        <LoadingShimmer />
      </View>
    );
  }

  return (
    <View style={styles.overlayContainer}>
      <View style={styles.modalContainer}>
        {legacyInlineContent}
      </View>
    </View>
  );
}

// SCREEN_WIDTH and SCREEN_HEIGHT are now imported from responsive.ts (used by
// the legacy full-screen overlay styles below).

const styles = StyleSheet.create({
  // --- Bottom-sheet (gorhom BaseBottomSheet) styles — visible prop supplied ---
  // META-ORCH-0991 Wave C: the title + 5 sections + Apply/Reset footer ride
  // gorhom's BottomSheetScrollView as DIRECT children. The old hand-rolled
  // sheetOverlay/backdropTouch/sheetContent card is GONE — BaseBottomSheet owns
  // the scrim, card, radius, shadow, and pan-down.
  sheetBackground: {
    backgroundColor: '#fff9f5',  // warm glow — glass cards float above this
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  sheetScrollContent: {
    paddingTop: 8,
    // The Apply/Reset footer is the last scroll child (no absolute footer), so
    // the content no longer reserves the ~120px the absolute footer used to
    // need. A small tail keeps the footer off the very bottom edge.
    paddingBottom: 16,
  },
  sheetFooter: {
    // Override the legacy absolute positioning — inside the scroll body the
    // footer is a normal last child, not a pinned overlay.
    position: 'relative',
    bottom: undefined,
    left: undefined,
    right: undefined,
    backgroundColor: 'transparent',
    shadowOpacity: 0,
    elevation: 0,
    marginTop: 8,
  },
  // --- Legacy full-screen styles (used when `visible` prop is not provided) ---
  overlayContainer: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContainer: {
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT,
    backgroundColor: "#ffffff",
    overflow: "hidden",
  },
  // --- Shared styles ---
  container: {
    flex: 1,
    backgroundColor: '#fff9f5',  // warm glow — glass cards float above this
  },
  scrollView: {
    flex: 1,
    backgroundColor: '#fff9f5',
  },
  scrollContent: {
    paddingTop: 8,
    // Footer is absolute-positioned (~108px: paddingTop 12 + button ~47 +
    // paddingBottom 48 + border 1). 120 leaves ~12px of visible breathing room
    // above the footer's top border, plus the footer's own 12px paddingTop, for
    // ~24px total between the last section and the button — tight but not flush.
    // Keyboard avoidance is unaffected — KeyboardAwareScrollView appends
    // `keyboardHeight + 40` on top of this dynamically when the keyboard opens.
    paddingBottom: 120,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "center",
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 14,
    backgroundColor: "#ffffff",
    zIndex: 10,
    // ORCH-0589 v6 (U3): borderBottomWidth + borderBottomColor removed —
    // user saw the hairline as a weird white line on the sheet.
  },
  titleContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 0,
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: "#111827",
    textAlign: "center",
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 15,
    fontWeight: "600",
    color: "#374151",
    textAlign: "center",
    letterSpacing: -0.2,
  },
  sessionBannerHint: {
    fontSize: 12,
    fontWeight: '500',
    color: '#6B7280',
    textAlign: 'center',
    marginTop: 2,
  },
  // --- Section (used for Budget + Starting Point inline sections) ---
  // ORCH-0434 Phase 6D: Glass card treatment
  section: {
    backgroundColor: 'rgba(255, 255, 255, 0.70)',
    borderWidth: 1,
    borderTopWidth: 0.5,
    borderColor: 'rgba(255, 255, 255, 0.45)',
    borderRadius: 24,
    padding: 20,
    marginHorizontal: 16,
    marginTop: 16,
    shadowColor: 'rgba(0, 0, 0, 0.08)',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 1,
    shadowRadius: 24,
    elevation: 6,
  },
  readOnlySection: {
    opacity: 0.85,
  },
  focusedSection: {
    borderColor: '#eb7825',
    borderWidth: 1.5,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "500",
    color: "#6b7280",
    marginBottom: 14,
  },
  noChangesHint: {
    fontSize: 12,
    fontWeight: '500',
    color: '#9ca3af',
    textAlign: 'center',
    marginTop: 8,
  },
  sectionWarningPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(249, 115, 22, 0.12)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginTop: 10,
  },
  sectionWarningText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#ea580c',
  },
  // --- Date option pills (merged into Where/When section) ---
  datePillsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  datePill: {
    backgroundColor: 'rgba(255, 255, 255, 0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    paddingHorizontal: 14,
    shadowColor: 'rgba(0, 0, 0, 0.04)',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 6,
    elevation: 1,
  },
  datePillSelected: {
    backgroundColor: '#eb7825',
    borderColor: '#eb7825',
    shadowColor: '#eb7825',
    shadowOpacity: 0.3,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  datePillText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.text.secondary,
  },
  datePillTextSelected: {
    color: '#ffffff',
    fontWeight: '600',
  },
  calendarWrapper: {
    marginTop: 14,
  },
  sectionSubtitle: {
    fontSize: 14,
    color: "#6b7280",
    marginBottom: 16,
  },
  // --- Price Tier Pills ---
  tierGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  tierPill: {
    width: "47%",
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#e5e7eb",
    backgroundColor: "#fafafa",
    gap: 8,
  },
  tierIconDot: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#f3f4f6",
    alignItems: "center",
    justifyContent: "center",
  },
  tierTextContainer: {
    flex: 1,
  },
  tierLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: "#374151",
  },
  tierRange: {
    fontSize: 10,
    color: "#9CA3AF",
    marginTop: 1,
  },
  // --- Footer ---
  // ORCH-0589 v6 (U3): borderTopWidth + borderTopColor removed — hairline read
  // as weird white line. Footer's subtle shadow + cream tint still separate it
  // from scroll content above.
  footer: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(255, 249, 245, 0.95)',
    paddingHorizontal: 16,
    paddingTop: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -3 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 4,
  },
  footerButtonsContainer: {
    flexDirection: "row",
    gap: 8,
  },
  applyButton: {
    flex: 1,
    backgroundColor: "#eb7825",
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#eb7825",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  resetButton: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#f9fafb",
    borderWidth: 1,
    borderColor: "#e5e7eb",
  },
  resetButtonText: {
    color: "#374151",
    fontSize: 14,
    fontWeight: "600",
  },
  applyButtonDisabled: {
    opacity: 0.7,
  },
  applyButtonText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  buttonLoadingContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  // --- Calendar/Time Picker Modals ---
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "white",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 24,
    paddingBottom: Platform.OS === "ios" ? 40 : 24,
    maxHeight: "80%",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 20,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: "600",
    color: "#111827",
  },
});
