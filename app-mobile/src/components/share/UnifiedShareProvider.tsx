import React, { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Clipboard, Easing, findNodeHandle, Linking, Platform, Pressable, StyleSheet, Switch, Text, View, useColorScheme, useWindowDimensions, ActivityIndicator, type LayoutChangeEvent, type ListRenderItem } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { Image as ExpoImage } from 'expo-image';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { checkContentShareReadinessDetailed, normalizeContentShareNote, selectCompactPreviewFacts, shareKindLabel, statusLabel, type ShareEntityKind } from '@mingla/sharing';
import { BaseBottomSheet, BottomSheetTextInput } from '../ui/BaseBottomSheet';
import { Icon } from '../ui/Icon';
import { colors } from '../../constants/colors';
import {
  adoptContentShareVersion, applyBuyerReferralLink, contentSharePrepareState, contentShareRequestKey, lateBuyerReferralFor,
  peekPreparedContentShare, prepareContentShare, sharePreparedContent,
  type ContentShareFailureReason, type PreparedContentShare,
  trackContentShareEvent,
} from '../../services/contentShareAdapter';
import {
  clearContentShareOperationId, listContentShareRecipients, loadContentShareOperation, reconcileContentShareOperation,
  sendContentShareToRecipients, subscribeContentShareRecipientInvalidation, type ContentShareRecipient,
} from '../../services/contentShareDeliveryService';
import { registerContentShareHandler, type ContentShareProducerSurface, type OpenContentShareInput, type OpenContentShareResult } from '../../services/contentShareController';
import { hasSurfaceEntry, useNativeSurfaceStore } from '../../store/nativeSurfaceStore';
import { ROOT_SHARE_SHEET_HOST, topShareSheetHost, useShareSheetHostStore } from './shareSheetHost';
import { closeSheetOnIncomingLink, incomingLinkOpensPage } from '../deckCard/deckNavigation';
import { HapticFeedback } from '../../utils/hapticFeedback';
import { contentShareRecipientKeys } from '../../hooks/queryKeys';
import { useAppStore } from '../../store/appStore';
import {
  SHARE_RECIPIENT_FIXED_ROW_MAX_FONT_SCALE, SHARE_RECIPIENT_PLACEHOLDER_WIDTHS, SHARE_RECIPIENT_ROW_HEIGHT,
  filterShareRecipients, indexShareRecipients, normalizeShareSearch,
  shareRecipientItemLayout, shareRecipientKeyExtractor, shareRecipientListPhase,
  type ShareRecipientRow,
} from './shareRecipientsModel';
import {
  beginShareSheetOpen, beginShareSheetScroll, endShareSheetScroll,
  markShareRecipientsRendered, markShareSheetFirstFrame, markShareSheetSettled,
} from './shareSheetPerf';

type ShareFailureReason = ContentShareFailureReason;

/**
 * #2589 / #4832 — one string per cause. The block between the markers is
 * byte-mirrored in `mingla-business/src/components/ui/ShareModalContent.tsx`
 * (a test compares them). A failure that cannot change on a second attempt
 * (`invalid`, `not_public`, `unauthorized`, `rate_limited`) offers no Retry.
 */
// SHARE-FAILURE-MIRROR:start
const SHARE_FAILURE_NOUN: Record<ShareEntityKind, string> = {
  place: 'place', curated: 'plan', event: 'event', rsvp_event: 'event',
  trip: 'trip', experience: 'experience', venue: 'venue', brand: 'brand',
};
const SHARE_FAILURE_COPY: Record<ShareFailureReason, string> = {
  invalid: "This one can't be shared right now.",
  not_public: "This isn't public yet. Publish it, then share.",
  unauthorized: 'Sign in to share this.',
  rate_limited: "You've shared a lot in a short time. Try again in a few minutes.",
  unavailable: "Sharing is briefly unavailable. Try again in a moment.",
  timeout: 'This is taking too long.',
  network: "You're offline or the connection dropped.",
  unknown: "Couldn't prepare this share",
};
/** The kind-aware line for a failure: "This place can't be shared right now." */
function shareFailureCopy(reason: ShareFailureReason, kind: ShareEntityKind | null | undefined): string {
  return reason === 'invalid' && kind ? `This ${SHARE_FAILURE_NOUN[kind]} can't be shared right now.` : SHARE_FAILURE_COPY[reason];
}
/** Only these can change on a second attempt. */
const RETRYABLE_SHARE_FAILURES = new Set<ShareFailureReason>(['unavailable', 'timeout', 'network', 'unknown']);
const SHARE_FAILURE_REASONS = Object.keys(SHARE_FAILURE_COPY) as ShareFailureReason[];

/**
 * Reads the reason the adapter attached to the rejection. Local and pure: the
 * failure path must not depend on loading another module. Anything
 * unrecognised is `unknown`, which keeps the generic copy and Retry.
 */
function shareFailureReasonOf(error: unknown): ShareFailureReason {
  const reason = (error as { reason?: unknown } | null | undefined)?.reason;
  return SHARE_FAILURE_REASONS.find((candidate) => candidate === reason) ?? 'unknown';
}
// SHARE-FAILURE-MIRROR:end

/** #4832 — the share sheet's id in nativeSurfaceStore (the one touch owner). */
export const SHARE_SHEET_SURFACE_ID = 'share-sheet';


/** #4832 C5 — how long a Share tap waits for an in-flight preview check. */
const SHARE_TAP_READINESS_WAIT_MS = 1500;
/** #4832 C5 — how long the "preview may take a moment" line stays up. */
const PREVIEW_LAG_NOTICE_MS = 4000;
/** #4832 — "Copied" stays this long (design: 1600 ms). */
const COPIED_MS = 1600;
export type ReadinessState = 'idle' | 'pending' | 'retrying' | 'ready' | 'waiting' | 'transient' | 'terminal' | 'offline';
type ReadinessAtTap = 'ready' | 'pending' | 'waiting' | 'transient' | 'offline';

/**
 * #4832 C5 — what a Share tap does about the preview check. No media: ready.
 * A settled state is used as is. A check still in flight is awaited for at
 * most 1.5 s on the SAME request (no second one); past that the tap shares
 * anyway ('pending'). Only 'terminal' stops the share (the caller's rule).
 */
export async function resolveTapReadiness(input: {
  hasMedia: boolean; shortCode: string; readiness: ReadinessState; isOffline: boolean;
  flight: { shortCode: string; promise: Promise<ReadinessState> } | null; waitMs?: number;
}): Promise<ReadinessState> {
  if (!input.hasMedia) return 'ready';
  if (input.readiness !== 'pending' && input.readiness !== 'retrying' && input.readiness !== 'idle') return input.readiness;
  if (!input.flight || input.flight.shortCode !== input.shortCode) return input.isOffline ? 'offline' : 'pending';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<ReadinessState>((resolve) => { timer = setTimeout(() => resolve('pending'), input.waitMs ?? SHARE_TAP_READINESS_WAIT_MS); });
  try { return await Promise.race([input.flight.promise, timeout]); }
  finally { if (timer !== null) clearTimeout(timer); }
}

/**
 * #4832 D1 — deterministic sheet heights, measured from the compact layout
 * (design handoff): handle 24, preview row 64, action row 16+48, name row 8+44,
 * divider 8+1+16, section heading 20, search 8+44+8, recipient rows 56.
 * Fixed computed snaps (not gorhom dynamic sizing) because a dynamically sized
 * sheet inside the RN-Modal wrap can mis-measure a FlatList body (ORCH-1138,
 * #4456). Compact = the stack + 2.5 rows + the bottom inset, capped at 64%.
 */
const SHEET_HANDLE = 24;
const PREVIEW_ROW = 64;
const COMPACT_STACK = SHEET_HANDLE + PREVIEW_ROW + 64 + 52 + 25 + 20 + 60;
const COMPACT_VISIBLE_ROWS = 2.5;
const FINAL_FAILURE_BODY = 16 + 76 + 16;
/** Success block 120 + list header pad 8 (the list's own bottom clearance is added per inset). */
const SUCCESS_BODY = 128;
const SEND_FOOTER = 12 + 52 + 12;

export function shareSheetSnapPoints(input: {
  windowHeight: number; bottomInset: number; fontScale: number; mode: 'compact' | 'final' | 'success';
}): (string | number)[] {
  const max = Math.round(input.windowHeight * 0.9);
  const inset = Math.max(input.bottomInset, 12);
  if (input.mode === 'final') return [Math.min(max, SHEET_HANDLE + PREVIEW_ROW + FINAL_FAILURE_BODY + inset)];
  // #4832 P3 — sized to exactly the content: preview, success block, the list's
  // bottom clearance (max(inset, 16)) and the Done footer (its padding includes the inset).
  if (input.mode === 'success') return [Math.min(max, SHEET_HANDLE + PREVIEW_ROW + SUCCESS_BODY + Math.max(input.bottomInset, 16) + (SEND_FOOTER - 12) + inset)];
  // Large text opens straight at the max; nothing gets cut, the list scrolls.
  if (input.fontScale >= 1.4) return [max];
  const compact = Math.round(Math.min(COMPACT_STACK + COMPACT_VISIBLE_ROWS * SHARE_RECIPIENT_ROW_HEIGHT + inset, input.windowHeight * 0.64));
  return compact < max ? [compact, max] : [max];
}

export type SharePresentationFailureClass =
  | 'parent_modal_still_presented'
  | 'presentation_timeout'
  | 'presentation_rejected';

export type SharePresentationObservation = {
  readonly correlationId: string;
  readonly presented: Promise<void>;
  readonly dismissalRequested: Promise<void>;
  readonly dismissed: Promise<void>;
  cancel: (failureClass: SharePresentationFailureClass) => void;
};

type PresentationDeferred = {
  readonly promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  settled: boolean;
};

type PresentationAttempt = {
  readonly correlationId: string;
  readonly producerSurface: ContentShareProducerSurface;
  readonly requestedAt: number;
  readonly presented: PresentationDeferred;
  readonly dismissalRequested: PresentationDeferred;
  readonly dismissed: PresentationDeferred;
  input: OpenContentShareInput | null;
  presentedAt: number | null;
  failureEmitted: boolean;
  finalized: boolean;
};

type UnifiedShareContextValue = {
  openContentShare: (input: OpenContentShareInput) => OpenContentShareResult;
  beginExpandedPresentation: (producerSurface: Exclude<ContentShareProducerSurface, 'direct'>) => SharePresentationObservation;
};
const UnifiedShareContext = createContext<UnifiedShareContextValue | null>(null);

export function useUnifiedShare(): UnifiedShareContextValue {
  const value = useContext(UnifiedShareContext);
  if (!value) throw new Error('UnifiedShareProvider is missing');
  return value;
}

type ShareStyles = ReturnType<typeof createStyles>;

/** #4265: how long to wait for the open animation's settle callback before applying results anyway. */
const OPEN_SETTLE_FALLBACK_MS = 450;
const EMPTY_ROWS: readonly ShareRecipientRow[] = [];

type RecipientRowProps = {
  recipient: ShareRecipientRow;
  active: boolean;
  sent: boolean;
  sending: boolean;
  fixedHeight: boolean;
  onToggle: (key: string) => void;
  styles: ShareStyles;
};

/**
 * #4265: one memoised row. Its props are primitives plus a row object that only
 * changes when the fetched list changes, so a keystroke or a tap on another row
 * does not re-render it.
 */
const RecipientRow = memo(function RecipientRow({ recipient, active, sent, sending, fixedHeight, onToggle, styles }: RecipientRowProps): React.ReactElement {
  const onPress = useCallback(() => onToggle(recipient.key), [onToggle, recipient.key]);
  const stateLabel = sent ? 'Sent' : active ? 'Selected' : 'Not selected';
  return <Pressable onPress={onPress} disabled={sent || sending} accessibilityRole="checkbox" accessibilityLabel={`${recipient.displayName}. ${stateLabel}`} accessibilityState={{ checked: active, disabled: sent || sending }} style={[styles.recipient, fixedHeight && styles.recipientFixed, active && styles.recipientSelected]}>
    {recipient.avatarUrl ? <ExpoImage source={{ uri: recipient.avatarUrl }} style={styles.avatar} cachePolicy="memory-disk" recyclingKey={recipient.key} contentFit="cover" transition={0} accessible={false} /> : <View style={styles.avatarFallback}><Text style={styles.avatarText}>{recipient.initials}</Text></View>}
    <View style={styles.recipientCopy}><Text numberOfLines={1} style={styles.recipientName}>{recipient.displayName}</Text><Text numberOfLines={1} style={styles.recipientMeta}>{recipient.metaLabel}</Text></View>
    {sent ? <Text style={styles.sentLabel}>Sent</Text> : <View style={[styles.check, active && styles.checkActive]}><Text style={styles.checkText}>{active ? '✓' : ''}</Text></View>}
  </Pressable>;
});

/** #4265: first-ever open only — same 60pt layout as a real row (avatar circle + name bar). */
const RecipientPlaceholders = memo(function RecipientPlaceholders({ styles }: { styles: ShareStyles }): React.ReactElement {
  return <View accessibilityLabel="Loading people and chats" accessible>
    {SHARE_RECIPIENT_PLACEHOLDER_WIDTHS.map((width) => <View key={width} style={styles.placeholderRow}>
      <View style={styles.placeholderAvatar} />
      <View style={[styles.placeholderBar, { width }]} />
    </View>)}
  </View>;
});

/**
 * #4832 motion — skeleton bars pulse opacity .55↔1 (1100 ms, alternate) until
 * the share is ready; with Reduce Motion on they hold still at .75.
 */
function useSkeletonPulse(active: boolean): Animated.Value {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!active) { opacity.setValue(1); return undefined; }
    let loop: Animated.CompositeAnimation | null = null;
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduced) => {
      if (cancelled) return;
      if (reduced) { opacity.setValue(0.75); return; }
      loop = Animated.loop(Animated.sequence([
        Animated.timing(opacity, { toValue: 0.55, duration: 1100, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 1100, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]));
      loop.start();
    }).catch((error: unknown) => {
      console.info('[content-share] reduce-motion check failed', { reason: error instanceof Error ? error.name : 'unknown' });
      opacity.setValue(0.75);
    });
    return () => { cancelled = true; loop?.stop(); };
  }, [active, opacity]);
  return opacity;
}

/** #4832 motion — the Send footer slides up (spring 20/260) when someone is picked. */
function useFooterEntrance(shown: boolean): { translateY: Animated.Value; opacity: Animated.Value } {
  const translateY = useRef(new Animated.Value(shown ? 0 : 96)).current;
  const opacity = useRef(new Animated.Value(shown ? 1 : 0)).current;
  useEffect(() => {
    if (!shown) { translateY.setValue(96); opacity.setValue(0); return; }
    Animated.parallel([
      Animated.spring(translateY, { toValue: 0, damping: 20, stiffness: 260, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }),
    ]).start();
  }, [opacity, shown, translateY]);
  return { translateY, opacity };
}

function createPresentationDeferred(): PresentationDeferred {
  let resolvePromise: (() => void) | null = null;
  let rejectPromise: ((error: Error) => void) | null = null;
  const deferred: PresentationDeferred = {
    promise: new Promise<void>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    }),
    resolve: () => {
      if (deferred.settled) return;
      deferred.settled = true;
      resolvePromise?.();
    },
    reject: (error) => {
      if (deferred.settled) return;
      deferred.settled = true;
      rejectPromise?.(error);
    },
    settled: false,
  };
  // #1880: cancellation may win before the expanded caller attaches its real
  // waiter. Observe rejection internally without replacing the Promise exposed
  // to that waiter; later awaiters still receive the original rejection.
  void deferred.promise.then(undefined, () => undefined);
  return deferred;
}

export function UnifiedShareProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const dark = useColorScheme() === 'dark';
  const { fontScale, height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const userId = useAppStore((state) => state.user?.id ?? null);
  const styles = useMemo(() => createStyles(dark), [dark]);
  const generation = useRef(0);
  const posterStartedAt = useRef(0);
  const actionInFlight = useRef(false);
  const presentationSequence = useRef(0);
  const pendingExpandedAttempt = useRef<PresentationAttempt | null>(null);
  const activePresentationAttempt = useRef<PresentationAttempt | null>(null);
  const inputRef = useRef<OpenContentShareInput | null>(null);
  const mountedRef = useRef(true);
  const shareHeadingRef = useRef<Text | null>(null);
  // #4265: results that land while the sheet is still animating open wait here
  // and are applied together once it settles, so the animation is not
  // interrupted by three or four separate re-renders.
  const openSettledRef = useRef(true);
  const afterOpenQueue = useRef<(() => void)[]>([]);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listHeaderHeight = useRef(0);
  const [visible, setVisible] = useState(false);
  // #4832 rework 8 (D1): the host the sheet is mounted in. It follows the
  // newest ShareSheetHost only while the sheet has no window (not visible and
  // no store entry: openContentShare requests the entry before setVisible), so
  // a mounted window is never moved.
  const topHost = useShareSheetHostStore(topShareSheetHost);
  const shareWindowEntry = useNativeSurfaceStore((state) => hasSurfaceEntry(state, SHARE_SHEET_SURFACE_ID));
  const placementRef = useRef(ROOT_SHARE_SHEET_HOST);
  if (!visible && !shareWindowEntry) placementRef.current = topHost;
  const placement = placementRef.current;
  const placementGone = useShareSheetHostStore((state) =>
    placement !== ROOT_SHARE_SHEET_HOST && !state.hosts.includes(placement));
  const [nativeCycleId, setNativeCycleId] = useState<string | null>(null);
  const [input, setInput] = useState<OpenContentShareInput | null>(null);
  const [prepared, setPrepared] = useState<PreparedContentShare | null>(null);
  // #2589 — WHY it failed, not just THAT it failed. `null` = no failure.
  const [prepFailure, setPrepFailure] = useState<ContentShareFailureReason | null>(null);
  // #4265: when this open started; recipients fetched at or after it are fresh.
  const [openedAt, setOpenedAt] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [note, setNote] = useState('');
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [deliveryState, setDeliveryState] = useState<Record<string, 'sent' | 'failed'>>({});
  const [posterFailed, setPosterFailed] = useState(false);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [showSharer, setShowSharer] = useState(false);
  // #4265: connectivity is only watched while the sheet is open (it used to be
  // useNetInfo at the app root, re-rendering this provider on every change).
  const [isOffline, setIsOffline] = useState(false);
  const [readiness, setReadiness] = useState<ReadinessState>('idle');
  // #4832 C5 — the in-flight preview check a Share tap may wait on (no second request).
  const readinessFlight = useRef<{ shortCode: string; version: number; promise: Promise<ReadinessState> } | null>(null);
  const [shareWaiting, setShareWaiting] = useState(false);
  const [previewLagNotice, setPreviewLagNotice] = useState(false);
  const previewLagTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // #4832 C6 — once a link was shared or copied it never changes under the person.
  const externalActionTaken = useRef(false);
  // #4832 C8 — when this open was requested, for share_link_ready.duration_ms.
  const presentationRequestedAt = useRef(0);
  // #4832 B2 — a network failure auto-retries once when the connection returns.
  const networkAutoRetried = useRef(false);
  // #4832 P1 — the first selection moves the sheet to full height so the Send
  // footer (pinned to the bottom of the full-height host) is on screen.
  const [sendExpanded, setSendExpanded] = useState(false);
  const [restingKey, setRestingKey] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<
    | { kind: 'idle' }
    | { kind: 'success'; sent: number }
    | { kind: 'partial'; sent: number; failed: number }
    | { kind: 'failed'; failed: number }
  >({ kind: 'idle' });

  // #4265: people and chats live in React Query (persisted), so a reopen shows
  // the last list at once and the sheet refreshes it in the background. Nothing
  // fetches at app start (`enabled: false`); the open path calls fetchQuery.
  const recipientsKey = useMemo(() => contentShareRecipientKeys.list(userId ?? 'signed-out'), [userId]);
  const recipientsKeyRef = useRef(recipientsKey);
  recipientsKeyRef.current = recipientsKey;
  const recipientsQuery = useQuery({
    queryKey: recipientsKey,
    queryFn: listContentShareRecipients,
    select: indexShareRecipients,
    enabled: false,
    retry: false,
  });
  const recipients: readonly ShareRecipientRow[] = recipientsQuery.data ?? EMPTY_ROWS;
  const hasRecipientData = recipientsQuery.data !== undefined;
  const recipientsFetching = recipientsQuery.fetchStatus === 'fetching';
  const recipientsReady = openedAt > 0 && recipientsQuery.status === 'success' && recipientsQuery.dataUpdatedAt >= openedAt;
  const recipientError = openedAt > 0 && !recipientsFetching && recipientsQuery.errorUpdatedAt >= openedAt && recipientsQuery.errorUpdatedAt > recipientsQuery.dataUpdatedAt;

  const flushAfterOpen = useCallback((): void => {
    if (settleTimer.current) { clearTimeout(settleTimer.current); settleTimer.current = null; }
    if (openSettledRef.current) return;
    openSettledRef.current = true;
    const queued = afterOpenQueue.current;
    afterOpenQueue.current = [];
    for (const apply of queued) apply();
  }, []);
  const runAfterOpen = useCallback((apply: () => void): void => {
    if (openSettledRef.current) apply();
    else afterOpenQueue.current.push(apply);
  }, []);

  const loadShare = useCallback((nextInput: OpenContentShareInput, token: number): void => {
    const startedAt = Date.now();
    setPrepFailure(null);
    const cache = contentSharePrepareState(nextInput.kind, nextInput.identity, nextInput.messageContext);
    void prepareContentShare(nextInput.kind, nextInput.identity, 'generic', nextInput.messageContext)
      .then((value) => {
        const durationMs = Date.now() - (presentationRequestedAt.current || startedAt);
        runAfterOpen(() => {
          if (generation.current === token) {
            setPrepared(value);
            trackContentShareEvent('share_link_ready', { kind: nextInput.kind, duration_ms: durationMs, cache, source: 'tap' });
          }
        });
        console.info('[content-share] preparation', { result: 'ready', durationMs });
      })
      .catch((error: unknown) => {
        const reason = shareFailureReasonOf(error);
        runAfterOpen(() => { if (generation.current === token) setPrepFailure(reason); });
        trackContentShareEvent('share_failure', { kind: nextInput.kind, failure_type: 'prepare', failure_reason: reason, duration_ms: Date.now() - startedAt });
        console.info('[content-share] preparation', { result: 'failed', failureReason: reason, durationMs: Date.now() - startedAt });
      });
  }, [runAfterOpen]);

  const loadRecipients = useCallback((): void => {
    const startedAt = Date.now();
    // fetchQuery writes the cache; the sheet re-renders once, from the query.
    // Structural sharing keeps the same array when nothing changed, so an
    // unchanged list re-renders no rows at all.
    void queryClient.fetchQuery({ queryKey: recipientsKeyRef.current, queryFn: listContentShareRecipients, staleTime: 0, retry: false })
      .then((value) => {
        console.info('[content-share] recipients', { result: 'ready', durationMs: Date.now() - startedAt, count: value.length });
      })
      .catch(() => {
        console.info('[content-share] recipients', { result: 'failed', durationMs: Date.now() - startedAt });
      });
  }, [queryClient]);

  // A fresh list can drop chats the person had selected (from a cached row).
  // Prune them and say so; this only re-renders when something was removed.
  useEffect(() => {
    if (!recipientsReady) return;
    const availableKeys = new Set(recipients.map((recipient) => recipient.key));
    setSelected((current) => {
      const next = new Set(Array.from(current).filter((key) => availableKeys.has(key)));
      const removedCount = current.size - next.size;
      if (removedCount > 0) {
        AccessibilityInfo.announceForAccessibility(removedCount === 1
          ? 'That selected chat is no longer available.'
          : `${removedCount} selected chats are no longer available.`);
      }
      return removedCount > 0 ? next : current;
    });
  }, [recipients, recipientsReady]);

  const emitPresentationFailure = useCallback((
    attempt: PresentationAttempt,
    failureClass: SharePresentationFailureClass,
  ): void => {
    if (attempt.failureEmitted) return;
    attempt.failureEmitted = true;
    const kind = attempt.input?.kind ?? 'place';
    trackContentShareEvent('share_failure', {
      kind,
      producer_surface: attempt.producerSurface,
      platform: Platform.OS,
      duration_ms: Math.max(0, Date.now() - attempt.requestedAt),
      request_correlation: attempt.correlationId,
      failure_type: failureClass,
    });
  }, []);

  const beginExpandedPresentation = useCallback((
    producerSurface: Exclude<ContentShareProducerSurface, 'direct'>,
  ): SharePresentationObservation => {
    if (pendingExpandedAttempt.current !== null || activePresentationAttempt.current !== null || visible) {
      throw new Error('share_presentation_busy');
    }
    presentationSequence.current += 1;
    const attempt: PresentationAttempt = {
      correlationId: `expanded-${presentationSequence.current}`,
      producerSurface,
      requestedAt: Date.now(),
      presented: createPresentationDeferred(),
      dismissalRequested: createPresentationDeferred(),
      dismissed: createPresentationDeferred(),
      input: null,
      presentedAt: null,
      failureEmitted: false,
      finalized: false,
    };
    pendingExpandedAttempt.current = attempt;
    return {
      correlationId: attempt.correlationId,
      presented: attempt.presented.promise,
      dismissalRequested: attempt.dismissalRequested.promise,
      dismissed: attempt.dismissed.promise,
      cancel: (failureClass) => {
        const isPending = pendingExpandedAttempt.current === attempt;
        const isActive = activePresentationAttempt.current === attempt;
        if (!isPending && !isActive) return;
        emitPresentationFailure(attempt, failureClass);
        attempt.presented.reject(new Error(failureClass));
        if (isPending) {
          pendingExpandedAttempt.current = null;
          attempt.dismissalRequested.resolve();
          attempt.dismissed.resolve();
          return;
        }
        attempt.dismissalRequested.resolve();
        generation.current += 1;
        if (mountedRef.current) setVisible(false);
      },
    };
  }, [emitPresentationFailure, visible]);

  // #4832 R-4 (I-4832-SHARE-OPEN-IDEMPOTENT): opening never throws. The same
  // request while the sheet is open is 'already_open'; any other request while
  // it is open (or a mismatched pending expanded attempt) is 'busy'. Neither
  // changes state.
  const openContentShare = useCallback((nextInput: OpenContentShareInput): OpenContentShareResult => {
    if (activePresentationAttempt.current !== null || visible) {
      const current = inputRef.current;
      if (current !== null
        && contentShareRequestKey(current.kind, current.identity, current.messageContext ?? {})
          === contentShareRequestKey(nextInput.kind, nextInput.identity, nextInput.messageContext ?? {})) {
        return 'already_open';
      }
      console.info('[content-share] open ignored', { reason: 'busy' });
      return 'busy';
    }
    const pending = pendingExpandedAttempt.current;
    if (
      pending !== null &&
      nextInput.producerSurface !== pending.producerSurface
    ) {
      console.info('[content-share] open ignored', { reason: 'busy' });
      return 'busy';
    }
    beginShareSheetOpen();
    const shellStartedAt = Date.now();
    const token = generation.current + 1;
    generation.current = token;
    const attempt = pending ?? {
      correlationId: `direct-${token}`,
      producerSurface: nextInput.producerSurface ?? 'direct',
      requestedAt: shellStartedAt,
      presented: createPresentationDeferred(),
      dismissalRequested: createPresentationDeferred(),
      dismissed: createPresentationDeferred(),
      input: null,
      presentedAt: null,
      failureEmitted: false,
      finalized: false,
    };
    pendingExpandedAttempt.current = null;
    attempt.input = nextInput;
    activePresentationAttempt.current = attempt;
    inputRef.current = nextInput;
    // #4265: hold network results until the sheet has finished opening.
    openSettledRef.current = false;
    afterOpenQueue.current = [];
    if (settleTimer.current) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(flushAfterOpen, OPEN_SETTLE_FALLBACK_MS);
    // One batched commit (React 18 automatic batching): every reset below and
    // visible=true render together. Cached recipients are part of this render.
    setNativeCycleId(attempt.correlationId);
    setInput(nextInput); setPrepared(null); setPrepFailure(null); setOpenedAt(shellStartedAt);
    setSelected(new Set()); setNote(''); setNoteExpanded(false); setSendExpanded(false);
    setSearch(''); setCopied(false); setSending(false);
    setDeliveryState({}); setPosterFailed(false); setExternalError(null);
    setShowSharer(nextInput.messageContext?.showSharer === true);
    setReadiness('idle');
    setOutcome({ kind: 'idle' });
    setShareWaiting(false); setPreviewLagNotice(false);
    externalActionTaken.current = false;
    networkAutoRetried.current = false;
    readinessFlight.current = null;
    presentationRequestedAt.current = shellStartedAt;
    // #4832 C4 — a link already prepared (pre-warm or an earlier open) is shown
    // in the SAME commit as the sheet; the open-settle hold is for results that
    // arrive mid-animation, not for data ready at mount.
    const ready = peekPreparedContentShare(nextInput.kind, nextInput.identity, nextInput.messageContext);
    if (ready) setPrepared(ready);
    trackContentShareEvent('share_presentation_requested', {
      kind: nextInput.kind,
      producer_surface: attempt.producerSurface,
      platform: Platform.OS,
      duration_ms: 0,
      request_correlation: attempt.correlationId,
    });
    // #4832 R-7: the sheet covers the deck from this commit, before its window
    // shows (the adapter adopts this entry).
    useNativeSurfaceStore.getState().request(SHARE_SHEET_SURFACE_ID);
    setVisible(true); // synchronous: never wait before opening.
    console.info('[content-share] shell', { result: 'committed', durationMs: Date.now() - shellStartedAt });
    // Both requests start now (nothing is awaited); their results are applied
    // after the open animation (prepare) or through the query cache (recipients).
    if (ready) trackContentShareEvent('share_link_ready', { kind: nextInput.kind, duration_ms: 0, cache: 'hit', source: 'tap' });
    else loadShare(nextInput, token);
    loadRecipients();
    return 'opened';
  }, [flushAfterOpen, loadRecipients, loadShare, visible]);

  useEffect(() => { registerContentShareHandler(openContentShare); return () => registerContentShareHandler(null); }, [openContentShare]);
  useEffect(() => () => {
    mountedRef.current = false;
    generation.current += 1;
    if (settleTimer.current) clearTimeout(settleTimer.current);
    if (previewLagTimer.current) clearTimeout(previewLagTimer.current);
    const settleForUnmount = (attempt: PresentationAttempt | null): void => {
      if (attempt === null || attempt.finalized) return;
      attempt.finalized = true;
      attempt.presented.reject(new Error('presentation_rejected'));
      attempt.dismissalRequested.resolve();
      attempt.dismissed.resolve();
    };
    settleForUnmount(pendingExpandedAttempt.current);
    settleForUnmount(activePresentationAttempt.current);
    pendingExpandedAttempt.current = null;
    activePresentationAttempt.current = null;
    inputRef.current = null;
    registerContentShareHandler(null);
  }, []);
  useEffect(() => subscribeContentShareRecipientInvalidation(() => {
    if (visible) loadRecipients();
    // Closed: mark the cached list stale so the next open refreshes it.
    else void queryClient.invalidateQueries({ queryKey: contentShareRecipientKeys.all, refetchType: 'none' });
  }), [loadRecipients, queryClient, visible]);

  useEffect(() => {
    if (!visible) return undefined;
    return NetInfo.addEventListener((state) => {
      setIsOffline(state.isConnected === false || state.isInternetReachable === false);
    });
  }, [visible]);

  useEffect(() => {
    if (visible) markShareSheetFirstFrame();
  }, [visible]);

  const verifyReadiness = useCallback((retrying = false): void => {
    if (!prepared?.media) { setReadiness('ready'); return; }
    if (isOffline) { setReadiness('offline'); return; }
    const token = generation.current;
    setReadiness(retrying ? 'retrying' : 'pending');
    // #4832 C5 — readiness runs in the background; Share no longer waits on it
    // unless tapped while it is still in flight (then at most 1.5 s, same request).
    const promise = checkContentShareReadinessDetailed(prepared.shortCode, prepared.version).then((result): ReadinessState => {
      if (generation.current !== token || AppState.currentState !== 'active') return result.state;
      // #2589 — the share page re-derives on read, so it can legitimately have
      // moved past the version create handed us. That is ready, not broken, and
      // the prepared share follows the server's version rather than pinning a
      // number the page has left behind. This is also what stops the
      // AppState-'active' re-check greying out Share AFTER a successful share.
      //
      // The adoption itself belongs to the adapter: this sheet previews the
      // COVER and must never handle the generated portrait card's URL.
      const served = result.version;
      if (result.state === 'ready' && served !== null) {
        setPrepared((current) => (current && current.shortCode === prepared.shortCode
          ? adoptContentShareVersion(current, served)
          : current));
      }
      setReadiness(result.state);
      return result.state;
    }).catch((error: unknown): ReadinessState => {
      console.info('[content-share] readiness', { result: 'failed', reason: error instanceof Error ? error.name : 'unknown' });
      if (generation.current === token) setReadiness('transient');
      return 'transient';
    });
    readinessFlight.current = { shortCode: prepared.shortCode, version: prepared.version, promise };
  }, [isOffline, prepared]);

  useEffect(() => { if (prepared) verifyReadiness(false); }, [prepared, verifyReadiness]);
  useEffect(() => {
    // #4265: only while the sheet is open — a closed sheet has nothing to re-check.
    if (!visible) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && prepared?.media) verifyReadiness(true);
    });
    return () => subscription.remove();
  }, [prepared?.media, verifyReadiness, visible]);
  // #4832 C7 — the earlier send's operation loads as soon as the link exists,
  // beside the recipients; it is reconciled once both are present.
  const [restoredOperation, setRestoredOperation] = useState<NonNullable<Awaited<ReturnType<typeof loadContentShareOperation>>> | null>(null);
  const preparedShortCode = prepared?.shortCode ?? null;
  const preparedVersion = prepared?.version ?? null;
  useEffect(() => {
    setRestoredOperation(null);
    if (preparedShortCode === null || preparedVersion === null) return;
    const token = generation.current;
    void loadContentShareOperation(preparedShortCode, preparedVersion).then((operation) => {
      if (operation && generation.current === token) setRestoredOperation(operation);
    }).catch((error: unknown) => {
      console.info('[content-share] operation restore', { result: 'failed', reason: error instanceof Error ? error.name : 'unknown' });
    });
  }, [preparedShortCode, preparedVersion]);
  useEffect(() => {
    if (!restoredOperation || !recipientsReady) return;
    const token = generation.current;
    setRestoredOperation(null);
    void reconcileContentShareOperation(restoredOperation, recipients).then((reconciled) => {
      if (generation.current !== token) return;
      setNote(reconciled.senderNote ?? '');
      setNoteExpanded(reconciled.senderNote !== null);
      setDeliveryState(Object.fromEntries(reconciled.targets.filter((target) => target.state !== 'pending').map((target) => [target.key, target.state as 'sent' | 'failed'])));
      setSelected(new Set(reconciled.targets.filter((target) => target.state !== 'sent').map((target) => target.key)));
    }).catch((error: unknown) => {
      console.info('[content-share] operation reconcile', { result: 'failed', reason: error instanceof Error ? error.name : 'unknown' });
    });
  }, [recipients, recipientsReady, restoredOperation]);

  // #4832 C6 — a buyer referral link that came back after the share was ready
  // is applied only while nothing has been shared or copied yet.
  useEffect(() => {
    if (preparedShortCode === null || prepared?.kind !== 'event') return;
    const late = lateBuyerReferralFor(preparedShortCode);
    if (!late) return;
    const token = generation.current;
    void late.then((url) => {
      if (!url || generation.current !== token || externalActionTaken.current) return;
      setPrepared((current) => (current && current.shortCode === preparedShortCode && current.url !== url
        ? applyBuyerReferralLink(current, url)
        : current));
    });
  }, [prepared?.kind, preparedShortCode]);

  // #4832 B2 — a dropped connection retries the share once when it comes back.
  useEffect(() => {
    if (!visible || isOffline || prepFailure !== 'network' || networkAutoRetried.current || !input) return;
    networkAutoRetried.current = true;
    loadShare(input, generation.current);
  }, [input, isOffline, loadShare, prepFailure, visible]);

  useEffect(() => {
    posterStartedAt.current = prepared?.media?.posterUrl ? Date.now() : 0;
  }, [prepared?.media?.posterUrl]);

  const handleNativeShow = useCallback((correlationId: string | null): void => {
    const attempt = activePresentationAttempt.current;
    if (
      !mountedRef.current ||
      correlationId === null ||
      attempt === null ||
      attempt.correlationId !== correlationId ||
      attempt.input === null ||
      attempt.presented.settled ||
      attempt.dismissalRequested.settled ||
      attempt.finalized
    ) return;
    attempt.presentedAt = Date.now();
    const properties = {
      kind: attempt.input.kind,
      producer_surface: attempt.producerSurface,
      platform: Platform.OS,
      duration_ms: Math.max(0, attempt.presentedAt - attempt.requestedAt),
      request_correlation: attempt.correlationId,
    };
    const headingNode = findNodeHandle(shareHeadingRef.current);
    if (headingNode !== null) AccessibilityInfo.setAccessibilityFocus(headingNode);
    trackContentShareEvent('share_sheet_opened', { ...properties, result: 'presented' });
    trackContentShareEvent('share_sheet_presented', properties);
    attempt.presented.resolve();
  }, []);

  const handleNativeDismiss = useCallback((correlationId: string | null): void => {
    const attempt = activePresentationAttempt.current;
    if (
      correlationId === null ||
      attempt === null ||
      attempt.correlationId !== correlationId ||
      attempt.finalized
    ) return;
    attempt.finalized = true;
    attempt.dismissalRequested.resolve();
    attempt.dismissed.resolve();
    activePresentationAttempt.current = null;
    inputRef.current = null;
    if (mountedRef.current) {
      setInput(null);
      setNativeCycleId(null);
    }
  }, []);

  /** #4265: gorhom reports the snap index once the open animation settles. */
  const handleSheetChange = useCallback((index: number): void => {
    if (index < 0) return;
    markShareSheetSettled();
    flushAfterOpen();
  }, [flushAfterOpen]);

  const value = useMemo(
    () => ({ openContentShare, beginExpandedPresentation }),
    [beginExpandedPresentation, openContentShare],
  );
  const closeSheet = useCallback(() => {
    const attempt = activePresentationAttempt.current;
    attempt?.dismissalRequested.resolve();
    if (attempt && !attempt.presented.settled) {
      attempt.presented.reject(new Error('presentation_rejected'));
    }
    generation.current += 1;
    afterOpenQueue.current = [];
    flushAfterOpen();
    setVisible(false);
  }, [flushAfterOpen]);
  const close = useCallback(() => {
    if (sending) return;
    closeSheet();
  }, [closeSheet, sending]);

  // #4832 R-6 (Seth's pick 1): a link that opens a page (a shared card's /s/
  // link included) closes this sheet so the page or card can open on top; a
  // sheet mid-send stays (`close` is a no-op while sending) and the arrival waits.
  useEffect(() => {
    if (!visible) return undefined;
    return closeSheetOnIncomingLink(Linking, close, incomingLinkOpensPage);
  }, [close, visible]);

  // #4265: stable for the life of the provider (reads the latest sending /
  // delivery state from refs), so memoised rows never re-render because of it.
  const sendingRef = useRef(sending);
  sendingRef.current = sending;
  const deliveryStateRef = useRef(deliveryState);
  deliveryStateRef.current = deliveryState;
  const toggleRecipient = useCallback((key: string) => {
    if (sendingRef.current || deliveryStateRef.current[key] === 'sent') return;
    HapticFeedback.selection();
    setSelected((current) => {
    const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next;
    });
  }, []);

  /** #4832 C5 — wait (at most 1.5 s) for the preview check already in flight. */
  const readinessForTap = useCallback((current: PreparedContentShare): Promise<ReadinessState> => resolveTapReadiness({
    hasMedia: current.media !== null, shortCode: current.shortCode, readiness, flight: readinessFlight.current, isOffline,
  }), [isOffline, readiness]);

  const nativeShare = useCallback(async () => {
    if (!prepared || sending) return;
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setExternalError(null); setShareWaiting(true);
    let state: ReadinessState;
    try { state = await readinessForTap(prepared); }
    finally { setShareWaiting(false); }
    // A terminal preview means the share itself is gone: do not send a dead link.
    if (state === 'terminal') {
      setReadiness('terminal');
      actionInFlight.current = false;
      return;
    }
    const readinessAtTap: ReadinessAtTap = state === 'ready' ? 'ready'
      : state === 'waiting' ? 'waiting'
      : state === 'transient' ? 'transient'
      : state === 'offline' ? 'offline'
      : 'pending';
    externalActionTaken.current = true;
    setSending(true);
    try {
      await sharePreparedContent(prepared);
      trackContentShareEvent('share_sheet_returned', { kind: prepared.kind, result: 'returned', readiness_at_tap: readinessAtTap });
      if (readinessAtTap !== 'ready') {
        // The link always works; only its preview image may lag behind.
        if (previewLagTimer.current) clearTimeout(previewLagTimer.current);
        setPreviewLagNotice(true);
        previewLagTimer.current = setTimeout(() => setPreviewLagNotice(false), PREVIEW_LAG_NOTICE_MS);
      }
    }
    catch {
      setExternalError('Couldn’t open sharing. Please try again.');
      trackContentShareEvent('share_failure', { kind: prepared.kind, failure_type: 'native_share' });
    }
    finally { actionInFlight.current = false; setSending(false); }
  }, [prepared, readinessForTap, sending]);

  const copyLink = useCallback(async () => {
    if (!prepared) return;
    setExternalError(null);
    try {
      await Clipboard.setString(prepared.url);
      externalActionTaken.current = true;
      setCopied(true);
      HapticFeedback.light();
      AccessibilityInfo.announceForAccessibility('Link copied');
      setTimeout(() => setCopied(false), COPIED_MS);
    } catch { setExternalError('Couldn’t copy the link. Please try again.'); }
  }, [prepared]);

  const toggleSharerVisibility = useCallback((nextValue: boolean): void => {
    if (!input || sending) return;
    const nextInput: OpenContentShareInput = {
      ...input,
      messageContext: {
        ...input.messageContext,
        showSharer: nextValue,
      },
    };
    const token = generation.current + 1;
    generation.current = token;
    inputRef.current = nextInput;
    if (activePresentationAttempt.current) activePresentationAttempt.current.input = nextInput;
    setInput(nextInput);
    setShowSharer(nextValue);
    setPrepared(null);
    setPrepFailure(null);
    setPosterFailed(false);
    setReadiness('idle');
    setExternalError(null);
    loadShare(nextInput, token);
  }, [input, loadShare, sending]);

  const send = useCallback(async () => {
    if (!prepared || sending || selected.size === 0 || isOffline) return;
    if (actionInFlight.current) return;
    const targets = recipients.filter((recipient) => selected.has(recipient.key));
    if (targets.length === 0) {
      setSelected(new Set());
      AccessibilityInfo.announceForAccessibility('Those chats are no longer available. Choose someone else.');
      return;
    }
    actionInFlight.current = true;
    setSending(true); setOutcome({ kind: 'idle' });
    try {
      const result = await sendContentShareToRecipients({
        recipients: targets, shortCode: prepared.shortCode,
        shareVersion: prepared.version, senderNote: note, title: prepared.title,
        onSettled: (key, state) => setDeliveryState((current) => ({ ...current, [key]: state })),
      });
      if (result.failed === 0) {
        await clearContentShareOperationId(prepared.shortCode, prepared.version);
        HapticFeedback.success();
        setOutcome({ kind: 'success', sent: result.sent });
      } else {
        if (result.unavailableKeys.length > 0) {
          const unavailable = new Set(result.unavailableKeys);
          queryClient.setQueryData<ContentShareRecipient[]>(recipientsKeyRef.current, (current) => current?.filter((recipient) => !unavailable.has(recipient.key)));
          setExternalError('Some chats are no longer available. Choose another.');
          AccessibilityInfo.announceForAccessibility('Some chats are no longer available. Choose another.');
        }
        setSelected(new Set(result.failedKeys.filter((key) => !result.unavailableKeys.includes(key))));
        setOutcome(result.sent > 0
          ? { kind: 'partial', sent: result.sent, failed: result.failed }
          : { kind: 'failed', failed: result.failed });
      }
    } catch {
      setOutcome({ kind: 'failed', failed: selected.size });
    } finally { actionInFlight.current = false; setSending(false); }
  }, [isOffline, note, prepared, queryClient, recipients, selected, sending]);

  const finishSuccess = useCallback(() => {
    const attempt = activePresentationAttempt.current;
    attempt?.dismissalRequested.resolve();
    if (attempt && !attempt.presented.settled) {
      attempt.presented.reject(new Error('presentation_rejected'));
    }
    generation.current += 1;
    setSelected(new Set()); setNote(''); setVisible(false); setOutcome({ kind: 'idle' });
  }, []);

  // #4265: typing updates the field at once; the (cheap, pre-indexed) filter
  // runs on the deferred value and only when the list or that value changes.
  const deferredSearch = useDeferredValue(search);
  const normalizedSearch = useMemo(() => normalizeShareSearch(deferredSearch), [deferredSearch]);
  const visibleRecipients = useMemo(() => filterShareRecipients(recipients, normalizedSearch), [normalizedSearch, recipients]);
  const listPhase = shareRecipientListPhase({
    hasData: hasRecipientData,
    totalCount: recipients.length,
    visibleCount: visibleRecipients.length,
    fetching: recipientsFetching,
    failed: recipientError,
  });
  useEffect(() => {
    if (!visible || (listPhase !== 'list' && listPhase !== 'empty')) return;
    markShareRecipientsRendered(recipientsReady ? 'network' : 'cache');
  }, [listPhase, recipientsReady, visible]);
  // #4656 — with no grapheme segmenter (Hermes without the Intl.Segmenter
  // polyfill) the note is kept as typed, the sheet says notes can't be added,
  // and sending with a note stays off. Never a silent dropped keystroke.
  const noteState = useMemo(() => {
    try { return { ...normalizeContentShareNote(note), unavailable: false }; } catch { return { note: null, graphemeCount: 0, unavailable: true }; }
  }, [note]);
  const failedCount = Object.values(deliveryState).filter((state) => state === 'failed').length;
  const sendLabel = sending ? `Sending to ${selected.size}…` : failedCount > 0 ? `Retry ${selected.size}` : `Send to ${selected.size} ${selected.size === 1 ? 'chat' : 'chats'}`;
  const factsLine = prepared && fontScale < 1.4 ? selectCompactPreviewFacts(prepared.facts, 1).join(' · ') : '';
  // #4832 C5 — Share elsewhere is usable the moment the link exists.
  const shareReady = Boolean(prepared);
  // #4832 D4 — a failure that cannot change collapses the sheet to the preview and its notice.
  const finalFailure = prepFailure !== null && !RETRYABLE_SHARE_FAILURES.has(prepFailure);
  const failureKind: ShareEntityKind | null = prepared?.kind ?? input?.kind ?? null;
  const failureCopy = prepFailure === null ? ''
    : prepFailure === 'network' && isOffline ? "You're offline. Sharing will be ready when you reconnect."
    : shareFailureCopy(prepFailure, failureKind);
  const showFooter = outcome.kind === 'success' || (!finalFailure && (selected.size > 0 || outcome.kind !== 'idle'));
  const sheetMode: 'compact' | 'final' | 'success' = outcome.kind === 'success' ? 'success' : finalFailure ? 'final' : 'compact';
  const snapPoints = useMemo(() => shareSheetSnapPoints({
    windowHeight, bottomInset: insets.bottom, fontScale, mode: sheetMode,
  }), [fontScale, insets.bottom, sheetMode, windowHeight]);
  useEffect(() => { if (selected.size > 0) setSendExpanded(true); }, [selected.size]);
  // #4832 P1/P3 — gorhom keeps the sheet where it is when only the snap points
  // change, so each state change that must MOVE the sheet changes BaseBottomSheet's
  // `restingKey` (#4473), which snaps to `initialIndex`. Choice: snap to full height
  // on the first selection (not a re-pinned footer): the sticky footer is laid out
  // at the bottom of the full-height host, and keeping the existing sticky-footer
  // host avoids gorhom dynamic sizing / a second footer path (ORCH-1138, #4456).
  // The key is undefined in the opening compact state (nothing to move, and never
  // an imperative snap during the open animation, ORCH-1064), is unique per open,
  // and is applied one frame after the snap points it depends on.
  const sheetMoveKey = sheetMode === 'success' ? 'success' : sheetMode === 'final' ? 'final' : sendExpanded ? 'send' : null;
  const sheetInitialIndex = sheetMode === 'compact' && sendExpanded ? snapPoints.length - 1 : 0;
  useEffect(() => {
    if (sheetMoveKey === null || !visible) { setRestingKey(undefined); return undefined; }
    const key = `${presentationRequestedAt.current}:${sheetMoveKey}`;
    // One frame later, so gorhom has the snap points this key's snap depends on.
    const timer = setTimeout(() => setRestingKey(key), 16);
    return () => clearTimeout(timer);
  }, [sheetMoveKey, visible]);
  const skeletonOpacity = useSkeletonPulse(visible && !prepared && prepFailure === null);
  const footerMotion = useFooterEntrance(showFooter);
  const contentOpacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    // #4832 motion — skeleton → content crossfade, 180 ms ease-out.
    if (!prepared) { contentOpacity.setValue(0); return; }
    Animated.timing(contentOpacity, { toValue: 1, duration: 180, easing: Easing.out(Easing.ease), useNativeDriver: true }).start();
  }, [contentOpacity, prepared]);
  const accent = dark ? 'rgba(255,255,255,0.96)' : colors.primary;
  const shareIcon = Platform.OS === 'android' ? 'share-social-outline' : 'share-outline';
  const showActionLabels = fontScale < 1.4;
  const fixedRows = fontScale <= SHARE_RECIPIENT_FIXED_ROW_MAX_FONT_SCALE;

  // #4832 D3 — header + summary card merge into one preview row: thumbnail,
  // kind line, title, one fact (or the failure line), close.
  const header = useMemo(() => {
    const kindLine = prepared
      ? `${shareKindLabel(prepared.kind)}${statusLabel(prepared.facts.status) ? ` · ${statusLabel(prepared.facts.status)}` : ''}`
      : input ? shareKindLabel(input.kind) : 'Mingla';
    // #4832 P3 — the opener's own title while preparing or after a failure;
    // never "Preparing share…" once the share has failed.
    const previewTitle = prepared?.title ?? input?.title ?? (prepFailure !== null ? 'Share' : 'Preparing share…');
    const thumb = !prepared && prepFailure === null
      ? <Animated.View accessibilityLabel="Preparing cover" style={[styles.posterSkeleton, { opacity: skeletonOpacity }]} />
      : prepared?.media?.posterUrl && !posterFailed
        ? <View style={styles.posterWrap}><ExpoImage source={{ uri: prepared.media.posterUrl }} style={styles.poster} cachePolicy="memory-disk" recyclingKey={prepared.shortCode} contentFit="cover" transition={0} onLoad={() => trackContentShareEvent('share_poster_result', { kind: prepared.kind, result_class: 'ready', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) })} onError={() => { setPosterFailed(true); trackContentShareEvent('share_poster_result', { kind: prepared.kind, result_class: 'failed', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) }); }} />{prepared.media.kind === 'gif' || prepared.media.kind === 'video' ? <View style={styles.mediaTag}><Text style={styles.mediaTagText}>{prepared.media.kind === 'gif' ? 'GIF' : 'Video'}</Text></View> : null}</View>
        : <View accessibilityLabel="No cover" style={styles.posterFallback}><Text style={styles.posterFallbackText}>{shareKindLabel(prepared?.kind ?? input?.kind ?? 'place').slice(0, 1)}</Text></View>;
    return <View style={styles.previewRow}>
      {thumb}
      <Animated.View style={[styles.previewCopy, prepared ? { opacity: contentOpacity } : null]}>
        <Text numberOfLines={1} style={styles.kindLine}>{kindLine}</Text>
        <Text ref={shareHeadingRef} accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail" style={styles.title}>{previewTitle}</Text>
        {!prepared && prepFailure === null ? <Animated.View style={[styles.factSkeleton, { opacity: skeletonOpacity }]} /> : factsLine ? <Text numberOfLines={1} style={styles.factLine}>{factsLine}</Text> : null}
      </Animated.View>
      <Pressable style={styles.closeTarget} hitSlop={7} accessibilityRole="button" accessibilityLabel="Close share" disabled={sending} onPress={outcome.kind === 'success' ? finishSuccess : close}><View style={styles.closeCircle}><Icon name="close" size={16} color={dark ? 'rgba(255,255,255,0.96)' : '#111827'} /></View></Pressable>
    </View>;
  }, [close, contentOpacity, dark, factsLine, finishSuccess, input, outcome.kind, posterFailed, prepFailure, prepared, sending, skeletonOpacity, styles]);

  const footer = useMemo(() => {
    if (!showFooter) return null;
    const motion = { transform: [{ translateY: footerMotion.translateY }], opacity: footerMotion.opacity };
    if (outcome.kind === 'success') {
      return <Animated.View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }, motion]}><Pressable accessibilityRole="button" onPress={finishSuccess} style={[styles.sendButton, { backgroundColor: accent }]}><Text numberOfLines={1} style={styles.sendText}>Done</Text></Pressable></Animated.View>;
    }
    const sendDisabled = !prepared || selected.size === 0 || sending || isOffline || noteState.unavailable;
    return <Animated.View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) }, motion]}>
      {isOffline ? <Text accessibilityLiveRegion="polite" style={styles.offlineCopy}>{"You're offline. Reconnect to send in Mingla."}</Text> : !noteExpanded
        ? <Pressable accessibilityRole="button" onPress={() => setNoteExpanded(true)} style={styles.noteCollapsed}><Text numberOfLines={1} style={styles.noteLabel}>Add a note (optional)</Text></Pressable>
        : <View><BottomSheetTextInput editable={!sending && Object.keys(deliveryState).length === 0} value={note} onChangeText={(value) => { try { setNote(normalizeContentShareNote(value).note ?? ''); } catch { warnShareNoteSegmenterUnavailable(); setNote(value); } }} multiline maxLength={480} placeholder="Add a note for the people you chose" placeholderTextColor="#6B7280" style={styles.note} />{noteState.unavailable ? <Text accessibilityLiveRegion="polite" style={styles.noteUnavailable}>{SHARE_NOTE_UNAVAILABLE_COPY}</Text> : null}{noteState.graphemeCount >= 100 ? <Text accessibilityLiveRegion="polite" style={styles.counter}>{noteState.graphemeCount}/120</Text> : null}</View>}
      <Pressable accessibilityRole="button" accessibilityLabel={sendLabel} disabled={sendDisabled} onPress={() => void send()} style={[styles.sendButton, { backgroundColor: accent }, sendDisabled && styles.disabled]}><Text numberOfLines={1} style={styles.sendText}>{sendLabel}</Text></Pressable>
    </Animated.View>;
  }, [accent, deliveryState, finishSuccess, footerMotion, insets.bottom, isOffline, note, noteExpanded, noteState.graphemeCount, noteState.unavailable, outcome.kind, prepared, selected.size, send, sendLabel, sending, showFooter, styles]);

  const onListHeaderLayout = useCallback((event: LayoutChangeEvent): void => {
    listHeaderHeight.current = event.nativeEvent.layout.height;
  }, []);

  // Everything between the preview row and the people list: the failure notice,
  // Share + Copy link, the name switch, and search. One memoised element.
  const listHeader = useMemo(() => {
    if (outcome.kind === 'success') {
      return <View style={styles.successState} accessibilityLiveRegion="polite"><View style={[styles.successCheck, { backgroundColor: accent }]}><Icon name="checkmark" size={30} color="#0C0E12" /></View><Text numberOfLines={1} style={styles.successTitle}>Sent to {outcome.sent} {outcome.sent === 1 ? 'chat' : 'chats'}</Text></View>;
    }
    const notice = prepFailure !== null ? <View style={styles.noticeError} accessibilityLiveRegion="polite">
      <Icon name="alert-circle-outline" size={20} color={dark ? '#FCA5A5' : '#B91C1C'} />
      <Text style={styles.noticeErrorText}>{failureCopy}</Text>
      {RETRYABLE_SHARE_FAILURES.has(prepFailure) && !(prepFailure === 'network' && isOffline) ? <Pressable accessibilityRole="button" hitSlop={4} onPress={() => input && loadShare(input, generation.current)} style={styles.pill}><Text numberOfLines={1} style={styles.pillText}>Retry share</Text></Pressable> : null}
    </View> : null;
    if (finalFailure) return <View style={styles.listHeader} onLayout={onListHeaderLayout}>{notice}</View>;
    const actionsDisabled = !shareReady || sending;
    return <View style={styles.listHeader} onLayout={onListHeaderLayout}>
      {notice}
      <View style={styles.actionRow}>
        <Pressable accessibilityRole="button" accessibilityLabel={shareWaiting ? 'Opening share' : 'Share elsewhere'} accessibilityState={{ disabled: actionsDisabled, busy: shareWaiting }} disabled={!shareReady || sending} onPress={() => void nativeShare()} style={[styles.action, actionsDisabled && styles.disabled]}>
          {shareWaiting ? <ActivityIndicator size="small" color={dark ? 'rgba(255,255,255,0.96)' : '#111827'} /> : <Icon name={shareIcon} size={20} color={dark ? 'rgba(255,255,255,0.96)' : '#111827'} />}
          {showActionLabels ? <Text numberOfLines={1} style={styles.actionText}>Share</Text> : null}
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={copied ? 'Link copied' : 'Copy link'} disabled={!prepared || sending} onPress={() => void copyLink()} style={[styles.action, (!prepared || sending) && styles.disabled]}>
          <Icon name={copied ? 'checkmark' : 'link-outline'} size={20} color={dark ? 'rgba(255,255,255,0.96)' : '#111827'} />
          {showActionLabels ? <Text numberOfLines={1} style={styles.actionText}>{copied ? 'Copied' : 'Copy link'}</Text> : null}
        </Pressable>
      </View>
      <View style={styles.nameRow}>
        <Text numberOfLines={1} style={styles.nameLabel}>Show my name when I share</Text>
        <Switch
          accessibilityLabel="Show my name on this public share"
          accessibilityHint="Off by default. Turn it on only if you want your name on this public share."
          disabled={sending}
          onValueChange={toggleSharerVisibility}
          value={showSharer}
          trackColor={{ false: dark ? '#374151' : '#D1D5DB', true: dark ? '#E5E7EB' : colors.primary }}
          thumbColor={dark && showSharer ? '#0C0E12' : undefined}
        />
      </View>
      {readiness === 'terminal' && prepared?.media ? <View style={styles.noticeError} accessibilityLiveRegion="polite">
        <Icon name="alert-circle-outline" size={20} color={dark ? '#FCA5A5' : '#B91C1C'} />
        <Text style={styles.noticeErrorText}>This share is no longer available.</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Prepare again" hitSlop={4} onPress={() => { if (input) { setPrepared(null); loadShare(input, generation.current); } }} style={styles.pill}><Text numberOfLines={1} style={styles.pillText}>Prepare again</Text></Pressable>
      </View> : null}
      {previewLagNotice ? <Text accessibilityLiveRegion="polite" style={styles.infoLine}>The preview may take a moment to appear.</Text> : null}
      {externalError ? <Text accessibilityLiveRegion="polite" style={styles.errorText}>{externalError}</Text> : null}
      <View style={styles.divider} />
      <View style={styles.sectionHeading}><Text numberOfLines={1} style={styles.sectionTitle}>Send in Mingla</Text></View>
      <View style={styles.searchWrap}><View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Icon name="search-outline" size={19} color="#6B7280" /></View><BottomSheetTextInput accessibilityLabel="Search people and chats" value={search} onChangeText={setSearch} placeholder="Search people and chats" placeholderTextColor="#6B7280" style={styles.search} /></View>
      {recipientError ? <View style={styles.noticeError}><Text style={styles.noticeErrorText}>{"Couldn't load people and chats"}</Text><Pressable accessibilityRole="button" hitSlop={4} onPress={() => loadRecipients()} style={styles.pill}><Text numberOfLines={1} style={styles.pillText}>Retry list</Text></Pressable></View> : null}
      {outcome.kind === 'partial' ? <Text accessibilityLiveRegion="polite" style={styles.resultBanner}>Sent to {outcome.sent}; {"couldn't send to"} {outcome.failed}</Text> : null}
      {outcome.kind === 'failed' ? <Text accessibilityLiveRegion="polite" style={styles.errorBanner}>{"Couldn't send yet. Nothing was duplicated."}</Text> : null}
    </View>;
  }, [accent, copied, copyLink, dark, externalError, failureCopy, finalFailure, input, isOffline, loadRecipients, loadShare, nativeShare, onListHeaderLayout, outcome, prepFailure, prepared, previewLagNotice, readiness, recipientError, search, sending, shareIcon, shareReady, shareWaiting, showActionLabels, showSharer, styles, toggleSharerVisibility]);

  const listEmpty = useMemo(() => {
    if (outcome.kind === 'success' || finalFailure) return null;
    if (listPhase === 'placeholder') return <RecipientPlaceholders styles={styles} />;
    if (listPhase === 'empty') return <View style={styles.emptyWrap}><Text style={styles.emptyTitle}>No one available in Mingla yet</Text><Text style={styles.empty}>{"Chats and accepted connections appear here. Pending requests appear after they're accepted. You can still share elsewhere."}</Text></View>;
    if (listPhase === 'no-results') return <View style={styles.noResults}><Text style={styles.empty}>No people or chats match “{search}”</Text><Pressable accessibilityRole="button" hitSlop={4} onPress={() => setSearch('')} style={styles.pill}><Text numberOfLines={1} style={styles.pillText}>Clear search</Text></Pressable></View>;
    return null;
  }, [finalFailure, listPhase, outcome.kind, search, styles]);

  const renderRecipient = useCallback<ListRenderItem<ShareRecipientRow>>(({ item }) => <RecipientRow
    recipient={item}
    active={selected.has(item.key)}
    sent={deliveryState[item.key] === 'sent'}
    sending={sending}
    fixedHeight={fixedRows}
    onToggle={toggleRecipient}
    styles={styles}
  />, [deliveryState, fixedRows, selected, sending, styles, toggleRecipient]);

  const getItemLayout = useCallback((_data: ArrayLike<ShareRecipientRow> | null | undefined, index: number) => shareRecipientItemLayout(index, listHeaderHeight.current), []);
  const listData = outcome.kind === 'success' || finalFailure || listPhase !== 'list' ? EMPTY_ROWS : visibleRecipients;

  const scrollProps = useMemo(() => ({
    data: listData,
    renderItem: renderRecipient,
    keyExtractor: shareRecipientKeyExtractor,
    getItemLayout: fixedRows ? getItemLayout : undefined,
    initialNumToRender: 12,
    maxToRenderPerBatch: 10,
    updateCellsBatchingPeriod: 32,
    windowSize: 7,
    ListHeaderComponent: listHeader,
    ListEmptyComponent: listEmpty,
    keyboardShouldPersistTaps: 'handled' as const,
    contentContainerStyle: styles.body,
    onScrollBeginDrag: beginShareSheetScroll,
    onScrollEndDrag: endShareSheetScroll,
    onMomentumScrollBegin: beginShareSheetScroll,
    onMomentumScrollEnd: endShareSheetScroll,
  }), [fixedRows, getItemLayout, listData, listEmpty, listHeader, renderRecipient, styles.body]);

  const sheet = <BaseBottomSheet accessibilityLabel={`Share ${prepared?.title ?? input?.kind ?? ''}`} visible={visible} onClose={close} onChange={handleSheetChange} onNativeShow={() => handleNativeShow(nativeCycleId)} onNativeDismiss={() => handleNativeDismiss(nativeCycleId)} theme={dark ? 'dark' : 'light'} surfaceId={SHARE_SHEET_SURFACE_ID} snapPoints={snapPoints} initialIndex={sheetInitialIndex} restingKey={restingKey} enablePanDownToClose={!sending} scrollMode="flatlist" wrapInRNModal keyboardBehavior="extend" keyboardBlurBehavior="restore" android_keyboardInputMode="adjustResize" header={header} stickyFooter={footer ?? undefined} scrollProps={scrollProps} />;

  // #4832 rework 8 (D1): the sheet's mount point follows the newest host only
  // while it has no window; a pinned host that unmounts closes the sheet.
  const nestedPlacement = placement !== ROOT_SHARE_SHEET_HOST;
  useLayoutEffect(() => {
    const nextSheet = nestedPlacement ? sheet : null;
    const current = useShareSheetHostStore.getState();
    if (current.placement !== placement || current.sheet !== nextSheet) {
      useShareSheetHostStore.setState({ placement, sheet: nextSheet });
    }
  });
  useEffect(() => {
    if (!placementGone || !visible) return;
    closeSheet();
    // The host took the sheet's window with it: that is this cycle's dismissal
    // (a no-op when the window already reported its native dismiss).
    handleNativeDismiss(nativeCycleId);
  }, [closeSheet, handleNativeDismiss, nativeCycleId, placementGone, visible]);

  return <UnifiedShareContext.Provider value={value}>
    {children}
    {nestedPlacement ? null : sheet}
  </UnifiedShareContext.Provider>;
}

/** #4656 — shown when this device cannot count a note the way the server does. */
export const SHARE_NOTE_UNAVAILABLE_COPY = "Notes can't be added on this device yet. You can still send without one.";

let shareNoteSegmenterWarned = false;
/** #4656 — one log per app session, never a silent catch. */
function warnShareNoteSegmenterUnavailable(): void {
  if (shareNoteSegmenterWarned) return;
  shareNoteSegmenterWarned = true;
  console.warn('[share-note] grapheme_segmenter_unavailable');
}

const createStyles = (dark: boolean) => {
  const sheet = dark ? '#0C0E12' : '#FFFFFF';
  const surface = dark ? '#17191F' : '#F9FAFB';
  // #4832 — dark theme uses white, never orange on black (Seth, 9 Dec 2026).
  const accent = dark ? 'rgba(255,255,255,0.96)' : colors.primary;
  const selected = dark ? 'rgba(255,255,255,0.08)' : '#FFF3E9';
  const selectedBorder = dark ? 'rgba(255,255,255,0.40)' : colors.primary;
  const border = dark ? 'rgba(255,255,255,0.12)' : '#E5E7EB';
  const primary = dark ? 'rgba(255,255,255,0.96)' : '#111827';
  const secondary = dark ? 'rgba(255,255,255,0.72)' : '#6B7280';
  const skeleton = dark ? 'rgba(255,255,255,0.07)' : '#F3F4F6';
  const error = dark ? '#FCA5A5' : '#B91C1C';
  const errorFill = dark ? '#351719' : '#FEF2F2';
  const success = dark ? '#86EFAC' : '#166534';
  return StyleSheet.create({
    previewRow:{minHeight:64,flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:16},previewCopy:{flex:1},
    kindLine:{fontSize:12,lineHeight:16,fontWeight:'600',color:secondary},title:{fontSize:16,lineHeight:21,fontWeight:'700',color:primary},factLine:{fontSize:13,lineHeight:18,fontWeight:'400',color:secondary},factSkeleton:{width:96,height:12,borderRadius:6,marginTop:5,backgroundColor:skeleton},
    closeTarget:{width:44,height:44,marginRight:-8,alignItems:'center',justifyContent:'center'},closeCircle:{width:30,height:30,borderRadius:15,backgroundColor:surface,borderWidth:1,borderColor:border,alignItems:'center',justifyContent:'center'},
    body:{paddingHorizontal:16,paddingBottom:16},listHeader:{paddingBottom:8},
    posterWrap:{width:56,height:56,position:'relative'},poster:{width:56,height:56,borderRadius:12},posterSkeleton:{width:56,height:56,borderRadius:12,backgroundColor:skeleton},mediaTag:{position:'absolute',right:4,bottom:4,borderRadius:6,backgroundColor:'#0C0E12',paddingHorizontal:5,paddingVertical:2},mediaTagText:{fontSize:9,fontWeight:'700',color:'#FFFFFF'},posterFallback:{width:56,height:56,borderRadius:12,backgroundColor:'#0C0E12',alignItems:'center',justifyContent:'center'},posterFallbackText:{fontSize:24,fontWeight:'800',color:'#FFFFFF'},
    actionRow:{marginTop:16,flexDirection:'row',gap:8},action:{flex:1,height:48,borderRadius:14,backgroundColor:surface,borderWidth:1,borderColor:border,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:8},actionText:{fontSize:16,fontWeight:'600',color:primary},disabled:{opacity:.45},
    nameRow:{minHeight:44,marginTop:8,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12},nameLabel:{flex:1,fontSize:15,fontWeight:'400',color:primary},
    divider:{height:StyleSheet.hairlineWidth,backgroundColor:border,marginTop:8,marginBottom:16,marginHorizontal:-16},
    sectionHeading:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},sectionTitle:{fontSize:15,lineHeight:20,fontWeight:'600',color:primary},
    searchWrap:{height:44,marginVertical:8,borderWidth:1,borderColor:border,borderRadius:12,paddingHorizontal:12,backgroundColor:surface,flexDirection:'row',alignItems:'center',gap:8},search:{flex:1,minHeight:42,fontSize:16,paddingHorizontal:0,color:primary,backgroundColor:'transparent'},
    noticeError:{marginTop:16,borderRadius:14,padding:12,flexDirection:'row',alignItems:'center',gap:10,backgroundColor:errorFill},noticeErrorText:{flex:1,fontSize:15,lineHeight:20,color:error},
    pill:{height:36,paddingHorizontal:14,borderRadius:18,borderWidth:1,borderColor:border,backgroundColor:sheet,alignItems:'center',justifyContent:'center'},pillText:{fontSize:14,fontWeight:'600',color:primary},
    infoLine:{marginTop:8,fontSize:13,lineHeight:18,color:secondary},errorText:{marginTop:8,fontSize:13,lineHeight:18,color:error},
    recipient:{minHeight:56,flexDirection:'row',alignItems:'center',gap:12,paddingHorizontal:8,paddingVertical:8,marginHorizontal:-8,borderRadius:12,borderWidth:1,borderColor:'transparent'},recipientFixed:{height:56,minHeight:56,paddingVertical:0},recipientSelected:{backgroundColor:selected,borderColor:selectedBorder},placeholderRow:{height:56,flexDirection:'row',alignItems:'center',gap:12},placeholderAvatar:{width:40,height:40,borderRadius:20,backgroundColor:skeleton},placeholderBar:{height:12,borderRadius:6,backgroundColor:skeleton},avatar:{width:40,height:40,borderRadius:20},avatarFallback:{width:40,height:40,borderRadius:20,backgroundColor:dark?'#342A24':'#ece4dc',alignItems:'center',justifyContent:'center'},avatarText:{fontSize:14,fontWeight:'700',color:dark?'#F7C49D':'#5f4939'},recipientCopy:{flex:1},recipientName:{fontSize:15,lineHeight:20,fontWeight:'600',color:primary},recipientMeta:{fontSize:12,lineHeight:16,fontWeight:'400',color:secondary},check:{width:24,height:24,borderRadius:12,borderWidth:1.5,borderColor:secondary,alignItems:'center',justifyContent:'center'},checkActive:{backgroundColor:accent,borderColor:accent},checkText:{fontSize:14,fontWeight:'800',color:'#0C0E12'},sentLabel:{fontSize:12,fontWeight:'700',color:success},
    noteCollapsed:{height:40,borderRadius:12,borderWidth:1,borderColor:border,justifyContent:'center',paddingHorizontal:14},noteLabel:{fontSize:15,color:secondary},note:{minHeight:64,maxHeight:96,borderWidth:1,borderColor:border,borderRadius:12,paddingHorizontal:14,paddingVertical:10,color:primary,backgroundColor:surface},counter:{alignSelf:'flex-end',fontSize:12,color:secondary,marginTop:4},noteUnavailable:{fontSize:13,lineHeight:18,color:secondary,marginTop:4},
    footer:{paddingTop:12,paddingHorizontal:16,backgroundColor:sheet,borderTopWidth:StyleSheet.hairlineWidth,borderTopColor:border,gap:8},offlineCopy:{fontSize:13,lineHeight:18,textAlign:'center',color:secondary},sendButton:{height:52,borderRadius:16,backgroundColor:accent,alignItems:'center',justifyContent:'center',paddingHorizontal:16},sendText:{fontSize:17,fontWeight:'700',color:'#0C0E12'},
    emptyWrap:{paddingVertical:8,gap:4},emptyTitle:{fontSize:15,lineHeight:20,fontWeight:'600',color:primary},empty:{flex:1,fontSize:13,lineHeight:18,fontWeight:'400',color:secondary},noResults:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},resultBanner:{marginTop:8,color:success,backgroundColor:dark?'#12321F':'#F0FDF4',padding:12,borderRadius:12},errorBanner:{marginTop:8,color:error,backgroundColor:errorFill,padding:12,borderRadius:12},
    successState:{minHeight:120,alignItems:'center',justifyContent:'center',gap:14},successCheck:{width:56,height:56,borderRadius:28,backgroundColor:accent,alignItems:'center',justifyContent:'center'},successTitle:{fontSize:20,lineHeight:26,fontWeight:'700',color:primary},
  });
};
