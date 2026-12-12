/**
 * GlassBottomNav — floating glass capsule with orange spotlight (ORCH-0589, Variant A).
 *
 * One glass capsule holding 5 tabs (icon + label, always visible).
 * Active tab is highlighted by an orange-tinted "spotlight" pill absolutely positioned
 * behind the active tab; it slides between tab positions on tap with a spring-like motion.
 *
 * Layers:
 *   L1 BlurView (intensity 28, dark tint) — container
 *   L2 tint floor
 *   L3 top highlight
 *   L4 hairline border
 *   L5 drop shadow
 *   Spotlight (absolute positioned, orange tint + border + glow)
 *
 * Fallback: solid tile for Reduce Transparency / Android API < 31. Spotlight orange stays.
 *
 * Spec: SPEC_ORCH-0589_FLOATING_GLASS_HOME.md §5 Variant A
 * Tokens: designSystem.ts → glass.chrome.*
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform,
} from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
import { BlurView } from 'expo-blur';
import { triggerTabSwitchHaptic } from '../utils/navTabHaptics';
import { beginTabSwitchRun } from '../utils/tabSwitchPerf';
import { useA11yPreferences } from '../hooks/useA11yPreferences';
import { Icon, type IconName } from './ui/Icon';
import { glass, ANDROID_GLASS_USES_OPAQUE_FALLBACK } from '../constants/designSystem';
import { isDeckCovered, useNativeSurfaceStore } from '../store/nativeSurfaceStore';

const c = glass.chrome;

export type BottomNavPage =
  | 'home'
  | 'discover'
  | 'connections'
  | 'likes'
  | 'profile';

type TabConfig = {
  key: BottomNavPage;
  icon: IconName;
  label: string;
};

export type GlassBottomNavProps = {
  currentPage: BottomNavPage;
  onNavigate: (page: BottomNavPage) => void;
  /** Labels are injected to allow i18n resolution by the parent. */
  labels: Record<BottomNavPage, string>;
  /** Unread count badges per tab (only connections + likes today). */
  badges?: Partial<Record<BottomNavPage, number>>;
  /** ORCH-0635: coach-mark target ref for the Likes tab (step 3). */
  coachLikesRef?: (node: View | null) => void;
};

// META-ORCH-1002 Sub-1 (S2/S4): shared Android-opaque-fallback gate (was the per-component Android-11 version gate).
const isAndroidPreBlur = ANDROID_GLASS_USES_OPAQUE_FALLBACK;

const TAB_ORDER: BottomNavPage[] = ['home', 'discover', 'connections', 'likes', 'profile'];

const ICON_MAP: Record<BottomNavPage, IconName> = {
  home: 'compass-outline',       // swipe deck (keep existing "explore" iconography semantic)
  discover: 'map-outline',
  connections: 'chatbubbles-outline',
  likes: 'heart-outline',
  profile: 'person-outline',
};

export const GlassBottomNav: React.FC<GlassBottomNavProps> = ({
  currentPage,
  onNavigate,
  labels,
  badges,
  coachLikesRef,
}) => {
  // Issue #1638 — one shared app-wide probe, read synchronously from cache after the
  // first resolution. This used to be a per-component useState + useEffect + native
  // reduce-motion/reduce-transparency probe, with its own listener pair and its own extra
  // post-resolve re-render. See useA11yPreferences.ts for why 25 of those were a real
  // per-mount cost on the tab-switch path.
  const { reduceTransparency, reduceMotion } = useA11yPreferences();

  // ORCH-0995 IMPLEMENT-2: optimistic tab selection.
  // The destination screen mounts synchronously on the JS thread when the parent
  // commits `setCurrentPage(page)` (app/index.tsx onNavigate). Because the nav only
  // learns the new active tab AFTER that heavy mount commits, the spotlight + active
  // icon used to wait for the mount → felt like a lag between tap and highlight.
  // `pendingPage` lets the highlight respond on the tap frame, decoupled from the
  // mount. `displayPage` is the single source the spotlight/active styling reads.
  const [pendingPage, setPendingPage] = useState<BottomNavPage | null>(null);
  const displayPage = pendingPage ?? currentPage;

  // Reconcile: clear the optimistic lead whenever the REAL currentPage commits —
  // whether that's the tab we tapped OR a programmatic page (deep link / push
  // notification). This guarantees the optimistic state can never desync from the
  // source of truth: once currentPage catches up, `displayPage` falls back to it.
  useEffect(() => {
    setPendingPage(null);
  }, [currentPage]);

  const useGlass = !reduceTransparency && !isAndroidPreBlur;

  // Track tab layout for spotlight positioning.
  const tabLayoutsRef = useRef<Record<BottomNavPage, { x: number; width: number } | undefined>>({
    home: undefined,
    discover: undefined,
    connections: undefined,
    likes: undefined,
    profile: undefined,
  });
  // ORCH-0589 v3 (R6): layoutTick is now READ as well as set — included in the
  // spotlight effect's dep array so the effect re-runs when tab layouts arrive.
  // v2 discarded the value, which meant onLayout re-renders didn't re-trigger the
  // spotlight-positioning effect → spotlight stayed at x:0, width:0 on first mount.
  const [layoutTick, setLayoutTick] = useState(0);

  const handleTabLayout = (key: BottomNavPage, x: number, width: number): void => {
    tabLayoutsRef.current[key] = { x, width };
    setLayoutTick((v) => v + 1);
  };

  // ORCH-0995: Spotlight position (left) + width animate on the UI THREAD via
  // react-native-reanimated shared values. The previous implementation animated `left`
  // and `width` (non-native-drivable layout props) on the JS thread, forcing every frame
  // through the bridge → dropped frames + tab-switch lag on mid-tier Android. Reanimated
  // animates `left`/`width` on the UI thread (it is NOT subject to the RN-Animated
  // native-driver limitation for layout props), keeping resting geometry pixel-identical
  // (translateX-via-`left` + true `width`, no scaleX radius distortion).
  const spotlightX = useSharedValue(0);
  const spotlightWidth = useSharedValue(0);

  useEffect(() => {
    // ORCH-0995 IMPLEMENT-2: drive off `displayPage` (optimistic) so the spotlight
    // animates to the tapped tab on the tap frame, before the currentPage prop commits.
    const layout = tabLayoutsRef.current[displayPage];
    if (!layout) return;
    const targetX = layout.x + c.nav.spotlightInset;
    const targetWidth = layout.width - c.nav.spotlightInset * 2;

    if (reduceMotion) {
      // Instant set, no animation (a11y reduce-motion path preserved).
      spotlightX.value = targetX;
      spotlightWidth.value = targetWidth;
      return;
    }

    // designSystem motion tokens map 1:1 onto Reanimated withSpring config.
    const springConfig = {
      damping: c.motion.springDamping,
      stiffness: c.motion.springStiffness,
      mass: c.motion.springMass,
    };
    spotlightX.value = withSpring(targetX, springConfig);
    spotlightWidth.value = withSpring(targetWidth, springConfig);
    // R6 fix: layoutTick included so this effect re-runs when onLayout fires
    // for the active tab on first mount.
  }, [displayPage, layoutTick, reduceMotion, spotlightX, spotlightWidth]);

  // UI-thread animated style for the spotlight pill (left + width).
  const spotlightAnimatedStyle = useAnimatedStyle(() => ({
    left: spotlightX.value,
    width: spotlightWidth.value,
  }));

  return (
    <View style={styles.container}>
      {/* L1 — blur or fallback */}
      {useGlass ? (
        <BlurView
          intensity={c.blur.intensity}
          tint={c.blur.tint}
          pointerEvents="none"
          experimentalBlurMethod={
            Platform.OS === 'android' ? 'dimezisBlurView' : undefined
          }
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: c.fallback.solid }]}
        />
      )}
      {/* L2 */}
      {useGlass ? (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: c.tint.floor }]}
        />
      ) : null}
      {/* ORCH-0589 v4 (V5): top-highlight line removed — see designSystem comment. */}

      {/* Spotlight — left + width animate on the UI thread (ORCH-0995). */}
      <Animated.View
        pointerEvents="none"
        style={[styles.spotlight, spotlightAnimatedStyle]}
      />

      {/* Tabs */}
      <View style={styles.tabsRow}>
        {TAB_ORDER.map((key) => {
          const active = key === displayPage;
          const badge = badges?.[key] ?? 0;
          return (
            <Pressable
              key={key}
              ref={key === 'likes' ? (coachLikesRef as React.Ref<View>) : undefined}
              onPress={() => {
                // #4832 rework 8 (D3): a native window is on top, or about to be
                // (a card stepping aside for its share sheet, a sheet requested
                // but not shown yet). The tab bar is only reachable in that gap,
                // so a tap here is the second tap of a double tap on whatever
                // sat above it; it must not switch tabs under the window.
                if (isDeckCovered(useNativeSurfaceStore.getState())) return;
                // Guard against re-tapping the already-selected tab (optimistic-aware).
                if (key === displayPage) return;
                // T0 — origin of the #1638 latency clock. `__DEV__`-only; compiled out
                // of release builds. Must be the first statement after the re-tap guard
                // so nothing this handler does is excluded from the measurement.
                beginTabSwitchRun(displayPage, key);
                // Issue #1638: BOTH platforms now get a tactile acknowledgement. This used
                // to be a bare `if (Platform.OS === 'ios')` around impactAsync(Medium), so
                // Android — where the destination-screen wait is longest — was completely
                // silent to the touch and only the spotlight pill moved. The per-platform
                // API choice (and why Android is NOT impactAsync) lives in navTabHaptics.ts.
                // Fire-and-forget by contract: never awaited, never throws.
                triggerTabSwitchHaptic();
                // ORCH-0995 IMPLEMENT-2: set optimistic selection FIRST so the
                // spotlight + active styling move on the tap frame, then trigger the
                // (heavier) navigation. The reconcile effect clears pendingPage once
                // currentPage catches up.
                setPendingPage(key);
                onNavigate(key);
              }}
              onLayout={(e) => {
                const { x, width } = e.nativeEvent.layout;
                handleTabLayout(key, x, width);
              }}
              // Issue #1638 — press-IN feedback. This was a bare static style object with
              // no pressed branch, no ripple and no opacity change, so the FIRST feedback
              // of any kind was at press-OUT — which is why ORCH-0995 had to reach for an
              // optimistic highlight to make the tap feel answered at all. A pressed state
              // answers the finger while it is genuinely still down: honest, free, and it
              // needs no scheduling trickery. Deliberately a plain style branch and NOT an
              // animation — ORCH-0995's T-01 gate bans JS-thread-driven animation in this
              // file, and an instant state is the correct affordance for a press anyway.
              style={({ pressed }) => (pressed ? pressedTabStyle : styles.tab)}
              accessibilityRole="tab"
              accessibilityLabel={labels[key]}
              accessibilityState={{ selected: active }}
            >
              <View style={styles.tabIconWrap}>
                <Icon
                  name={ICON_MAP[key]}
                  size={c.nav.iconSize}
                  color={active ? c.nav.activeIconColor : c.inactive.iconColor}
                />
                {badge > 0 ? (
                  <View style={styles.tabBadge}>
                    <Text style={styles.tabBadgeText} allowFontScaling={false}>
                      {badge > 99 ? '99+' : String(badge)}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[
                  styles.tabLabel,
                  active ? styles.tabLabelActive : styles.tabLabelInactive,
                ]}
                numberOfLines={1}
              >
                {labels[key]}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    // ORCH-0610 fix: Android nav is 3pt shorter than iOS for tighter fit above
    // the system navigation panel.
    height: glass.chrome.nav.capsuleHeight - (Platform.OS === 'android' ? 3 : 0),
    borderRadius: glass.chrome.nav.radius,
    borderWidth: 1,
    borderColor: glass.chrome.border.hairline,
    overflow: 'hidden',
    shadowColor: glass.chrome.shadow.color,
    shadowOffset: glass.chrome.shadow.offset,
    shadowOpacity: glass.chrome.shadow.opacity,
    shadowRadius: glass.chrome.shadow.radius,
    elevation: glass.chrome.shadow.elevation,
  },
  // ORCH-0589 v4 (V5): topHighlight style deleted.
  tabsRow: {
    flex: 1,
    flexDirection: 'row',
    paddingHorizontal: glass.chrome.nav.horizontalPadding,
    paddingVertical: glass.chrome.nav.verticalPadding,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: glass.chrome.nav.labelGap,
  },
  // Issue #1638 — press-IN state. Same box, dimmed and very slightly compressed, so the
  // tab answers the finger on touch-down instead of only at touch-up.
  tabPressed: {
    opacity: 0.62,
    transform: [{ scale: glass.chrome.motion.pressScale }],
  },
  tabIconWrap: {
    position: 'relative',
    width: glass.chrome.nav.iconSize + 4,
    height: glass.chrome.nav.iconSize + 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadge: {
    position: 'absolute',
    top: -6,
    right: -10,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: glass.chrome.badge.bgColor,
    borderWidth: glass.chrome.badge.borderWidth,
    borderColor: glass.chrome.badge.borderColor,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: {
    color: glass.chrome.badge.textColor,
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  // ORCH-0589 v6.3 tune: fontSize 11 → 10 so the label sits tighter to the icon
  // under the active spotlight; the pair reads as one unit. Matches the labelGap: 3
  // token change in designSystem.ts.
  tabLabel: {
    fontSize: 10,
    fontWeight: '500',
  },
  // ORCH-0589 v3 (R7): unified with session-pill active — white label on translucent
  // orange glass (same tokens as glass.chrome.active.labelColor).
  tabLabelActive: {
    color: glass.chrome.active.labelColor,
    fontWeight: '600',
  },
  tabLabelInactive: {
    color: glass.chrome.inactive.labelColor,
  },
  // ORCH-0589 v3 (R7): nav spotlight now matches session-pill active visual treatment —
  // translucent orange glass fill + orange hairline border + orange outer glow. One
  // unified active-state language across all chrome selection surfaces (sessions, nav,
  // icon buttons all use glass.chrome.active.*).
  spotlight: {
    position: 'absolute',
    top: glass.chrome.nav.verticalPadding,
    bottom: glass.chrome.nav.verticalPadding,
    borderRadius: glass.chrome.nav.spotlightRadius,
    backgroundColor: glass.chrome.active.tint,
    borderWidth: 1,
    borderColor: glass.chrome.active.border,
    shadowColor: glass.chrome.active.glowColor,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: glass.chrome.active.glowOpacity,
    shadowRadius: glass.chrome.active.glowRadius,
    elevation: 4,
  },
});

// Issue #1638 — allocated once at module load, not per render: `Pressable`'s
// function-form style runs on every press-state change.
const pressedTabStyle = [styles.tab, styles.tabPressed];

export default GlassBottomNav;
