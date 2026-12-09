import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Dimensions, Image, Platform, Pressable, StyleSheet, Text, View, useColorScheme, useWindowDimensions } from 'react-native';
import type { ShareEntityKind } from '@mingla/sharing';
import type { BusinessShareFailureReason, PreparedBusinessShare } from '../../services/contentShareAdapter';
import { copyPublicUrl, sharePublicUrl } from '../../utils/sharePublicUrl';
import { Sheet } from './Sheet';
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
/** The link-only fallback is offered only for an outage or an unexplained failure. */
const LINK_FALLBACK_FAILURES = new Set<ShareFailureReason>(['unavailable', 'unknown']);

function canWebShare(): boolean {
  return Platform.OS !== 'web' || typeof (globalThis as { navigator?: { share?: unknown } }).navigator?.share === 'function';
}

export const ShareModal: React.FC<ShareModalProps> = ({ visible, onClose, url, title, description, contentKind }) => {
  const dark = useColorScheme() === 'dark';
  const { fontScale } = useWindowDimensions();
  const isOnline = useShareNetworkState();
  const styles = useMemo(() => createStyles(dark), [dark]);
  const generation = useRef(0);
  const posterStartedAt = useRef(0);
  const busyRef = useRef(false);
  const shareFlightRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const dialogRef = useRef<View | null>(null);
  const [prepared, setPrepared] = useState<PreparedBusinessShare | null>(null);
  const [fallback, setFallback] = useState<{ title: string; url: string; description?: string } | null>(null);
  const [previewCopy, setPreviewCopy] = useState({ facts: '', kind: '', status: '' });
  // #2589 — WHY it failed, not just THAT it failed. `null` = no failure.
  const [failure, setFailure] = useState<BusinessShareFailureReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const onlineRef = useRef(isOnline);
  const [readiness, setReadiness] = useState<'idle' | 'pending' | 'retrying' | 'ready' | 'waiting' | 'transient' | 'terminal' | 'offline'>('idle');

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
        if (generation.current === token) {
          setFailure(null);
          setFallback(null);
          setPrepared(value);
          setPreviewCopy({
            facts: selectCompactPreviewFacts(value.facts, 2).join(' · '),
            kind: shareKindLabel(value.facts.kind),
            status: statusLabel(value.facts.status),
          });
          trackBusinessShareEvent('share_link_ready', { kind: contentKind, result_class: 'ready', duration_ms: Date.now() - startedAt });
        }
      })
      .catch((error: unknown) => {
        const reason = shareFailureReasonOf(error);
        if (generation.current === token) {
          setFailure(reason);
          if (LINK_FALLBACK_FAILURES.has(reason)) {
            void import('../../utils/canonicalShareFallback').then(({ canonicalShareFallback }) => {
              if (generation.current === token) setFallback(canonicalShareFallback({ title, url, description }));
            }).catch(() => undefined);
          } else {
            setFallback(null);
          }
        }
        trackBusinessShareEvent('share_failure', { kind: contentKind, failure_type: 'prepare', failure_reason: reason, result_class: 'failed', duration_ms: Date.now() - startedAt });
      });
  }, [contentKind, description, title, url]);

  useEffect(() => {
    if (!visible) return;
    generation.current += 1;
    setPrepared(null); setFallback(null); setPreviewCopy({ facts: '', kind: '', status: '' }); setFailure(null); setBusy(false); setCopied(false); setShowQr(false);
    setPosterFailed(false); setActionError(null); setContentHeight(0); setReadiness('idle');
    trackBusinessShareEvent('share_sheet_opened', { kind: contentKind, result: 'committed' });
    prepare();
  }, [prepare, visible]);

  useEffect(() => { busyRef.current = busy; }, [busy]);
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
  }, [isOnline, prepared?.media, readiness]);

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

  const share = async (): Promise<void> => {
    if (!shareTarget || busy || !shareReady) return;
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
    try { await copyPublicUrl(shareTarget.url); setCopied(true); AccessibilityInfo.announceForAccessibility('Link copied'); setTimeout(() => setCopied(false), 1200); }
    catch { setActionError("Couldn't copy the link. Please try again."); }
    finally { setBusy(false); }
  };

  const facts = previewCopy.facts;
  const status = previewCopy.status;
  const shareTarget = prepared
    ? { title: prepared.title, url: prepared.url, description: prepared.shareMessage }
    : fallback;
  const shareReady = Boolean(shareTarget && (fallback || prepared?.media === null || readiness === 'ready'));
  const readinessCopy = readiness === 'pending' ? 'Preparing preview…' : readiness === 'retrying' ? 'Checking preview…'
    : readiness === 'waiting' ? 'Preview is still preparing.'
    : readiness === 'offline' ? 'Connect to finish preparing the preview.' : readiness === 'terminal' ? 'This share is no longer available.'
    : readiness === 'transient' ? "Couldn't prepare the preview." : '';
  const shareHeading = shareTarget && fontScale < 1.4 ? `Share ${shareTarget.title}` : 'Share';
  const panelBackground = dark ? materials.sheet.solidFill : color.paper;
  const fittedHeight = contentHeight > 0
    ? Math.min(contentHeight + 40, Dimensions.get('window').height * 0.9)
    : 0.55;
  return <Sheet visible={visible} onClose={busy ? () => undefined : onClose} snapPoint={fittedHeight} panelBackground={panelBackground}>
    <View ref={dialogRef} role={Platform.OS === 'web' ? 'dialog' : undefined} aria-modal={Platform.OS === 'web' ? true : undefined} accessibilityViewIsModal style={styles.container} accessibilityLabel={`Share ${title}`} onLayout={(event) => setContentHeight(Math.ceil(event.nativeEvent.layout.height))}>
      <View style={styles.header}><Text numberOfLines={1} ellipsizeMode="tail" style={styles.heading}>{shareHeading}</Text><Pressable accessibilityRole="button" accessibilityLabel="Close share" onPress={onClose} disabled={busy} style={styles.closeTarget}><Text style={styles.close}>×</Text></Pressable></View>
      <View style={styles.summary}>
        {!prepared && failure === null ? <View accessibilityLabel="Preparing cover" style={styles.posterSkeleton} /> : prepared?.media?.posterUrl && !posterFailed ? <View style={styles.posterWrap}><Image source={{ uri: prepared.media.posterUrl }} style={styles.poster} onLoad={() => trackBusinessShareEvent('share_poster_result', { kind: contentKind, result_class: 'ready', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) })} onError={() => { setPosterFailed(true); trackBusinessShareEvent('share_poster_result', { kind: contentKind, result_class: 'failed', duration_ms: Math.max(0, Date.now() - posterStartedAt.current) }); }} />{prepared.media.kind === 'gif' || prepared.media.kind === 'video' ? <View style={styles.tag}><Text style={styles.tagText}>{prepared.media.kind === 'gif' ? 'GIF' : 'Video'}</Text></View> : null}</View> : <View accessibilityLabel="No cover" style={styles.noCover}><Text style={styles.noCoverText}>{previewCopy.kind.slice(0, 1) || title.slice(0, 1) || 'M'}</Text></View>}
        <View style={styles.copy}><Text numberOfLines={1} style={styles.meta}>{prepared ? `${previewCopy.kind}${status ? ` · ${status}` : ''}` : fallback ? 'Link ready' : 'Preparing'}</Text><Text numberOfLines={2} style={styles.title}>{shareTarget?.title ?? 'Preparing share…'}</Text>{facts ? <Text numberOfLines={2} style={styles.facts}>{facts}</Text> : null}</View>
      </View>
      {failure !== null ? <View style={styles.errorRow} accessibilityLiveRegion="polite"><Text style={styles.error}>{fallback ? 'Preview unavailable. You can still share this link.' : shareFailureCopy(failure, contentKind)}</Text>{RETRYABLE_SHARE_FAILURES.has(failure) ? <Pressable accessibilityRole="button" onPress={prepare}><Text style={styles.retry}>Retry preview</Text></Pressable> : null}</View> : null}
      {fontScale < 1.4 ? <Text style={styles.section}>Share elsewhere</Text> : null}
      <View style={styles.actions}>
        {canWebShare() ? <Pressable accessibilityRole="button" accessibilityLabel="Share elsewhere" accessibilityHint={!shareReady && prepared?.media ? 'Preview is preparing. Copy link is available.' : undefined} disabled={!shareReady || busy} onPress={() => void share()} style={[styles.shareButton, (!shareReady || busy) && styles.disabled]}>{busy ? <ActivityIndicator color={dark ? color.text1 : color.ink} /> : <Text style={styles.buttonText}>Share</Text>}</Pressable> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={copied ? 'Link copied' : 'Copy link'} disabled={!shareTarget || busy} onPress={() => void copy()} style={[styles.iconButton, (!shareTarget || busy) && styles.disabled]}><Text style={styles.buttonText}>{copied ? '✓' : '⧉'}</Text></Pressable>
        {Platform.OS === 'web' ? <Pressable accessibilityRole="button" accessibilityLabel={showQr ? 'Hide QR' : 'Show QR'} disabled={!shareTarget} onPress={() => setShowQr((value) => !value)} style={[styles.iconButton, !shareTarget && styles.disabled]}><Text style={styles.buttonText}>QR</Text></Pressable> : null}
      </View>
      {prepared?.media && readiness !== 'ready' && readiness !== 'idle' ? <View style={styles.readinessRow} accessibilityLiveRegion="polite"><View style={styles.readinessStatus}>{readiness === 'pending' || readiness === 'retrying' ? <ActivityIndicator size="small" color={color.accentText} /> : null}<Text style={[styles.readinessText, (readiness === 'terminal' || readiness === 'transient') && styles.readinessError]}>{readinessCopy}</Text></View>{readiness === 'offline' || readiness === 'waiting' || readiness === 'terminal' || readiness === 'transient' ? <Pressable accessibilityRole="button" accessibilityLabel={readiness === 'terminal' ? 'Prepare again' : 'Retry preview'} disabled={readiness === 'offline' && !isOnline} onPress={() => { if (readiness === 'terminal') { setPrepared(null); prepare(); } else verifyReadiness(true); }} style={styles.readinessRetry}><Text style={styles.retry}>{readiness === 'terminal' ? 'Prepare again' : 'Retry'}</Text></Pressable> : null}</View> : null}
      {actionError ? <Text accessibilityLiveRegion="polite" style={styles.error}>{actionError}</Text> : null}
      {Platform.OS === 'web' && showQr && shareTarget ? <View style={styles.qr}><Suspense fallback={<ActivityIndicator />}><QRCode value={shareTarget.url} size={160} /></Suspense><Text style={styles.qrLabel}>Scan to open</Text></View> : null}
    </View>
  </Sheet>;
};

const createStyles = (dark: boolean) => {
  const surface = dark ? color.card : color.paperEnd;
  const border = dark ? color.lineStrong : color.lineOnPaper;
  const primary = dark ? color.text1 : color.ink;
  const secondary = dark ? color.text2 : color.onPaper.text2;
  const error = dark ? color.errorText : color.onPaper.danger;
  const retry = dark ? color.accentText : color.onPaper.accent;
  return StyleSheet.create({
    container:{width:'100%',maxWidth:480,alignSelf:'center',paddingHorizontal:16,paddingBottom:20,gap:20},header:{minHeight:60,alignItems:'center',justifyContent:'center',paddingHorizontal:60,position:'relative'},heading:{width:'100%',fontSize:18,lineHeight:28,fontWeight:'700',color:primary,textAlign:'center'},closeTarget:{position:'absolute',right:-13,width:44,height:44,alignItems:'center',justifyContent:'center'},close:{fontSize:30,color:primary},summary:{minHeight:92,borderRadius:16,borderWidth:1,borderColor:border,backgroundColor:surface,padding:10,flexDirection:'row',alignItems:'center',gap:12},posterWrap:{width:64,height:72,position:'relative'},poster:{width:64,height:72,borderRadius:12},posterSkeleton:{width:64,height:72,borderRadius:12,backgroundColor:dark?color.card3:color.paperEnd},noCover:{width:64,height:72,borderRadius:12,backgroundColor:color.canvas,alignItems:'center',justifyContent:'center'},noCoverText:{fontSize:28,fontWeight:'800',color:color.text1},tag:{position:'absolute',right:4,bottom:4,backgroundColor:color.canvas,borderRadius:6,paddingHorizontal:5,paddingVertical:2},tagText:{fontSize:9,fontWeight:'700',color:color.textStrong},copy:{flex:1},meta:{fontSize:12,lineHeight:16,fontWeight:'700',color:secondary},title:{fontSize:17,lineHeight:22,fontWeight:'700',color:primary,marginTop:2},facts:{fontSize:13,lineHeight:18,color:secondary,marginTop:3},section:{fontSize:16,lineHeight:24,fontWeight:'600',color:primary},actions:{height:52,flexDirection:'row',gap:8},shareButton:{flex:1,height:52,borderRadius:16,borderWidth:1,borderColor:border,backgroundColor:surface,alignItems:'center',justifyContent:'center'},iconButton:{width:52,height:52,borderRadius:16,borderWidth:1,borderColor:border,backgroundColor:surface,alignItems:'center',justifyContent:'center'},buttonText:{fontSize:16,fontWeight:'700',color:primary},disabled:{opacity:.45},readinessRow:{minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},readinessStatus:{flex:1,flexDirection:'row',alignItems:'center',gap:8},readinessText:{flex:1,fontSize:13,lineHeight:18,fontWeight:'500',color:secondary},readinessError:{color:error},readinessRetry:{minWidth:44,minHeight:44,alignItems:'center',justifyContent:'center'},errorRow:{minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},error:{color:error},retry:{color:retry,fontWeight:'700'},qr:{alignItems:'center',gap:8,padding:12,backgroundColor:color.paper,borderRadius:16},qrLabel:{fontSize:13,color:color.ink},
  });
};
