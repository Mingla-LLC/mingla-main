/**
 * Sheet — bottom-anchored drag-to-dismiss panel.
 *
 * Snap points relative to screen height:
 *   peek = 25%, half = 50%, full = 90%.
 *
 * Drag handle (36×4 rounded) at the top of the panel. Drag down by
 * more than 80px or with downward velocity > 600 fires `onClose()`.
 *
 * Open: spring (damping 22, stiffness 200, mass 1.0) translateY from
 * full-height to snap-point. Reduce-motion: 200ms timing fade-in only.
 * Close: 240ms `easings.in` translateY back to full-height + scrim fade.
 *
 * Uses `react-native-gesture-handler` `Gesture.Pan()` v2 API combined
 * with Reanimated v4 shared values.
 *
 * Caller MUST wrap the app root in `GestureHandlerRootView` (Expo Router
 * 6 includes one by default; if not, add at the top of `app/_layout.tsx`).
 *
 * # Overlay portal (Cycle 2 J-A8 polish — RC-1 fix)
 * Wrapped in React Native's native `Modal` component so the overlay
 * (scrim + panel) renders at the OS-level root window regardless of
 * where in the React tree the consumer mounts this Sheet. Without this
 * portal, `StyleSheet.absoluteFill` would resolve to the nearest
 * positioned ancestor — for consumers inside a ScrollView, that's the
 * ScrollView's content container (not the screen), causing the scrim
 * and bottomDock to anchor to invisible coordinates.
 *
 * If you remove the Modal wrapper, the Sheet will appear to "work"
 * for short forms (where contentContainer ≈ viewport) but will silently
 * break for long forms (BrandEditView, EventCreator, etc.). Always
 * keep the Modal wrapper. Same pattern recommended for Modal.tsx and
 * ConfirmDialog.tsx (HF-1 — separate dispatch). Codified as invariant
 * I-13: kit overlay primitives must portal to screen root.
 */

import React, { useEffect, useRef, useState } from "react";
import { useCloseOnPushTap } from "../../utils/closeOverlaysBus";
import {
  Dimensions,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Gesture, GestureHandlerRootView } from "react-native-gesture-handler";
import { sheetAnchorMetrics } from "./sheetAnchorMetrics";
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import {
  color,
  materials,
  radius as radiusTokens,
  scrim,
  shadow as shadowTokens,
  size,
  space,
} from "../../constants/designSystem";
import {
  color as surfaceColor,
  isSurfaceThemed,
  materials as surfaceMaterials,
} from "../../theme/surfaceTokens";

import { Material } from "./Material";
import { ToastHost } from "./ToastHost";
import { clampOverlayHeight, keyboardSheetHeight, sheetKeyboardBottomPad } from "./overlayKeyboard";
import { SheetKeyboardContext, type SheetKeyboardLayout } from "./sheetKeyboardContext";
import { WebSafeGestureDetector } from "./WebSafeGestureDetector";
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
// ORCH-1165: sheet inputs live in the sheet's own native Modal window, so the
// root app-level toolbar can't reach them — mount a toolbar inside this Modal.
import { KeyboardToolbarRoot } from "../../wrappers/KeyboardToolbarRoot";
// ORCH-1170: the ORCH-1165 toolbar above mounted inside the sheet's native
// Modal window but received NO keyboard frames — react-native-keyboard-
// controller's KeyboardToolbar/KeyboardStickyView only animate when a
// KeyboardProvider lives in their OWN native window, and the app-root provider
// (KeyboardRoot in app/_layout.tsx) does NOT propagate into a RN Modal window.
// Wrap the sheet's Modal content in its own KeyboardProvider so inputs + the
// Done bar share one provider scoped to this window. KeyboardRoot is the
// web-split wrapper (native = <KeyboardProvider>, web = passthrough) — keeps
// the library import out of the web bundle exactly like the app-root mount.
import { KeyboardRoot } from "../../wrappers/KeyboardRoot";
// ORCH-1206: single owner of the panel-height math (pure, no RN imports) so a
// fractional numeric snapPoint (0–1) is a RATIO of the screen, not clamped UP
// to MIN_SNAP_PX. Shared by the native + web variants below.
import { hideModalFocusBrackets } from "./hideModalFocusBrackets";
import { useEscapeLayer } from "./escapeLayerStack";
import { computeSheetHeight } from "./sheetSnapHeight";
import { useSheetGone } from "./useSheetGone";
import type { SheetSnapPoint, SheetSnapValue } from "./sheetSnapHeight";

// #4420 Graphite Glass: the panel is `<Material kind="sheet">` (iOS blur,
// Android solid, Reduce Transparency solid), drawn absolutely behind the body
// so the body can stay `flex: 1` (D-IMPL-44: going via GlassCard collapsed
// flex children like the country picker).
//
// ORCH-1207 Bug 1 — on WEB the bottom sheet stays effectively OPAQUE so page
// content never ghosts through it: the sheet material's SOLID fill (alpha 1).
export const WEB_OPAQUE_BACKGROUND = materials.sheet.solidFill;

/**
 * `SheetSnapPoint` / `SheetSnapValue` are owned by `./sheetSnapHeight`
 * (pure, unit-testable). Re-exported here so existing consumers importing
 * from `./SheetMobile` / `./Sheet` keep working.
 *
 * Snap value — string preset (peek/half/full) or numeric height. Numeric
 * semantics (ORCH-1206): `0 < n <= 1` → RATIO of screen height (e.g. `0.9`
 * = 90%, used by the venue suite); `n > 1` → ABSOLUTE PIXELS, clamped to
 * [120px, 95% screen] (pass a measured `onLayout` height for content-fit
 * sheets). The pixel form is from Cycle 3 J-A12; the ratio form is the
 * additive ORCH-1206 fix — before it, a fractional numeric (e.g. `0.9`)
 * was wrongly clamped UP to 120px, collapsing the panel and clipping its
 * form/CTA. Per Cycle 3 rework v3 ticket-sheet auto-fit (additive
 * carve-out of DEC-079).
 */
export type { SheetSnapPoint, SheetSnapValue };

export type SheetPresentation = "competition" | "panel" | "modal";

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  snapPoint?: SheetSnapValue;
  /**
   * #4764 — native: how much of the sheet should stay visible above the
   * keyboard, when that is more than the default room for one field. The panel
   * rises for it, never past the top safe area. FitSheet sets this.
   */
  keyboardMinVisible?: number;
  /** Tap on scrim closes sheet. Default `true`. */
  dismissOnScrimTap?: boolean;
  /** Opt-in lock for a transaction that must not be interrupted. Default false. */
  dismissDisabled?: boolean;
  /**
   * #3655 / #1548 — when true, the sheet holds unsaved work. Drag is resisted
   * and past the close point the panel springs back then calls
   * `onRequestClose` (or `onClose` when omitted). Never leaves translateY
   * parked mid-screen after a declined close.
   */
  dismissGuard?: () => boolean;
  /** Close request when a dismissGuard declines an immediate close. */
  onRequestClose?: () => void;
  /**
   * Wide-desktop web only: vertical placement of the centred card.
   * `"center"` (default) vertically centres it; `"top"` anchors it near the
   * top so the card can grow/shrink with content without the whole sheet
   * re-centring (e.g. a search palette whose result count changes as you type).
   * Ignored by the mobile bottom sheet, which is always bottom-anchored.
   */
  verticalAlign?: "center" | "top";
  testID?: string;
  style?: StyleProp<ViewStyle>;
  /**
   * ORCH-1186 Fix 3 — opt-in SOLID panel fill (a brand `palette.page` color),
   * replacing the default L1–L4 glass stack so a brand-themed sheet fills the
   * ENTIRE panel edge-to-edge (rounded top + handle + bottom safe-area), with
   * NO dark glass gaps around the brand fill. Undefined → the default glass.
   */
  panelBackground?: string;
  /** Issue #2781: opaque task focus for the Competition workflow only. */
  /**
   * `competition`: the #2796 edge-to-edge panel. #4420 web >= 1024 (Sheet.web):
   * `panel` = a 400 right-side inspector, `modal` = a centred 560 card. Phones
   * and narrow web always render the bottom sheet for `panel` / `modal`.
   */
  presentation?: SheetPresentation;
  /**
   * #4270: called once the sheet has fully gone. On iOS that is the native
   * Modal's own dismissal, not a timer: iOS shows one modal at a time and drops
   * a second one (a sheet, a toast) presented while this one is still up. Open
   * the next sheet or raise words from here. Without it nothing changes.
   */
  onDismissed?: () => void;
}

// SNAP_RATIOS / MIN_SNAP_PX / MAX_SNAP_RATIO now live in ./sheetSnapHeight
// (single owner of the panel-height math) and are imported above.

const SCRIM_COLOR = scrim.modal;
/** Competition presentation's deeper scrim (kit `scrim.modal` on Android). */
const COMPETITION_SCRIM = scrim.modal;
/** #4420: the kit sheet radius (3xl 34) and the 36×5 handle. */
export const SHEET_RADIUS = radiusTokens.xxxl;
const HANDLE_HEIGHT = size.handle.height;
const HANDLE_PAD_TOP = space[2] + 2;
const HANDLE_PAD_BOTTOM = space[2] + 1;
/**
 * The handle chrome's exact height: `handleWrap` paddingTop 10 + the 5pt
 * handle bar + paddingBottom 9 = 24pt (#4420 grew the bar from 4 to 5 and
 * took the point back from the bottom padding, so the band is unchanged).
 * The drag band is derived from this so the two can never drift apart.
 */
const HANDLE_REGION_HEIGHT = HANDLE_PAD_TOP + HANDLE_HEIGHT + HANDLE_PAD_BOTTOM;
/**
 * #3827 — the band above consumer content that every sheet reserves at its
 * top edge. The bottom sheet reserves it with the drag handle; the wide-desktop
 * centred card (`Sheet.web.tsx`) has no handle and reserves the SAME band as
 * top padding, so a sheet's first line sits the same distance from the edge on
 * every platform and no consumer has to know which one it is rendered in.
 */
export const SHEET_TOP_INSET = HANDLE_REGION_HEIGHT;
/**
 * #4420 — the side gutter every sheet body keeps (kit `.sheet-body`, 20 on
 * each side). The bottom sheet's body and the wide-desktop centred card
 * (`Sheet.web.tsx`) both read this ONE constant, so a sheet's text, inputs,
 * rows and buttons sit on the same gutter on every platform.
 */
export const SHEET_SIDE_GUTTER = space[5];
const CLOSE_THRESHOLD_PX = 80;
const CLOSE_VELOCITY = 600;
/**
 * #1022 — height of the drag-to-dismiss band, pinned to the top of the panel
 * over the handle. ONE constant shared by the native band and the web
 * `webDragCatch` so the two platforms can never drift.
 *
 * I-PROPOSED-1022-SHEET-DISMISS-PAN-HANDLE-ONLY: the dismiss pan is scoped to
 * this band and NEVER wraps the panel body. Before this, the Pan was attached
 * to the whole panel, so any downward drag inside a sheet — scrolling a list,
 * dragging a colour plane, reordering rows — could dismiss the sheet.
 *
 * Gesture COORDINATION (Gesture.Simultaneous / Gesture.Native /
 * simultaneousWithExternalGesture / blocksExternalGesture) is FORBIDDEN here:
 * ORCH-1173 R1 tried exactly that and it failed on a physical Samsung. R2's
 * handle-only scoping is the proven answer (see TopSheet.tsx:353-356, 497-502).
 *
 * #1022 F-2 — the band is EXACTLY the handle region, never a pixel more.
 * At 52pt it was a 28pt overlay on top of consumer content in all 63 Sheet
 * consumers, swallowing close buttons in ShareModal, CoverPickerSheet,
 * GlobalSearchSheet and others — dead taps app-wide (Constitution #1).
 * Deriving it from HANDLE_REGION_HEIGHT means it can only ever cover the
 * handle chrome that TopSheet's precedent attaches the gesture to directly.
 *
 * DELETION WAS TESTED AND REJECTED ON EVIDENCE (physical SM-A725F): with the
 * band removed and the Pan back on the whole panel, the colour plane still
 * dragged correctly AND handle-drag still dismissed — but scrolling the font
 * list DISMISSED THE SHEET. That is the original ORCH-1173 defect, and it is
 * worse than the overlay. The pan must stay scoped; it just must not be
 * bigger than the handle.
 */
export const SHEET_DRAG_BAND_HEIGHT = 24;
// Guard the literal against the derivation drifting apart. If the handle
// chrome ever changes size, this throws in dev instead of silently letting
// the band creep back over consumer content.
if (__DEV__ && SHEET_DRAG_BAND_HEIGHT !== HANDLE_REGION_HEIGHT) {
  console.warn(
    `[#1022] SHEET_DRAG_BAND_HEIGHT (${SHEET_DRAG_BAND_HEIGHT}) no longer equals the handle region (${HANDLE_REGION_HEIGHT}) — the drag band would overlay consumer content.`,
  );
}
const SPRING_CONFIG = { damping: 22, stiffness: 200, mass: 1 } as const;
const REDUCE_MOTION_OPEN = {
  duration: 200,
  easing: Easing.out(Easing.cubic),
} as const;
const TIMING_CLOSE = {
  duration: 240,
  easing: Easing.in(Easing.cubic),
} as const;
// #1360: exported (export-only, no behavior change) so deferAfterDismiss can
// import the sheet's own unmount window as the single source of truth for the
// payment-confirmation toast defer delay.
export const UNMOUNT_DELAY_MS = 280; // 240ms close anim + 40ms safety

// ORCH-1136 R3: dispatcher. Web renders the compositor-CSS-transition variant
// (SheetWeb — zero reanimated hooks); native renders the byte-identical
// reanimated variant (SheetNative, with its withSpring open + withTiming
// close). Each variant calls ONLY its own animation hooks.
export const Sheet: React.FC<SheetProps> = (props) => {
  if (Platform.OS === "web") {
    return <SheetWeb {...props} />;
  }
  return <SheetNative {...props} />;
};

const useSheetMounted = (visible: boolean): boolean => {
  const [mounted, setMounted] = useState(visible);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (visible) setMounted(true);
    else if (mounted) {
      closeTimerRef.current = setTimeout(
        () => setMounted(false),
        UNMOUNT_DELAY_MS,
      );
    }
    return (): void => {
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    };
  }, [mounted, visible]);
  return mounted;
};

const SheetNative: React.FC<SheetProps> = ({
  visible,
  onClose,
  children,
  snapPoint = "half",
  keyboardMinVisible,
  dismissOnScrimTap = true,
  dismissDisabled = false,
  dismissGuard,
  onRequestClose,
  testID,
  style,
  panelBackground,
  presentation,
  onDismissed,
}) => {
  // #4931 — a tapped push closes this sheet, unless closing is held or guarded.
  useCloseOnPushTap(visible && !dismissDisabled && !dismissGuard, onRequestClose ?? onClose);
  const competition = presentation === "competition";
  const screenHeight = Dimensions.get("window").height;
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // ORCH-1206: single owner of the panel-height math (see ./sheetSnapHeight).
  // Numeric snapPoint in (0, 1] = RATIO of screen height (e.g. 0.9 = 90%);
  // > 1 = ABSOLUTE PIXELS clamped to [MIN_SNAP_PX, 95% screen]; string =
  // SNAP_RATIOS preset. Always capped at 95% screen.
  //
  // ORCH-0892-B v2: Sheet primitive no longer owns keyboard handling. The
  // panel rests at its designed snap point regardless of keyboard state.
  // Sheet consumers with TextInputs use SmartScrollView for their internal
  // body ScrollView — KAS (react-native-keyboard-controller) scrolls the
  // focused input above the keyboard within that consumer's own scrollable.
  // Sheet panel + header + handle stay put.
  //
  // Per SPEC_ORCH-0892-B_v2 §7.E + operator clarification 2026-05-20:
  // "Sheet drops keyboard logic entirely; consumers migrate their own
  // ScrollView." Supersedes ORCH-0884 follow-up #3.
  // #4420: clamp every snap height to the top safe area, so no sheet ever
  // runs under the status bar / Dynamic Island on any phone.
  const sheetHeight = clampOverlayHeight(computeSheetHeight(snapPoint, screenHeight), screenHeight, insets.top);

  const closedY = sheetHeight; // pushed fully off-screen
  // ORCH-0892-B v2: panel rests at its docked position (translateY = 0
  // when open). No keyboard-driven panel translate.
  const openY = 0;

  // Lazy-mount: keep the Sheet out of the View tree when not visible to
  // prevent inline-render leaks (Sub-phase E.4 / ORCH-BIZ-0a-E12). Stay
  // mounted long enough for the close animation to finish, then unmount.
  const mounted = useSheetMounted(visible);
  const gone = useSheetGone(mounted, onDismissed);

  const translateY = useSharedValue(closedY);
  const scrimOpacity = useSharedValue(0);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (visible) {
      scrimOpacity.value = withTiming(1, REDUCE_MOTION_OPEN);
      if (reduceMotion) {
        translateY.value = withTiming(openY, REDUCE_MOTION_OPEN);
      } else {
        translateY.value = withSpring(openY, SPRING_CONFIG);
      }
    } else {
      scrimOpacity.value = withTiming(0, TIMING_CLOSE);
      translateY.value = withTiming(closedY, TIMING_CLOSE);
    }
  }, [closedY, openY, reduceMotion, scrimOpacity, translateY, visible]);

  useEffect(() => {
    return (): void => {
      cancelAnimation(translateY);
      cancelAnimation(scrimOpacity);
    };
  }, [scrimOpacity, translateY]);

  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: scrimOpacity.value,
  }));

  const requestDismiss = (): void => {
    if (dismissDisabled) return;
    if (dismissGuard?.() === true) {
      (onRequestClose ?? onClose)();
      return;
    }
    onClose();
  };

  // #1548 — keep guard state on the UI thread; calling a JS closure from the
  // pan worklet is unsafe. Parent re-renders when dirty flips.
  const dismissGuardedSV = useSharedValue(false);
  useEffect(() => {
    dismissGuardedSV.value = dismissGuard?.() === true;
  });

  const settleOpen = (): void => {
    translateY.value = reduceMotion
      ? withTiming(openY, REDUCE_MOTION_OPEN)
      : withSpring(openY, SPRING_CONFIG);
  };

  const handlePanEndJs = (translationY: number, velocityY: number): void => {
    const shouldClose =
      translationY > CLOSE_THRESHOLD_PX || velocityY > CLOSE_VELOCITY;
    const guarded = dismissGuard?.() === true;
    if (!shouldClose) {
      settleOpen();
      return;
    }
    if (guarded) {
      // Spring home, then ask the host — never park mid-drag after a decline.
      settleOpen();
      requestDismiss();
      return;
    }
    translateY.value = withTiming(closedY, TIMING_CLOSE);
    onClose();
  };

  const panGesture = Gesture.Pan()
    .enabled(!dismissDisabled)
    .onUpdate((event) => {
      // Allow drag down only.
      if (event.translationY <= 0) return;
      if (dismissGuardedSV.value) {
        // Resist: follow at 0.35×, cap 96pt so the host feels the hold.
        translateY.value = Math.min(96, event.translationY * 0.35);
        return;
      }
      translateY.value = event.translationY;
    })
    .onEnd((event) => {
      runOnJS(handlePanEndJs)(event.translationY, event.velocityY);
    });

  const handleScrimPress = (): void => {
    // INV-5 (#1022) — keep the `if (dismissOnScrimTap)` shape so the
    // handle-only pan gate still proves scrim dismissal is alive.
    if (dismissDisabled) return;
    if (dismissOnScrimTap) requestDismiss();
  };

  if (!mounted && !gone.waiting) return null;

  // ORCH-0964 / ORCH-1100: on mobile web (< 768px) `backdrop-filter` is globally
  // disabled (inject-mobile-blur-css injects a `@media (max-width:767px){*{
  // backdrop-filter:none}}` rule to dodge the mobile-web blur crash). A BlurView
  // there renders FULLY transparent — the sheet's page content shows straight
  // through it. The shared `shouldUseRealBlur(windowWidth)` helper encapsulates
  // that width-aware blur-kill awareness (plus the iOS/Android/desktop-web
  // cases) so it can't drift per-component.
  void windowWidth;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={() => {
        if (!dismissDisabled) requestDismiss();
      }}
      onDismiss={gone.onModalDismiss}
      statusBarTranslucent
    >
      {/* #1022 F-1 — GestureHandlerRootView is REQUIRED here on Android: the
          app-root GestureHandlerRootView (mounted by expo-router) does NOT
          extend into a Modal's separate window, so WITHOUT this inner root
          every RNGH gesture inside a Sheet is silently dead on Android. That
          is why the colour plane was completely inert on a physical Samsung
          while Pressables and ScrollViews in the SAME sheet worked fine.
          Identical precedent, already shipped and device-verified:
          Toast.tsx:361-366. Web resolves this to a plain passthrough. */}
      <GestureHandlerRootView style={styles.gestureRoot}>
        {/* ORCH-1170: KeyboardProvider scoped to THIS Modal's native window so the
          Done bar below actually receives keyboard frames here (the app-root
          provider does not reach into a separate RN Modal window). Wraps the
          whole panel so the sheet's inputs + the toolbar share one provider. */}
        <KeyboardRoot>
          <View
            ref={hideModalFocusBrackets}
            pointerEvents={visible ? "auto" : "none"}
            style={StyleSheet.absoluteFill}
            testID={testID}
          >
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                {
                  backgroundColor: competition ? COMPETITION_SCRIM : SCRIM_COLOR,
                },
                scrimStyle,
              ]}
            >
              <Pressable
                style={styles.scrimPress}
                onPress={handleScrimPress}
                accessibilityLabel="Dismiss sheet"
                accessibilityRole="button"
              />
            </Animated.View>
            <View style={styles.bottomDock} pointerEvents="box-none">
              <SheetKeyboardHeight
                restingHeight={sheetHeight}
                screenHeight={screenHeight}
                topInset={insets.top}
                bottomInset={insets.bottom}
                minVisible={keyboardMinVisible}
              >
              {(panelHeight, keyboardBottomPad) => (
              <Animated.View
                style={[
                  styles.panel,
                  { height: panelHeight },
                  shadowTokens.sheet,
                  panelStyle,
                  style,
                ]}
                testID={
                  competition && testID !== undefined
                    ? `${testID}-competition-panel`
                    : undefined
                }
                accessibilityViewIsModal={competition || undefined}
              >
                <SheetMobilePanelInner
                  bottomInset={insets.bottom}
                  keyboardBottomPad={keyboardBottomPad}
                  panelBackground={panelBackground}
                >
                  {children}
                </SheetMobilePanelInner>
                {/* #1022 — the dismiss pan lives on THIS band only, never on the
                  panel. Rendered as a sibling AFTER the panel inner (so it sits
                  above the handle) and mirroring the shipped web `webDragCatch`
                  geometry exactly. Threading a prop into SheetMobilePanelInner
                  was rejected: `handleWrap` renders in three separate branches
                  (panelBackground / webOpaque / default glass), so a prop means
                  three edits and three chances to miss one. */}
                <WebSafeGestureDetector gesture={panGesture}>
                  <View
                    style={styles.nativeDragCatch}
                    pointerEvents={dismissDisabled ? "none" : "auto"}
                    testID={
                      testID !== undefined ? `${testID}-drag-handle` : undefined
                    }
                    accessibilityLabel="Drag to dismiss sheet"
                  />
                </WebSafeGestureDetector>
              </Animated.View>
              )}
              </SheetKeyboardHeight>
            </View>
            {/* #4420 B4: toasts fired while this sheet is open draw above it. */}
            <ToastHost layer="overlay" open={visible} />
            {/* ORCH-1165: Done bar for sheet-hosted inputs — last child of the
              Modal's root absoluteFill so it overlays the sheet and floats on
              the keyboard. KeyboardStickyView keeps it off-screen until focus.
              ORCH-1170: now inside the per-window KeyboardProvider above. */}
            <KeyboardToolbarRoot />
          </View>
        </KeyboardRoot>
      </GestureHandlerRootView>
    </Modal>
  );
};

/**
 * ORCH-1136 R3: shared panel glass-stack + content for the bottom sheet.
 * Identical between web and native variants — only the animated wrapper
 * differs (the parent Animated.View vs the web CSS-transition View).
 */
interface SheetMobilePanelInnerProps {
  bottomInset: number;
  /**
   * #4420 — native only: while the keyboard is open, the body's bottom padding
   * (keyboard + Done bar + clearance) so its footer sits above the bar. 0 or
   * absent = the resting padding (space[6] + the bottom safe area).
   */
  keyboardBottomPad?: number;
  children: React.ReactNode;
  /** ORCH-1186 Fix 3 — solid brand fill replacing the material when set. */
  panelBackground?: string;
  /**
   * ORCH-1207 Bug 1 — WEB only: the sheet material's SOLID fill instead of
   * glass, so page content never ghosts through the open sheet. The native
   * variant passes `false` and keeps `<Material kind="sheet">`.
   */
  webOpaque?: boolean;
}

const SheetMobilePanelInner: React.FC<SheetMobilePanelInnerProps> = ({
  bottomInset,
  keyboardBottomPad = 0,
  children,
  panelBackground,
  webOpaque = false,
}) => (
  <>
    {panelBackground !== undefined ? (
      // ORCH-1186 Fix 3 — a single solid fill clipped to the whole panel.
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.bodyClip,
          { backgroundColor: panelBackground },
        ]}
      />
    ) : webOpaque ? (
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.bodyClip,
          styles.webRim,
          { backgroundColor: WEB_OPAQUE_BACKGROUND },
          // #4518 — host-themed checkout: the host's sheet colour and line.
          isSurfaceThemed()
            ? {
                backgroundColor: surfaceMaterials.sheet.solidFill,
                borderTopColor: surfaceMaterials.sheet.rim.edge,
                borderLeftColor: surfaceMaterials.sheet.rim.edge,
                borderRightColor: surfaceMaterials.sheet.rim.edge,
              }
            : null,
        ]}
      />
    ) : (
      <Material kind="sheet" style={[StyleSheet.absoluteFill, styles.bodyClip]} pointerEvents="none" />
    )}
    <View style={styles.handleWrap}>
      <View
        style={[
          styles.handle,
          isSurfaceThemed() ? { backgroundColor: surfaceColor.fill.handle } : null,
        ]}
      />
    </View>
    <View
      style={[
        styles.body,
        { paddingBottom: keyboardBottomPad > 0 ? keyboardBottomPad : space[6] + bottomInset },
      ]}
    >
      {children}
    </View>
  </>
);

/**
 * #4420 — keyboard rule for the docked sheet (see `overlayKeyboard.ts`). Lives
 * INSIDE the sheet window's KeyboardProvider so it receives that window's
 * keyboard frames. The panel stays docked at the window bottom and keeps its
 * snap height when enough of it shows above the keyboard; a short sheet rises
 * just enough, clamped to the safe area. Device round 2: the body's bottom
 * padding now clears the keyboard + Done bar, so a pinned footer (Save /
 * Cancel) stays above the keyboard, and the body's SmartScrollView reads the
 * same numbers (SheetKeyboardContext) to place the focused field above that
 * footer. Off-native this is a no-op (the hook returns 0).
 */
const SheetKeyboardHeight: React.FC<{
  restingHeight: number;
  screenHeight: number;
  topInset: number;
  bottomInset: number;
  minVisible?: number;
  children: (height: number, keyboardBottomPad: number) => React.ReactNode;
}> = ({ restingHeight, screenHeight, topInset, bottomInset, minVisible, children }) => {
  const keyboardHeight = useKeyboardHeight();
  const resting = clampOverlayHeight(restingHeight, screenHeight, topInset);
  const height = keyboardSheetHeight(restingHeight, keyboardHeight, screenHeight, topInset, minVisible);
  const keyboardBottomPad = sheetKeyboardBottomPad(keyboardHeight);
  const restBottomPad = space[6] + bottomInset;
  const layout = React.useMemo<SheetKeyboardLayout>(
    () => ({
      keyboardOpen: keyboardHeight > 0,
      bottomPad: keyboardBottomPad > 0 ? keyboardBottomPad : restBottomPad,
      topShift: Math.max(0, height - resting),
    }),
    [height, keyboardBottomPad, keyboardHeight, restBottomPad, resting],
  );
  return (
    <SheetKeyboardContext.Provider value={layout}>
      {children(height, keyboardBottomPad)}
    </SheetKeyboardContext.Provider>
  );
};

// ORCH-1197 / ORCH-1199: web-only VISIBLE-viewport metrics for a bottom-anchored
// sheet. The Modal's absoluteFill fills the LAYOUT viewport (`window.innerHeight`),
// so a `bottom:0` dock anchors to the LAYOUT bottom. But the VISIBLE band a user can
// actually see is `window.visualViewport` — and on mobile that band is BOTH shorter
// than the layout viewport AND can be shifted DOWN from the top:
//
//   • iOS Safari (ORCH-1197): a dynamic BOTTOM toolbar makes the layout viewport
//     TALLER than the visible area → `innerHeight − visualViewport.height` > 0,
//     `offsetTop == 0`. The panel must lift up by that bottom gap.
//   • Android Chrome / Samsung Internet (ORCH-1199): when the on-screen keyboard
//     opens the page scrolls to keep the focused field visible, so the visual
//     viewport shifts DOWN → `visualViewport.offsetTop > 0`. With Chrome's
//     resizes-content behaviour `innerHeight` shrinks to equal `visualViewport
//     .height`, so the iOS-only `innerHeight − height` gap is ZERO and the 1197
//     lift does nothing — yet the true visible bottom is `offsetTop + height`, BELOW
//     the layout bottom the dock anchors to. The panel must lift by the FULL gap
//     between the layout bottom and the true visible bottom:
//         visibleBottomGap = innerHeight − (offsetTop + height)
//     which equals the 1197 `(innerHeight − height)` when `offsetTop == 0` (no iOS
//     regression) and additionally absorbs the Android `offsetTop` shift.
//
// Tracks both the visualViewport `resize` AND `scroll` events (offsetTop changes on
// scroll). Native is unaffected (this hook is web-only).
interface WebViewportMetrics {
  /** Visible (visual) viewport height — toolbar/keyboard excluded. Panel SIZE bound. */
  visibleHeight: number;
  /** Layout viewport height (`window.innerHeight`) — the Modal absoluteFill's
   *  actual pixel height; the `bottom:0` dock anchors to THIS bottom. */
  layoutHeight: number;
  /** ORCH-1199: amount by which the visible band is shifted DOWN from the top of the
   *  layout viewport (`visualViewport.offsetTop`) — nonzero on Android when the
   *  keyboard pushes the page up; always 0 on iOS Safari / desktop. */
  offsetTop: number;
  /** Gap between the LAYOUT bottom and the TRUE visible bottom
   *  (`innerHeight − (offsetTop + visibleHeight)`) = how far the panel must lift so
   *  its bottom aligns to the visible bottom on EVERY browser. */
  visibleBottomGap: number;
}

/** #2331 — the privacy strip's band when it bounds the Modal box, else 0. */
const privacyStripBand = (): number => {
  const g = globalThis as unknown as {
    document?: {
      querySelector?: (selector: string) => { offsetHeight?: number } | null;
    };
    CSS?: { supports?: (condition: string) => boolean };
  };
  const supportsHas = g.CSS?.supports?.("selector(:has(a))") === true;
  const appOwned = g.document?.querySelector?.("style#expo-reset") != null;
  if (!supportsHas || !appOwned) return 0;
  const height = g.document?.querySelector?.(".mps")?.offsetHeight;
  return typeof height === "number" && height > 0 ? height : 0;
};

const useWebViewportMetrics = (fallbackHeight: number): WebViewportMetrics => {
  const read = (): WebViewportMetrics => {
    if (Platform.OS !== "web") {
      return {
        visibleHeight: fallbackHeight,
        layoutHeight: fallbackHeight,
        offsetTop: 0,
        visibleBottomGap: 0,
      };
    }
    const g = globalThis as unknown as {
      visualViewport?: { height: number; offsetTop?: number };
      innerHeight?: number;
    };
    const inner =
      typeof g.innerHeight === "number" && g.innerHeight > 0
        ? g.innerHeight
        : fallbackHeight;
    const visible =
      g.visualViewport !== undefined &&
      typeof g.visualViewport.height === "number" &&
      g.visualViewport.height > 0
        ? g.visualViewport.height
        : inner;
    const offsetTop =
      g.visualViewport !== undefined &&
      typeof g.visualViewport.offsetTop === "number" &&
      g.visualViewport.offsetTop > 0
        ? g.visualViewport.offsetTop
        : 0;
    // #2331 (I-PRIVACY-BAR-NEVER-OCCLUDES) — the Modal's box ends at the
    // privacy strip's top edge, not at the layout bottom, wherever the portal
    // rule applies (`:has()` support and an app-owned document). The strip's
    // own layout height is that band (a CSS constant, 28px + safe area), so the
    // anchor is `innerHeight − band`; without it the panel would float the
    // band's height above the keyboard and its top would sit under the edge.
    return sheetAnchorMetrics({ inner, visible, offsetTop, band: privacyStripBand() });
  };
  const [metrics, setMetrics] = useState<WebViewportMetrics>(read);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const vv = (
      globalThis as unknown as {
        visualViewport?: {
          addEventListener?: (t: string, l: () => void) => void;
          removeEventListener?: (t: string, l: () => void) => void;
        };
      }
    ).visualViewport;
    const onResize = (): void => setMetrics(read());
    onResize();
    vv?.addEventListener?.("resize", onResize);
    // ORCH-1199: offsetTop changes on visualViewport SCROLL (Android keyboard) — must
    // re-read or the panel keeps the stale anchor while the page scrolls under it.
    vv?.addEventListener?.("scroll", onResize);
    (
      globalThis as unknown as {
        addEventListener?: (t: string, l: () => void) => void;
      }
    ).addEventListener?.("resize", onResize);
    return (): void => {
      vv?.removeEventListener?.("resize", onResize);
      vv?.removeEventListener?.("scroll", onResize);
      (
        globalThis as unknown as {
          removeEventListener?: (t: string, l: () => void) => void;
        }
      ).removeEventListener?.("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return Platform.OS === "web"
    ? metrics
    : {
        visibleHeight: fallbackHeight,
        layoutHeight: fallbackHeight,
        offsetTop: 0,
        visibleBottomGap: 0,
      };
};

// ORCH-1136 R3: web reduced-motion read (no reanimated hook on the web path).
const useWebReducedMotion = (): boolean => {
  const [reduced, setReduced] = useState<boolean>(false);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const mql = (
      globalThis as unknown as {
        matchMedia?: (q: string) => {
          matches: boolean;
          addEventListener?: (t: string, l: () => void) => void;
          removeEventListener?: (t: string, l: () => void) => void;
        };
      }
    ).matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mql === undefined) return;
    setReduced(mql.matches);
    const onChange = (): void => setReduced(mql.matches);
    mql.addEventListener?.("change", onChange);
    return (): void => mql.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
};

/**
 * ORCH-1136 R3 — WEB variant of the bottom sheet.
 *
 * Drives open/close with a COMPOSITOR CSS transition on `transform:
 * translateY(...)` (panel) + `opacity` (scrim) instead of the JS-main-thread
 * reanimated rAF (withSpring open + withTiming close), which freezes mid-slide
 * under a heavy-page long task on web (F-1/F-2).
 *
 * Native opens with a withSpring (damping 22, stiffness 200, mass 1) — a CSS
 * transition cannot reproduce a spring exactly, so web's open is a snappy
 * ease-out approximation (cubic-bezier(0.22, 1, 0.36, 1), 280ms) that reads as
 * a spring-like settle (§4.5; correctness/no-freeze > exact spring parity on
 * web — web has no off-thread spring driver). Close = 240ms ease-in-cubic
 * (matches native TIMING_CLOSE). Reduce-motion: opacity-only.
 *
 * Calls ZERO reanimated hooks. Animates transform/opacity ONLY.
 */
const SHEET_OPEN_EASE_CSS = "cubic-bezier(0.22, 1, 0.36, 1)"; // spring-like ease-out approximation
const SHEET_CLOSE_EASE_CSS = "cubic-bezier(0.33, 0, 0.67, 1)"; // Easing.in(cubic)
const SHEET_OPEN_DURATION = 280;
const SHEET_CLOSE_DURATION = 240;

const SheetWeb: React.FC<SheetProps> = ({
  visible,
  onClose,
  children,
  snapPoint = "half",
  dismissOnScrimTap = true,
  dismissDisabled = false,
  dismissGuard,
  onRequestClose,
  testID,
  style,
  panelBackground,
  presentation,
  onDismissed,
}) => {
  // #3645 — this sheet's own Escape is handled by the platform modal
  // (onRequestClose). Registering it as an Escape layer is what stops the
  // sheet or dialog UNDERNEATH from closing on the same key press.
  useEscapeLayer(visible);
  const competition = presentation === "competition";
  // ORCH-1197 / ORCH-1199: size + anchor the panel against the VISIBLE (visual)
  // viewport, not the LAYOUT viewport. The Modal's absoluteFill fills
  // `window.innerHeight` (the layout height); the visible band can be both shorter
  // than it (iOS bottom toolbar / Android keyboard) AND shifted down from the top
  // (Android `visualViewport.offsetTop` when the keyboard scrolls the page up).
  // `visibleHeight` bounds the panel SIZE; `visibleBottomGap` lifts it so its bottom
  // aligns to the TRUE visible bottom on iOS Safari, Android Chrome AND Samsung
  // Internet (all no-ops on desktop / no toolbar / no keyboard).
  const {
    visibleHeight: screenHeight,
    layoutHeight,
    visibleBottomGap,
  } = useWebViewportMetrics(Dimensions.get("window").height);
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // ORCH-1206: single owner of the panel-height math (see ./sheetSnapHeight).
  // Numeric snapPoint in (0, 1] = RATIO of screen height; > 1 = ABSOLUTE
  // PIXELS (clamped); string = SNAP_RATIOS preset; capped at 95% screen.
  const sheetHeight = clampOverlayHeight(computeSheetHeight(snapPoint, screenHeight), screenHeight, insets.top);
  const closedY = sheetHeight; // pushed fully off-screen (slides up from bottom)

  const reduceMotion = useWebReducedMotion();

  const mounted = useSheetMounted(visible);
  useSheetGone(mounted, onDismissed);

  const [animateOpen, setAnimateOpen] = useState<boolean>(false);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const cancelRaf = (): void => {
      if (rafRef.current !== null) {
        const caf = (
          globalThis as unknown as {
            cancelAnimationFrame?: (h: number) => void;
          }
        ).cancelAnimationFrame;
        caf?.(rafRef.current);
        rafRef.current = null;
      }
    };
    if (visible && mounted) {
      setAnimateOpen(false);
      const raf = (
        globalThis as unknown as {
          requestAnimationFrame?: (cb: () => void) => number;
        }
      ).requestAnimationFrame;
      if (raf !== undefined) {
        rafRef.current = raf(() => {
          rafRef.current = raf(() => setAnimateOpen(true));
        });
      } else {
        const t = setTimeout(() => setAnimateOpen(true), 0);
        return (): void => clearTimeout(t);
      }
    } else if (!visible) {
      cancelRaf();
      setAnimateOpen(false);
    }
    return cancelRaf;
  }, [visible, mounted]);

  const requestDismiss = (): void => {
    if (dismissDisabled) return;
    if (dismissGuard?.() === true) {
      (onRequestClose ?? onClose)();
      return;
    }
    onClose();
  };

  const handleScrimPress = (): void => {
    // INV-5 (#1022) — keep the `if (dismissOnScrimTap)` shape so the
    // handle-only pan gate still proves scrim dismissal is alive.
    if (dismissDisabled) return;
    if (dismissOnScrimTap) requestDismiss();
  };

  // ORCH-1207 Bug 2 — WEB drag-to-dismiss. SheetWeb previously closed ONLY via a
  // scrim tap (it calls zero reanimated hooks and had no PanGesture). Mirror the
  // native PanGesture with raw pointer events on the panel's HANDLE/HEADER region:
  // dragging DOWN translates the panel with the finger; on release past a
  // threshold (dragged > 25% of panel height OR a downward flick velocity) we
  // onClose(), else we spring back to the open position. Only the handle/header
  // initiates the drag, so the scrollable body is never hijacked.
  // #3655 / #1548 — when dismissGuard holds, resist the drag and ALWAYS spring
  // home before asking the host; never leave dragY parked mid-screen.
  const DRAG_CLOSE_RATIO = 0.25; // fraction of panel height to commit a close
  const DRAG_CLOSE_VELOCITY = 0.5; // px/ms downward flick that commits a close
  const [dragY, setDragY] = useState<number>(0); // live finger offset (px, >= 0)
  const [dragging, setDragging] = useState<boolean>(false);
  const dragStartYRef = useRef<number | null>(null);
  const dragYRef = useRef<number>(0); // live offset (ref = end-decision source of truth)
  const lastMoveRef = useRef<{ y: number; t: number } | null>(null);
  const velocityRef = useRef<number>(0); // px/ms, positive = downward

  useEffect(() => {
    if (!dismissDisabled) return;
    dragStartYRef.current = null;
    lastMoveRef.current = null;
    dragYRef.current = 0;
    velocityRef.current = 0;
    setDragging(false);
    setDragY(0);
  }, [dismissDisabled]);

  const endDrag = (commitClose: boolean): void => {
    dragStartYRef.current = null;
    lastMoveRef.current = null;
    dragYRef.current = 0;
    setDragging(false);
    // #1548 — always settle to open rest first when guarded or declined.
    setDragY(0);
    if (!commitClose || dismissDisabled) return;
    if (dismissGuard?.() === true) {
      requestDismiss();
      return;
    }
    onClose();
  };

  const handleDragStart = (clientY: number): void => {
    if (dismissDisabled) return;
    dragStartYRef.current = clientY;
    dragYRef.current = 0;
    lastMoveRef.current = { y: clientY, t: Date.now() };
    velocityRef.current = 0;
    setDragging(true);
  };

  const handleDragMove = (clientY: number): void => {
    if (dragStartYRef.current === null) return;
    if (dismissDisabled) {
      endDrag(false);
      return;
    }
    const delta = clientY - dragStartYRef.current;
    // Clamp to downward-only (no rubber-band upward past the open rest position).
    const raw = delta > 0 ? delta : 0;
    const next =
      dismissGuard?.() === true ? Math.min(96, raw * 0.35) : raw;
    const prev = lastMoveRef.current;
    if (prev !== null) {
      const dt = Date.now() - prev.t;
      if (dt > 0) velocityRef.current = (clientY - prev.y) / dt;
    }
    lastMoveRef.current = { y: clientY, t: Date.now() };
    dragYRef.current = next;
    setDragY(next);
  };

  const handleDragEnd = (): void => {
    if (dragStartYRef.current === null) return;
    if (dismissDisabled) {
      endDrag(false);
      return;
    }
    // Use the REF, not the `dragY` state: the final pointermove's setState may not
    // have re-rendered (and so re-closured handleDragEnd) before pointerup fires.
    const dragged = dragYRef.current;
    const velocity = velocityRef.current;
    // When guarded, resistance caps drag at 96 — compare against that feel,
    // not the full panel ratio, so a committed pull still asks to discard.
    const guarded = dismissGuard?.() === true;
    const shouldClose = guarded
      ? dragged >= 48 || velocity > DRAG_CLOSE_VELOCITY
      : dragged > sheetHeight * DRAG_CLOSE_RATIO ||
        velocity > DRAG_CLOSE_VELOCITY;
    endDrag(shouldClose);
  };

  // Pointer Events cover mouse (desktop) + touch + pen in one path. react-native-
  // web forwards onPointerDown/Move/Up/Cancel to the DOM node. setPointerCapture
  // on down keeps move/up targeting the handle band even after the finger drags
  // off it (otherwise the events retarget to whatever element is under the cursor
  // and the drag silently stops).
  const dragHandlers = {
    onPointerDown: (e: {
      nativeEvent?: { clientY?: number; pointerId?: number };
      clientY?: number;
      pointerId?: number;
      currentTarget?: { setPointerCapture?: (id: number) => void };
    }): void => {
      const y = e.nativeEvent?.clientY ?? e.clientY;
      const id = e.nativeEvent?.pointerId ?? e.pointerId;
      if (typeof id === "number") {
        try {
          e.currentTarget?.setPointerCapture?.(id);
        } catch {
          // setPointerCapture can throw if the pointer is already gone — ignore;
          // the move/up handlers still work without capture in that edge case.
        }
      }
      if (typeof y === "number") handleDragStart(y);
    },
    onPointerMove: (e: {
      nativeEvent?: { clientY?: number };
      clientY?: number;
    }): void => {
      if (dragStartYRef.current === null) return;
      const y = e.nativeEvent?.clientY ?? e.clientY;
      if (typeof y === "number") handleDragMove(y);
    },
    onPointerUp: (): void => handleDragEnd(),
    onPointerCancel: (): void => endDrag(false),
  } as unknown as Record<string, (e: unknown) => void>;

  if (!mounted) return null;

  void windowWidth;

  // ORCH-1197 / ORCH-1199: the dock is `position:absolute; bottom:0` inside an
  // absoluteFill sized to the LAYOUT viewport (`window.innerHeight`). The visible
  // bottom can sit ABOVE the layout bottom — by a dynamic bottom toolbar (iOS) and/or
  // by the page scrolling up under the keyboard (Android `visualViewport.offsetTop`).
  // Lift the panel by `visibleBottomGap` (layout bottom − true visible bottom) via
  // its OPEN resting transform so its bottom aligns to the VISIBLE bottom on every
  // browser (the panel is already height-bounded to the visible viewport above).
  // Riding the existing transform pipeline keeps the open/close animation intact and
  // avoids the react-native-web atomic-class `bottom` merge conflict.
  void layoutHeight;
  const openTranslateY = -visibleBottomGap;

  const dur = animateOpen ? SHEET_OPEN_DURATION : SHEET_CLOSE_DURATION;
  const ease = animateOpen ? SHEET_OPEN_EASE_CSS : SHEET_CLOSE_EASE_CSS;
  // ORCH-1207 Bug 2 — while the finger is dragging, the panel must track it 1:1
  // with NO transition (otherwise CSS would lag the drag). The drag offset
  // (`dragY`, downward >= 0) is added to the open resting transform. On release
  // `dragging` flips false → the transition is restored and `dragY` returns to 0,
  // so the panel either springs home or rides the close transition out.
  const openWithDrag = openTranslateY + dragY;
  const panelWebStyle = {
    transition: dragging
      ? "none"
      : reduceMotion
        ? `opacity ${dur}ms ${ease}`
        : `transform ${dur}ms ${ease}`,
    transform: reduceMotion
      ? `translateY(${animateOpen ? openWithDrag : openTranslateY}px)`
      : animateOpen
        ? `translateY(${openWithDrag}px)`
        : `translateY(${closedY}px)`,
    opacity: reduceMotion ? (animateOpen ? 1 : 0) : 1,
    willChange: "transform",
    // ORCH-1207: a downward drag from the handle must NOT be interpreted by the
    // browser as a page scroll/refresh gesture; the panel owns the vertical pan.
    touchAction: "none",
    // ORCH-1197: pad the panel bottom past the iOS home-indicator safe area so the
    // CTA clears it. `env(safe-area-inset-bottom)` resolves to 0 where there's no
    // inset (desktop / Android web), so this is a no-op there. CSS string is web-
    // only — never reaches the native variant.
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
  } as unknown as ViewStyle;
  const scrimWebStyle = {
    transition: `opacity ${dur}ms ${ease}`,
    opacity: animateOpen ? 1 : 0,
    willChange: "opacity",
  } as unknown as ViewStyle;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={() => {
        if (!dismissDisabled) requestDismiss();
      }}
      statusBarTranslucent
    >
      <View
        ref={hideModalFocusBrackets}
        pointerEvents={visible ? "auto" : "none"}
        style={StyleSheet.absoluteFill}
        testID={testID}
      >
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: competition ? COMPETITION_SCRIM : SCRIM_COLOR,
            },
            scrimWebStyle,
          ]}
        >
          <Pressable
            style={styles.scrimPress}
            onPress={handleScrimPress}
            accessibilityLabel="Dismiss sheet"
            accessibilityRole="button"
          />
        </View>
        <View style={styles.bottomDock} pointerEvents="box-none">
          <View
            style={[
              styles.panel,
              { height: sheetHeight },
              shadowTokens.sheet,
              panelWebStyle,
              style,
            ]}
            testID={
              competition && testID !== undefined
                ? `${testID}-competition-panel`
                : undefined
            }
            accessibilityViewIsModal={competition || undefined}
          >
            <SheetMobilePanelInner
              bottomInset={insets.bottom}
              panelBackground={panelBackground}
              webOpaque
            >
              {children}
            </SheetMobilePanelInner>
            {/* ORCH-1207 Bug 2 — transparent drag-catch band over the handle +
                header (top of the panel). Pointer-drag DOWN here dismisses the
                sheet (mirrors the native PanGesture). Sits above the inner glass
                + handle but is short enough that it never overlaps the scrollable
                body, so form scrolling is untouched. Pointer Events cover mouse
                (desktop) + touch + pen, so scrim-tap dismissal still works
                independently. */}
            <View
              testID={
                testID !== undefined ? `${testID}-drag-handle` : undefined
              }
              accessibilityLabel="Drag to dismiss sheet"
              pointerEvents={dismissDisabled ? "none" : "auto"}
              style={[
                styles.webDragCatch,
                // Web-only `cursor` (RN-web maps it; the string-style cast keeps
                // it off the native ViewStyle surface).
                {
                  cursor: dragging ? "grabbing" : "grab",
                } as unknown as ViewStyle,
              ]}
              {...dragHandlers}
            />
          </View>
        </View>
        <ToastHost layer="overlay" open={visible} />
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  scrimPress: {
    flex: 1,
  },
  bottomDock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
  },
  panel: {
    width: "100%",
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
    // Clip child visual layers to the rounded panel shape (top corners
    // rounded; bottom edges flush with viewport bottom).
    overflow: "hidden",
  },
  bodyClip: {
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
  },
  // Web solid panel keeps the sheet material's rim and hairline edge.
  webRim: {
    borderTopWidth: 1,
    borderTopColor: materials.sheet.rim.top ?? color.line,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderLeftColor: materials.sheet.rim.edge,
    borderRightColor: materials.sheet.rim.edge,
  },
  handleWrap: {
    alignItems: "center",
    paddingTop: HANDLE_PAD_TOP,
    paddingBottom: HANDLE_PAD_BOTTOM,
  },
  // ORCH-1207 Bug 2 (WEB) — transparent drag-catch band pinned to the top of the
  // panel, over the handle + header. Tall enough to be an easy drag target, short
  // enough to never overlap the scrollable body below it (handleWrap is
  // ~spacing.sm*2 + handle height; 52px clears it with margin to spare). Web-only
  // style object (cursor) — only applied inside the SheetWeb panel.
  webDragCatch: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: SHEET_DRAG_BAND_HEIGHT,
    // ORCH-1208: the panel's `touchAction:"none"` does NOT inherit to this
    // element, so on real touch devices (Samsung/Android Chrome) the browser
    // computes `touch-action:auto` here and interprets the downward drag as a
    // page scroll → pointercancel → the dismiss gesture never completes. Pin
    // `touch-action:none` directly on the drag-catch so the vertical pan is
    // routed to the pointer handler. Web-only string-cast (never reaches the
    // native ViewStyle surface); the scrollable body keeps its own scrolling.
    touchAction: "none",
  } as unknown as ViewStyle,
  // #1022 — native counterpart of `webDragCatch`. Transparent, absolutely
  // positioned over the handle region, same 52pt height from the same
  // constant. This is the ONLY surface that carries the dismiss Pan.
  // #1022 F-1 — the in-Modal gesture root must fill the window; unsized it
  // collapses and gestures still never land.
  gestureRoot: {
    flex: 1,
  },
  nativeDragCatch: {
    // #1022 F-2 — covers the handle chrome ONLY, so it can swallow no
    // consumer taps. `auto` because its whole job is to receive the drag.
    pointerEvents: "auto",
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: SHEET_DRAG_BAND_HEIGHT,
  },
  handle: {
    width: size.handle.width,
    height: HANDLE_HEIGHT,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.handle,
  },
  // #4420: sheet content padding 20 on each side (breathing room), safe-area
  // bottom added at render.
  body: {
    flex: 1,
    paddingHorizontal: SHEET_SIDE_GUTTER,
    paddingBottom: space[6],
  },
});

export default Sheet;
