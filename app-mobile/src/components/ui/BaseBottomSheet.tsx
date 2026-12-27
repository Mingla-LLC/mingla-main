/**
 * BaseBottomSheet — Mingla's single shared bottom-sheet primitive.
 *
 * META-ORCH-0991 [Consumer-app modals → slide-down bottom sheets] — Wave A.
 * SPEC:   Mingla_Artifacts/specs/SPEC_META-ORCH-0991_WAVE_A_BASE_BOTTOM_SHEET.md
 * DESIGN: Mingla_Artifacts/specs/DESIGN_META-ORCH-0991_WAVE_A_BASE_BOTTOM_SHEET.md
 *
 * ── Architecture invariants (load-bearing — do NOT re-litigate) ──────────────
 *   • ORCH-0828 (I-PROPOSED-BOTTOMSHEET-INLINE-FOR-EXPANDED-SHEETS): built on the
 *     VANILLA inline `<BottomSheet>` (default export of @gorhom/bottom-sheet).
 *     NO `BottomSheetModalProvider`, NO `@gorhom/portal`. Do not add one to
 *     "solve" z-stacking — that reverses the locked invariant.
 *   • ORCH-0908: z-stacking over the custom in-tree tab bar / chat input is done
 *     by wrapping the sheet in an RN `<Modal transparent animationType="none"
 *     statusBarTranslucent>` — exposed here as the opt-in `wrapInRNModal` prop.
 *   • ORCH-0696 / ORCH-0975: all sheet chrome derives from `glass.bottomSheet`
 *     (dark) / `glass.notificationsSheet` (light). No invented inline hex beyond
 *     a consumer's explicit per-surface parity override.
 *
 * This primitive is the SOLE permitted importer of `@gorhom/bottom-sheet` under
 * `app-mobile/src/` (enforced by the strict-grep gate
 * `meta-orch-0991-base-bottom-sheet-sole-consumer.mjs`,
 * I-PROPOSED-BASE-BOTTOM-SHEET-SOLE-GORHOM-CONSUMER). Every other sheet surface
 * consumes this component.
 */
import React, {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  Dimensions,
  Modal as RNModal,
  Platform,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetFlatList,
  BottomSheetScrollView,
  BottomSheetSectionList,
  BottomSheetTextInput,
  BottomSheetView,
  useBottomSheetTimingConfigs,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { Easing } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
// META-ORCH-0991 (sheet rework — Bug 1): GestureHandlerRootView must wrap the
// sheet INSIDE the RN <Modal> window so gorhom's pan-down-to-dismiss
// PanGestureHandler registers there. RN <Modal> mounts its children in a
// separate native window that the host-tree GestureHandlerRootView (in
// app/_layout.tsx) does NOT extend into — without a GHRV inside the modal,
// swipe-down-to-close is dead on Android and fragile on iOS.
// react-native-gesture-handler is already a dependency (v2.x).
import { GestureHandlerRootView } from 'react-native-gesture-handler';
// META-ORCH-0991 (sheet rework — Bug 4): the floating-nav footprint is owned by
// useAppLayout. The primitive reads the SAME constant so a sheet rendered below
// the visible GlassBottomNav can clear it (single source of truth — no copy).
import { BOTTOM_NAV_CONTENT_HEIGHT } from '../../hooks/useAppLayout';
import {
  pushHideBottomNav,
  popHideBottomNav,
} from '../../store/bottomNavStore';
// ORCH-1171: per-RN-Modal-window keyboard provider + Done bar. The app-root
// KeyboardRoot in _layout.tsx does NOT reach into wrapInRNModal windows.
import { KeyboardRoot } from '../../wrappers/KeyboardRoot';
import { KeyboardToolbarRoot } from '../../wrappers/KeyboardToolbarRoot';
import { useKeyboardIsVisible } from '../../wrappers/useKeyboardIsVisible';

// META-ORCH-0991 Wave B — keyboard-aware text input re-export. Form sheets
// (ReportUserModal, CustomHolidayModal, …) need gorhom's BottomSheetTextInput
// so a focused field coordinates with the sheet position instead of being
// hidden by the keyboard. Because the strict-grep gate
// (I-PROPOSED-BASE-BOTTOM-SHEET-SOLE-GORHOM-CONSUMER) forbids any other
// app-mobile/src file from importing @gorhom/bottom-sheet directly, the
// primitive re-exports it. Consumers: `import { BaseBottomSheet,
// BottomSheetTextInput } from '.../ui/BaseBottomSheet'`.
export { BottomSheetTextInput };

// META-ORCH-0991 Wave B Batch 3 — re-export the gorhom scroll container for
// consumers that own their body tree (scrollMode="view") but still need a
// gorhom-aware bounded inner scroll region (PendingCollabChatSheet's people
// list). A raw RN <ScrollView> nested in a gorhom sheet fights the sheet's pan
// gesture; BottomSheetScrollView coordinates with it. Same gate rationale as
// BottomSheetTextInput above (consumers may not import @gorhom/bottom-sheet).
export { BottomSheetScrollView };

// META-ORCH-0991 Wave B Batch 5 — re-export the gorhom FlatList for consumers
// that own their body tree (scrollMode="view") AND need a VERTICAL list inside
// the sheet (PersonHolidayView's 2-column saves grid). A raw RN <FlatList>
// nested in a gorhom sheet fights the sheet's pan gesture; BottomSheetFlatList
// coordinates with it. Same gate rationale as the two re-exports above.
export { BottomSheetFlatList };

import { glass } from '../../constants/designSystem';
import { EnclosingWindowClosingContext, useNativeSurfaceStore } from '../../store/nativeSurfaceStore';
import { subscribeCloseOnTop } from '../../services/push/closeOnTop';

// ── Snap/settle motion: STOCK gorhom default ────────────────────────────────
// META-ORCH-0991 Wave A REWORK (operator decision 2026-05-29): the custom
// `SHEET_SPRING` (damping 50 / stiffness 320 / overshootClamping) is REMOVED.
// This primitive now passes NO `animationConfigs` to <BottomSheet>, so gorhom
// uses its DEFAULT spring — the exact open/close/settle feel of
// `ExpandedBusinessEventSheet` (the gold-standard sheet, itself one of the 5
// Wave-A consumers). gorhom's default already honors the OS reduce-motion
// setting internally, so no Reanimated `ReduceMotion` wiring is needed here.
// The custom spring + the DESIGN §3 handle-active micro-interaction were
// REJECTED; see DESIGN_META-ORCH-0991_WAVE_A_BASE_BOTTOM_SHEET.md §3/§2.

export type BaseBottomSheetTheme = 'dark' | 'light';
export type BaseBottomSheetVariant = 'sheet' | 'center-dialog';
export type BaseBottomSheetScrollMode =
  | 'view'
  | 'scroll'
  | 'flatlist'
  | 'sectionlist';

/**
 * `scrollProps` accepts the union of the four gorhom body-container prop shapes.
 *
 * DEVIATION D-2 (SPEC §3.1): the SPEC asked for a discriminated union keyed on
 * `scrollMode` so a consumer cannot pass `sections` to a `scroll` body. That
 * makes a *dynamically-computed* `scrollMode` (e.g. TicketCartSheet picks
 * 'scroll' vs 'view' by render-state) impossible to type — TS cannot collapse a
 * union scrollMode to one member. Several Wave-A migrations need a dynamic
 * scrollMode, so `scrollProps` is the looser union here. The body `switch`
 * (which container actually renders) still guarantees "no raw RN list inside a
 * sheet" (SC-10) at runtime; the discriminated *type* guard is the only thing
 * relaxed. Documented in the implementation report.
 */
export type BaseBottomSheetScrollProps =
  | Partial<React.ComponentProps<typeof BottomSheetScrollView>>
  | Partial<React.ComponentProps<typeof BottomSheetFlatList>>
  | Partial<React.ComponentProps<typeof BottomSheetSectionList>>
  | Partial<React.ComponentProps<typeof BottomSheetView>>;

interface BaseBottomSheetCommonProps {
  /** Declarative open/close. Drives `index={visible ? initialIndex : -1}`. */
  visible: boolean;
  /**
   * Called on `onChange(-1)` (pan-down + backdrop-press) AND on the visible→false
   * close path. Wire ALL dismiss analytics here, never on a button handler, so
   * pan-down and explicit close fire identically (SPEC §3.1 / §9 blast #4).
   */
  onClose: () => void;
  /** Optional passthrough — fires AFTER the internal onClose handling. */
  onChange?: (index: number) => void;
  /** Sheet body. For `view` mode, render your own gorhom container(s) here. */
  children?: ReactNode;
  /** Sheet-level a11y label. */
  accessibilityLabel?: string;
}

interface BaseBottomSheetSheetProps extends BaseBottomSheetCommonProps {
  variant?: 'sheet';
  /** Exact snapPoints for this surface (string = percentage). */
  snapPoints?: (string | number)[];
  /** Snap index used when `visible` flips true. Default 0. */
  initialIndex?: number;
  /** gorhom v5 default is true; primitive overrides to false (SPEC §3.1). */
  enableDynamicSizing?: boolean;
  /**
   * ORCH-1138 [content-sized cart] — upper bound (px) for gorhom's dynamic
   * content snap. Only meaningful when `enableDynamicSizing` is true: the sheet
   * sizes to its content height but is CLAMPED to this value, so a short body
   * yields a short sheet (no tall empty gap) while a long body caps here and the
   * inner scrollable takes over. Forwarded verbatim to <BottomSheet>; ignored by
   * gorhom when dynamic sizing is off. Pair with a `snapPoints` max (e.g.
   * ["92%"]) so the clamp and the explicit detent agree.
   */
  maxDynamicContentSize?: number;
  /** Default true — swipe-down-to-dismiss is the core contract. */
  enablePanDownToClose?: boolean;
  theme?: BaseBottomSheetTheme;
  /** Picks the gorhom body container. Default 'scroll'. */
  scrollMode?: BaseBottomSheetScrollMode;
  /** Forwarded to the chosen scrollable (sections/renderItem/contentContainerStyle…). */
  scrollProps?: BaseBottomSheetScrollProps;
  /**
   * Fixed (non-scrolling) content rendered ABOVE the scroll/list body as an
   * intrinsic-height SIBLING direct child of <BottomSheet> (ORCH-1043 — NOT
   * wrapped in a BottomSheetView). The classic header pattern (title + close +
   * action row) for scroll/sectionlist sheets. The scroll/list body below it
   * claims flex:1 and scrolls.
   */
  header?: ReactNode;
  /**
   * ORCH-1043: the body branches no longer wrap their content in a flexed
   * BottomSheetView, so this prop no longer styles a wrapper node. It is retained
   * for API compatibility (consumers may still pass it) but has no layout effect;
   * a consumer needing body padding/sizing should apply it inside
   * `header`/`children`/`contentContainerStyle` instead.
   */
  bodyContainerStyle?: ViewStyle;
  /** Pins a footer at the bottom of a single flexed container (TicketCart pattern). */
  stickyFooter?: ReactNode;
  /** ORCH-0908 z-stacking-over-tab-bar escape hatch. Default false. */
  wrapInRNModal?: boolean;
  /**
   * #1880 — additive native-window lifecycle acknowledgements. These fire from
   * RN Modal itself, not from React visibility state or gorhom's index. Omitted
   * callbacks preserve every existing consumer byte-for-byte.
   */
  onNativeShow?: () => void;
  onNativeDismiss?: () => void;
  /** #1880 Android fallback for a restored modal host only. Default false. */
  androidPostCommitNativeShow?: boolean;
  /**
   * #4832 — this sheet's id in nativeSurfaceStore (the one touch owner). Only
   * `wrapInRNModal` sheets register. Default `sheet:<useId()>`.
   */
  surfaceId?: string;
  /**
   * #4832 — while hidden, keep covering the deck (the sheet stepped aside for a
   * child surface and will come back). Default false.
   */
  coverWhileHidden?: boolean;
  /**
   * META-ORCH-0991 (sheet rework — Bug 4): when true, the primitive adds the
   * floating GlassBottomNav content height to the body's bottom padding so the
   * last button/content clears Mingla's floating tab bar (not just the OS home
   * indicator). Use for sheets rendered BELOW the visible nav. `wrapInRNModal`
   * sheets z-stack ABOVE the nav (nav hidden behind the backdrop), so they leave
   * this false and only get the OS-inset clearance. Default false.
   */
  tabBarAware?: boolean;
  /**
   * ORCH-1016 — when true, the floating GlassBottomNav is HIDDEN while this sheet
   * is visible (ref-counted via bottomNavStore). Use for FULL detail/checkout
   * sheets (trip detail, ticket/reserve, cart, place/event detail) whose content
   * would otherwise sit behind the nav. Brings the sheet "forward" without an RN
   * Modal — so the Buy/Reserve CTA is fully visible with nothing painted over it.
   * Default false.
   */
  hidesBottomNav?: boolean;
  /**
   * Optional inline-container clearance for sheets rendered below an absolute
   * sibling such as GlassBottomNav. Inner padding/spacers affect scrollable
   * content; this keeps gorhom's measured inline host at the real window height
   * while accounting for the overlay's bottom footprint.
   */
  bottomSheetInset?: number;
  /**
   * #3872 W5.1 — the highest the sheet may go (gorhom `topInset`). Pass the top
   * safe-area inset so a sheet that grows for the keyboard stops below the
   * status bar / notch instead of sliding its title under it. Default 0 keeps
   * every existing consumer unchanged.
   */
  topInset?: number;
  keyboardBehavior?: 'interactive' | 'extend' | 'fillParent';
  keyboardBlurBehavior?: 'none' | 'restore';
  /**
   * Android only, inline sheets only. A `wrapInRNModal` sheet always uses
   * 'adjustPan' (#4473): its RN-Modal window never resizes for the keyboard.
   */
  android_keyboardInputMode?: 'adjustPan' | 'adjustResize';
  showHandle?: boolean;
  /**
   * #4473 — the Done bar this sheet's RN-Modal window shows over the keyboard.
   * 'system' (default): the shared KeyboardToolbar, light or dark by system
   * appearance. 'dark': the same bar, always dark (dark sheets). 'none': no
   * shared bar — for a host that attaches its own iOS InputAccessoryView to
   * every field, so there is exactly one bar and it is part of the keyboard
   * (the sheet then lifts above it). Only read when `wrapInRNModal` is set.
   */
  keyboardToolbar?: 'system' | 'dark' | 'none';
  /**
   * #4473 — when this value CHANGES while the sheet is open, the sheet settles
   * back to `initialIndex`. gorhom keeps a sheet the keyboard lifted in its
   * "temporary position" until a keyboard-hide it attributes to that input; a
   * host whose input step is replaced (e.g. a code field giving way to a
   * result) can be left lifted, short of the screen bottom. Hosts pass a key
   * that is constant across their input steps and changes on the others.
   * Never fires on open/close (that stays the declarative `index` drive) and
   * does nothing while omitted.
   */
  restingKey?: string | number;
  /** Full per-consumer override of the handle indicator (parity floor, SPEC §6). */
  handleStyle?: ViewStyle;
  /** Full per-consumer override of the sheet background (parity floor, SPEC §6/§7). */
  backgroundStyle?: ViewStyle;
  /** Theme-derived default if omitted (light 0.32 / dark 0.55). */
  backdropOpacity?: number;
  /** Disable backdrop dismissal for transactional states such as submission. */
  backdropPressBehavior?: 'close' | 'none';
  /**
   * ORCH-1315 [preferences-custom-location-paywall-not-firing] — VIEWPORT-FIXED
   * overlay slot. Rendered as a SIBLING of the gorhom sheet (NOT a child of the
   * BottomSheetScrollView), INSIDE the same window (the `wrapInRNModal` RN-Modal
   * window when wrapped, or the inline host otherwise). Because it is a sibling of
   * `{sheet}` — not a scroll child — its content is positioned relative to the
   * WINDOW/viewport, so an absolutely-positioned inset:0 overlay (e.g. an in-window
   * paywall via CustomPaywallScreen `presentInline`) fully covers the VISIBLE sheet
   * regardless of scroll offset, with its close control always on-screen. A scroll
   * child would scroll off with the content (the ORCH-1315 P1 geometry bug).
   *
   * ADDITIVE / DEFAULT-OFF: when omitted (`undefined`) NOTHING extra renders, so
   * every existing BaseBottomSheet consumer is byte-unchanged. The overlay content
   * owns its own geometry + visibility (render `null` when hidden so it leaves no
   * touch-capturing footprint over the sheet). Painted AFTER `{sheet}` → above it.
   */
  overlay?: ReactNode;
  /**
   * #4931 — Android's Back, asked before the sheet closes. Return true when it was
   * used for something on top (an open menu), and the sheet stays. Swipes, the
   * backdrop and close buttons don't ask.
   */
  onBack?: () => boolean;
  /**
   * #4832 rework 7 (Seth's pick A) — the user's close (pan-down, backdrop,
   * Android back, and a caller's own close control through `instantCloseRef`)
   * removes this sheet's RN-Modal window at once, in a commit of this sheet
   * alone: no slide-out, and the parent's (heavier) onClose runs on the next
   * macrotask, after the window is already on its way out. Only read with
   * `wrapInRNModal`. Pass false while the parent would refuse a close (it
   * swallows onClose), so the sheet never hides under a parent that keeps it
   * open.
   */
  instantClose?: boolean;
  /**
   * #4832 rework 7 — filled with this sheet's instant close while it is
   * mounted: `instantCloseRef.current?.(after)` hides the window now and runs
   * `after` (the caller's close) next. Null when instant close is off.
   */
  instantCloseRef?: React.MutableRefObject<((after: () => void) => void) | null>;
}

interface BaseBottomSheetCenterDialogProps extends BaseBottomSheetCommonProps {
  variant: 'center-dialog';
  theme?: BaseBottomSheetTheme;
}

export type BaseBottomSheetProps =
  | BaseBottomSheetSheetProps
  | BaseBottomSheetCenterDialogProps;

/** Theme-derived default backdrop opacity (SPEC §3.1 / §6). */
function defaultBackdropOpacity(theme: BaseBottomSheetTheme): number {
  return theme === 'dark' ? 0.55 : 0.32;
}

/** Theme-derived default background chrome (SPEC §6.1 / §6.2). */
function defaultBackgroundStyle(theme: BaseBottomSheetTheme): ViewStyle {
  if (theme === 'dark') {
    return {
      backgroundColor: '#0c0e12',
      borderTopLeftRadius: glass.bottomSheet.topRadius,
      borderTopRightRadius: glass.bottomSheet.topRadius,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: glass.bottomSheet.hairline,
    };
  }
  return {
    backgroundColor: glass.notificationsSheet.canvas,
    borderTopLeftRadius: glass.notificationsSheet.topRadius,
    borderTopRightRadius: glass.notificationsSheet.topRadius,
  };
}

/** Theme-derived default handle indicator (SPEC §6.1 / §6.2). */
function defaultHandleStyle(theme: BaseBottomSheetTheme): ViewStyle {
  const h = theme === 'dark' ? glass.bottomSheet.handle : glass.notificationsSheet.handle;
  return { backgroundColor: h.color, width: h.width, height: h.height };
}

export type NativeModalLifecycleCallbacks = {
  onNativeShow: () => void;
  onNativeDismiss: () => void;
};

type NativeModalLifecycleAdapterProps = {
  visible: boolean;
  /** #4832 — the entry this window owns in nativeSurfaceStore. */
  surfaceId: string;
  /** #4832 — keep covering the deck while hidden (stepped aside). Default false. */
  coverWhileHidden?: boolean;
  onNativeShow?: () => void;
  onNativeDismiss?: () => void;
  androidPostCommitNativeShow: boolean;
  children: (callbacks: NativeModalLifecycleCallbacks) => ReactNode;
};

/**
 * #1880 — one truthful acknowledgement per committed native-modal cycle.
 *
 * #4381 — exported so the single review prompt (PostExperienceModal, a plain
 * RN Modal) reports its native show and dismiss through this same adapter.
 *
 * RN exposes onShow on both platforms but onDismiss only on iOS. Android
 * removes the Modal host synchronously during the mutation that commits
 * visible=false (animationType is none), so its layout effect is the first
 * post-mutation boundary where dismissal can be acknowledged truthfully.
 */
export function NativeModalLifecycleAdapter({
  visible,
  surfaceId,
  coverWhileHidden = false,
  onNativeShow,
  onNativeDismiss,
  androidPostCommitNativeShow,
  children,
}: NativeModalLifecycleAdapterProps): React.ReactElement {
  const wasVisibleRef = useRef(false);
  const cycleActiveRef = useRef(false);
  const showDeliveredRef = useRef(false);
  const dismissRequestedRef = useRef(false);
  const dismissDeliveredRef = useRef(false);
  const cycleCallbacksRef = useRef({ onNativeShow, onNativeDismiss });
  // #4832 — this window's entry in the one touch owner (nativeSurfaceStore).
  const surfaceIdRef = useRef(surfaceId);
  surfaceIdRef.current = surfaceId;
  const coverWhileHiddenRef = useRef(coverWhileHidden);
  coverWhileHiddenRef.current = coverWhileHidden;

  const deliverNativeShow = useCallback((): void => {
    if (
      !cycleActiveRef.current ||
      dismissRequestedRef.current ||
      showDeliveredRef.current
    ) return;
    showDeliveredRef.current = true;
    useNativeSurfaceStore.getState().markShown(surfaceIdRef.current);
    cycleCallbacksRef.current.onNativeShow?.();
  }, []);

  const deliverNativeDismiss = useCallback((): void => {
    if (
      !cycleActiveRef.current ||
      !dismissRequestedRef.current ||
      dismissDeliveredRef.current
    ) return;
    dismissDeliveredRef.current = true;
    cycleActiveRef.current = false;
    useNativeSurfaceStore.getState().markDismissed(surfaceIdRef.current, coverWhileHiddenRef.current);
    const onNativeDismiss = cycleCallbacksRef.current.onNativeDismiss;
    onNativeDismiss?.();
  }, []);

  const deliverIosNativeDismiss = useCallback((): void => {
    if (Platform.OS === 'ios') deliverNativeDismiss();
  }, [deliverNativeDismiss]);

  useLayoutEffect(() => {
    const wasVisible = wasVisibleRef.current;
    if (visible && !wasVisible) {
      // #4832: requested in the commit that opens it (adopts an existing entry).
      useNativeSurfaceStore.getState().request(surfaceIdRef.current);
      cycleActiveRef.current = true;
      showDeliveredRef.current = false;
      dismissRequestedRef.current = false;
      dismissDeliveredRef.current = false;
      cycleCallbacksRef.current = { onNativeShow, onNativeDismiss };
      // Android does not reliably emit RN Modal.onShow again for the restored
      // expanded-card host. Only that caller opts into this post-commit
      // acknowledgement; initial presentations (including the Share sheet)
      // must still wait for RN Modal.onShow and its presentation watchdog.
      if (Platform.OS === 'android' && androidPostCommitNativeShow) deliverNativeShow();
    } else if (!visible && wasVisible) {
      dismissRequestedRef.current = true;
      // #4832: the committed close uncovers the deck now (closing), or keeps it
      // covered while this window only stepped aside (suspended).
      useNativeSurfaceStore.getState().markHidden(surfaceIdRef.current, coverWhileHiddenRef.current);
      if (Platform.OS === 'android') deliverNativeDismiss();
    }
    wasVisibleRef.current = visible;
  }, [androidPostCommitNativeShow, deliverNativeDismiss, deliverNativeShow, onNativeDismiss, onNativeShow, visible]);

  // #4832: a suspended window that stops covering (its owner closed for good) leaves.
  useLayoutEffect(() => {
    if (!coverWhileHidden) useNativeSurfaceStore.getState().releaseSuspended(surfaceIdRef.current);
  }, [coverWhileHidden]);

  // #4832 (I-4832-NO-UNMOUNT-WHILE-PRESENTED): unmounting never leaves an entry
  // behind; unmounting while presented breaks the invariant and is reported.
  useLayoutEffect(() => {
    const id = surfaceId;
    return () => {
      if (wasVisibleRef.current) console.error('[native-surface] unmounted while presented', id);
      useNativeSurfaceStore.getState().remove(id);
    };
  }, [surfaceId]);

  return <>{children({
    onNativeShow: deliverNativeShow,
    onNativeDismiss: deliverIosNativeDismiss,
  })}</>;
}

/**
 * Resolve the effective backdrop opacity, flooring it UP when OS
 * reduce-transparency is on (DESIGN §6.2 — flat, never blur).
 */
function useEffectiveBackdropOpacity(
  theme: BaseBottomSheetTheme,
  requested: number | undefined,
): number {
  const base = requested ?? defaultBackdropOpacity(theme);
  const [reduceTransparency, setReduceTransparency] = React.useState(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceTransparencyEnabled?.().then((v) => {
      if (mounted) setReduceTransparency(!!v);
    });
    const sub = AccessibilityInfo.addEventListener?.(
      'reduceTransparencyChanged',
      (v: boolean) => setReduceTransparency(!!v),
    );
    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  if (!reduceTransparency) return base;
  // Floor UP to the a11y tint's alpha; never reduce opacity.
  const floor = theme === 'dark' ? 0.62 : 0.45;
  return Math.max(base, floor);
}

/**
 * #4456: how long a modal-wrapped, dynamically sized sheet may take to report
 * its open snap point (the open animation is 280 ms) before it is closed.
 */
export const SHEET_OPEN_WATCHDOG_MS = 2000;

/** #4832 rework 7: how long a parent has to commit visible=false after an instant close before the sheet comes back. */
export const INSTANT_CLOSE_REFUSAL_MS = 1000;

function BaseBottomSheetComponent(props: BaseBottomSheetProps): React.ReactElement | null {
  const { visible: visibleProp, onClose: onCloseProp, onChange, children, accessibilityLabel } = props;
  // #4832 rework 7 (pick A): a user close hides the window in this sheet's own
  // commit; `visible` below is what the window and the store see.
  const [hiddenByUser, setHiddenByUser] = React.useState(false);
  // #4832 rework 8 (D4): one instant close per open cycle. Two closes before
  // the hide commits (an X tapped twice, swipe-down then Android back in one
  // frame) run the parent's close once.
  const instantClosePendingRef = useRef(false);
  useLayoutEffect(() => {
    if (!visibleProp) {
      setHiddenByUser(false);
      instantClosePendingRef.current = false;
    }
  }, [visibleProp]);
  // #4832 rework 8 (D1): the window this sheet is presented from is closing,
  // so this sheet's window leaves first (see EnclosingWindowClosingContext).
  const enclosingWindowClosing = useContext(EnclosingWindowClosingContext);
  const visible = visibleProp && !hiddenByUser && !enclosingWindowClosing;
  const instantCloseEnabled =
    props.variant !== 'center-dialog' && props.wrapInRNModal === true && props.instantClose === true;
  const visiblePropRef = useRef(visibleProp);
  visiblePropRef.current = visibleProp;
  const closeInstantlyThen = useCallback((after: () => void): void => {
    if (instantClosePendingRef.current) return;
    instantClosePendingRef.current = true;
    setHiddenByUser(true);
    setTimeout(() => {
      after();
      // A parent that kept the sheet open after all (it refused the close)
      // gets it back rather than a sheet hidden under an open state, and may
      // close it again.
      setTimeout(() => {
        if (!visiblePropRef.current) return;
        instantClosePendingRef.current = false;
        setHiddenByUser(false);
      }, INSTANT_CLOSE_REFUSAL_MS);
    }, 0);
  }, []);
  const onClose = useCallback((): void => {
    if (instantCloseEnabled && visibleProp) {
      closeRequestedRef.current = true;
      closeInstantlyThen(onCloseProp);
      return;
    }
    onCloseProp();
  }, [closeInstantlyThen, instantCloseEnabled, onCloseProp, visibleProp]);
  const instantCloseRef = props.variant === 'center-dialog' ? undefined : props.instantCloseRef;
  if (instantCloseRef) {
    instantCloseRef.current = instantCloseEnabled && visibleProp
      ? (after: () => void) => {
        closeRequestedRef.current = true;
        closeInstantlyThen(after);
      }
      : null;
  }
  const theme: BaseBottomSheetTheme = props.theme ?? 'light';
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const sheetRef = useRef<BottomSheet>(null);
  // #4473 — the index gorhom last reported (see the Android keyboard restore).
  const lastIndexRef = useRef(0);

  // #4832 R-1 (I-4832-CLOSE-RELEASES-DECK-AT-START): a pan-down or backdrop
  // close on a wrapInRNModal sheet asks the parent to close when the close
  // animation STARTS, so visible=false commits at finger-up and the window
  // leaves at once instead of after the 280 ms timing animation. One onClose
  // per open cycle: the index -1 change that follows does not call it again.
  // (Declared above the center-dialog early return, so hook order is stable.)
  const generatedSurfaceId = useId();
  const surfaceIdProp = props.variant === 'center-dialog' ? undefined : props.surfaceId;
  const wrapsInRNModal = props.variant !== 'center-dialog' && props.wrapInRNModal === true;
  const surfaceId = surfaceIdProp ?? `sheet:${generatedSurfaceId}`;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const closeRequestedRef = useRef(false);
  useLayoutEffect(() => {
    if (visible) closeRequestedRef.current = false;
  }, [visible]);
  const handleSheetAnimate = useCallback(
    (_fromIndex: number, toIndex: number) => {
      if (!wrapsInRNModal || toIndex !== -1 || !visibleRef.current || closeRequestedRef.current) return;
      closeRequestedRef.current = true;
      onClose();
    },
    [onClose, wrapsInRNModal],
  );

  // ── center-dialog: NOT gorhom (SPEC §3.1 / §5.4). Wave A ships the typed
  // prop + a faithful RN-Modal centered card. Visual chrome from
  // glass.centerDialog. First real consumers are Wave-B confirm dialogs.
  if (props.variant === 'center-dialog') {
    return (
      <CenterDialog
        visible={visible}
        onClose={onClose}
        theme={theme}
        accessibilityLabel={accessibilityLabel}
      >
        {children}
      </CenterDialog>
    );
  }

  const {
    snapPoints,
    initialIndex = 0,
    enableDynamicSizing = false,
    maxDynamicContentSize,
    enablePanDownToClose = true,
    scrollMode = 'scroll',
    scrollProps,
    header,
    bodyContainerStyle,
    stickyFooter,
    wrapInRNModal = false,
    onNativeShow,
    onNativeDismiss,
    androidPostCommitNativeShow = false,
    coverWhileHidden = false,
    tabBarAware = false,
    hidesBottomNav = false,
    bottomSheetInset = 0,
    topInset = 0,
    keyboardBehavior = 'interactive',
    keyboardBlurBehavior = 'restore',
    android_keyboardInputMode = 'adjustResize',
    showHandle = true,
    keyboardToolbar = 'system',
    restingKey,
    handleStyle,
    backgroundStyle,
    backdropOpacity,
    backdropPressBehavior = 'close',
    // ORCH-1315: additive viewport-fixed overlay slot (default undefined → nothing).
    overlay,
    onBack,
  } = props;

  const effectiveBackdropOpacity = useEffectiveBackdropOpacity(theme, backdropOpacity);

  // ORCH-1064: DETERMINISTIC timing open/close, replacing gorhom's default SPRING.
  // Replay 6a970e63 + 1d7caee1 (release, on-device) proved the sheet STALLED
  // mid-animation — stuck half-open, or "didn't close fully" — leaving its dimmed
  // backdrop capturing every touch (app frozen, no crash/hang/error). A reanimated
  // SPRING can settle/stall partway when interrupted on a fast release build; a
  // TIMING animation always interpolates fully to the target snap index, so the
  // sheet can never stall partway and a CLOSE always reaches index -1 (which fires
  // onClose → the wrapInRNModal RN <Modal> actually unmounts instead of lingering
  // half-drawn). This supersedes the META-ORCH-0991 "stock default spring" choice
  // for correctness (the freeze outranks the spring feel).
  const sheetAnimationConfigs = useBottomSheetTimingConfigs({
    duration: 280,
    easing: Easing.out(Easing.cubic),
  });

  // ORCH-1064 (replay-confirmed "half-open stall" freeze, release-only): the
  // declarative `index={visible ? initialIndex : -1}` prop on <BottomSheet>
  // ALREADY drives open/close — gorhom reacts to an index-prop change internally
  // (BottomSheet.tsx ~L1773 `handleSnapToIndex(_providedIndex)` on _providedIndex
  // change). The previous imperative snapToIndex/close effect here was a SECOND,
  // redundant drive that raced gorhom's own animation on the same `visible` tick.
  // On a fast release build the default spring got interrupted mid-flight and
  // STALLED the sheet half-open, leaving its dimmed full-screen backdrop
  // capturing every touch — "app frozen, no crash, no hang" (Sentry replay
  // 6a970e63: "Tapped repeatedly on Modal view" 00:15→03:06 on a half-drawn
  // sheet). Removed: the single declarative drive opens/closes cleanly, no race.
  // DO NOT re-add an imperative snapToIndex/close keyed on `visible`.

  // #4473 — settle to the resting snap point when the host's `restingKey`
  // changes while open. Keyed on the host's content step, never on `visible`
  // (see ORCH-1064 above): a key change at close time only records the key.
  const lastRestingKeyRef = useRef(restingKey);
  useEffect(() => {
    if (restingKey === undefined || lastRestingKeyRef.current === restingKey) return;
    lastRestingKeyRef.current = restingKey;
    if (!visible) return;
    sheetRef.current?.snapToIndex(initialIndex);
  }, [restingKey, visible, initialIndex]);

  // #4473 — Android, wrapInRNModal: the sheet lifts itself for the keyboard
  // (adjustPan, below), but RN's keyboardDidHide reaches this window late or
  // not at all, so gorhom's 'restore' never brought the sheet back down after
  // Done (device: still lifted 15s+ later). The keyboard-controller state is
  // reliable here; when the keyboard closes, snap back to the point the sheet
  // rested at when it opened. iOS keeps gorhom's own restore.
  const keyboardVisible = useKeyboardIsVisible();
  const keyboardWasVisibleRef = useRef(keyboardVisible);
  const restoreIndexRef = useRef(initialIndex);
  useEffect(() => {
    const wasVisible = keyboardWasVisibleRef.current;
    keyboardWasVisibleRef.current = keyboardVisible;
    if (Platform.OS !== 'android' || !wrapInRNModal || !visible) return;
    if (keyboardVisible && !wasVisible) {
      restoreIndexRef.current = lastIndexRef.current;
      return;
    }
    if (!keyboardVisible && wasVisible && keyboardBlurBehavior === 'restore') {
      sheetRef.current?.snapToIndex(restoreIndexRef.current);
    }
  }, [keyboardVisible, wrapInRNModal, visible, keyboardBlurBehavior]);

  // ORCH-1016 — hide the floating GlassBottomNav while a full detail/checkout sheet
  // is open, so its bottom content/CTA isn't painted over by the nav. Ref-counted
  // so overlapping sheets each hold it hidden until the last closes.
  useEffect(() => {
    if (!visible || !hidesBottomNav) return undefined;
    pushHideBottomNav();
    return () => popHideBottomNav();
  }, [visible, hidesBottomNav]);

  // Android hardware-back for NON-wrapped sheets (SPEC §3.3 / §9 blast #6).
  // Wrapped sheets get back via the RN <Modal onRequestClose>.
  useEffect(() => {
    if (wrapInRNModal || !visible) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!onBack?.()) onClose();
      return true;
    });
    return () => sub.remove();
  }, [wrapInRNModal, visible, onClose, onBack]);

  // #4456 safety net: a modal-wrapped, dynamically sized sheet whose body
  // gorhom cannot measure never reaches an open snap point, while its RN Modal
  // window stays up and swallows every touch (the frozen chat / Edit bio of
  // #4456). If such a sheet has not reported an open index in time, close it.
  const openedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // #4931 — a notification tap closes what is on top, as a swipe-down would.
  useEffect(() => {
    if (!visibleProp) return undefined;
    return subscribeCloseOnTop(() => onCloseRef.current());
  }, [visibleProp]);
  useEffect(() => {
    if (!visible) {
      openedRef.current = false;
      return undefined;
    }
    if (!wrapInRNModal || !enableDynamicSizing) return undefined;
    const timer = setTimeout(() => {
      if (openedRef.current) return;
      console.warn('[BaseBottomSheet] a dynamically sized sheet did not open; closing it');
      onCloseRef.current();
    }, SHEET_OPEN_WATCHDOG_MS);
    return () => clearTimeout(timer);
  }, [visible, wrapInRNModal, enableDynamicSizing]);

  const handleSheetChange = useCallback(
    (index: number) => {
      if (index >= 0) openedRef.current = true;
      if (index >= 0) lastIndexRef.current = index;
      if (index === -1) {
        if (closeRequestedRef.current) closeRequestedRef.current = false;
        else onClose();
      }
      onChange?.(index);
    },
    [onClose, onChange],
  );

  const renderBackdrop = useCallback(
    (backdropProps: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...backdropProps}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        opacity={effectiveBackdropOpacity}
        pressBehavior={backdropPressBehavior}
      />
    ),
    [backdropPressBehavior, effectiveBackdropOpacity],
  );

  const resolvedBackgroundStyle = backgroundStyle ?? defaultBackgroundStyle(theme);
  const resolvedHandleStyle = showHandle
    ? (handleStyle ?? defaultHandleStyle(theme))
    : undefined;
  // META-ORCH-0991 (sheet rework — Bug 4b): the bottom-inset model the primitive
  // now OWNS. Previously `safeBottom` was computed and then `void`-discarded, so
  // every consumer had to hand-roll its own bottom padding and any sheet that
  // forgot clipped its buttons under the OS home indicator / Android nav bar.
  //   • `safeBottom`  = max(OS bottom inset, 16) — clears the home indicator.
  //   • `+ tab bar`   = when `tabBarAware`, add the floating GlassBottomNav
  //                     content height so the last button clears Mingla's menu
  //                     too (only for sheets rendered BELOW the visible nav —
  //                     wrapInRNModal sheets z-stack above it and leave it off).
  // The computed value is applied as `paddingBottom` on the scroll/list content
  // container and the sticky-footer container, MERGED with any consumer-supplied
  // paddingBottom via Math.max so a sheet that already hand-rolls more padding
  // (e.g. PreferencesSheet) is never REDUCED (zero-regression for the 34 sheets).
  // Plain (non-hook) derivations: this code path runs only in the `sheet`
  // variant, AFTER the `center-dialog` early return above. Computing these as
  // plain consts/functions (NOT useMemo/useCallback) keeps the primitive's hook
  // order identical to the pre-rework file (the existing hooks all sit above the
  // early return) and avoids adding conditionally-called hooks. `bottomInset` is
  // a cheap scalar; `withBottomInset` is referenced only by the `body` useMemo
  // (which already lists `insets.bottom` + `tabBarAware` transitively via its
  // own deps), so memoizing it buys nothing.
  const safeBottomInset = Math.max(insets.bottom, 16);
  // The floating-nav clearance is ADDITIVE on top of the OS inset, and is applied
  // ONLY when `tabBarAware` (a non-wrapInRNModal sheet rendered below the visible
  // GlassBottomNav). For the bottommost body element (a non-sticky scroll/list)
  // the full `bottomInset` is the right padding; for the sticky-footer pattern
  // the tab-bar clearance belongs to the FOOTER (the true bottommost element) and
  // the scroll body above it only needs footer clearance — see the sticky branch.
  const tabBarExtra = tabBarAware ? BOTTOM_NAV_CONTENT_HEIGHT : 0;
  const bottomInset = safeBottomInset + tabBarExtra;
  // #4832 rework 9 (I-4832-MODAL-SHEET-SCROLL-ENDS-ABOVE-NAV-BAR) — Android,
  // wrapInRNModal, fixed snap points. The RN Modal window is drawn under the
  // system navigation bar (`navigationBarTranslucent` below), so gorhom's sheet
  // and its scroll viewport reach the physical screen bottom and the viewport's
  // last `insets.bottom` dp sit UNDER the nav bar. The inset used to be only
  // scroll-content paddingBottom, which clears the nav bar once the body is
  // scrolled to its end — at rest, a body taller than its viewport (the
  // schedule date picker at 85%) kept its last control (Done) under the nav
  // bar, where the system takes every tap. iOS lets taps through the home
  // indicator, so only Android broke. The fix reserves that strip OUTSIDE the
  // scroll: a non-scrolling spacer sibling after the scrollable, painted by the
  // sheet's own background, so the viewport itself ends above the nav bar; the
  // content then only needs the 16 dp floor. Dynamically sized sheets are left
  // as they were (their height already follows content + padding, so their last
  // control sits above the nav bar), as are inline sheets and iOS.
  const navBarReserve =
    Platform.OS === 'android' && wrapInRNModal && !enableDynamicSizing
      ? Math.max(0, insets.bottom)
      : 0;
  const contentBottomInset =
    (navBarReserve > 0 ? 16 : safeBottomInset) + tabBarExtra;
  // #4832 rework 10 (P3-1) — the strip is painted with the sheet's OWN
  // background colour (a consumer's `backgroundStyle`, e.g. Preferences' cream,
  // or the theme default), never left see-through, so it can never show a
  // different colour from the body above it.
  const sheetBackgroundColor = (
    StyleSheet.flatten(resolvedBackgroundStyle) as ViewStyle | undefined
  )?.backgroundColor;
  const navBarSpacer =
    navBarReserve > 0 ? (
      <View
        pointerEvents="none"
        testID="base-bottom-sheet-nav-bar-reserve"
        style={{ height: navBarReserve, backgroundColor: sheetBackgroundColor }}
      />
    ) : null;
  // ORCH-1157 Round-13 [android-sheet-gap] — HOST REACHES THE PHYSICAL SCREEN
  // BOTTOM ON ANDROID (the iOS mirror). SUPERSEDES Rounds 8–12 (every in-tree
  // filler AND the Round-12 full-screen RN-Modal wrap, all proven to leave the
  // band on a Samsung A72).
  //
  // ROOT CAUSE (on-device [GAPDIAG], A72): with Expo-54 `edgeToEdgeEnabled`,
  // `Dimensions.get('window').height` (≈774.76dp) EXCLUDES the 48dp system
  // navigation bar, while `Dimensions.get('screen').height` (≈853.33dp) is the
  // true physical screen. The inline detail-sheet host was sized to the WINDOW
  // height, so gorhom's opaque `backgroundStyle` (#0c0e12) — which paints the
  // sheet body down to the host bottom — stopped ~48dp ABOVE the physical bottom,
  // and the Discover deck behind showed through that nav-bar strip.
  //
  // iOS has NO such gap because there `window` already spans to the true bottom,
  // so the sheet's own opaque background covers the home-indicator region.
  //
  // FIX (mirror iOS): on ANDROID, size the inline host to the PHYSICAL SCREEN
  // height so it reaches the true bottom. gorhom (anchored `bottomInset=0`) then
  // paints its opaque background all the way down over the nav-bar region — the
  // same way iOS already covers the home indicator. iOS keeps `windowHeight`
  // (already correct — do NOT change it). The CONTENT stays clear of the nav bar
  // via the existing `safeBottomInset` paddingBottom (= max(insets.bottom, 16)),
  // applied to scroll/list/footer content, so the slightly-taller host only makes
  // the sheet PAINT lower (covering the band); no CTA hides behind the nav bar.
  // The 50%/90% snap %s resolve against this taller host (90% of ~853 ≈ 768dp vs
  // the old 90% of ~775 ≈ 697dp): the sheet simply settles a touch lower and its
  // bg covers the band — gorhom's snap/scroll math is otherwise unchanged
  // (ORCH-1016/1043 viewport invariant: the host is still a single bounded value;
  // we only swap WHICH bound on Android). Gesture-nav / no nav bar
  // (`insets.bottom === 0`): `screen` === `window`, so this is a no-op there.
  const physicalScreenHeight = Dimensions.get('screen').height;
  const baseHostHeight =
    Platform.OS === 'android' && insets.bottom > 0
      ? Math.max(physicalScreenHeight, windowHeight)
      : windowHeight;
  const inlineContainerHeight = baseHostHeight + Math.max(0, bottomSheetInset);

  // Merge `bottomInset` into a consumer's contentContainerStyle as paddingBottom,
  // taking the MAX with any value the consumer already set (never reduce).
  const withBottomInset = (cc: StyleProp<ViewStyle>): StyleProp<ViewStyle> => {
    const flat = StyleSheet.flatten(cc) as ViewStyle | undefined;
    const existing =
      typeof flat?.paddingBottom === 'number' ? flat.paddingBottom : 0;
    const paddingBottom = Math.max(existing, contentBottomInset);
    return cc === undefined || cc === null
      ? { paddingBottom }
      : [cc, { paddingBottom }];
  };

  // Sticky-footer variant of the merge: the scroll body that sits ABOVE a sticky
  // footer must NOT carry the tab-bar height (that would open a tall empty gap
  // above the pinned footer). It only needs the OS-inset footer clearance.
  const withFooterClearance = (cc: StyleProp<ViewStyle>): StyleProp<ViewStyle> => {
    const flat = StyleSheet.flatten(cc) as ViewStyle | undefined;
    const existing =
      typeof flat?.paddingBottom === 'number' ? flat.paddingBottom : 0;
    const paddingBottom = Math.max(existing, safeBottomInset);
    return cc === undefined || cc === null
      ? { paddingBottom }
      : [cc, { paddingBottom }];
  };

  // Body composition. `view` mode renders children directly as <BottomSheet>
  // children (consumer owns the container tree — the zero-regression path for
  // the keystone sheets). scroll/flatlist/sectionlist let the primitive own the
  // gorhom scrollable so no raw RN list ever lands inside a sheet (SC-10).
  //
  // ── ORCH-1043 (I-PROPOSED-BASE-BOTTOM-SHEET-SCROLLABLE-IS-DIRECT-CHILD) ──────
  // 🔒 LOAD-BEARING — do NOT wrap a scrollable in `BottomSheetView`.
  //
  // gorhom's `BottomSheetView` ALWAYS appends its own `styles.container`
  // (`{ position:'absolute', left:0, top:0, right:0 }`) LAST in its style array
  // (see node_modules/@gorhom/bottom-sheet bottomSheetView/styles.ts +
  // BottomSheetView.tsx + hooks/useBottomSheetContentContainerStyle.ts). That
  // absolutely-positioned, content-sized node makes any `flex:1` we hand it inert
  // and sizes itself to its CONTENT. A `BottomSheetScrollView` placed INSIDE such
  // a wrapper therefore gets an UNBOUNDED parent → viewport == content height →
  // `maxScrollY = 0` → the body FREEZES and the bottom control is unreachable.
  // This bit ~26 wrapped sheets (notifications, pickers, report-user, billing,
  // propose-time, …) and is the exact collapse ORCH-1040 measured on a Pixel 8
  // Pro (0px bounds-delta) for AccountSettings — INSIDE a `wrapInRNModal` window,
  // proving the RN-Modal "bounded parent" exemption was empirically FALSE.
  //
  // THE RULE (enforced by `.github/scripts/strict-grep/i-bottomsheet-inline-scroll-binding.mjs`
  // + `app-mobile/scripts/ci/orch-1043-sheet-scroll-viewport-check.mjs`):
  // every body-composition branch returns a React Fragment of DIRECT children of
  // `<BottomSheet>` — i.e. of gorhom's height-bounded `BottomSheetContent`
  // `DraggableView` (`height = sheetHeight − handleHeight`, see
  // bottomSheet/BottomSheetContent.tsx). The gorhom scrollable carries its own
  // `styles.container = { flex:1, overflow:'visible' }`, so as a direct child it
  // fills the remaining bounded height beside an intrinsic-height header/footer
  // sibling → BOUNDED viewport → it scrolls. This is exactly the proven ORCH-1016
  // bare EBES/TicketCart mechanism, now guaranteed for ALL sheets.
  //   • header  → intrinsic-height SIBLING direct child, FIRST (stays pinned top).
  //   • body    → the scrollable (or, in `view` mode, consumer `children`), with
  //               `flex:1` so it claims the slack below the header. The `flex:1`
  //               is LOAD-BEARING now that it is a direct child — do NOT remove it.
  //   • footer  → intrinsic-height SIBLING direct child, LAST (pinned bottom; the
  //               `flex:1` body above absorbs all slack).
  // NEVER re-introduce a `BottomSheetView` (or any `View`/`Animated.View`) wrapper
  // around a scrollable "for layout" — it re-collapses the viewport. Direct
  // children only. (ORCH-1043; investigation INVESTIGATION_ORCH-1043_SHEET_EXPAND_SWIPE_FREEZE.md.)
  const body = useMemo(() => {
    if (stickyFooter !== undefined && stickyFooter !== null) {
      // Single flexed container: header (fixed) + scroll/view body claims flex:1
      // + footer pinned at the bottom (TicketCart pattern, SPEC §3.1). The body
      // scrolls when scrollMode='scroll' (gorhom BottomSheetScrollView) so the
      // cart list pans without fighting the sheet.
      //
      // META-ORCH-0991 Bug 4a fix: the scroll body MUST own flex:1 AND a
      // bounded height so a tall body still scrolls when a header/footer is
      // present. `styles.stickyBody` (flex:1) + the outer flexed container give
      // gorhom's BottomSheetScrollView a bounded viewport; without flex:1 the
      // inner scroll would size to content and never scroll. The scroll content
      // gets only the OS-inset footer clearance (`withFooterClearance`) — NOT the
      // tab-bar height — because the footer below it is the true bottommost
      // element; padding the scroll with the nav height would open a gap above
      // the pinned footer.
      const stickyBody =
        scrollMode === 'scroll' ? (
          <BottomSheetScrollView
            style={styles.stickyBody}
            {...(scrollProps as Partial<
              React.ComponentProps<typeof BottomSheetScrollView>
            >)}
            contentContainerStyle={withFooterClearance(
              (
                scrollProps as Partial<
                  React.ComponentProps<typeof BottomSheetScrollView>
                >
              )?.contentContainerStyle,
            )}
          >
            {children}
          </BottomSheetScrollView>
        ) : scrollMode === 'flatlist' ? (
          // #4265: a virtualised list between a pinned header and a pinned
          // footer (the share sheet's people and chats). Same contract as the
          // scroll branch: the list is a DIRECT child with flex:1, never wrapped
          // in a View (a wrapper collapses gorhom's viewport — ORCH-1043). The
          // consumer passes its own ListHeaderComponent via scrollProps.
          <BottomSheetFlatList
            {...(scrollProps as React.ComponentProps<typeof BottomSheetFlatList>)}
            style={[
              styles.stickyBody,
              (scrollProps as Partial<React.ComponentProps<typeof BottomSheetFlatList>>)?.style,
            ]}
            contentContainerStyle={withFooterClearance(
              (scrollProps as Partial<React.ComponentProps<typeof BottomSheetFlatList>>)
                ?.contentContainerStyle,
            )}
          />
        ) : (
          <View style={styles.stickyBody}>{children}</View>
        );
      // META-ORCH-0991 Bug 4 (tab-bar awareness): when `tabBarAware`, the sticky
      // footer is the bottommost element and must clear BOTH the OS home indicator
      // AND Mingla's floating GlassBottomNav. Wrap it with `bottomInset`
      // (safeBottom + nav height) padding. This wrapper is added ONLY when
      // tabBarAware, so non-tabBarAware sticky-footer sheets (e.g. TicketCartSheet,
      // which already hand-rolls `insets.bottom+16` on its own footer) are
      // untouched and never double-padded.
      const footerNode = tabBarAware ? (
        <View style={{ paddingBottom: bottomInset }}>{stickyFooter}</View>
      ) : (
        stickyFooter
      );
      // ORCH-1043: header + flex:1 scroll body + footer are DIRECT children of
      // <BottomSheet> (Fragment, no BottomSheetView wrapper). `stickyBody` keeps
      // `styles.stickyBody` (flex:1) so it claims the bounded space between the
      // intrinsic-height header and the footer; `footerNode` renders LAST → pinned
      // at the bottom of gorhom's bounded host. See the §body comment above.
      return (
        <>
          {header}
          {stickyBody}
          {footerNode}
        </>
      );
    }

    const hasHeader = header !== undefined && header !== null;

    switch (scrollMode) {
      case 'view':
        // Children render directly as <BottomSheet> children by default
        // (consumer-composed). When a consumer supplies a header (or a
        // bodyContainerStyle), ORCH-1043 renders {header}{children} as DIRECT
        // children of <BottomSheet> (Fragment, no BottomSheetView wrapper) so any
        // consumer-owned BottomSheetScrollView inside `children` becomes a direct
        // child / receives gorhom's bounded host and scrolls. A `view`-mode
        // consumer that relied on `bodyContainerStyle` to size/pad its owned tree
        // must apply that style inside its own `children` root. See §body comment.
        if (hasHeader || bodyContainerStyle !== undefined) {
          return (
            <>
              {header}
              {children}
            </>
          );
        }
        return children;
      case 'scroll': {
        const scrollPropsTyped = scrollProps as
          | Partial<React.ComponentProps<typeof BottomSheetScrollView>>
          | undefined;
        const scroll = (
          <BottomSheetScrollView
            {...scrollPropsTyped}
            // META-ORCH-0991 Bug 4a: when a header is present the scroll must
            // claim flex:1 so it gets a bounded viewport BELOW the fixed header
            // and a tall (overflowing) body still scrolls. Previously the
            // scroll sized to content inside the flexed wrapper and a body
            // taller than the snap height could not scroll.
            style={
              hasHeader
                ? [styles.flexContainer, scrollPropsTyped?.style]
                : scrollPropsTyped?.style
            }
            contentContainerStyle={withBottomInset(
              scrollPropsTyped?.contentContainerStyle,
            )}
          >
            {children}
          </BottomSheetScrollView>
        );
        if (hasHeader) {
          // ORCH-1043: header (intrinsic height) + scroll (flex:1) are DIRECT
          // children of <BottomSheet> (Fragment, no BottomSheetView wrapper). The
          // scroll keeps `styles.flexContainer` (flex:1) so it claims the bounded
          // space below the header → bounded viewport → scrolls. See §body comment.
          return (
            <>
              {header}
              {scroll}
              {navBarSpacer}
            </>
          );
        }
        return navBarSpacer ? (
          <>
            {scroll}
            {navBarSpacer}
          </>
        ) : (
          scroll
        );
      }
      case 'flatlist': {
        const flatProps = scrollProps as React.ComponentProps<
          typeof BottomSheetFlatList
        >;
        // Issue #1540: `flatlist` was the ONE branch that broke the `header`
        // prop's documented contract (see the prop's doc-comment above: "Fixed
        // (non-scrolling) content rendered ABOVE the scroll/list body as an
        // intrinsic-height SIBLING direct child"). It routed `header` into
        // `ListHeaderComponent`, which is list CONTENT — so the header scrolled
        // away with the list, the exact opposite of what the prop promises. The
        // `scroll`, `sectionlist` and stickyFooter branches have all honoured
        // that contract since ORCH-1043; this branch now matches them.
        const list = (
          <BottomSheetFlatList
            {...flatProps}
            // 🔒 LOAD-BEARING (ORCH-1043 / #1540): with a pinned header sibling
            // above it, the list MUST claim flex:1 so it receives a BOUNDED
            // viewport below that header. Mirrors the `scroll` branch exactly.
            // Do NOT remove — without it the list content-sizes and the viewport
            // collapses to equal its own content (zero scrollable overflow).
            style={
              hasHeader ? [styles.flexContainer, flatProps?.style] : flatProps?.style
            }
            contentContainerStyle={withBottomInset(
              flatProps?.contentContainerStyle,
            )}
            // With a header sibling the consumer's own ListHeaderComponent is
            // respected (previously it was unconditionally clobbered). Without a
            // header, `children` still becomes the list header — the pre-#1540
            // fallback path, so header-less flatlist consumers are untouched.
            ListHeaderComponent={
              hasHeader
                ? flatProps?.ListHeaderComponent
                : (children as React.ComponentProps<
                    typeof BottomSheetFlatList
                  >['ListHeaderComponent'])
            }
          />
        );
        // ORCH-1043 shape: header = intrinsic-height sibling, FIRST → pinned top.
        // list = flex:1 scrollable, STILL a direct child of <BottomSheet>. No
        // intermediate View is introduced at any point — I-SHEET-SCROLLABLE-DIRECT-CHILD
        // is satisfied more strongly than before, not less.
        return hasHeader || navBarSpacer ? (
          <>
            {header}
            {list}
            {navBarSpacer}
          </>
        ) : (
          list
        );
      }
      case 'sectionlist': {
        const sectionProps = scrollProps as
          | Partial<React.ComponentProps<typeof BottomSheetSectionList>>
          | undefined;
        const hasSections =
          sectionProps?.sections !== undefined &&
          sectionProps.sections !== null;
        // ORCH-1043: header + children (intrinsic-height siblings) + the
        // BottomSheetSectionList are DIRECT children of <BottomSheet> (Fragment,
        // no BottomSheetView wrapper). The list keeps `styles.sectionList`
        // (flex:1) so it claims the bounded space below header/children → bounded
        // viewport → scrolls. When sections are omitted (consumer-owned
        // loading/empty/error state in children), only header + children render —
        // no list. (NotificationsSheet pattern.) The former `bodyContainerStyle`
        // wrapper is removed; a sectionlist consumer that needs that padding must
        // reproduce it in header/children/contentContainerStyle. See §body comment.
        return (
          <>
            {header}
            {children}
            {hasSections ? (
              <BottomSheetSectionList
                {...(sectionProps as React.ComponentProps<typeof BottomSheetSectionList>)}
                style={[styles.sectionList, sectionProps?.style]}
                contentContainerStyle={withBottomInset(
                  sectionProps?.contentContainerStyle,
                )}
              />
            ) : null}
            {navBarSpacer}
          </>
        );
      }
      default: {
        const exhaustive: never = scrollMode;
        return exhaustive;
      }
    }
  }, [
    scrollMode,
    scrollProps,
    header,
    bodyContainerStyle,
    children,
    stickyFooter,
    // `withBottomInset` is a plain closure over `bottomInset`; depend on the
    // scalar so the body re-memoizes when the inset changes (rotation / nav).
    bottomInset,
    contentBottomInset,
    navBarReserve,
    sheetBackgroundColor,
  ]);

  // #4473 — Android, inside the wrapInRNModal window, the window NEVER
  // resizes for the keyboard: the per-window KeyboardProvider plus
  // statusBarTranslucent / navigationBarTranslucent draw it edge to edge, so
  // the sheet's container keeps its full height (device-proven on a Galaxy
  // A72: one layout pass at 853dp, none after keyboardDidShow). gorhom's
  // 'adjustResize' mode ignores the keyboard and waits for that resize, so the
  // sheet stayed at its resting snap with the focused field and primary button
  // under the keyboard. 'adjustPan' makes gorhom lift the sheet by the
  // keyboard height itself, as it does on iOS. Inline (non-modal) sheets keep
  // the caller's mode. iOS ignores this prop.
  const resolvedAndroidKeyboardInputMode = wrapInRNModal
    ? 'adjustPan'
    : android_keyboardInputMode;

  const sheet = (
    <BottomSheet
      ref={sheetRef}
      index={visible ? initialIndex : -1}
      animationConfigs={sheetAnimationConfigs}
      snapPoints={snapPoints}
      enableDynamicSizing={enableDynamicSizing}
      maxDynamicContentSize={maxDynamicContentSize}
      enablePanDownToClose={enablePanDownToClose}
      onChange={handleSheetChange}
      onAnimate={handleSheetAnimate}
      backdropComponent={renderBackdrop}
      backgroundStyle={resolvedBackgroundStyle}
      handleIndicatorStyle={resolvedHandleStyle}
      handleComponent={showHandle ? undefined : null}
      keyboardBehavior={keyboardBehavior}
      keyboardBlurBehavior={keyboardBlurBehavior}
      android_keyboardInputMode={resolvedAndroidKeyboardInputMode}
      bottomInset={bottomSheetInset}
      topInset={topInset}
      accessible={false}
      accessibilityLabel={accessibilityLabel}
    >
      {body}
    </BottomSheet>
  );

  // ORCH-1157 Round-13 [android-sheet-gap]: the in-tree `androidNavFiller`
  // (Rounds 8–9) and the full-screen RN-Modal wrap of the INLINE sheet (Round-12)
  // are REMOVED. The host-to-physical-screen-bottom fix above (mirroring iOS) is
  // the single, clean mechanism: gorhom's own opaque `backgroundStyle` now paints
  // over the nav-bar band because the host reaches the true screen bottom. No
  // separate filler View and no extra native window are needed for the inline
  // detail sheets, which is the actual host the deck/Discover detail sheets use.

  if (wrapInRNModal) {
    // ORCH-0908 z-stack: RN <Modal> hosts a separate OS overlay window so the
    // sheet lifts above the custom in-tree tab bar / chat input. RN Modal also
    // provides native accessibilityViewIsModal focus-trap + Android back.
    //
    // META-ORCH-0991 (sheet rework — Bug 1): the modal window is a SEPARATE
    // native window/ViewRootImpl that the host-tree GestureHandlerRootView
    // (app/_layout.tsx) does NOT extend into. Without a GestureHandlerRootView
    // INSIDE this window, gorhom's pan-down-to-dismiss PanGestureHandler never
    // receives touches → swipe-down-to-close is dead on Android and fragile on
    // iOS. Wrapping {sheet} in its own GHRV re-activates the drag-to-dismiss
    // engine in the modal window. (RNGH docs: "If you want to use gestures in
    // Modals, you need to wrap Modal's content with GestureHandlerRootView";
    // iOS evaluates GHRV as a plain View, Android requires it for touch
    // registration — exactly the observed iOS-fragile / Android-dead asymmetry.)
    //
    // ORCH-1157 Round-10/Round-13 [android-sheet-gap] — geometry for GENUINE
    // wrapInRNModal sheets (those z-stacking over the in-tree tab bar / chat
    // input; NOT the deck/Discover detail sheets, which use the INLINE host
    // below). `navigationBarTranslucent` (RN ≥0.76, present on 0.81.5; REQUIRES
    // `statusBarTranslucent`, already set) makes the Android Modal window draw
    // under the NAVIGATION bar, so the GHRV + gorhom container measure the TRUE
    // full physical screen height and the sheet's opaque bg reaches the real
    // screen bottom — no see-through band. iOS evaluates the prop as a no-op (its
    // Modal already spans the home-indicator region), so iOS is UNCHANGED. The
    // body's own `withBottomInset` paddingBottom keeps the CTA clear of the
    // overlapped nav bar. Round-13 removed the now-superseded `androidNavFiller`
    // sibling: the full-screen window already lets gorhom's own background paint
    // the band, so a separate filler View is dead code.
    return (
      <NativeModalLifecycleAdapter
        visible={visible}
        surfaceId={surfaceId}
        coverWhileHidden={coverWhileHidden}
        onNativeShow={onNativeShow}
        onNativeDismiss={onNativeDismiss}
        androidPostCommitNativeShow={androidPostCommitNativeShow}
      >
        {({ onNativeShow, onNativeDismiss }) => (
          <RNModal
            visible={visible}
            transparent
            animationType="none"
            onRequestClose={() => {
              if (!onBack?.()) onClose();
            }}
            onShow={onNativeShow}
            onDismiss={onNativeDismiss}
            statusBarTranslucent
            navigationBarTranslucent
          >
            <KeyboardRoot>
              <GestureHandlerRootView style={styles.flexContainer}>
                {sheet}
            {/* ORCH-1315: viewport-fixed overlay slot — a SIBLING of {sheet} inside
                the RN-Modal window + GestureHandlerRootView (touch registers on
                Android), so an absolute inset:0 overlay covers the VISIBLE sheet at
                any scroll offset. Wrapped in an absolute-fill, pointerEvents=box-none
                container so the slot content is STRUCTURALLY out-of-flow (never a
                flex child that competes with the flex:1 GHRV → can't trip the
                ORCH-1040/1043 content-size/flex class) and the wrapper never captures
                touches (box-none passes through to subviews — a null/closed overlay
                can't swallow taps over the sheet; a visible child still captures its
                own). Default undefined → ternary → null → nothing (byte-identical for
                every other consumer). */}
                {overlay ? (
                  <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
                    {overlay}
                  </View>
                ) : null}
              </GestureHandlerRootView>
              {keyboardToolbar === 'none' ? null : (
                <KeyboardToolbarRoot tone={keyboardToolbar === 'dark' ? 'dark' : 'system'} />
              )}
            </KeyboardRoot>
          </RNModal>
        )}
      </NativeModalLifecycleAdapter>
    );
  }

  // Non-wrapped: announce a modal boundary for VoiceOver so focus does not leak
  // to content behind the sheet (SPEC §5 a11y / §9 blast #5). The sheet floats
  // absolutely; this View provides the modal semantics RN <Modal> gives wrapped
  // sheets for free. pointerEvents=box-none keeps the backdrop/sheet interactive.
  // ORCH-1016 REWORK-10: do not rely on `StyleSheet.absoluteFill` here. Live
  // iPhone evidence showed Discover's ancestor could hand gorhom an inline
  // parent taller than the physical window, making BottomSheetScrollView report
  // a 1057pt viewport on an 852pt-tall phone. Bound the inline host to the real
  // window height; add `bottomSheetInset` back because gorhom's HostingContainer
  // applies that inset as `bottom`, so the measured container remains exactly
  // the real window while the nav-overlay clearance still feeds snap math.
  if (!visible) return sheet;

  // The bounded inline host (ORCH-1016 viewport invariant) — gorhom measures
  // EXACTLY `inlineContainerHeight`. On iOS / gesture-nav that is
  // `windowHeight + nav-overlay clearance`; on Android edge-to-edge with a
  // 3-button nav bar it is the PHYSICAL SCREEN height (Round-13) so the sheet's
  // own opaque background reaches the true screen bottom and paints over the
  // nav-bar band — the iOS mirror. Snap/scroll math is unchanged: it is still a
  // single bounded host value (we only swap WHICH bound on Android).
  // ── ORCH-1190 [consumer-sheet-bottom-fill] — BOTTOM-STRIP OPAQUE FILLER ──────
  // SUPERSEDES the ORCH-1157 Round-13 "host-to-physical-screen-bottom" reliance as
  // the SOLE bottom-gap mechanism. On-device (Samsung A72, SM-A725F, 3-button nav,
  // 1080×2400) a full-width band of PURE #000 (the app ROOT `rootView` bg in
  // app/index.tsx, NOT the sheet's #0c0e12) STILL showed from y≈2068→2264 (~65dp)
  // between the sheet content bottom and the system nav bar. Seth confirms the same
  // home-indicator-region gap on iOS.
  //
  // ROOT CAUSE the host-height fix alone could not close: gorhom's opaque
  // `backgroundStyle` paints ONLY the DraggableView (the rounded sheet container).
  // Its painted region does NOT deterministically reach the host's physical bottom
  // — it depends on gorhom's OWN containerHeight onLayout measurement (which can
  // resolve to the WINDOW height even when our host View is the SCREEN height under
  // Expo-54 edge-to-edge), the snap %, and `bottomInset`. Wherever the painted
  // region stops short of the host bottom, the TRANSPARENT inline host lets the
  // #000 root show through that strip. Extending the host bound did not guarantee
  // the gorhom PAINT followed it to the true bottom — hence the surviving band.
  //
  // FIX (robust, snap-independent, both platforms): render an OPAQUE filler View
  // painted with the sheet's OWN background color, ABSOLUTELY pinned to the BOTTOM
  // of the inline host (`left/right/bottom: 0`), as the FIRST child of the host so
  // it sits BEHIND `{sheet}` (siblings paint in source order; first = lowest z).
  // It only spans the bottom strip (height = the bottom inset + a generous nav /
  // home-indicator buffer), so:
  //   • The #000 strip below the sheet's painted bg is now the SHEET color on BOTH
  //     the screen-height path (Android 3-button) and the window-height path
  //     (iOS / gesture-nav) — the filler is anchored to the host bottom = the
  //     physical bottom on the screen-height path, and its height overshoots the
  //     window→screen delta on any path, so it always reaches the true bottom.
  //   • It is BEHIND the sheet, so wherever gorhom's bg DOES paint (the whole sheet
  //     body at any 50%/90% snap) the real sheet bg shows; the filler is only
  //     visible in the residual bottom strip the sheet bg failed to cover.
  //   • It is a bounded BOTTOM strip (never full host height), so it NEVER paints
  //     over the BACKDROP dim region ABOVE the sheet — the dimmed see-through-to-
  //     deck area (sheet top at 10%/50%) stays transparent and the Discover deck
  //     remains visible. The backdrop (BottomSheetBackdrop) renders inside {sheet}
  //     ABOVE the filler and dims normally.
  //   • `pointerEvents="none"` so it never intercepts a pan/tap (pan-to-dismiss,
  //     backdrop-press, the floating reserve bar are all untouched).
  // The filler is a SIBLING of {sheet} in the inline-host render path — it is NOT
  // inside gorhom's <BottomSheet> body, so the ORCH-1043 direct-child viewport
  // invariant (and its two gates, which scan only the `body` useMemo region) are
  // unaffected: scroll / pan-dismiss / sticky footer all behave exactly as before.
  const bottomFillerColor =
    (StyleSheet.flatten(resolvedBackgroundStyle) as ViewStyle | undefined)
      ?.backgroundColor ?? '#0c0e12';
  // Height = the OS bottom inset (nav bar / home indicator) + a buffer that safely
  // overshoots both the measured ~65dp Android band and any window↔screen height
  // delta, while staying far below the sheet top at the 50%/90% snaps (so it can
  // never bleed into the backdrop region).
  const bottomFillerHeight = safeBottomInset + 96;
  const bottomFiller = (
    <View
      pointerEvents="none"
      style={[
        styles.bottomFiller,
        { height: bottomFillerHeight, backgroundColor: bottomFillerColor },
      ]}
    />
  );

  const inlineHost = (
    <View
      style={[styles.inlineContainer, { height: inlineContainerHeight }]}
      pointerEvents="box-none"
      accessibilityViewIsModal
    >
      {/* ORCH-1190: opaque bottom-strip filler — FIRST child so it paints BEHIND
          {sheet}; covers the #000 root band below the sheet's own bg on both the
          screen-height (Android nav-bar) and window-height (iOS home-indicator)
          paths without darkening the backdrop above the sheet. */}
      {bottomFiller}
      {sheet}
      {/* ORCH-1315: viewport-fixed overlay slot (parity with the wrapInRNModal
          branch) — a SIBLING of {sheet}, above it, positioned relative to the
          bounded inline host, so an absolute inset:0 overlay covers the visible
          sheet regardless of scroll. Wrapped in an absolute-fill, pointerEvents=
          box-none container so the slot content is STRUCTURALLY out-of-flow and the
          wrapper never captures touches (a null/closed overlay can't swallow taps).
          Default undefined → ternary → null → nothing (byte-identical for others). */}
      {overlay ? (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          {overlay}
        </View>
      ) : null}
    </View>
  );

  // ORCH-1157 Round-13 [android-sheet-gap]: the inline detail sheet is rendered
  // as the bare host on ALL platforms (no full-screen RN-Modal wrap). The host
  // still extends to the physical screen bottom on Android; ORCH-1190 adds the
  // opaque bottom-strip filler above so the residual #000 band the gorhom PAINT
  // failed to cover is now the sheet color on both platforms.
  return inlineHost;
}

// ── center-dialog body (SPEC §5.4 / DESIGN §5) ───────────────────────────────
// Centered confirm card on a flat scrim. NO pan-down. RN Modal + Animated.View
// per the IncomingPairRequestCard pattern. Honors reduce-motion (instant) and
// reduce-transparency (heavier flat scrim). Wave A ships this faithfully so the
// `variant="center-dialog"` prop is real, not a stub.
function CenterDialog({
  visible,
  onClose,
  theme,
  accessibilityLabel,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  theme: BaseBottomSheetTheme;
  accessibilityLabel?: string;
  children?: ReactNode;
}): React.ReactElement {
  const cd = glass.centerDialog;
  const palette = theme === 'dark' ? cd.dark : cd.light;
  const [reduceTransparency, setReduceTransparency] = React.useState(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceTransparencyEnabled?.().then((v) => {
      if (mounted) setReduceTransparency(!!v);
    });
    const sub = AccessibilityInfo.addEventListener?.(
      'reduceTransparencyChanged',
      (v: boolean) => setReduceTransparency(!!v),
    );
    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  const scrimColor = reduceTransparency
    ? theme === 'dark'
      ? cd.a11y.reduceTransparency.darkBackdropTint
      : cd.a11y.reduceTransparency.lightBackdropTint
    : palette.backdropTint;

  return (
    <RNModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={[styles.centerScrim, { backgroundColor: scrimColor }]}>
        <View
          accessibilityViewIsModal
          accessibilityLabel={accessibilityLabel}
          style={[
            styles.centerCard,
            cd.shadow,
            {
              maxWidth: cd.maxWidth,
              borderRadius: cd.radius,
              paddingVertical: cd.paddingVertical,
              paddingHorizontal: cd.paddingHorizontal,
              backgroundColor: palette.canvas,
              borderColor: palette.hairline,
            },
          ]}
        >
          {children}
        </View>
      </View>
    </RNModal>
  );
}

const styles = StyleSheet.create({
  flexContainer: { flex: 1 },
  // ORCH-1138 [detail-sheet-behind-discover-header] — z-LAYER FIX.
  // A non-`wrapInRNModal` BaseBottomSheet renders this absolutely-positioned
  // inline host as a SIBLING of the host screen's other absolute chrome (e.g.
  // DiscoverScreen `headerPanel` at zIndex:50 + the floating GlassBottomNav at
  // zIndex:50). RN scopes zIndex to siblings: an unset zIndex here resolves to
  // auto(0), so the zIndex:50 Discover header PAINTED OVER the top of every
  // full-screen detail sheet (cover media + the X/Share/Mute OfferingChrome) —
  // occluding and un-tapping that chrome (the consumer trip + event detail bug).
  // Lift the whole inline host above all in-tree screen chrome (header + nav are
  // 50) while staying BELOW the global Toast layer (zIndex:9999), which must keep
  // floating over an open sheet. `elevation` mirrors it so Android's stacking
  // agrees with iOS's zIndex ordering. wrapInRNModal sheets already z-stack in a
  // separate native window and are unaffected. This does NOT change the inline
  // host's HEIGHT (ORCH-1016/1043 viewport invariant untouched) — layering only.
  inlineContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 100,
  },
  // ORCH-1157 Round-13 [android-sheet-gap]: the `androidNavFiller` style (Rounds
  // 8/12) is REMOVED — the host now reaches the physical screen bottom on Android,
  // so gorhom's own opaque background paints the nav-bar band; no filler View.
  // ORCH-1043: `stickyContainer` + `sectionListContainer` removed — they styled
  // the BottomSheetView wrappers the sticky/sectionlist branches no longer use
  // (the scrollable is now a direct child of <BottomSheet>). `stickyBody` and
  // `sectionList` (flex:1) stay — they are on the SCROLLABLES themselves.
  stickyBody: { flex: 1 },
  sectionList: { flex: 1 },
  // ORCH-1190 [consumer-sheet-bottom-fill] — opaque bottom-strip filler pinned to
  // the inline host's physical bottom, painted with the sheet's own bg color so
  // the residual #000 root band below gorhom's painted sheet bg becomes the sheet
  // color on BOTH platforms. Bottom-anchored + bounded height (set inline) so it
  // covers ONLY the bottom strip and never the backdrop dim region above the sheet.
  // It is a SIBLING of {sheet} (behind it via source order), never inside gorhom's
  // body, so the ORCH-1043 direct-child viewport invariant is untouched.
  bottomFiller: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  centerScrim: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: glass.centerDialog.horizontalMargin,
  },
  centerCard: {
    width: '100%',
    borderWidth: StyleSheet.hairlineWidth,
  },
});

export const BaseBottomSheet = BaseBottomSheetComponent;
export default BaseBottomSheet;
