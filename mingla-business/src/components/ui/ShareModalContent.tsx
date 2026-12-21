import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Image, Platform, Pressable, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import type { ShareEntityKind } from '@mingla/sharing';
import type { BusinessShareFailureReason, PreparedBusinessShare } from '../../services/contentShareAdapter';
import { copyPublicUrl, sharePublicUrl } from '../../utils/sharePublicUrl';
import { canonicalShareFallback } from '../../utils/canonicalShareFallback';
import { recallPreparedShare, rememberPreparedShare } from './shareSessionCache';
import { useShareNetworkState } from './useShareNetworkState';

import { color, materials } from "../../constants/designSystem";
const QRCode = React.lazy(() => import('react-native-qrcode-svg'));

function trackBusinessShareEvent(event: Parameters<typeof import('../../services/contentShareAdapter').trackBusinessShareEvent>[0], properties: Record<string, string | number | boolean>): void {
  void import('../../services/contentShareAdapter')
    .then(({ trackBusinessShareEvent: track }) => track(event, properties))
    .catch(() => undefined);
}

export interface ShareModalProps {
  visible: boolean;
  onClose: () => void;
  url: string;
  title: string;
  description?: string;
  contentKind: ShareEntityKind;
  preloadContent?: boolean;
}

/**
 * #4969 — the body of the share sheet. The Sheet (the one native window) belongs
 * to the eager shell in `ShareModal.tsx`, which suspends THIS component inside
 * itself, so loading this chunk never swaps one window for another.
 */
export interface ShareBodyProps extends Omit<ShareModalProps, 'preloadContent'> {
  /** The shell blocks closing the sheet while a native share is in flight. */
  onBusyChange?: (busy: boolean) => void;
  /** The shell grows the sheet while the QR is open: its only height change. */
  onQrOpenChange?: (open: boolean) => void;
}

type ShareFailureReason = BusinessShareFailureReason;

/**
 * #2589 / #4832 — one string per cause. The block between the markers is
 * byte-mirrored from `app-mobile/src/components/share/UnifiedShareProvider.tsx`
 * (a test compares them): the two sheets are a mirrored pair. A failure that
 * cannot change on a second attempt offers no Retry and no link fallback.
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

/** #4832 B3 — the sheet never waits on "Preparing share…" for longer than this. */
const SHARE_PREPARE_TIMEOUT_MS = 8000;

function canWebShare(): boolean {
  return Platform.OS !== 'web' || typeof (globalThis as { navigator?: { share?: unknown } }).navigator?.share === 'function';
}

/** A full-link share is honest for these; the rest are refusals (not public, signed out, throttled). */
const FULL_LINK_FAILURES = new Set<ShareFailureReason>(['unavailable', 'unknown', 'timeout', 'network']);

function displayLink(link: string): string {
  return link.replace(/^https?:\/\//, '');
}

function sentenceNoun(kind: ShareEntityKind): string {
  const noun = SHARE_FAILURE_NOUN[kind];
  return noun.charAt(0).toUpperCase() + noun.slice(1);
}

const EMPTY_PREVIEW = { facts: '', kind: '', status: '' };

export const ShareBody: React.FC<ShareBodyProps> = ({ visible, onClose, url, title, description, contentKind, onBusyChange, onQrOpenChange }) => {
  const dark = useColorScheme() === 'dark';
  const isOnline = useShareNetworkState();
  const styles = useMemo(() => createStyles(dark), [dark]);
  const generation = useRef(0);
  const posterStartedAt = useRef(0);
  const busyRef = useRef(false);
  const shareFlightRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const dialogRef = useRef<View | null>(null);
  // #4969 — what this session already prepared for this item shows on the first frame.
  const [prepared, setPrepared] = useState<PreparedBusinessShare | null>(() => recallPreparedShare(contentKind, url)?.prepared ?? null);
  const [previewCopy, setPreviewCopy] = useState(() => recallPreparedShare(contentKind, url)?.preview ?? EMPTY_PREVIEW);
  // #2589 — WHY it failed, not just THAT it failed. `null` = no failure.
  const [failure, setFailure] = useState<BusinessShareFailureReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const onlineRef = useRef(isOnline);
  const [readiness, setReadiness] = useState<'idle' | 'pending' | 'retrying' | 'ready' | 'waiting' | 'transient' | 'terminal' | 'offline'>('idle');
  // Frame one: the link this screen already has. Copy and Share work at once.
  const fullLink = useMemo(() => canonicalShareFallback({ title, url, description }), [description, title, url]);

  const prepare = useCallback(() => {
    const token = generation.current;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('share_create_failed:timeout'), { reason: 'timeout' })), SHARE_PREPARE_TIMEOUT_MS);
    });
    void Promise.race([
      import('../../services/contentShareAdapter')
        .then(({ prepareBusinessContentShare }) => prepareBusinessContentShare(url, 'generic', contentKind)),
      timeout,
    ])
      .finally(() => { if (timer !== null) clearTimeout(timer); })
      .then(async (value) => {
        const { selectCompactPreviewFacts, shareKindLabel, statusLabel } = await import('../../services/contentShareAdapter');
        const preview = {
          facts: selectCompactPreviewFacts(value.facts, 2).join(' · '),
          kind: shareKindLabel(value.facts.kind),
          status: statusLabel(value.facts.status),
        };
        // A prepared share is remembered even if this open was closed meanwhile; only a success is stored.
        rememberPreparedShare(contentKind, url, { prepared: value, preview, preparedAt: Date.now() });
        if (generation.current === token) {
          setFailure(null);
          setPrepared(value);
          setPreviewCopy(preview);
          trackBusinessShareEvent('share_link_ready', { kind: contentKind, result_class: 'ready', duration_ms: Date.now() - startedAt });
        }
      })
      .catch((error: unknown) => {
        const reason = shareFailureReasonOf(error);
        if (generation.current === token) setFailure(reason);
        trackBusinessShareEvent('share_failure', { kind: contentKind, failure_type: 'prepare', failure_reason: reason, result_class: 'failed', duration_ms: Date.now() - startedAt });
      });
  }, [contentKind, url]);

  useEffect(() => {
    if (!visible) return;
    generation.current += 1;
    const cached = recallPreparedShare(contentKind, url);
    setPrepared(cached?.prepared ?? null); setPreviewCopy(cached?.preview ?? EMPTY_PREVIEW); setFailure(null); setBusy(false); setCopied(false); setShowQr(false);
    setPosterFailed(false); setActionError(null); setReadiness('idle');
    trackBusinessShareEvent('share_sheet_opened', { kind: contentKind, result: 'committed' });
    if (cached === null) prepare();
  }, [contentKind, prepare, url, visible]);

  useEffect(() => { busyRef.current = busy; onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => {
    onQrOpenChange?.(showQr);
    return () => { if (showQr) onQrOpenChange?.(false); };
  }, [onQrOpenChange, showQr]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { posterStartedAt.current = prepared?.media?.posterUrl ? Date.now() : 0; }, [prepared?.media?.posterUrl]);

  const verifyReadiness = useCallback((retrying = false): void => {
    if (!prepared?.media) { setReadiness('ready'); return; }
    if (!onlineRef.current) { setReadiness('offline'); return; }
    const token = generation.current;
    setReadiness(retrying ? 'retrying' : 'pending');
    void import('../../services/contentShareAdapter').then(({ adoptBusinessShareVersion, checkContentShareReadinessDetailed }) => checkContentShareReadinessDetailed(prepared.shortCode, prepared.version).then((result) => {
      if (generation.current !== token || !(Platform.OS === 'web' || AppState.currentState === 'active')) return;
      // #2589 — the share page re-derives on read, so it can legitimately have
      // moved past the version create handed us. That is ready, not broken, and
      // the prepared share follows the server's version rather than pinning a
      // number the page has left behind. The adoption belongs to the adapter:
      // this sheet previews the COVER, never the generated portrait card.
      const served = result.version;
      if (result.state === 'ready' && served !== null) {
        setPrepared((current) => (current && current.shortCode === prepared.shortCode
          ? adoptBusinessShareVersion(current, served)
          : current));
      }
      setReadiness(result.state);
    })).catch(() => { if (generation.current === token) setReadiness('transient'); });
  }, [prepared]);

  useEffect(() => { if (prepared) verifyReadiness(false); }, [prepared, verifyReadiness]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active' && prepared?.media) verifyReadiness(true); });
    return () => subscription.remove();
  }, [prepared?.media, verifyReadiness]);
  useEffect(() => {
    onlineRef.current = isOnline;
    if (!isOnline && prepared?.media && readiness !== 'ready') setReadiness('offline');
    // Back online after an 'offline' verdict: re-check now (verifyReadiness leaves 'offline' at once, so no loop).
    else if (isOnline && prepared?.media && readiness === 'offline') verifyReadiness(true);
  }, [isOnline, prepared?.media, readiness, verifyReadiness]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !visible) return;
    type WebFocusTarget = { focus?: () => void };
    type WebDialog = WebFocusTarget & {
      contains?: (target: unknown) => boolean;
      querySelectorAll?: (selector: string) => ArrayLike<WebFocusTarget>;
    };
    const documentValue = (globalThis as { document?: {
      activeElement?: WebFocusTarget;
      addEventListener: (type: string, listener: (event: KeyboardEvent) => void) => void;
      removeEventListener: (type: string, listener: (event: KeyboardEvent) => void) => void;
    } }).document;
    if (!documentValue) return;
    const invokingControl = documentValue.activeElement;
    const selector = 'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = (): WebFocusTarget[] => Array.from((dialogRef.current as unknown as WebDialog | null)?.querySelectorAll?.(selector) ?? []);
    const focusTimer = setTimeout(() => focusables()[0]?.focus?.(), 0);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busyRef.current) { event.preventDefault(); onCloseRef.current(); return; }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) { event.preventDefault(); return; }
      const active = documentValue.activeElement;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (active === first || !(dialogRef.current as unknown as WebDialog | null)?.contains?.(active))) {
        event.preventDefault(); last.focus?.();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault(); first.focus?.();
      }
    };
    documentValue.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      documentValue.removeEventListener('keydown', onKeyDown);
      invokingControl?.focus?.();
    };
  }, [visible]);

  // The short link when it is ready, else the link the screen already has; nothing
  // only when the server refused the share outright (not public, signed out, throttled).
  const refused = failure !== null && !FULL_LINK_FAILURES.has(failure);
  const shareTarget = prepared
    ? { title: prepared.title, url: prepared.url, description: prepared.shareMessage }
    : refused ? null : fullLink;

  const share = async (): Promise<void> => {
    if (!shareTarget || busy) return;
    if (shareFlightRef.current) return;
    shareFlightRef.current = true;
    busyRef.current = true;
    setActionError(null); setBusy(true);
    try {
      await sharePublicUrl(shareTarget);
      trackBusinessShareEvent('share_sheet_returned', { kind: contentKind, result: 'returned' });
    }
    catch {
      setActionError("Couldn't open sharing. Please try again.");
      trackBusinessShareEvent('share_failure', { kind: contentKind, failure_type: 'native_share' });
    }
    finally { shareFlightRef.current = false; busyRef.current = false; setBusy(false); }
  };
  const copy = async (): Promise<void> => {
    if (!shareTarget || busy) return;
    setActionError(null); setBusy(true);
    try { await copyPublicUrl(shareTarget.url); setCopied(true); AccessibilityInfo.announceForAccessibility('Link copied'); setTimeout(() => setCopied(false), 1600); }
    catch { setActionError("Couldn't copy the link. Please try again."); }
    finally { setBusy(false); }
  };

  const status = previewCopy.status;
  const metaLine = `${previewCopy.kind || sentenceNoun(contentKind)}${status ? ` · ${status}` : ''}`;
  const posterShown = Boolean(prepared?.media?.posterUrl) && !posterFailed && (Platform.OS !== 'web' || readiness === 'ready' || prepared?.media === null);
  const readinessCopy = readiness === 'pending' ? 'Checking the preview…' : readiness === 'retrying' ? 'Checking the preview…'
    : readiness === 'waiting' ? 'Preview is still preparing.'
    : readiness === 'offline' ? 'Connect to finish preparing the preview.' : readiness === 'terminal' ? 'This share is no longer available.'
    : readiness === 'transient' ? "Couldn't prepare the preview." : '';
  // One reserved status line: nothing below ever adds a row, so the sheet never changes height.
  let statusText = '';
  let statusBusy = false;
  let statusError = false;
  let statusRetry: (() => void) | null = null;
  let statusRetryLabel = 'Retry';
  if (actionError) { statusText = actionError; statusError = true; }
  else if (failure !== null) {
    statusError = refused;
    statusText = refused ? shareFailureCopy(failure, contentKind) : "Couldn't make a short link. Sharing the full link.";
    if (RETRYABLE_SHARE_FAILURES.has(failure)) { statusRetry = () => { setFailure(null); prepare(); }; statusRetryLabel = 'Try again'; }
  }
  else if (!prepared && !isOnline) statusText = 'Offline: sharing the full link';
  else if (!prepared) { statusText = 'Making a short link…'; statusBusy = true; }
  else if (prepared.media && readiness !== 'ready' && readiness !== 'idle') {
    statusText = readinessCopy;
    statusBusy = readiness === 'pending' || readiness === 'retrying';
    statusError = readiness === 'terminal' || readiness === 'transient';
    if (readiness === 'offline' && isOnline) statusRetry = () => verifyReadiness(true);
    else if (readiness === 'waiting' || readiness === 'transient') statusRetry = () => verifyReadiness(true);
    else if (readiness === 'terminal') { statusRetry = () => { setPrepared(null); prepare(); }; statusRetryLabel = 'Prepare again'; }
  }
  else statusText = 'Short link ready';

  const actionsOff = !shareTarget || busy;
  return <View ref={dialogRef} role={Platform.OS === 'web' ? 'dialog' : undefined} aria-modal={Platform.OS === 'web' ? true : undefined} accessibilityViewIsModal style={styles.container} accessibilityLabel={`Share ${title}`}>
    <View style={styles.header}>
      {posterShown && prepared?.media?.posterUrl
        ? <Image source={{ uri: prepared.media.posterUrl }} style={styles.poster} onLoad={() => trackBusinessShareEvent('share_poster_result', { kind: contentKind, result_class: 'ready', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) })} onError={() => { setPosterFailed(true); trackBusinessShareEvent('share_poster_result', { kind: contentKind, result_class: 'failed', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) }); }} />
        : !prepared && failure === null ? <View accessibilityLabel="Preparing cover" style={styles.posterSkeleton} />
        : <View accessibilityLabel="No cover" style={styles.noCover}><Text style={styles.noCoverText}>{(previewCopy.kind || title).slice(0, 1) || 'M'}</Text></View>}
      <View style={styles.headCopy}><Text numberOfLines={1} ellipsizeMode="tail" style={styles.title}>{title}</Text><Text numberOfLines={1} style={styles.meta}>{metaLine}</Text></View>
      <Pressable accessibilityRole="button" accessibilityLabel="Close share" onPress={onClose} disabled={busy} style={styles.closeTarget}><Text style={styles.close}>×</Text></Pressable>
    </View>
    <View style={styles.linkRow}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={styles.link} accessibilityLabel={`Event link, ${shareTarget ? displayLink(shareTarget.url) : 'not available'}`}>{shareTarget ? displayLink(shareTarget.url) : 'No link to share'}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={copied ? 'Link copied' : 'Copy link'} disabled={actionsOff} onPress={() => void copy()} style={[styles.copyButton, actionsOff && styles.disabled]}><Text style={styles.copyText}>{copied ? 'Copied ✓' : 'Copy'}</Text></Pressable>
    </View>
    <View style={styles.actions}>
      {canWebShare() ? <Pressable accessibilityRole="button" accessibilityLabel="Share elsewhere" disabled={actionsOff} onPress={() => void share()} style={[styles.shareButton, actionsOff && styles.disabled]}>{busy ? <ActivityIndicator color={color.ink} /> : <Text style={styles.shareText}>Share</Text>}</Pressable> : null}
      <Pressable accessibilityRole="button" accessibilityLabel={showQr ? 'Hide QR' : 'Show QR'} accessibilityState={{ expanded: showQr }} disabled={!shareTarget} onPress={() => setShowQr((value) => !value)} style={[styles.qrButton, !shareTarget && styles.disabled]}><Text style={styles.qrText}>{showQr ? 'Hide QR' : 'Show QR'}</Text></Pressable>
    </View>
    <View style={styles.status} accessibilityLiveRegion="polite">
      {statusBusy ? <ActivityIndicator size="small" color={color.accentText} /> : null}
      <Text numberOfLines={1} style={[styles.statusText, statusError && styles.statusError]}>{statusText}</Text>
      {statusRetry ? <Pressable accessibilityRole="button" accessibilityLabel={statusRetryLabel} onPress={statusRetry} style={styles.statusRetry}><Text style={styles.retry}>{statusRetryLabel}</Text></Pressable> : null}
    </View>
    {showQr && shareTarget ? <View style={styles.qr} accessibilityLabel={`QR code for ${title}`}><Suspense fallback={<ActivityIndicator />}><QRCode value={shareTarget.url} size={180} /></Suspense></View> : null}
  </View>;
};

const createStyles = (dark: boolean) => {
  const surface = dark ? materials.control.solidFill : color.paperEnd;
  const border = dark ? color.lineStrong : color.lineOnPaper;
  const primary = dark ? color.text1 : color.ink;
  const secondary = dark ? color.text2 : color.onPaper.text2;
  const tertiary = dark ? color.text3 : color.onPaper.text2;
  const error = dark ? color.errorText : color.onPaper.danger;
  const retry = dark ? color.accentText : color.onPaper.accent;
  return StyleSheet.create({
    container: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 20, gap: 12 },
    header: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
    poster: { width: 40, height: 48, borderRadius: 8 },
    posterSkeleton: { width: 40, height: 48, borderRadius: 8, backgroundColor: dark ? color.card3 : color.paperEnd },
    noCover: { width: 40, height: 48, borderRadius: 8, backgroundColor: color.canvas, alignItems: 'center', justifyContent: 'center' },
    noCoverText: { fontSize: 18, fontWeight: '800', color: color.text1 },
    headCopy: { flex: 1, justifyContent: 'center' },
    title: { fontSize: 17, lineHeight: 22, fontWeight: '600', color: primary },
    meta: { fontSize: 13, lineHeight: 18, color: tertiary },
    closeTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
    close: { fontSize: 30, color: primary },
    linkRow: { height: 48, borderRadius: 14, borderWidth: 1, borderColor: border, backgroundColor: surface, flexDirection: 'row', alignItems: 'center', paddingLeft: 14, paddingRight: 6, gap: 8 },
    link: { flex: 1, fontSize: 15, lineHeight: 20, color: secondary },
    copyButton: { minWidth: 84, height: 36, borderRadius: 10, backgroundColor: dark ? color.paper : color.ink, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
    copyText: { fontSize: 14, fontWeight: '700', color: dark ? color.ink : color.paper },
    actions: { height: 48, flexDirection: 'row', gap: 8 },
    shareButton: { flex: 1, height: 48, borderRadius: 14, backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center' },
    shareText: { fontSize: 16, fontWeight: '700', color: color.ink },
    qrButton: { flex: 1, height: 48, borderRadius: 14, borderWidth: 1, borderColor: border, backgroundColor: surface, alignItems: 'center', justifyContent: 'center' },
    qrText: { fontSize: 16, fontWeight: '600', color: primary },
    disabled: { opacity: 0.45 },
    status: { height: 20, flexDirection: 'row', alignItems: 'center', gap: 8 },
    statusText: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: tertiary },
    statusError: { color: error },
    statusRetry: { minHeight: 20, justifyContent: 'center' },
    retry: { fontSize: 13, color: retry, fontWeight: '700' },
    qr: { alignSelf: 'center', alignItems: 'center', padding: 12, backgroundColor: color.paper, borderRadius: 16 },
  });
};
