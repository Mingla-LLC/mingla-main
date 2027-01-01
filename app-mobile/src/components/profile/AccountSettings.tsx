import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Text,
  View,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Platform,
  AppState,
  LayoutAnimation,
  UIManager,
  useWindowDimensions,
} from "react-native";
import type { AppStateStatus } from "react-native";
import { Icon } from "../ui/Icon";
// META-ORCH-0991 Wave C — AccountSettings nested-modal chain → BaseBottomSheet.
// Root settings sheet + 3 nested pickers (gender/language/birthday) are
// sibling swipe-down sheets (one-sheet-at-a-time, ORCH-0828 sibling-root
// pattern); the delete-account confirm is a NON-swipe center-dialog
// (operator destructive-confirm rule, playbook §1). The pickers' inner
// vertical scrollers use BottomSheetScrollView so they coordinate with the
// sheet pan instead of fighting it. See the implementation report for the
// full nesting rationale.
import { BaseBottomSheet, BottomSheetScrollView } from "../ui/BaseBottomSheet";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { supabase } from "../../services/supabase";
import { extractFunctionError } from "../../utils/edgeFunctionError";
import { useAppStore } from "../../store/appStore";
import { authService } from "../../services/authService";
import { mixpanelService } from "../../services/mixpanelService";
// META-ORCH-1187 [Growth Analytics Hub] — analytics opt-out toggle wiring.
import { postHogService } from "../../services/postHogService";
import { FEATURE_FLAG_ACCOUNT_SIDE_TOGGLE } from "../../config/featureFlags";
import Toggle from "./Toggle";
import * as Haptics from "expo-haptics";
import type { NotificationPreferences } from "../../services/smartNotificationService";
import { CountryPickerModal } from "../onboarding/CountryPickerModal";
import { getCountryByCode } from "../../constants/countries";
import { getCurrencyByCountryCode, getMeasurementSystem } from "../../services/countryCurrencyService";
import { GENDER_OPTIONS, GENDER_DISPLAY_LABELS } from "../../types/onboarding";
import { useTranslation } from 'react-i18next';
import { useRouter } from 'expo-router';
// META-ORCH-1161 Sub-A — consumer notification-preferences matrix.
import { useNotificationPrefs } from "../../hooks/useNotificationPrefs";
import { useLoyaltyCards } from "../../hooks/useLoyalty";
import { PROFILE_SERVER_DRIVEN_STALE_MS } from "./profileFreshness";
import { prefRowWords, visiblePrefSections } from "./notificationPrefsMatrix";
import { PrefRow, prefRowWord } from "./PrefRow";
import { LoyaltyText } from "../loyalty/loyaltyText";
import type {
  ChannelCellState,
  MatrixCategoryRow,
  NotificationChannel,
} from "./notificationPrefsMatrix";
import { BrandsYouFollowManageSheet } from "./BrandsYouFollowManageSheet";
// #3682 wave 3 (#1782) — Friends of followers opt-in (default off).
import { useFriendsReach } from "../../hooks/useFriendsReach";
import {
  FRIENDS_REACH_LABEL,
  friendsReachHint,
  shouldShowFriendsReachSwitch,
} from "./friendsReachCopy";

// Enable LayoutAnimation on Android
if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Language options: use the canonical LANGUAGES list from constants (29 languages)
import { LANGUAGES, getLanguageByCode } from '../../constants/languages'
import i18nInstance from '../../i18n'
import { persistLanguage } from '../../i18n'

const VISIBILITY_MODES = ["friends", "public", "private"] as const;
// Visibility labels/descriptions are now handled via i18n keys in the component

// META-ORCH-0991 Wave C — fixed snap heights (playbook §2 off-screen lesson:
// prefer explicit fixed snaps over enableDynamicSizing). Root settings was a
// flex:1 sheet from windowHeight*0.08 ≈ 92% (BillingSheet precedent). Pickers
// translated from their prior heights: gender (short tap-list) → 45%; language
// (was maxHeight 70%) → 70%; birthday (3 column wheels + buttons) → 60%.
const SETTINGS_SNAP: string[] = ["92%"];
const GENDER_SNAP: string[] = ["45%"];
const LANGUAGE_SNAP: string[] = ["70%"];
const BIRTHDAY_SNAP: string[] = ["60%"];

// --- Accordion section IDs ---
type SectionId = "basics" | "privacy" | "notifications" | "appInfo";

// Smooth spring-like animation config for accordions
const ACCORDION_ANIM = {
  duration: 250,
  update: { type: LayoutAnimation.Types.easeInEaseOut },
  create: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
  delete: { type: LayoutAnimation.Types.easeInEaseOut, property: LayoutAnimation.Properties.opacity },
};

interface AccountSettingsProps {
  user?: any;
  onSignOut?: () => Promise<void> | void;
  visible: boolean;
  onClose: () => void;
  notificationsEnabled?: boolean;
  onNotificationsToggle?: (enabled: boolean) => void;
  /** The part that is open when the sheet opens. */
  initialSection?: SectionId;
}

/** Where the switches stand for someone who has never changed one. */
const NOTIF_PREFS_START: Partial<NotificationPreferences> = {
  push_enabled: true,
  friend_requests: true,
  link_requests: true,
  messages: true,
  collaboration_invites: true,
  marketing: true,
  reminders: true,
  friends_going: true,
  hide_host_names: false,
};

/** As wide as Toggle draws it. */
const SWITCH_WIDTH = 48;
/** The lock beside "always on", and its gap. */
const LOCK_ICON = 15;
/** The arrow beside "Manage", and its gap. */
const MANAGE_ARROW = 20;

/** #4931 — push switches backed by a notification_preferences column. */
const FLAT_PUSH_SWITCHES = [
  { column: 'messages', label: 'settings:notifications.messages', hint: 'settings:notifications.messages_hint' },
  { column: 'friend_requests', label: 'settings:notifications.friends_pairing', hint: 'settings:notifications.friends_pairing_hint' },
  { column: 'collaboration_invites', label: 'settings:notifications.sessions', hint: 'settings:notifications.sessions_hint' },
  { column: 'reminders', label: 'settings:notifications.prefs.cat.reminders', hint: 'settings:notifications.prefs.cat.reminders_hint' },
  { column: 'marketing', label: 'settings:notifications.tips_reengagement', hint: 'settings:notifications.tips_hint' },
] as const;

export default function AccountSettings({ user, onSignOut, visible, onClose, notificationsEnabled = true, onNotificationsToggle, initialSection = "basics" }: AccountSettingsProps) {
  const router = useRouter();
  const { t } = useTranslation(['settings', 'common']);
  const VISIBILITY_LABELS: Record<string, string> = {
    friends: t('settings:privacy.friends_only'),
    public: t('settings:privacy.everyone'),
    private: t('settings:privacy.nobody'),
  };
  const VISIBILITY_DESCRIPTIONS: Record<string, string> = {
    friends: t('settings:privacy.friends_only_desc'),
    public: t('settings:privacy.everyone_desc'),
    private: t('settings:privacy.nobody_desc'),
  };
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const profile = useAppStore((s) => s.profile);
  const authUserId = useAppStore((s) => s.user?.id ?? null);
  // Shown only when the server says this build's controls switch is live, so
  // the store build can carry it dark.
  const friendsReach = useFriendsReach(authUserId, visible);
  const friendsReachOn = friendsReach.state?.extendedEnabled === true;
  const friendsReachIsDefault = friendsReach.state?.isDefault === true;
  // Event attendance counts only while the server's default-on switch is live.
  const friendsReachCountsEvents = friendsReach.state?.defaultOn === true;
  // #4962: on by default, so the off switch is shown whenever it is on (off
  // always works); turning it on still needs this build's controls to be live.
  const showFriendsReach = shouldShowFriendsReachSwitch({
    controlsLive: friendsReach.controlsLive,
    extendedEnabled: friendsReachOn,
  });
  const handleToggleFriendsReach = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void friendsReach.setEnabled(!friendsReachOn).catch(() => {
      Alert.alert(t('common:error'), t('settings:error_update'));
    });
  }, [friendsReach, friendsReachOn, t]);

  // Field states
  const [birthday, setBirthday] = useState<string | null>(profile?.birthday || null);
  const [gender, setGender] = useState<string | null>(profile?.gender || null);
  const [preferredLanguage, setPreferredLanguage] = useState<string | null>(
    profile?.preferred_language || null
  );
  const currentVisibility = profile?.visibility_mode || "friends";
  const showActivity = profile?.show_activity !== false;

  // Picker modals
  const [showGenderPicker, setShowGenderPicker] = useState(false);
  const [showLanguagePicker, setShowLanguagePicker] = useState(false);
  const [showBirthdayPicker, setShowBirthdayPicker] = useState(false);
  const [showCountryPicker, setShowCountryPicker] = useState(false);
  // #3682 Wave 2.6 — manage brands you follow (child of settings sheet).
  const [showBrandsScreen, setShowBrandsScreen] = useState(false);

  // Delete account state
  const [isDeleting, setIsDeleting] = useState(false);
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState(false);
  // #2321 — "retained" is a DISTINCT terminal state, not a flavour of "success".
  // Overloading "success" is exactly how the app came to show "Account Deleted"
  // over a live login. See I-2321-RETAINED-AUTH-CANNOT-CLAIM-DELETED.
  const [deleteStep, setDeleteStep] = useState<"confirm" | "deleting" | "success" | "retained" | "error">("confirm");
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deleteInProgressRef = useRef(false);
  const deleteStartTimeRef = useRef<number | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  // Saving states for individual fields
  const [savingField, setSavingField] = useState<string | null>(null);

  // ── Accordion state — "basics" expanded by default ──
  const [expandedSections, setExpandedSections] = useState<Set<SectionId>>(new Set(["basics"]));

  const toggleSection = useCallback((id: SectionId) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (Platform.OS === 'android') LayoutAnimation.configureNext(ACCORDION_ANIM);
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  // Reset accordion state when sheet opens
  useEffect(() => {
    if (visible) {
      setExpandedSections(new Set([initialSection]));
    }
  }, [visible, initialSection]);

  // ── Notification Preferences (V2) ──
  const [notifPrefs, setNotifPrefs] = useState<Partial<NotificationPreferences>>(NOTIF_PREFS_START);
  const [notifPrefsState, setNotifPrefsState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [notifPrefsTry, setNotifPrefsTry] = useState(0);

  // META-ORCH-1161 Sub-A — per-category × per-channel matrix (granular layer
  // beneath the master push toggle). Reads notification_categories +
  // notification_channel_prefs; toggling upserts a row. Master push_enabled
  // (above) still gates everything; push chips dim when it's off.
  const [prefSaveError, setPrefSaveError] = useState<string | null>(null);
  const prefErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showPrefSaveError = useCallback((message: string) => {
    setPrefSaveError(message);
    if (prefErrorTimer.current) clearTimeout(prefErrorTimer.current);
    prefErrorTimer.current = setTimeout(() => setPrefSaveError(null), 4000);
  }, []);
  useEffect(() => () => {
    if (prefErrorTimer.current) clearTimeout(prefErrorTimer.current);
  }, []);
  const {
    sections: prefSections,
    isLoading: prefMatrixLoading,
    isError: prefMatrixError,
    refetch: refetchPrefMatrix,
    toggleChannel,
  } = useNotificationPrefs(user?.id, {
    enabled: visible && !!user?.id,
    onError: (message) => showPrefSaveError(message),
  });
  const prefMatrixFailed = prefMatrixError && prefSections.length === 0;
  const prefsFailed = notifPrefsState === 'failed' || prefMatrixFailed;
  const prefsLoading = !prefsFailed && (notifPrefsState === 'loading' || prefMatrixLoading);
  const retryPrefs = () => {
    if (notifPrefsState === 'failed') setNotifPrefsTry((n) => n + 1);
    if (prefMatrixFailed) refetchPrefMatrix();
  };
  const pushMasterOn = notifPrefs.push_enabled ?? true;
  const loyaltyCards = useLoyaltyCards(visible ? authUserId : null, { staleTime: PROFILE_SERVER_DRIVEN_STALE_MS });
  const hasLoyaltyCard = (loyaltyCards.data?.cards.length ?? 0) > 0;

  // Channel glyphs (SVG via Icon set — never emoji). DESIGN §S1.2.
  const CHANNEL_GLYPH: Record<NotificationChannel, string> = {
    inapp: 'notifications',
    push: 'phone-portrait',
    email: 'mail',
    sms: 'chatbubble',
  };
  const channelLabel = (c: NotificationChannel) =>
    t(`settings:notifications.prefs.channel.${c}`);
  const renderChannelChip = useCallback(
    (catKey: string, isTransactional: boolean, cell: ChannelCellState) => {
      // Push chip is dimmed + non-interactive when the app-wide push master is OFF
      // (mirrors can_send: a global push-off suppresses push only, never email/SMS).
      const pushDimmed = cell.channel === 'push' && !pushMasterOn;
      const interactive = !cell.locked && !pushDimmed;
      const innerStyle = cell.locked || pushDimmed
        ? styles.prefChipLocked
        : cell.enabled
          ? styles.prefChipOn
          : styles.prefChipOff;
      const glyphColor = cell.locked || pushDimmed
        ? '#d1d5db'
        : cell.enabled
          ? '#ffffff'
          : '#6b7280';
      const stateLabel = cell.enabled
        ? t('settings:notifications.prefs.chip_state_on')
        : t('settings:notifications.prefs.chip_state_off');
      const lockedSuffix = cell.locked
        ? t('settings:notifications.prefs.chip_locked_suffix')
        : '';
      return (
        <TouchableOpacity
          key={cell.channel}
          style={styles.prefChip}
          activeOpacity={interactive ? 0.7 : 1}
          disabled={!interactive}
          accessibilityRole="switch"
          accessibilityState={{ checked: cell.enabled, disabled: !interactive }}
          accessibilityLabel={t('settings:notifications.prefs.chip_a11y', {
            channel: channelLabel(cell.channel),
            category: prefRowWords(t, catKey).label,
            state: stateLabel,
            lockedSuffix,
          })}
          onPress={() => {
            if (!interactive) return;
            toggleChannel({
              categoryKey: catKey,
              channel: cell.channel,
              isTransactional,
              nextEnabled: !cell.enabled,
              locked: cell.locked,
            });
          }}
        >
          <View style={[styles.prefChipInner, innerStyle]}>
            <Icon name={CHANNEL_GLYPH[cell.channel] as any} size={16} color={glyphColor} />
          </View>
        </TouchableOpacity>
      );
    },
    [pushMasterOn, toggleChannel, t],
  );

  const renderCategoryRow = useCallback(
    (row: MatrixCategoryRow) => {
      const { label, hint } = prefRowWords(t, row.key);
      return (
        <View key={row.key}>
          <View style={styles.rowDivider} />
          <PrefRow
            label={label}
            hint={hint}
            note={row.hasLockedChannel ? (room) => (
              <View style={styles.prefLockHint}>
                <Icon name="lock-closed" size={11} color="#9ca3af" />
                <LoyaltyText style={[styles.prefLockText, styles.prefLockWords]} room={room - LOCK_ICON}>
                  {t('settings:notifications.prefs.locked')}
                </LoyaltyText>
              </View>
            ) : undefined}
            controlWidth={row.channels.length * 52 - 8}
            control={
              <View style={styles.prefChannelCluster}>
                {row.channels.map((cell) =>
                  renderChannelChip(row.key, row.isTransactional, cell),
                )}
              </View>
            }
          />
        </View>
      );
    },
    [renderChannelChip, t],
  );

  // Read the saved switches each time the sheet opens. Until they are read, no
  // switch is shown: a switch in the wrong place would be saved by the next tap.
  useEffect(() => {
    if (!visible || !user?.id) return;
    let current = true;
    setNotifPrefsState('loading');
    supabase
      .from('notification_preferences')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!current) return;
        if (error) {
          setNotifPrefsState('failed');
          return;
        }
        if (data) {
          setNotifPrefs({
            push_enabled: data.push_enabled ?? true,
            friend_requests: data.friend_requests ?? true,
            link_requests: data.link_requests ?? true,
            messages: data.messages ?? true,
            collaboration_invites: data.collaboration_invites ?? true,
            marketing: data.marketing ?? true,
            reminders: (data as { reminders?: boolean | null }).reminders ?? true,
            // #4508 2.3 — absent on a server without the column: on (the default).
            friends_going: (data as { friends_going?: boolean | null }).friends_going ?? true,
            hide_host_names: (data as { hide_host_names?: boolean | null }).hide_host_names === true,
          });
        } else {
          // Nothing saved yet: everything is as it starts.
          setNotifPrefs(NOTIF_PREFS_START);
        }
        setNotifPrefsState('ready');
      })
      .then(undefined, () => { if (current) setNotifPrefsState('failed'); });
    return () => { current = false; };
  }, [visible, user?.id, notifPrefsTry]);

  const updateNotifPref = async (key: string, value: boolean) => {
    if (!user?.id || notifPrefsState !== 'ready') return;
    const prev = { ...notifPrefs };
    setNotifPrefs((p) => ({ ...p, [key]: value }));
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // UPSERT: creates the row if it doesn't exist (e.g., users who signed up
    // before the auto-create trigger was deployed). ON CONFLICT updates the field.
    const { error } = await supabase
      .from('notification_preferences')
      .upsert(
        { user_id: user.id, [key]: value, updated_at: new Date().toISOString() },
        { onConflict: 'user_id' }
      );
    if (error) {
      setNotifPrefs(prev);
      Alert.alert(t('common:error'), t('settings:notifications.error_update'));
    }
  };

  // Sync local state from store when sheet opens or profile changes externally
  useEffect(() => {
    if (visible) {
      setBirthday(profile?.birthday || null);
      setGender(profile?.gender || null);
      setPreferredLanguage(profile?.preferred_language || null);
    }
  }, [visible, profile?.birthday, profile?.gender, profile?.preferred_language]);

  // --- Field update helpers ---
  const setProfile = useAppStore((s) => s.setProfile);

  // META-ORCH-1187 [Growth Analytics Hub] — in-app analytics opt-out (§4.F(b)).
  // The toggle shows "share usage data" (= !analyticsOptOut). Flipping it OFF
  // sets analyticsOptOut=true and calls postHogService.optOut() so subsequent
  // events do NOT reach PostHog (T-19); ON resumes capture.
  const analyticsOptOut = useAppStore((s) => s.analyticsOptOut);
  const setAnalyticsOptOut = useAppStore((s) => s.setAnalyticsOptOut);
  const handleToggleAnalytics = (): void => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // Toggle is currently "share usage data" = !analyticsOptOut; flip it.
    const nextOptOut = !analyticsOptOut;
    setAnalyticsOptOut(nextOptOut);
    if (nextOptOut) {
      postHogService.optOut();
    } else {
      postHogService.optIn();
    }
  };

  const updateField = async (field: string, value: unknown) => {
    if (!user?.id) return;
    setSavingField(field);
    try {
      await authService.updateUserProfile(user.id, { [field]: value });
      if (profile) {
        setProfile({ ...profile, [field]: value } as typeof profile);
      }
      mixpanelService.trackProfileSettingUpdated({ field });
      mixpanelService.trackAccountSettingUpdated({ setting: field, value: String(value) });
    } catch {
      Alert.alert(t('common:error'), t('settings:error_update'));
    } finally {
      setSavingField(null);
    }
  };

  const handleCycleVisibility = async () => {
    if (!user?.id) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const currentIndex = VISIBILITY_MODES.indexOf(currentVisibility as typeof VISIBILITY_MODES[number]);
    const nextMode = VISIBILITY_MODES[(currentIndex + 1) % VISIBILITY_MODES.length];
    await updateField("visibility_mode", nextMode);
  };

  const handleToggleShowActivity = async () => {
    await updateField("show_activity", !showActivity);
  };

  const handleSelectGender = async (value: string) => {
    setGender(value);
    setShowGenderPicker(false);
    await updateField("gender", value);
  };

  const handleSelectLanguage = async (code: string) => {
    setPreferredLanguage(code);
    setShowLanguagePicker(false);
    // INV-I18N-003: changeLanguage + persistLanguage always called together
    i18nInstance.changeLanguage(code);
    persistLanguage(code);
    await updateField("preferred_language", code);
  };

  const handleSelectBirthday = async (dateStr: string) => {
    setBirthday(dateStr);
    setShowBirthdayPicker(false);
    await updateField("birthday", dateStr);
  };

  const updateCountry = useCallback(async (newCountryCode: string) => {
    if (!user?.id) return;

    const currencyInfo = getCurrencyByCountryCode(newCountryCode);
    const newCurrency = currencyInfo?.currencyCode ?? "USD";
    const newSymbol = currencyInfo?.currencySymbol ?? "$";
    const newMeasurement = getMeasurementSystem(newCountryCode);
    const countryName = getCountryByCode(newCountryCode)?.name ?? newCountryCode;

    Alert.alert(
      t('settings:country_confirm_title'),
      t('settings:country_confirm_body', { country: countryName, currency: newCurrency, symbol: newSymbol, measurement: newMeasurement }),
      [
        { text: t('common:cancel'), style: "cancel" },
        {
          text: t('common:continue'),
          onPress: async () => {
            setSavingField("country");
            try {
              await authService.updateUserProfile(user.id, {
                country: newCountryCode,
                currency: newCurrency,
                measurement_system: newMeasurement,
              });
              if (profile) {
                setProfile({
                  ...profile,
                  country: newCountryCode,
                  currency: newCurrency,
                  measurement_system: newMeasurement,
                } as typeof profile);
              }
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              mixpanelService.trackProfileSettingUpdated({ field: "country" });
              mixpanelService.trackAccountSettingUpdated({ setting: 'country', value: newCountryCode });
            } catch {
              Alert.alert(t('common:error'), t('settings:error_update'));
            } finally {
              setSavingField(null);
            }
          },
        },
      ]
    );
  }, [user?.id, profile, setProfile]);

  // --- Delete account ---
  const handleDeleteAccount = () => {
    setDeleteStep("confirm");
    setDeleteError(null);
    setShowDeleteConfirmModal(true);
  };

  const executeDeleteAccount = async () => {
    if (deleteInProgressRef.current) return;
    if (!user?.id) {
      setDeleteError(t('settings:delete.error_must_sign_in'));
      setDeleteStep("error");
      return;
    }

    deleteInProgressRef.current = true;
    deleteStartTimeRef.current = Date.now();
    setDeleteStep("deleting");
    setIsDeleting(true);

    let timeoutIntervalId: ReturnType<typeof setInterval> | null = null;

    try {
      const WALL_CLOCK_TIMEOUT_MS = 45000;
      const invokePromise = supabase.functions.invoke("delete-user", {
        method: "POST",
        body: { side: "explorer" },
      });

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutIntervalId = setInterval(() => {
          if (deleteStartTimeRef.current && Date.now() - deleteStartTimeRef.current > WALL_CLOCK_TIMEOUT_MS) {
            if (timeoutIntervalId) clearInterval(timeoutIntervalId);
            reject(new Error("TIMEOUT"));
          }
        }, 1000);
      });

      const result = await Promise.race([invokePromise, timeoutPromise]);
      const { data, error } = result as {
        data: {
          success?: boolean;
          error?: string;
          authRetained?: boolean;
          retainedReason?: "business_side_active" | "explorer_side_active";
          message?: string;
        } | null;
        error: Error | null;
      };

      if (error) {
        const errorMessage = await extractFunctionError(error, "An error occurred while deleting your account.");
        throw new Error(errorMessage);
      }
      if (data?.error) throw new Error(data.error);

      // #2321 / I-2321-RETAINED-AUTH-CANNOT-CLAIM-DELETED — LOAD-BEARING.
      // The server has reported `authRetained` since #668 and this client threw it
      // away, so a deletion that left the login alive still rendered "Account
      // Deleted". Reverting this to an unconditional setDeleteStep("success")
      // re-opens an Apple 5.1.1(v) / Play data-deletion exposure.
      setDeleteStep(data?.authRetained === true ? "retained" : "success");

      setTimeout(() => {
        setShowDeleteConfirmModal(false);
        onClose();
        onSignOut?.()?.catch?.((err) => console.error("Sign-out after account deletion failed:", err));
      }, data?.authRetained ? 3500 : 2000);
    } catch (e: unknown) {
      console.error("Delete account error:", e);
      if (e instanceof Error && e.message === "TIMEOUT") {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) {
            // #2321 — "success" is CORRECT here: a vanished session means the auth
            // user really was removed, so the full-deletion copy is true. Do not
            // "fix" this to "retained".
            setDeleteStep("success");
            setTimeout(() => {
              setShowDeleteConfirmModal(false);
              onClose();
              onSignOut?.()?.catch?.(console.error);
            }, 2000);
            return;
          }
        } catch { /* fall through */ }
        setDeleteError(t('settings:delete.error_timeout'));
        setDeleteStep("error");
      } else {
        const errorMsg = e instanceof Error ? e.message : t('settings:delete.error_default');
        setDeleteError(errorMsg);
        setDeleteStep("error");
      }
    } finally {
      if (timeoutIntervalId) clearInterval(timeoutIntervalId);
      setIsDeleting(false);
      deleteInProgressRef.current = false;
      deleteStartTimeRef.current = null;
    }
  };

  // Detect app returning from background while delete is in-flight
  useEffect(() => {
    const subscription = AppState.addEventListener("change", async (nextAppState: AppStateStatus) => {
      const wasBackground = appStateRef.current === "background" || appStateRef.current === "inactive";
      appStateRef.current = nextAppState;
      if (nextAppState === "active" && wasBackground && deleteInProgressRef.current) {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) {
            // #2321 — same as the timeout path: no session means the auth user is
            // genuinely gone, so "success" is the honest state.
            setDeleteStep("success");
            setIsDeleting(false);
            deleteInProgressRef.current = false;
            deleteStartTimeRef.current = null;
            setTimeout(() => {
              setShowDeleteConfirmModal(false);
              onClose();
              onSignOut?.()?.catch?.(console.error);
            }, 2000);
          }
        } catch { /* let timeout handle it */ }
      }
    });
    return () => subscription.remove();
  }, [onSignOut, onClose]);

  const closeDeleteModal = () => {
    if (deleteStep === "deleting") {
      if (!deleteStartTimeRef.current || Date.now() - deleteStartTimeRef.current < 10000) return;
    }
    setShowDeleteConfirmModal(false);
    setDeleteStep("confirm");
    setDeleteError(null);
    if (deleteInProgressRef.current) {
      setIsDeleting(false);
      deleteInProgressRef.current = false;
      deleteStartTimeRef.current = null;
    }
  };

  // --- Format helpers ---
  const formatBirthday = (iso: string | null): string => {
    if (!iso) return "";
    try {
      const d = new Date(iso + "T00:00:00");
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    } catch {
      return iso;
    }
  };

  const getLanguageName = (code: string | null): string => {
    if (!code) return "";
    const lang = getLanguageByCode(code);
    return lang ? `${lang.nativeName} (${lang.name})` : code;
  };

  // --- Nested-sheet orchestration (one-sheet-at-a-time, playbook §3d option i) ──
  // gorhom sheets do not portal/stack, and two `wrapInRNModal` sheets cannot
  // co-present on iOS ("Attempt to present … which is already presenting …").
  // So while ANY child surface (gender/language/birthday picker, country
  // picker, or the delete center-dialog) is open, we DROP the root settings
  // sheet's RN-Modal window — freeing the single presentation slot for the
  // child. When the child dismisses (select-a-value → setShow*(false), or
  // swipe/backdrop/back → its own onClose), `anyChildOpen` flips false and the
  // root re-presents at its prior snap. This preserves the original UX (pick a
  // value → return to settings with the value applied) with zero stuck/blank
  // state. The root's onClose must NOT fire the parent `onClose` (which closes
  // the whole settings flow) when the root is merely suppressed for a child —
  // hence `handleRootClose` ignores the close while a child is open.
  const anyChildOpen =
    showGenderPicker ||
    showLanguagePicker ||
    showBirthdayPicker ||
    showCountryPicker ||
    showDeleteConfirmModal ||
    showBrandsScreen;

  const handleRootClose = useCallback(() => {
    // Suppressed-for-child close is internal, not a user dismiss — swallow it.
    if (
      showGenderPicker ||
      showLanguagePicker ||
      showBirthdayPicker ||
      showCountryPicker ||
      showDeleteConfirmModal ||
      showBrandsScreen
    ) {
      return;
    }
    onClose();
  }, [
    onClose,
    showGenderPicker,
    showLanguagePicker,
    showBirthdayPicker,
    showCountryPicker,
    showDeleteConfirmModal,
    showBrandsScreen,
  ]);

  // --- Render ---
  return (
    <>
    <BaseBottomSheet
      visible={visible && !anyChildOpen}
      onClose={handleRootClose}
      snapPoints={SETTINGS_SNAP}
      theme="light"
      scrollMode="scroll"
      wrapInRNModal
      accessibilityLabel={t('settings:header')}
      scrollProps={{
        // ORCH-1040 [android-settings-modal-scroll]: NO `header` prop here.
        // Passing `header` routes the primitive through its header-bearing
        // branch, which wraps the BottomSheetScrollView inside a flex:1
        // BottomSheetView (BaseBottomSheet.tsx:550-556). On Android (gorhom
        // 5.2.8) that wrapper collapses the inner scroll viewport to content
        // height → maxScrollY = 0 → the body freezes and the Red Zone /
        // "Delete My Account" become unreachable (proven on Pixel 8 Pro,
        // 0px bounds-delta). Mirroring the verified-scrolling
        // ExpandedBusinessEventSheet pattern, the scroll is now the BARE
        // direct child of the sheet content (header moved INTO the scroll
        // body below). Dismissibility is preserved by gorhom's
        // swipe-down handle (enablePanDownToClose defaults true) + the
        // close-X which sits at the top of the scroll content (the resting
        // open position), so it is always visible without scrolling.
        style: styles.scrollContent,
        contentContainerStyle: { paddingBottom: Math.max(insets.bottom, 16) + 24 },
        showsVerticalScrollIndicator: false,
        keyboardShouldPersistTaps: "handled",
      }}
    >
            {/* ORCH-1040: header is now the first SCROLL child (was a pinned
                `header` prop). At the sheet's resting open position the scroll
                is at offset 0, so the title + close-X are fully visible. */}
            <View style={styles.header}>
              <Text style={styles.headerTitle}>{t('settings:header')}</Text>
              <TouchableOpacity
                onPress={onClose}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityLabel={t('settings:close_accessibility')}
                accessibilityRole="button"
              >
                <Icon name="close" size={24} color="#6b7280" />
              </TouchableOpacity>
            </View>

            {/* Section 1: The Basics (accordion) */}
            <AccordionCard
              icon="person-circle"
              title={t('settings:basics.title')}
              expanded={expandedSections.has("basics")}
              onToggle={() => toggleSection("basics")}
            >
              {/* Country */}
              <TouchableOpacity style={styles.row} onPress={() => setShowCountryPicker(true)} activeOpacity={0.7}>
                <Text style={styles.rowLabel}>{t('settings:basics.country')}</Text>
                <View style={styles.rowRight}>
                  {savingField === "country" ? (
                    <ActivityIndicator size="small" color="#eb7825" />
                  ) : (
                    <Text style={[styles.rowValue, !profile?.country && styles.rowPlaceholder]}>
                      {profile?.country
                        ? `${getCountryByCode(profile.country)?.flag ?? ""} ${getCountryByCode(profile.country)?.name ?? profile.country}`
                        : t('settings:basics.not_set')}
                    </Text>
                  )}
                  <Icon name="chevron-forward" size={16} color="#9ca3af" />
                </View>
              </TouchableOpacity>
              <Text style={styles.rowHelper}>{t('settings:basics.country_hint')}</Text>
              <View style={styles.rowDivider} />

              {/* Birthday */}
              <TouchableOpacity style={styles.row} onPress={() => setShowBirthdayPicker(true)} activeOpacity={0.7}>
                <Text style={styles.rowLabel}>{t('settings:basics.birthday')}</Text>
                <View style={styles.rowRight}>
                  {savingField === "birthday" ? (
                    <ActivityIndicator size="small" color="#eb7825" />
                  ) : (
                    <Text style={[styles.rowValue, !birthday && styles.rowPlaceholder]}>
                      {birthday ? formatBirthday(birthday) : t('settings:basics.birthday_placeholder')}
                    </Text>
                  )}
                  <Icon name="chevron-forward" size={16} color="#9ca3af" />
                </View>
              </TouchableOpacity>

              <View style={styles.rowDivider} />

              {/* Gender */}
              <TouchableOpacity style={styles.row} onPress={() => setShowGenderPicker(true)} activeOpacity={0.7}>
                <Text style={styles.rowLabel}>{t('settings:basics.gender')}</Text>
                <View style={styles.rowRight}>
                  {savingField === "gender" ? (
                    <ActivityIndicator size="small" color="#eb7825" />
                  ) : (
                    <Text style={[styles.rowValue, !gender && styles.rowPlaceholder]}>
                      {gender
                        ? GENDER_DISPLAY_LABELS[gender] ?? gender
                        : t('settings:basics.gender_placeholder')}
                    </Text>
                  )}
                  <Icon name="chevron-forward" size={16} color="#9ca3af" />
                </View>
              </TouchableOpacity>

              <View style={styles.rowDivider} />

              {/* Preferred Language */}
              <TouchableOpacity style={styles.row} onPress={() => setShowLanguagePicker(true)} activeOpacity={0.7}>
                <Text style={styles.rowLabel}>{t('settings:basics.language')}</Text>
                <View style={styles.rowRight}>
                  {savingField === "preferred_language" ? (
                    <ActivityIndicator size="small" color="#eb7825" />
                  ) : (
                    <Text style={[styles.rowValue, !preferredLanguage && styles.rowPlaceholder]}>
                      {getLanguageName(preferredLanguage) || t('settings:basics.language_placeholder')}
                    </Text>
                  )}
                  <Icon name="chevron-forward" size={16} color="#9ca3af" />
                </View>
              </TouchableOpacity>
            </AccordionCard>

            {/* Section 2: Privacy (accordion) */}
            <AccordionCard
              icon="lock-closed"
              title={t('settings:privacy.title')}
              expanded={expandedSections.has("privacy")}
              onToggle={() => toggleSection("privacy")}
            >
              {/* Profile Visibility */}
              <TouchableOpacity style={[styles.row, styles.rowMultiline]} onPress={handleCycleVisibility} activeOpacity={0.7}>
                <View style={styles.rowLabelWrap}>
                  <Text style={styles.rowLabel}>{t('settings:privacy.profile_visibility')}</Text>
                  <Text style={styles.rowHint}>
                    {VISIBILITY_DESCRIPTIONS[currentVisibility] || ""}
                  </Text>
                </View>
                <View style={styles.rowRight}>
                  {savingField === "visibility_mode" ? (
                    <ActivityIndicator size="small" color="#eb7825" />
                  ) : (
                    <Text style={styles.rowValueBold}>
                      {VISIBILITY_LABELS[currentVisibility] || t('settings:privacy.friends_only')}
                    </Text>
                  )}
                  <Icon name="chevron-forward" size={16} color="#9ca3af" />
                </View>
              </TouchableOpacity>

              {showFriendsReach ? (
                <>
                  <View style={styles.rowDivider} />
                  <View
                    style={[styles.row, styles.rowMultiline]}
                    testID="settings-friends-reach-row"
                  >
                    <View style={styles.rowLabelWrap}>
                      <Text style={styles.rowLabel}>{FRIENDS_REACH_LABEL}</Text>
                      <Text style={styles.rowHint}>
                        {friendsReachHint(friendsReachOn, friendsReachIsDefault, friendsReachCountsEvents)}
                      </Text>
                    </View>
                    {friendsReach.isSaving ? (
                      <ActivityIndicator size="small" color="#eb7825" />
                    ) : (
                      <Toggle
                        label={FRIENDS_REACH_LABEL}
                        value={friendsReachOn}
                        onToggle={handleToggleFriendsReach}
                        disabled={!friendsReachOn && !friendsReach.controlsLive}
                      />
                    )}
                  </View>
                </>
              ) : null}

              <View style={styles.rowDivider} />

              {/* Show Activity */}
              <View style={[styles.row, styles.rowMultiline]}>
                <View style={styles.rowLabelWrap}>
                  <Text style={styles.rowLabel}>{t('settings:privacy.show_activity')}</Text>
                  <Text style={styles.rowHint}>
                    {showActivity
                      ? t('settings:privacy.show_activity_on')
                      : t('settings:privacy.show_activity_off')}
                  </Text>
                </View>
                <Toggle label={t('settings:privacy.show_activity')} value={showActivity} onToggle={handleToggleShowActivity} />
              </View>

              <View style={styles.rowDivider} />

              {/* META-ORCH-1187 [Growth Analytics Hub] — Analytics opt-out.
                  Toggle ON = sharing anonymous usage data (analyticsOptOut=false). */}
              <View style={[styles.row, styles.rowMultiline]}>
                <View style={styles.rowLabelWrap}>
                  <Text style={styles.rowLabel}>{t('settings:privacy.analytics')}</Text>
                  <Text style={styles.rowHint}>{t('settings:privacy.analytics_hint')}</Text>
                </View>
                <Toggle label={t('settings:privacy.analytics')} value={!analyticsOptOut} onToggle={handleToggleAnalytics} />
              </View>

              <View style={styles.rowDivider} />

              {/* Notifications - legacy toggle */}
              <View style={[styles.row, styles.rowMultiline]}>
                <View style={styles.rowLabelWrap}>
                  <Text style={styles.rowLabel}>{t('settings:privacy.notifications')}</Text>
                  <Text style={styles.rowHint}>{t('settings:privacy.notifications_hint')}</Text>
                </View>
                <Toggle
                  label={t('settings:privacy.notifications')}
                  value={notificationsEnabled}
                  onToggle={() => onNotificationsToggle?.(!notificationsEnabled)}
                />
              </View>
            </AccordionCard>

            {/* Section 3: Notification Settings (accordion) */}
            <AccordionCard
              icon="notifications"
              title={t('settings:notifications.title')}
              expanded={expandedSections.has("notifications")}
              onToggle={() => toggleSection("notifications")}
            >
              {prefsFailed ? (
                // The saved settings couldn't be read: say so, rather than guess where a switch stands.
                <View style={styles.prefsFailed} accessibilityRole="alert" testID="issue-5022-prefs-failed">
                  <LoyaltyText style={styles.prefsFailedText}>{t('loyalty:errorTitle')}</LoyaltyText>
                  <TouchableOpacity
                    style={styles.prefsRetry}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    onPress={retryPrefs}
                    testID="issue-5022-prefs-retry"
                  >
                    <LoyaltyText style={styles.prefsRetryText}>{t('loyalty:retry')}</LoyaltyText>
                  </TouchableOpacity>
                </View>
              ) : prefsLoading ? (
                <View style={styles.prefSkeletonWrap}>
                  {[0, 1, 2].map((i) => (
                    <View key={i} style={styles.prefSkeletonRow}>
                      <View style={styles.prefSkeletonLabel} />
                      <View style={styles.prefChannelCluster}>
                        {[0, 1, 2].map((j) => (
                          <View key={j} style={styles.prefSkeletonChip} />
                        ))}
                      </View>
                    </View>
                  ))}
                </View>
              ) : (
                <>
                  {/* Master toggle */}
                  <PrefRow
                    label={t('settings:notifications.push_notifications')}
                    hint={t('settings:notifications.push_hint')}
                    controlWidth={SWITCH_WIDTH}
                    control={<Toggle label={t('settings:notifications.push_notifications')} value={pushMasterOn} onToggle={() => updateNotifPref('push_enabled', !pushMasterOn)} />}
                  />

                  {/* #4931 — the kinds whose switch the server reads from
                      notification_preferences. */}
                  {FLAT_PUSH_SWITCHES.map(({ column, label, hint }) => (
                    <PrefRow key={column} testID={`issue-4931-switch-${column}`}
                      label={t(label)}
                      hint={t(hint)}
                      controlWidth={SWITCH_WIDTH}
                      control={<Toggle label={t(label)} value={notifPrefs[column] ?? true} onToggle={() => updateNotifPref(column, !(notifPrefs[column] ?? true))} />}
                    />
                  ))}

                  {/* #4508 2.3 — "{Name} is going to {event}" pushes from close friends. */}
                  <PrefRow testID="issue-4508-friends-going-row"
                    label={t('settings:notifications.friends_going')}
                    hint={t('settings:notifications.friends_going_hint')}
                    controlWidth={SWITCH_WIDTH}
                    control={<Toggle label={t('settings:notifications.friends_going')} value={notifPrefs.friends_going ?? true} onToggle={() => updateNotifPref('friends_going', !(notifPrefs.friends_going ?? true))} />}
                  />

                  {/* Master-off helper: push chips below are dimmed; email/SMS stay live. */}
                  {!pushMasterOn ? (
                    <Text style={styles.rowHelper}>
                      {t('settings:notifications.prefs.push_master_off')}
                    </Text>
                  ) : null}

                  {/* META-ORCH-1161 Sub-A — per-category × per-channel matrix.
                      Sections grouped from the live notification_categories seed;
                      only each category's supported channels render as chips (SMS
                      chip appears ONLY for sms-eligible categories). */}
                  {visiblePrefSections(prefSections, hasLoyaltyCard).map((sec) => (
                    <View key={sec.section}>
                      <View style={styles.prefSectionHeader}>
                        <LoyaltyText
                          style={styles.prefSectionHeaderText}
                          accessibilityRole="header"
                        >
                          {t(`settings:notifications.prefs.section.${sec.section}`, {
                            defaultValue: sec.section,
                          })}
                        </LoyaltyText>
                      </View>
                      {sec.rows.map((row) => renderCategoryRow(row))}
                      {sec.section === "Loyalty" ? (
                        <PrefRow
                          testID="issue-5022-hide-host-names-row"
                          label={t('settings:notifications.hide_host_names')}
                          controlWidth={SWITCH_WIDTH}
                          control={
                            <Toggle
                              label={t('settings:notifications.hide_host_names')}
                              value={notifPrefs.hide_host_names === true}
                              onToggle={() => updateNotifPref('hide_host_names', notifPrefs.hide_host_names !== true)}
                            />
                          }
                        />
                      ) : null}
                      {sec.section === "Marketing" ? (
                        <TouchableOpacity
                          style={{ backgroundColor: "#fffaf6" }}
                          activeOpacity={0.7}
                          onPress={() => setShowBrandsScreen(true)}
                          accessibilityRole="button"
                          accessibilityLabel="Brands you follow. Manage."
                          testID="settings-brands-you-follow-row"
                        >
                          <PrefRow
                            label="Brands you follow"
                            hint="Choose push, email and text for each one."
                            controlWidth={prefRowWord("Manage", 15, fontScale) + MANAGE_ARROW}
                            control={
                              <View style={styles.prefManage}>
                                <LoyaltyText style={styles.prefManageText}>Manage</LoyaltyText>
                                <Icon name="chevron-forward" size={16} color="#c2560f" />
                              </View>
                            }
                          />
                        </TouchableOpacity>
                      ) : null}
                      <View style={styles.prefSectionGap} />
                    </View>
                  ))}
                </>
              )}

              {/* Save-error bar (revert already happened in the hook). Tap to dismiss. */}
              {prefSaveError ? (
                <TouchableOpacity
                  style={styles.prefSaveErrorBar}
                  activeOpacity={0.8}
                  accessibilityRole="alert"
                  onPress={() => setPrefSaveError(null)}
                >
                  <Icon name="alert-circle" size={16} color="#dc2626" />
                  <Text style={styles.prefSaveErrorText}>
                    {t('settings:notifications.prefs.save_error')}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </AccordionCard>

            {/* Section 4: App Information (accordion) */}
            <AccordionCard
              icon="information-circle"
              title={t('settings:app_info.title')}
              expanded={expandedSections.has("appInfo")}
              onToggle={() => toggleSection("appInfo")}
            >
              <View style={styles.row}>
                <Text style={styles.rowLabel}>{t('settings:app_info.app_version')}</Text>
                <Text style={styles.rowValueMuted}>1.0.0</Text>
              </View>

              <View style={styles.rowDivider} />

              <TouchableOpacity
                style={[styles.row, styles.rowMultiline]}
                onPress={() => {
                  // #4382: Contact support opens Help & Support (requests and
                  // replies in the app), not an email link.
                  onClose();
                  router.push("/support?from=account_settings" as never);
                }}
                accessibilityRole="button"
                accessibilityLabel={t('settings:app_info.contact_support')}
                activeOpacity={0.7}
              >
                <View style={styles.rowLabelWrap}>
                  <Text style={styles.rowLabel}>{t('settings:app_info.contact_support')}</Text>
                  <Text style={styles.rowHint}>{t('settings:app_info.contact_support_hint')}</Text>
                </View>
                <Text style={styles.rowValueMuted}>support@usemingla.com</Text>
              </TouchableOpacity>
            </AccordionCard>

            {FEATURE_FLAG_ACCOUNT_SIDE_TOGGLE ? (
              <View style={styles.card}>
                <View style={styles.cardHeaderStatic}>
                  <Icon name="repeat" size={20} color="#94a3b8" />
                  <Text style={styles.cardTitle}>Switch to Business</Text>
                </View>
                <Text style={styles.rowHint}>
                  Coming soon — opens the Mingla Host app on the same login.
                </Text>
                <TouchableOpacity
                  style={[styles.deleteButton, styles.deleteButtonDisabled]}
                  disabled
                  activeOpacity={1}
                >
                  <Text style={styles.deleteButtonText}>Switch account (preview)</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {/* Section 5: The Red Zone (NOT collapsible — always visible) */}
            <View style={[styles.card, styles.dangerCard]}>
              <View style={styles.cardHeaderStatic}>
                <Icon name="trash" size={20} color="#ef4444" />
                <Text style={[styles.cardTitle, styles.dangerTitle]}>{t('settings:delete.title')}</Text>
              </View>

              <TouchableOpacity
                onPress={handleDeleteAccount}
                style={[styles.deleteButton, isDeleting && styles.deleteButtonDisabled]}
                disabled={isDeleting}
                activeOpacity={0.7}
              >
                {isDeleting ? (
                  <ActivityIndicator size="small" color="#dc2626" />
                ) : (
                  <Icon name="trash" size={16} color="#dc2626" />
                )}
                <Text style={styles.deleteButtonText}>
                  {isDeleting ? t('settings:delete.deleting') : t('settings:delete.button')}
                </Text>
              </TouchableOpacity>

              <Text style={styles.dangerWarning}>
                {t('settings:delete.warning')}
              </Text>
            </View>

    </BaseBottomSheet>

      {/* --- Nested picker sheets (one-sheet-at-a-time, sibling roots) --- */}
      {/* Each picker is its own wrapInRNModal BaseBottomSheet so it z-stacks
          OVER the still-mounted root settings sheet; selecting a value closes
          the picker (handleSelect* → setShow*(false)) and returns to settings
          with the value applied — preserving the original UX. */}

      {/* Gender picker */}
      <BaseBottomSheet
        visible={showGenderPicker}
        onClose={() => setShowGenderPicker(false)}
        snapPoints={GENDER_SNAP}
        theme="light"
        scrollMode="scroll"
        wrapInRNModal
        accessibilityLabel={t('settings:pickers.gender_title')}
        header={<Text style={styles.pickerTitle}>{t('settings:pickers.gender_title')}</Text>}
        scrollProps={{ contentContainerStyle: { paddingBottom: Math.max(insets.bottom, 16) } }}
      >
        {GENDER_OPTIONS.map((option) => (
          <TouchableOpacity
            key={option}
            style={styles.pickerOption}
            onPress={() => handleSelectGender(option)}
            activeOpacity={0.7}
          >
            <Text style={[styles.pickerOptionText, gender === option && styles.pickerOptionSelected]}>
              {GENDER_DISPLAY_LABELS[option]}
            </Text>
            {gender === option && <Icon name="checkmark" size={20} color="#eb7825" />}
          </TouchableOpacity>
        ))}
      </BaseBottomSheet>

      {/* Language picker — uses canonical 29-language list */}
      <BaseBottomSheet
        visible={showLanguagePicker}
        onClose={() => setShowLanguagePicker(false)}
        snapPoints={LANGUAGE_SNAP}
        theme="light"
        scrollMode="scroll"
        wrapInRNModal
        accessibilityLabel={t('settings:pickers.language_title')}
        header={<Text style={styles.pickerTitle}>{t('settings:pickers.language_title')}</Text>}
        scrollProps={{ showsVerticalScrollIndicator: true, keyboardShouldPersistTaps: "handled", contentContainerStyle: { paddingBottom: Math.max(insets.bottom, 16) } }}
      >
        {LANGUAGES.map((lang) => (
          <TouchableOpacity
            key={lang.code}
            style={styles.pickerOption}
            onPress={() => handleSelectLanguage(lang.code)}
            activeOpacity={0.7}
          >
            <View style={{ flex: 1 }}>
              <Text style={[styles.pickerOptionText, preferredLanguage === lang.code && styles.pickerOptionSelected]}>
                {lang.nativeName}
              </Text>
              <Text style={{ fontSize: 13, color: '#9ca3af' }}>{lang.name}</Text>
            </View>
            {preferredLanguage === lang.code && <Icon name="checkmark" size={20} color="#eb7825" />}
          </TouchableOpacity>
        ))}
      </BaseBottomSheet>

      {/* Birthday picker */}
      <BaseBottomSheet
        visible={showBirthdayPicker}
        onClose={() => setShowBirthdayPicker(false)}
        snapPoints={BIRTHDAY_SNAP}
        theme="light"
        scrollMode="view"
        wrapInRNModal
        accessibilityLabel={t('settings:pickers.birthday_title')}
        header={<Text style={styles.pickerTitle}>{t('settings:pickers.birthday_title')}</Text>}
      >
        <BirthdayPicker
          currentValue={birthday}
          onSelect={handleSelectBirthday}
          onCancel={() => setShowBirthdayPicker(false)}
        />
        <View style={{ height: Math.max(insets.bottom, 16) }} />
      </BaseBottomSheet>

      {/* Country Picker (excluded sub-modal — own component, kept as sibling) */}
      <CountryPickerModal
        visible={showCountryPicker}
        selectedCode={profile?.country ?? "US"}
        onSelect={(code: string) => {
          updateCountry(code);
          setShowCountryPicker(false);
        }}
        onClose={() => setShowCountryPicker(false)}
      />

      {/* Delete Account Confirmation — NON-swipe center-dialog (destructive
          confirm rule, playbook §1). Multi-step confirm/deleting/success/error
          states render as the dialog children; the dialog supplies scrim + card
          + radius + padding + shadow, so the consumer chrome is stripped. */}
      <BaseBottomSheet
        variant="center-dialog"
        visible={showDeleteConfirmModal}
        onClose={closeDeleteModal}
        theme="light"
        accessibilityLabel={t('settings:delete.confirm_title')}
      >
        <View style={styles.deleteDialogBody}>
            {deleteStep === "confirm" && (
              <>
                <View style={styles.deleteIconCircle}>
                  <Icon name="warning" size={48} color="#ef4444" />
                </View>
                <Text style={styles.deleteModalTitle}>{t('settings:delete.confirm_title')}</Text>
                <Text style={styles.deleteModalBody}>
                  {t('settings:delete.confirm_body')}
                </Text>
                <View style={styles.deleteModalButtons}>
                  <TouchableOpacity style={styles.deleteModalConfirm} onPress={executeDeleteAccount}>
                    <Text style={styles.deleteModalConfirmText}>{t('settings:delete.confirm_button')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.deleteModalCancel} onPress={closeDeleteModal}>
                    <Text style={styles.deleteModalCancelText}>{t('settings:delete.confirm_cancel')}</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
            {deleteStep === "deleting" && (
              <>
                <ActivityIndicator size="large" color="#ef4444" style={styles.deleteSpinner} />
                <Text style={styles.deleteModalTitle}>{t('settings:delete.deleting_title')}</Text>
                <Text style={styles.deleteModalBody}>{t('settings:delete.deleting_body')}</Text>
                <Text style={styles.deleteModalSub}>{t('settings:delete.deleting_sub')}</Text>
              </>
            )}
            {deleteStep === "success" && (
              <>
                <View style={[styles.deleteIconCircle, styles.deleteIconSuccess]}>
                  <Icon name="checkmark-circle" size={48} color="#10b981" />
                </View>
                <Text style={styles.deleteModalTitle}>{t('settings:delete.success_title')}</Text>
                <Text style={styles.deleteModalBody}>{t('settings:delete.success_body')}</Text>
                <Text style={styles.deleteModalSub}>{t('settings:delete.success_sub')}</Text>
              </>
            )}
            {/* #2321 — the honest retained-auth outcome. Deliberately NOT a green
                checkmark and deliberately carrying none of the success_* keys:
                the Explorer profile is gone but the login is not, and the copy
                names the concrete next action. */}
            {deleteStep === "retained" && (
              <>
                <View style={styles.deleteIconCircle}>
                  <Icon name="information-circle" size={48} color="#eb7825" />
                </View>
                <Text style={styles.deleteModalTitle}>{t('settings:delete.retained_title')}</Text>
                <Text style={styles.deleteModalBody}>{t('settings:delete.retained_body')}</Text>
                <Text style={styles.deleteModalSub}>{t('settings:delete.retained_sub')}</Text>
              </>
            )}
            {deleteStep === "error" && (
              <>
                <View style={styles.deleteIconCircle}>
                  <Icon name="close-circle" size={48} color="#ef4444" />
                </View>
                <Text style={styles.deleteModalTitle}>{t('settings:delete.error_title')}</Text>
                <Text style={styles.deleteModalBody}>{deleteError || t('settings:delete.error_default')}</Text>
                <View style={styles.deleteModalButtons}>
                  <TouchableOpacity style={styles.deleteModalCancel} onPress={closeDeleteModal}>
                    <Text style={styles.deleteModalCancelText}>{t('common:cancel')}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.deleteModalConfirm, styles.deleteRetryButton]} onPress={() => { setDeleteStep("confirm"); setDeleteError(null); }}>
                    <Text style={styles.deleteModalConfirmText}>{t('common:try_again')}</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
        </View>
      </BaseBottomSheet>

      <BrandsYouFollowManageSheet
        visible={showBrandsScreen}
        onClose={() => setShowBrandsScreen(false)}
        userId={user?.id ?? null}
      />
    </>
  );
}

// ── Accordion Card component ──────────────────────────────────────────

interface AccordionCardProps {
  icon: string;
  title: string;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  iconColor?: string;
}

function AccordionCard({ icon, title, expanded, onToggle, children, iconColor = "#eb7825" }: AccordionCardProps) {
  return (
    <View style={styles.card}>
      <TouchableOpacity
        style={styles.cardHeader}
        onPress={onToggle}
        activeOpacity={0.7}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${title} section, ${expanded ? "expanded" : "collapsed"}`}
      >
        <View style={styles.cardHeaderLeft}>
          <Icon name={icon} size={20} color={iconColor} />
          <Text style={styles.cardTitle}>{title}</Text>
        </View>
        <Icon
          name={expanded ? "chevron-up" : "chevron-down"}
          size={18}
          color="#9ca3af"
        />
      </TouchableOpacity>

      {expanded && (
        <View style={styles.cardBody}>
          {children}
        </View>
      )}
    </View>
  );
}

// ── Simple birthday picker component ──────────────────────────────────

interface BirthdayPickerProps {
  currentValue: string | null;
  onSelect: (dateStr: string) => void;
  onCancel: () => void;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function BirthdayPicker({ currentValue, onSelect, onCancel }: BirthdayPickerProps) {
  const { t } = useTranslation(['settings', 'common']);
  const now = new Date();
  const parsed = currentValue ? new Date(currentValue + "T00:00:00") : null;

  const [month, setMonth] = useState(parsed ? parsed.getMonth() : 0);
  const [day, setDay] = useState(parsed ? parsed.getDate() : 1);
  const [year, setYear] = useState(parsed ? parsed.getFullYear() : 2000);

  const years = Array.from({ length: now.getFullYear() - 1920 + 1 }, (_, i) => now.getFullYear() - i);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  useEffect(() => {
    if (day > daysInMonth) setDay(daysInMonth);
  }, [month, year, daysInMonth]);

  const handleConfirm = () => {
    const selected = new Date(year, month, day);
    if (selected > now) {
      Alert.alert(t('settings:pickers.invalid_date'), t('settings:pickers.birthday_future'));
      return;
    }
    const m = String(month + 1).padStart(2, "0");
    const d = String(day).padStart(2, "0");
    onSelect(`${year}-${m}-${d}`);
  };

  return (
    <View style={bdStyles.container}>
      <View style={bdStyles.row}>
        <View style={bdStyles.column}>
          <Text style={bdStyles.colLabel}>{t('settings:pickers.birthday_month')}</Text>
          <BottomSheetScrollView style={bdStyles.scroll} showsVerticalScrollIndicator={false}>
            {MONTHS.map((m, i) => (
              <TouchableOpacity
                key={m}
                style={[bdStyles.option, month === i && bdStyles.optionSelected]}
                onPress={() => setMonth(i)}
              >
                <Text style={[bdStyles.optionText, month === i && bdStyles.optionTextSelected]}>{m}</Text>
              </TouchableOpacity>
            ))}
          </BottomSheetScrollView>
        </View>
        <View style={bdStyles.column}>
          <Text style={bdStyles.colLabel}>{t('settings:pickers.birthday_day')}</Text>
          <BottomSheetScrollView style={bdStyles.scroll} showsVerticalScrollIndicator={false}>
            {days.map((d) => (
              <TouchableOpacity
                key={d}
                style={[bdStyles.option, day === d && bdStyles.optionSelected]}
                onPress={() => setDay(d)}
              >
                <Text style={[bdStyles.optionText, day === d && bdStyles.optionTextSelected]}>{d}</Text>
              </TouchableOpacity>
            ))}
          </BottomSheetScrollView>
        </View>
        <View style={bdStyles.column}>
          <Text style={bdStyles.colLabel}>{t('settings:pickers.birthday_year')}</Text>
          <BottomSheetScrollView style={bdStyles.scroll} showsVerticalScrollIndicator={false}>
            {years.map((y) => (
              <TouchableOpacity
                key={y}
                style={[bdStyles.option, year === y && bdStyles.optionSelected]}
                onPress={() => setYear(y)}
              >
                <Text style={[bdStyles.optionText, year === y && bdStyles.optionTextSelected]}>{y}</Text>
              </TouchableOpacity>
            ))}
          </BottomSheetScrollView>
        </View>
      </View>
      <View style={bdStyles.buttons}>
        <TouchableOpacity style={bdStyles.cancelBtn} onPress={onCancel}>
          <Text style={bdStyles.cancelText}>{t('common:cancel')}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={bdStyles.confirmBtn} onPress={handleConfirm}>
          <Text style={bdStyles.confirmText}>{t('settings:pickers.set_birthday')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const bdStyles = StyleSheet.create({
  container: { paddingHorizontal: 16 },
  row: { flexDirection: "row", gap: 8, height: 200 },
  column: { flex: 1 },
  colLabel: { fontSize: 12, fontWeight: "600", color: "#9ca3af", textAlign: "center", marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5 },
  scroll: { flex: 1 },
  option: { paddingVertical: 8, paddingHorizontal: 8, borderRadius: 8, alignItems: "center" },
  optionSelected: { backgroundColor: "#fff7ed" },
  optionText: { fontSize: 15, color: "#374151" },
  optionTextSelected: { color: "#eb7825", fontWeight: "700" },
  buttons: { flexDirection: "row", gap: 12, marginTop: 16 },
  cancelBtn: { flex: 1, backgroundColor: "#f3f4f6", paddingVertical: 14, borderRadius: 12, alignItems: "center" },
  cancelText: { fontSize: 16, fontWeight: "600", color: "#374151" },
  confirmBtn: { flex: 1, backgroundColor: "#eb7825", paddingVertical: 14, borderRadius: 12, alignItems: "center" },
  confirmText: { fontSize: 16, fontWeight: "600", color: "#ffffff" },
});

// --- Main styles ---

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    // ORCH-1040: header now lives INSIDE the scroll body, which already
    // applies `scrollContent.paddingHorizontal: 16`. Drop the extra
    // horizontal padding so the title aligns with the cards below it
    // (was paddingHorizontal: 24 when this was a flush-to-edge pinned header).
    paddingHorizontal: 8,
    paddingTop: 12,
    paddingBottom: 16,
  },
  headerTitle: { fontSize: 20, fontWeight: "700", color: "#111827" },
  scrollContent: { flex: 1, paddingHorizontal: 16 },
  // Cards
  card: {
    backgroundColor: "#ffffff",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#e5e7eb",
    marginBottom: 12,
    // META-ORCH-1002 Sub-B (B2): clip opaque-white fill + border to the radius
    // (kills the Android corner ring). iOS shadow unaffected — byte-identical.
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 2,
  },
  dangerCard: { borderColor: "#fecaca" },
  // Accordion card header (tappable)
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 52,
  },
  cardHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
  },
  // Static card header (non-tappable, e.g. Red Zone)
  cardHeaderStatic: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  cardTitle: { fontSize: 16, fontWeight: "700", color: "#111827" },
  dangerTitle: { color: "#ef4444" },
  // Accordion body
  cardBody: {
    borderTopWidth: 1,
    borderTopColor: "#f3f4f6",
  },
  // Rows
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 14,
    paddingHorizontal: 16,
    minHeight: 48,
  },
  rowMultiline: {
    alignItems: "flex-start",
  },
  rowDivider: { height: 1, backgroundColor: "#f3f4f6", marginHorizontal: 16 },
  rowLabel: { fontSize: 15, fontWeight: "500", color: "#111827", flex: 1 },
  rowLabelWrap: { flex: 1, marginRight: 16 },
  rowHint: { fontSize: 12, color: "#6b7280", marginTop: 2, lineHeight: 16 },
  rowRight: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  rowValue: { fontSize: 14, fontWeight: "500", color: "#eb7825" },
  rowValueBold: { fontSize: 14, fontWeight: "700", color: "#eb7825" },
  rowValueMuted: { fontSize: 14, fontWeight: "500", color: "#6b7280" },
  rowPlaceholder: { color: "#9ca3af", fontStyle: "italic" },
  rowHelper: { fontSize: 12, color: "#9ca3af", marginLeft: 16, marginTop: -4, marginBottom: 8 },
  // META-ORCH-1161 Sub-A — notification-prefs matrix (DESIGN §S1.2). Opaque
  // fills only (no glass) → ANDROID_GLASS_USES_OPAQUE_FALLBACK not triggered.
  prefManage: { flexDirection: "row", alignItems: "center", gap: 4 },
  prefManageText: { fontSize: 15, fontWeight: "600", color: "#c2560f" },
  prefSectionHeader: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 6 },
  prefSectionHeaderText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#9ca3af",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  prefSectionGap: { height: 8 },
  prefChannelCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
    paddingTop: 2,
  },
  prefLockHint: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4 },
  prefLockWords: { flexShrink: 1 },
  prefLockText: { fontSize: 11, color: "#9ca3af", fontWeight: "500" },
  prefChip: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  prefChipInner: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  prefChipOn: { backgroundColor: "#eb7825" },
  prefChipOff: { backgroundColor: "#f3f4f6" },
  prefChipLocked: { backgroundColor: "#f9fafb" },
  prefSkeletonWrap: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  prefSkeletonRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
  },
  prefSkeletonLabel: {
    width: 160,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#f3f4f6",
    opacity: 0.6,
  },
  prefSkeletonChip: { width: 28, height: 28, borderRadius: 8, backgroundColor: "#f3f4f6", opacity: 0.6 },
  prefsFailed: { paddingHorizontal: 16, paddingVertical: 16, gap: 10, alignItems: "flex-start" },
  prefsFailedText: { fontSize: 15, color: "#111827" },
  prefsRetry: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: "#e5e7eb" },
  prefsRetryText: { fontSize: 15, fontWeight: "600", color: "#c2560f" },
  prefSaveErrorBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 12,
  },
  prefSaveErrorText: { fontSize: 13, lineHeight: 18, color: "#dc2626", flex: 1 },
  // Delete button
  deleteButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#fef2f2",
    borderWidth: 1,
    borderColor: "#fecaca",
    borderRadius: 12,
    paddingVertical: 14,
    marginHorizontal: 16,
    marginVertical: 8,
  },
  deleteButtonDisabled: { opacity: 0.6 },
  deleteButtonText: { fontSize: 15, fontWeight: "600", color: "#dc2626" },
  dangerWarning: {
    fontSize: 13,
    color: "#6b7280",
    lineHeight: 18,
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  // Picker sheets (chrome now from BaseBottomSheet — only title + options local)
  pickerTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#111827",
    paddingHorizontal: 24,
    paddingVertical: 16,
  },
  pickerOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 16,
    paddingHorizontal: 24,
    minHeight: 56,
  },
  pickerOptionText: { fontSize: 16, fontWeight: "500", color: "#111827" },
  pickerOptionSelected: { color: "#eb7825", fontWeight: "600" },
  // Delete confirmation — center-dialog supplies scrim/card/radius/padding/
  // shadow; this is just the inner content column (transparent passthrough).
  deleteDialogBody: {
    width: "100%",
    alignItems: "center",
  },
  deleteIconCircle: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: "#fef2f2",
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 16,
  },
  deleteIconSuccess: { backgroundColor: "#d1fae5" },
  deleteSpinner: { marginBottom: 16 },
  deleteModalTitle: {
    fontSize: 20,
    fontWeight: "bold",
    color: "#111827",
    marginBottom: 12,
    textAlign: "center",
  },
  deleteModalBody: {
    fontSize: 16,
    color: "#4b5563",
    textAlign: "center",
    marginBottom: 12,
    lineHeight: 22,
  },
  deleteModalSub: {
    fontSize: 14,
    color: "#6b7280",
    textAlign: "center",
    lineHeight: 22,
    marginBottom: 24,
  },
  deleteModalButtons: { flexDirection: "column", gap: 10, width: "100%", marginTop: 8 },
  deleteModalCancel: {
    width: "100%",
    backgroundColor: "#f3f4f6",
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  deleteModalCancelText: { fontSize: 16, fontWeight: "600", color: "#374151" },
  deleteModalConfirm: {
    width: "100%",
    backgroundColor: "#ef4444",
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: "center",
  },
  deleteRetryButton: { backgroundColor: "#eb7825" },
  deleteModalConfirmText: { fontSize: 16, fontWeight: "600", color: "white" },
});
