import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useQuery } from '@tanstack/react-query';
import { useCoachMarkContext } from "../contexts/CoachMarkContext";
import {
  Text,
  View,
  TouchableOpacity,
  StyleSheet,
  Alert,
  StatusBar,
  Dimensions,
  Animated,
  Easing,
  useWindowDimensions,
  ScrollView,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { KeyboardAwareScrollView } from "./ui/KeyboardAwareScrollView";
import { GlassCard } from "./ui/GlassCard";
import { glass } from "../constants/designSystem";
import { useA11yPreferences } from "../hooks/useA11yPreferences";
import * as Location from "expo-location";
import { throttledReverseGeocode } from "../utils/throttledGeocode";
import {
  PROFILE_LOCATION_PLACE_KEY,
  PROFILE_LOCATION_TS_KEY,
  isProfileLocationFresh,
  parseProfileLocationTimestamp,
} from "../utils/profileLocationFreshness";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFriendsList } from "../hooks/useFriendsQuery";
import { PROFILE_REVISIT_STALE_MS, PROFILE_SERVER_DRIVEN_STALE_MS } from "./profile/profileFreshness";
import { cameraService } from "../services/cameraService";
import { authService } from "../services/authService";
import { useAppStore } from "../store/appStore";
import { supabase } from "../services/supabase";
import { mixpanelService } from "../services/mixpanelService";
import { useProfileInterests, useUpdateProfileInterests } from "../hooks/useProfileInterests";
import ProfileHeroSection from "./profile/ProfileHeroSection";
import ProfileInterestsSection from "./profile/ProfileInterestsSection";
import { YourCircleSection } from "./profile/circle/YourCircleSection";
import { BrandsYouFollowSection } from "./profile/BrandsYouFollowSection";
import ProfileStatsRow from "./profile/ProfileStatsRow";
import { fetchUserLevel } from "../services/userLevelService";
import { userLevelKeys } from "../hooks/queryKeys";
import SettingsRow from "./profile/SettingsRow";
import EditBioSheet from "./profile/EditBioSheet";
import EditInterestsSheet from "./profile/EditInterestsSheet";
import AccountSettings from "./profile/AccountSettings";
import BillingSheet from "./profile/BillingSheet";
import * as Haptics from 'expo-haptics';
import { useScreenLogger } from "../hooks/useScreenLogger";
import { useTabScrollRegistry } from "../hooks/useTabScrollRegistry";
import InAppBrowserModal from "./InAppBrowserModal";
import { LEGAL_URLS } from "../constants/urls";
import { useTranslation } from 'react-i18next';
import { useRouter } from "expo-router";
import { PurchasesCard } from './profile/PurchasesCard';
import { LoyaltyCardsRow } from './loyalty/LoyaltyCardsRow';
import { CreatorProgramsSection } from './profile/CreatorProgramsSection';
import { AppVersionFooter } from './ui/AppVersionFooter';

interface ProfilePageProps {
  onSignOut?: () => void;
  onUserIdentityUpdate?: (identity: any) => Promise<void>;
  onNavigateToActivity?: (tab: "saved" | "calendar") => void;
  onNavigateToConnections?: () => void;
  onViewFriendProfile?: (userId: string) => void;
  isTabVisible?: boolean;
  savedExperiences?: number;
  scheduledCount?: number;
  notificationsEnabled?: boolean;
  onNotificationsToggle?: (enabled: boolean) => void;
  userIdentity?: {
    firstName: string;
    lastName: string;
    username: string;
    profileImage: string | null;
    active?: boolean;
  };
  onFinishSetup?: () => void;
  /** #4931 — open Account settings on its Notifications part (from the notifications list). */
  openSettingsAtNotifications?: boolean;
  onSettingsOpened?: () => void;
}

function ProfilePage({
  onSignOut,
  onUserIdentityUpdate,
  onNavigateToActivity,
  onNavigateToConnections,
  onViewFriendProfile,
  isTabVisible,
  savedExperiences = 0,
  scheduledCount = 0,
  notificationsEnabled = true,
  onNotificationsToggle,
  userIdentity,
  onFinishSetup,
  openSettingsAtNotifications = false,
  onSettingsOpened,
}: ProfilePageProps) {
  const router = useRouter();
  // ORCH-0679 Wave 2A: Dev-only render counter (I-TAB-PROPS-STABLE verification).
  const renderCountRef = React.useRef(0);
  if (__DEV__) {
    renderCountRef.current += 1;
    console.log(`[render-count] ProfilePage: ${renderCountRef.current}`);
  }

  useScreenLogger('profile');
  // Issue #1638 — one shared app-wide a11y probe (see useA11yPreferences.ts).
  const { reduceMotion } = useA11yPreferences();
  const { t } = useTranslation(['profile', 'common', 'feedback']);
  const insets = useSafeAreaInsets();
  const [legalBrowserVisible, setLegalBrowserVisible] = useState(false);
  const [legalBrowserUrl, setLegalBrowserUrl] = useState('');
  const [legalBrowserTitle, setLegalBrowserTitle] = useState('');
  const user = useAppStore((s) => s.user);
  // Issue #1638: `fetchFriends` is deliberately NOT destructured here any more.
  // It is `queryClient.invalidateQueries(friendsKeys.list(...))` — a forced cache
  // invalidation, not a read — and calling it from a mount effect defeated the 30s
  // `useFriendsList` staleTime on EVERY switch to the Profile tab (Path B unmounts the
  // tab on every switch away, so mount == every tap). `useFriends()` already subscribes
  // to the friends query; React Query's `refetchOnMount` + staleTime own freshness, and
  // the shell keeps a permanent observer with a 5-minute `refetchInterval`.
  // Action-driven invalidations (accept/decline/remove/block, pull-to-refresh, the
  // Friends error-state retry) are UNCHANGED — see useFriends.ts.
  //
  // #4265: Profile shows only the friend COUNT, so it subscribes to the friends
  // list alone. `useFriends()` also mounted the requests and blocked-users
  // queries (two more refetches per visit) that nothing on Profile renders.
  const { data: friendsList } = useFriendsList(user?.id, { staleTime: PROFILE_REVISIT_STALE_MS });
  const actualConnectionsCount = friendsList?.length ?? 0;

  const [currentLocation, setCurrentLocation] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const profile = useAppStore((s) => s.profile);

  // ORCH-0437: Fetch real user level from user_levels table
  const { data: levelData } = useQuery({
    queryKey: userLevelKeys.level(user?.id ?? ''),
    queryFn: () => fetchUserLevel(user!.id),
    enabled: !!user?.id,
    // Level / XP change server-side; nothing on the client invalidates this key.
    staleTime: PROFILE_SERVER_DRIVEN_STALE_MS,
  });
  const userLevel = levelData?.level ?? 1;
  const userXp = levelData?.xp_score ?? 0;
  // Progress to next level: ln-based curve — level = floor(10*ln(xp+1))+1
  // Next level XP = e^((level)/10) - 1
  const nextLevelXp = Math.exp((userLevel) / 10) - 1;
  const currentLevelXp = Math.exp((userLevel - 1) / 10) - 1;
  const levelProgress = nextLevelXp > currentLevelXp
    ? Math.min(1, (userXp - currentLevelXp) / (nextLevelXp - currentLevelXp))
    : 0;
  // onUserIdentityUpdate comes via props — no more useAppState() call.
  const [isLoadingLocation, setIsLoadingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  // Modal state
  const [showBioSheet, setShowBioSheet] = useState(false);
  const [showInterestsSheet, setShowInterestsSheet] = useState(false);
  const [showAccountSettings, setShowAccountSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'basics' | 'notifications'>('basics');
  useEffect(() => {
    if (!openSettingsAtNotifications) return;
    setSettingsSection('notifications');
    setShowAccountSettings(true);
    onSettingsOpened?.();
  }, [openSettingsAtNotifications, onSettingsOpened]);
  const [showBillingSheet, setShowBillingSheet] = useState(false);
  // #4265: the Account and Billing sheets mount on first open, not with the tab.
  // Closed, they still mounted every visit — Billing's subscription, server-tier
  // and RevenueCat queries refetched on each Profile tap, and Account Settings
  // (1,700 lines) rendered for nothing. Once opened they stay mounted so the
  // close animation and any in-flight work are unaffected.
  const accountSettingsOpenedRef = useRef(false);
  const billingSheetOpenedRef = useRef(false);
  if (showAccountSettings) accountSettingsOpenedRef.current = true;
  if (showBillingSheet) billingSheetOpenedRef.current = true;
  // Profile coach-mark scroll targets. #4063 inserts Purchases before the
  // existing profile tour while preserving the visual reading order.
  //   step 8  Purchases card
  //   step 9  Interests card
  //   step 10 Your Circle card
  //   step 11 Account Settings row
  //   step 12 Help & Support row (#4382: was the beta-only Share Feedback
  //           button; the row is shown to everyone, so step 12 always has a target)
  const scrollRef = useRef<any>(null);
  const contentRef = useRef<View>(null);
  const purchasesRef = useRef<View>(null);
  const interestsRef = useRef<View>(null);
  const circleRef = useRef<View>(null);
  const accountSettingsRef = useRef<View>(null);
  const feedbackButtonRef = useRef<View>(null);
  const { currentStep, registerScrollRef, registerTargetScrollOffset, registerTargetMeasurer, scrollLockActive } = useCoachMarkContext();
  const isScrollStep = currentStep >= 8 && currentStep <= 12;
  const coachScrollPadding = isScrollStep ? Dimensions.get('window').height * 0.65 : 0;

  useEffect(() => {
    if (scrollRef.current) {
      registerScrollRef('profile', scrollRef);
    }
  }, [registerScrollRef]);

  // ORCH-0679 Wave 2.8.1: tab scroll registry — preserves scroll position across
  // Profile tab unmount/remount under Path B. Composes with the coach-mark
  // scrollRef above via setScrollRefs callback.
  const { scrollRef: registryScrollRef, handleScroll: handleRegistryScroll } =
    useTabScrollRegistry('profile');
  const setScrollRefs = useCallback(
    (node: ScrollView | null): void => {
      scrollRef.current = node;
      (registryScrollRef as React.MutableRefObject<ScrollView | null>).current = node;
    },
    [registryScrollRef]
  );

  // ORCH-1029 (F-3) + ORCH-1037 (§3.3): each Profile scroll step wires TWO things via a
  // DETERMINISTIC onLayout signal (NOT a blind setTimeout(…, 800), which raced the cross-tab
  // mount and dumped the user at the footer):
  //   (1) registerTargetScrollOffset — gives CoachMarkContext the row's contentY so it can
  //       compute HOW FAR to scroll. This is the gate that drives scrollToKnownPosition.
  //   (2) registerTargetMeasurer — a thunk that does a REAL measureInWindow of the row leaf
  //       node. ORCH-1037: after the scroll settles, the context calls this and feeds the
  //       window rect through its two-consecutive-match stable loop, so the cutout is
  //       painted from a true post-scroll measurement — NOT the old `contentY − scrollY`
  //       reconstruction that landed steps one row low (identical-contentY bug).
  // measureLayout resolves contentY relative to contentRef (the scroll content); the
  // measurer uses the node's own measureInWindow (window-frame coords, what the SVG mask
  // paints in). Both fire the instant the row is measurable.
  // Spec: SPEC_ORCH-1037-1035_…§3.3 ; SPEC_ORCH-1029_COACH_MARK_FIXES.md §3.F-3 (lineage).
  // (2) post-scroll direct measurer factory — measures the live row node in the window
  // frame. The step ids are written as explicit literal call sites below so the
  // orphan-bijection CI assertion can grep them.
  const wireScrollStep = useCallback(
    (stepId: number, nodeRef: React.RefObject<View | null>): void => {
      const node = nodeRef.current;
      const content = contentRef.current;
      if (!node || !content) return;
      (node as any).measureLayout(
        content,
        (x: number, y: number, width: number, height: number) => {
          // offset (drives scroll distance) — explicit per-step call sites below.
          if (stepId === 8) registerTargetScrollOffset(8, x, y, width, height);
          else if (stepId === 9) registerTargetScrollOffset(9, x, y, width, height);
          else if (stepId === 10) registerTargetScrollOffset(10, x, y, width, height);
          else if (stepId === 11) registerTargetScrollOffset(11, x, y, width, height);
          else if (stepId === 12) registerTargetScrollOffset(12, x, y, width, height);
        },
        () => console.warn(`[CoachMark] measureLayout failed for step ${stepId}`),
      );
      registerTargetMeasurer(stepId, (cb) => {
        const liveNode = nodeRef.current;
        if (!liveNode) {
          cb(null);
          return;
        }
        (liveNode as any).measureInWindow((x: number, y: number, width: number, height: number) => {
          cb({ x, y, width, height });
        });
      });
    },
    [registerTargetScrollOffset, registerTargetMeasurer],
  );

  const handlePurchasesLayout = useCallback(() => wireScrollStep(8, purchasesRef), [wireScrollStep]);
  const handleInterestsLayout = useCallback(() => wireScrollStep(9, interestsRef), [wireScrollStep]);
  const handleCircleLayout = useCallback(() => wireScrollStep(10, circleRef), [wireScrollStep]);
  const handleAccountSettingsLayout = useCallback(() => wireScrollStep(11, accountSettingsRef), [wireScrollStep]);
  const handleFeedbackButtonLayout = useCallback(() => wireScrollStep(12, feedbackButtonRef), [wireScrollStep]);

  // Profile interests
  const { data: interests, isLoading: interestsLoading } = useProfileInterests();
  const updateInterestsMutation = useUpdateProfileInterests();

  // Location — issue #1638.
  //
  // This effect used to be a bare `updateLocation()` with `[]` deps and no cache check.
  // Under Wave 2.8 Path B (`I-ONLY-ACTIVE-TAB-MOUNTED`) the Profile tab fully unmounts on
  // every switch away, so `[]` meant EVERY tap on the Profile tab fired a foreground
  // permission request, a real `getCurrentPositionAsync` fused GPS fix (1-5s on mid-range
  // Android), a reverse geocode, an AsyncStorage write AND a Supabase `profiles` UPDATE.
  //
  // Now: hydrate the display from the existing cache IMMEDIATELY (no GPS, no network —
  // this makes the location appear FASTER than before, where it stayed blank behind a
  // spinner until the fix resolved), then pay for the full chain only when that cached
  // value is absent or older than PROFILE_LOCATION_MAX_AGE_MS. Every ambiguous cache state
  // resolves to "refresh" — see profileLocationFreshness.ts.
  //
  // The manual override is untouched: the hero's location row tap-to-refresh
  // (`onLocationRefresh={updateLocation}`) still runs the full chain unconditionally.
  useEffect(() => {
    let cancelled = false;
    (async (): Promise<void> => {
      let cachedPlace: string | null = null;
      let cachedAtMs = 0;
      try {
        const entries = await AsyncStorage.multiGet([
          PROFILE_LOCATION_PLACE_KEY,
          PROFILE_LOCATION_TS_KEY,
        ]);
        const byKey = new Map(entries);
        cachedPlace = byKey.get(PROFILE_LOCATION_PLACE_KEY) ?? null;
        cachedAtMs = parseProfileLocationTimestamp(byKey.get(PROFILE_LOCATION_TS_KEY));
      } catch (err) {
        // An unreadable cache is an ABSENT cache — fall through and refresh.
        console.warn('[ProfilePage] location cache read failed:', err);
      }
      if (cancelled) return;

      if (cachedPlace) setCurrentLocation(cachedPlace);

      if (isProfileLocationFresh(cachedPlace, cachedAtMs, Date.now())) return;

      await updateLocation();
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const updateLocation = async () => {
    setIsLoadingLocation(true);
    setLocationError(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") throw new Error("Location permission denied");

      const loc = await Location.getCurrentPositionAsync({});
      const { addresses: geocoded } = await throttledReverseGeocode(
        loc.coords.latitude,
        loc.coords.longitude,
      );

      const place = geocoded && geocoded[0];
      const placeString = place
        ? `${place.city || place.region || ""}${place.region ? ", " + place.region : ""}${place.country ? ", " + place.country : ""}`
        : `${loc.coords.latitude.toFixed(2)}, ${loc.coords.longitude.toFixed(2)}`;

      setCurrentLocation(placeString || "");
      await AsyncStorage.setItem(PROFILE_LOCATION_PLACE_KEY, placeString || "");
      // #1638: stamp AFTER the place string, never before. A process kill between the two
      // writes then leaves an OLD stamp against a NEW string, so the next mount refreshes —
      // the gate always fails toward refreshing, never toward pinning a stale city.
      // An empty placeString is deliberately NOT stamped: `isProfileLocationFresh` treats
      // "" as absent, so stamping it would be a no-op at best and misleading at worst.
      if (placeString) {
        await AsyncStorage.setItem(PROFILE_LOCATION_TS_KEY, String(Date.now()));
      }
      if (user?.id && placeString) {
        await supabase
          .from('profiles')
          .update({ location: placeString })
          .eq('id', user.id);
      }
    } catch (error: any) {
      setLocationError(error?.message || "Unable to fetch location");
      try {
        const lastLocation = await AsyncStorage.getItem(PROFILE_LOCATION_PLACE_KEY);
        if (lastLocation) setCurrentLocation(lastLocation);
      } catch (_) {}
    } finally {
      setIsLoadingLocation(false);
    }
  };

  // Avatar upload handlers
  const showUploadOptions = () => {
    Alert.alert(t('profile:page.upload_profile_photo_title'), t('profile:page.upload_profile_photo_body'), [
      { text: t('common:cancel'), style: "cancel" },
      { text: t('common:take_photo'), onPress: handleTakePhoto },
      { text: t('common:choose_from_gallery'), onPress: handlePickFromLibrary },
    ]);
  };

  const handleAvatarChange = () => {
    if (userIdentity?.profileImage) {
      Alert.alert(t('profile:page.change_profile_photo_title'), t('profile:page.change_profile_photo_body'), [
        { text: t('common:cancel'), style: "cancel" },
        { text: t('common:upload'), onPress: showUploadOptions },
        {
          text: t('common:remove_photo'),
          style: "destructive",
          onPress: async () => {
            if (!user?.id) return;
            setIsUploading(true);
            try {
              await authService.updateUserProfile(user.id, { avatar_url: null });
              onUserIdentityUpdate?.({ ...(userIdentity || {}), profileImage: null });
              mixpanelService.trackProfilePictureUpdated("removed");
            } catch (error) {
              Alert.alert(t('common:error'), t('profile:page.error_remove_photo'));
            } finally {
              setIsUploading(false);
            }
          },
        },
      ]);
    } else {
      showUploadOptions();
    }
  };

  const handleTakePhoto = async () => {
    if (!user?.id) return;
    try {
      const result = await cameraService.takePhoto({
        allowsEditing: true, aspect: [1, 1], quality: 0.8, compress: true, maxWidth: 800, maxHeight: 800,
      });
      if (result?.uri) await uploadAvatar(result.uri);
    } catch (error) {
      Alert.alert(t('common:error'), t('profile:page.error_take_photo'));
    }
  };

  const handlePickFromLibrary = async () => {
    if (!user?.id) return;
    try {
      const result = await cameraService.pickFromLibrary({
        allowsEditing: true, aspect: [1, 1], quality: 0.8, compress: true, maxWidth: 800, maxHeight: 800,
      });
      if (result?.uri) await uploadAvatar(result.uri);
    } catch (error) {
      Alert.alert(t('common:error'), t('profile:page.error_select_image'));
    }
  };

  const uploadAvatar = async (imageUri: string) => {
    if (!user?.id) return;
    setIsUploading(true);
    try {
      const publicUrl = await authService.uploadProfilePhoto(user.id, imageUri);
      if (publicUrl) {
        onUserIdentityUpdate?.({ ...(userIdentity || {}), profileImage: publicUrl });
        mixpanelService.trackProfilePictureUpdated("uploaded");
      } else {
        Alert.alert(t('common:error'), t('profile:page.error_upload_photo'));
      }
    } catch (error) {
      Alert.alert(t('common:error'), t('profile:page.error_upload_photo'));
    } finally {
      setIsUploading(false);
    }
  };

  // Name save — inline from hero
  const handleSaveName = async (firstName: string, lastName: string): Promise<boolean> => {
    if (!user?.id || !userIdentity) return false;
    try {
      const updatedIdentity = {
        ...userIdentity,
        firstName,
        lastName,
      };
      await onUserIdentityUpdate?.(updatedIdentity);
      if (firstName !== userIdentity?.firstName) mixpanelService.trackProfileSettingUpdated({ field: 'first_name' });
      if (lastName !== userIdentity?.lastName) mixpanelService.trackProfileSettingUpdated({ field: 'last_name' });
      return true;
    } catch {
      return false;
    }
  };

  // Bio save
  const handleSaveBio = async (bio: string) => {
    if (!user?.id) return;
    try {
      await authService.updateBio(user.id, bio);
    } catch (error) {
      Alert.alert(t('common:error'), t('profile:page.error_save_bio'));
    }
  };

  // Interests save
  const handleSaveInterests = (intents: string[], categories: string[]) => {
    updateInterestsMutation.mutate({ intents, categories }, {
      onError: () => console.error('[ProfilePage] Failed to update interests'),
    });
  };

  // ORCH-0627 — Hero gradient height (42% of viewport per spec §2)
  const { height: windowHeight } = useWindowDimensions();
  const heroGradientHeight = Math.round(windowHeight * glass.profile.heroGradient.heightRatio);

  // ORCH-0627 — Hero glow breathing animation. 8s cycle, 0.85 ↔ 1.0.
  // Respects Reduce Motion: static at 0.92.
  const glowOpacityRef = useRef(
    new Animated.Value(glass.profile.heroGlow.breathingOpacityRange[1]),
  ).current;
  // Issue #1638 — the reduce-motion answer now comes from the shared app-wide probe
  // (useA11yPreferences.ts) instead of a native a11y round trip on every
  // mount. Because Path B unmounts the tab, "every mount" meant every single tap on
  // Profile; the breathing loop had to WAIT for that promise before it could start.
  // It now starts synchronously on the first frame after the cached answer is known.
  useEffect(() => {
    if (reduceMotion) {
      glowOpacityRef.setValue(0.92);
      return;
    }
    const [lo, hi] = glass.profile.heroGlow.breathingOpacityRange;
    const halfMs = glass.profile.heroGlow.breathingRangeMs / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(glowOpacityRef, {
          toValue: lo,
          duration: halfMs,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(glowOpacityRef, {
          toValue: hi,
          duration: halfMs,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [glowOpacityRef, reduceMotion]);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />

      {/* ORCH-0627 — Orange top gradient wash (behind everything) */}
      <LinearGradient
        colors={glass.profile.heroGradient.colors}
        locations={glass.profile.heroGradient.locations}
        style={[styles.heroGradient, { height: heroGradientHeight }]}
        pointerEvents="none"
      />

      {/* ORCH-0627 — Orange radial glow behind avatar (3-layer concentric, breathing).
          Wrapper is absolute-positioned so glow center aligns with avatar center:
          avatar center y ≈ insets.top + 28(cardPadTop) + 56(avatarRadius) = insets.top + 84.
          Glow wrapper is 360pt tall, so wrapper.top = avatarCenter - 180 = insets.top - 96. */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.heroGlowWrap,
          { top: insets.top - 96, opacity: glowOpacityRef },
        ]}
      >
        <View style={styles.heroGlowOuter} />
        <View style={styles.heroGlowMid} />
        <View style={styles.heroGlowInner} />
      </Animated.View>

      <KeyboardAwareScrollView ref={setScrollRefs} onScroll={handleRegistryScroll} scrollEventThrottle={16} style={styles.scrollView} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" scrollEnabled={!scrollLockActive}>
        <View style={[styles.content, coachScrollPadding > 0 && { paddingBottom: coachScrollPadding }]} ref={contentRef} collapsable={false}>
          {/* ORCH-0627 Phase 1 — 5 bento cards: Hero → Interests → Stats → Account → Footer */}

          {/* 1. Hero card (elevated) */}
          <View style={{ marginTop: insets.top }}>
            <GlassCard variant="elevated">
              <ProfileHeroSection
                isOwnProfile
                firstName={userIdentity?.firstName || null}
                lastName={userIdentity?.lastName || null}
                avatarUrl={userIdentity?.profileImage || null}
                bio={profile?.bio || null}
                location={currentLocation}
                isLoadingLocation={isLoadingLocation}
                locationError={locationError}
                onAvatarPress={handleAvatarChange}
                onBioPress={() => setShowBioSheet(true)}
                onLocationRefresh={updateLocation}
                isUploading={isUploading}
                statusBarHeight={0}
                onSaveName={handleSaveName}
              />
            </GlassCard>
          </View>

          {/* #4063 coach step 8 — Purchases is the durable home for every ticket. */}
          <View ref={purchasesRef} collapsable={false} onLayout={handlePurchasesLayout}>
            <GlassCard variant="base">
              <PurchasesCard
                userId={user?.id}
                setupDeferred={profile?.setup_deferred_at != null}
                onOpen={() => router.push('/purchases')}
                onFinishSetup={() => onFinishSetup?.()}
              />
            </GlassCard>
          </View>

          {/* #5022 — only for someone who has a loyalty card. */}
          <LoyaltyCardsRow userId={user?.id} onOpen={() => router.push('/loyalty')} />

          {/* 2. Interests card — coach step 9 (scroll + direct measure) */}
          <View ref={interestsRef} collapsable={false} onLayout={handleInterestsLayout}>
            <GlassCard variant="base">
              <ProfileInterestsSection
                intents={interests?.intents || []}
                categories={interests?.categories || []}
                isOwnProfile
                loading={interestsLoading}
                onEditPress={() => setShowInterestsSheet(true)}
              />
            </GlassCard>
          </View>

          {/* 3. Your Circle card — coach step 10 (scroll + direct measure) */}
          <View ref={circleRef} collapsable={false} onLayout={handleCircleLayout}>
            <GlassCard variant="base">
              <YourCircleSection onViewProfile={onViewFriendProfile} />
            </GlassCard>
          </View>

          {/* 4. Stats bento card */}
          <GlassCard variant="base">
            <Text style={styles.cardTitle}>{t('profile:page.stats_section')}</Text>
            <ProfileStatsRow
              savedCount={savedExperiences}
              connectionsCount={actualConnectionsCount}
              scheduledCount={scheduledCount}
              placesVisited={0}
              streakDays={0}
              level={userLevel}
              levelProgress={levelProgress}
              onStatPress={(stat) => {
                if (stat === "saved") onNavigateToActivity?.("saved");
                else if (stat === "scheduled") router.push('/purchases?tab=upcoming');
                else if (stat === "connections") onNavigateToConnections?.();
              }}
            />
          </GlassCard>

          {/* #3682 Wave 2.6 — Brands you follow (before Account). */}
          <GlassCard variant="base">
            <BrandsYouFollowSection />
          </GlassCard>

          <GlassCard variant="base">
            <CreatorProgramsSection
              userId={user?.id ?? null}
              onOpenCreator={() => router.push('/creator' as never)}
              onOpenLocal={() => router.push('/local' as never)}
              onOpenEarnings={() => router.push('/earnings' as never)}
            />
          </GlassCard>

          {/* 5. Account card */}
          <GlassCard variant="base">
            <Text style={styles.cardTitle}>{t('profile:page.account_section')}</Text>
            <SettingsRow
              icon="gift-outline"
              label="Earnings"
              description="Gig fees, referral rewards, Local pay and your payout account"
              showChevron
              onPress={() => router.push("/earnings" as never)}
            />
            <SettingsRow
              icon="credit-card"
              label={t('profile:page.billing_label')}
              description={t('profile:page.billing_description')}
              showChevron
              onPress={() => setShowBillingSheet(true)}
            />
            <View ref={accountSettingsRef} collapsable={false} onLayout={handleAccountSettingsLayout}>
              <SettingsRow
                icon="shield"
                label={t('profile:page.account_settings_label')}
                description={t('profile:page.account_settings_description')}
                showChevron
                onPress={() => setShowAccountSettings(true)}
                isLast
              />
            </View>
          </GlassCard>

          {/* 6. #4382 Help & Support — for every Explorer user (replaces the
              beta-only Share Feedback section). Coach step 12 targets this row. */}
          <GlassCard variant="base">
            <View ref={feedbackButtonRef} collapsable={false} onLayout={handleFeedbackButtonLayout}>
              <SettingsRow
                icon="help-circle-outline"
                label={t('feedback:support.row_label')}
                description={t('feedback:support.row_description')}
                showChevron
                onPress={() => router.push('/support' as never)}
                isLast
              />
            </View>
          </GlassCard>

          {/* 7. Footer card — legal + sign out + meta */}
          <GlassCard variant="base">
            <View style={styles.legalRow}>
              <TouchableOpacity onPress={() => {
                setLegalBrowserUrl(LEGAL_URLS.privacyPolicy);
                setLegalBrowserTitle(t('common:privacy_policy'));
                setLegalBrowserVisible(true);
              }}>
                <Text style={styles.legalLink}>{t('common:privacy_policy')}</Text>
              </TouchableOpacity>
              <Text style={styles.legalSeparator}>·</Text>
              <TouchableOpacity onPress={() => {
                setLegalBrowserUrl(LEGAL_URLS.termsOfService);
                setLegalBrowserTitle(t('common:terms_of_service'));
                setLegalBrowserVisible(true);
              }}>
                <Text style={styles.legalLink}>{t('common:terms_of_service')}</Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity onPress={onSignOut} style={styles.signOutButton} activeOpacity={0.85}>
              <Text style={styles.signOutText}>{t('common:sign_out')}</Text>
            </TouchableOpacity>
            <AppVersionFooter appName="Mingla" />
          </GlassCard>
        </View>
      </KeyboardAwareScrollView>

      {/* Bottom Sheets */}
      <EditBioSheet
        visible={showBioSheet}
        onClose={() => setShowBioSheet(false)}
        currentBio={profile?.bio || ""}
        onSave={handleSaveBio}
      />
      <EditInterestsSheet
        visible={showInterestsSheet}
        onClose={() => setShowInterestsSheet(false)}
        currentIntents={interests?.intents || []}
        currentCategories={interests?.categories || []}
        onSave={handleSaveInterests}
      />
      {accountSettingsOpenedRef.current ? (
        <AccountSettings
          user={user}
          onSignOut={onSignOut}
          visible={showAccountSettings}
          onClose={() => {
            setShowAccountSettings(false);
            setSettingsSection('basics');
          }}
          initialSection={settingsSection}
          notificationsEnabled={notificationsEnabled}
          onNotificationsToggle={onNotificationsToggle}
        />
      ) : null}
      {billingSheetOpenedRef.current ? (
        <BillingSheet
          visible={showBillingSheet}
          onClose={() => setShowBillingSheet(false)}
        />
      ) : null}
      <InAppBrowserModal
        visible={legalBrowserVisible}
        url={legalBrowserUrl}
        title={legalBrowserTitle}
        onClose={() => setLegalBrowserVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: glass.profile.screenBg,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    alignSelf: 'center',
    width: '100%',
    paddingBottom: 96, // clearance above floating bottom nav
  },
  // ORCH-0627 — Hero top gradient wash (orange → transparent)
  heroGradient: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    // height set inline from window dimensions × heightRatio
  },
  // ORCH-0627 — Hero radial glow: three concentric circles stacked, progressively
  // larger with progressively lower alpha. Overlapping transparent oranges compound
  // to create a convincing radial falloff (center ≈ 0.38 effective, edge ≈ 0.08).
  heroGlowWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: 360,
    // top set inline from safe area insets
  },
  heroGlowOuter: {
    width: 360,
    height: 360,
    borderRadius: 180,
    backgroundColor: 'rgba(235, 120, 37, 0.08)',
  },
  heroGlowMid: {
    position: 'absolute',
    width: 240,
    height: 240,
    borderRadius: 120,
    backgroundColor: 'rgba(235, 120, 37, 0.14)',
    top: 60,              // (360 - 240) / 2 — vertical centering inside 360pt wrapper
    alignSelf: 'center',  // horizontal centering
  },
  heroGlowInner: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(235, 120, 37, 0.22)',
    top: 110,             // (360 - 140) / 2
    alignSelf: 'center',
  },
  // ORCH-0627 — Small-caps card title ("YOUR JOURNEY", "ACCOUNT")
  cardTitle: {
    ...glass.profile.text.cardTitle,
    marginBottom: 14,
  },
  // Footer legal row
  legalRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 4,
    gap: 10,
  },
  legalLink: {
    ...glass.profile.text.legalLink,
  },
  legalSeparator: {
    color: 'rgba(255, 255, 255, 0.28)',
    fontSize: 13,
    fontWeight: '500',
  },
  // Sign out (destructive)
  signOutButton: {
    marginTop: 16,
    paddingVertical: glass.profile.signOut.paddingVertical,
    paddingHorizontal: glass.profile.signOut.paddingHorizontal,
    borderRadius: glass.profile.signOut.radius,
    borderWidth: glass.profile.signOut.borderWidth,
    borderColor: glass.profile.signOut.border,
    backgroundColor: glass.profile.signOut.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signOutText: {
    ...glass.profile.text.signOut,
  },
});

// ORCH-0679 Wave 2A: I-TAB-SCREENS-MEMOIZED.
export default React.memo(ProfilePage);
