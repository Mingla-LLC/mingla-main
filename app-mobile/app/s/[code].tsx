import AsyncStorage from '@react-native-async-storage/async-storage';

// #2211 — the consumer app's Dynamic Type ceiling. It has no shared CTA
// primitive, so every capped label imports this directly.
import { BUTTON_MAX_FONT_SCALE } from '../../src/constants/dynamicType';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { buildSharePortraitUrl, cleanHttpsUrl, isShortShareCode, selectPreviewFacts } from '@mingla/sharing';
import {
  ContentShareReadError,
  readContentShare,
  type ContentShareRead,
} from '../../src/services/contentShareService';
import { mixpanelService } from '../../src/services/mixpanelService';
import { logAppsFlyerEvent } from '../../src/services/appsFlyerService';
import { persistContentShareAttribution } from '../../src/services/contentShareAttribution';
import { resolveExplorerContentShareDestination } from '../../src/services/publicParityNativeAdapter';
// #4261: a website action opens in Mingla's in-app browser; a phone number goes
// to the phone. Both through the one helper.
import { useOpenInMingla } from '../../src/components/InAppBrowserProvider';
import { supabase } from '../../src/services/supabase';
import { openSharedCardArrival } from '../../src/store/sharedCardArrivalStore';
import { useAppStore } from '../../src/store/appStore';
import { readMyProfile } from '../../src/services/profileAccessService';
// #4814: one owner for the saved-link key (the sign-out sweep's module).
import { DEFERRED_DEEPLINK_KEY } from '../../src/utils/authCleanup';


/**
 * #4814 — a place or curated share opens on the deck. Signed in and onboarded,
 * hand the arrival to the shell. Signed out, or signed in but not yet through
 * onboarding (rework P2-2), save `/s/<code>?resume=1` so it survives a restart
 * and opens with the arrival toast once onboarding is done. Either way leave
 * this route for `/`. Auth is settled with getSession(): the zustand user can
 * still be null on a cold start.
 */
export async function handOffDeckShare(
  share: ContentShareRead,
  resume: boolean,
  leave: () => void,
): Promise<void> {
  const kind = share.facts.kind === 'curated' ? 'curated' : 'place';
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user?.id ?? null;
  if (userId === null || !(await hasCompletedOnboarding(userId))) {
    await AsyncStorage.setItem(DEFERRED_DEEPLINK_KEY, JSON.stringify({
      url: `/s/${share.shortCode}?resume=1`,
      ts: Date.now(),
      router: true,
    }));
    leave();
    return;
  }
  openSharedCardArrival({
    code: share.shortCode,
    kind,
    sharedBy: share.sharedBy,
    arrival: resume ? 'resume' : 'direct',
  });
  leave();
}

/**
 * #4814 rework (P2-2): the loaded profile when it belongs to this user,
 * otherwise one read of it. A failed read counts as "not yet": the link is
 * saved and replays once the shell's own gate says the person is in.
 */
async function hasCompletedOnboarding(userId: string): Promise<boolean> {
  const loaded = useAppStore.getState().profile;
  if (loaded && loaded.id === userId) return loaded.has_completed_onboarding === true;
  try {
    const { data, error } = await readMyProfile().eq('id', userId).maybeSingle<{ has_completed_onboarding?: boolean | null }>();
    if (error) throw error;
    return data?.has_completed_onboarding === true;
  } catch (error) {
    console.warn('[ContentShareRoute] could not read onboarding state; saving the link', error);
    return false;
  }
}

type RouteFailure = 'not_found' | 'gone' | 'temporarily_unavailable';

export const destinationPath = (share: ContentShareRead): string | null => {
  return resolveExplorerContentShareDestination(
    share.shortCode,
    share.facts.kind,
    share.destination,
    {
      platform: Platform.OS,
      authState: 'unknown',
    },
  );
};

const capture = (
  event: 'share_native_opened' | 'share_destination_action' | 'share_failure',
  properties: Record<string, string | number | boolean>,
): void => {
  mixpanelService.track(event, properties);
  logAppsFlyerEvent(event, properties);
};

const errorCopy = (failure: RouteFailure): { title: string; body: string; retry: boolean } => {
  if (failure === 'gone') {
    return { title: 'This share has ended', body: 'Ask the sender for a new Mingla link.', retry: false };
  }
  if (failure === 'not_found') {
    return { title: 'We couldn’t find this share', body: 'Check the link or ask the sender to share it again.', retry: false };
  }
  return { title: 'This share is temporarily unavailable', body: 'Check your connection, then try again.', retry: true };
};

export default function ContentShareRoute() {
  const { code, resume } = useLocalSearchParams<{ code: string; resume?: string }>();
  const router = useRouter();
  const [share, setShare] = useState<ContentShareRead | null>(null);
  const [failure, setFailure] = useState<RouteFailure | null>(null);
  const [attempt, setAttempt] = useState(0);

  const load = useCallback((): void => {
    if (!isShortShareCode(code)) {
      setFailure('not_found');
      capture('share_failure', { failure_type: 'resolver', reason: 'invalid_code', recipient_app: 'consumer', recipient_surface: 'native_content_share' });
      return;
    }
    setFailure(null);
    setShare(null);
    readContentShare(code).then(async (next) => {
      // Installed-direct attribution stays opaque on-device. The server can
      // resolve this validated link/version to its privately derived creator
      // referral; the public envelope never exposes the referral code.
      await persistContentShareAttribution(AsyncStorage, { shortCode: next.shortCode, version: next.version });
      capture('share_native_opened', { kind: next.facts.kind, version: next.version, short_code: next.shortCode, recipient_app: 'consumer', recipient_surface: 'native_content_share', outcome: 'resolved' });
      const path = destinationPath(next);
      if (path !== null) {
        router.replace(path as never);
        return;
      }
      if (next.facts.kind === 'place' || next.facts.kind === 'curated') {
        await handOffDeckShare(next, resume === '1', () => {
          // On top of the shell, go back to it; on a cold open, replace.
          if (router.canDismiss()) router.dismissTo('/' as never);
          else router.replace('/' as never);
        });
        return;
      }
      // Fallback only for a future kind the deck cannot show.
      setShare(next);
    }).catch((error: unknown) => {
      const reason = error instanceof ContentShareReadError ? error.code : 'temporarily_unavailable';
      capture('share_failure', { failure_type: 'resolver', reason, recipient_app: 'consumer', recipient_surface: 'native_content_share' });
      setFailure(reason);
    });
  }, [code, resume, router]);

  useEffect(() => { load(); }, [load, attempt]);

  // #4832 rework 4 (Constitution rule 1, no dead ends): the failure page always
  // has a way out — back where the person came from, or the deck on a cold open.
  const close = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else router.replace('/' as never);
  }, [router]);

  if (failure !== null) {
    const copy = errorCopy(failure);
    return (
      <SafeAreaView style={styles.centerHost}>
        <View style={styles.closeRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Close shared link"
            hitSlop={8}
            onPress={close}
            style={styles.closeHit}
          >
            <Text style={styles.closeText} numberOfLines={1} maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}>Close</Text>
          </TouchableOpacity>
        </View>
        {/*
          #2211 — this region SCROLLS. `center` was `flex: 1` +
          `justifyContent: "center"` with no scroll container, and on the
          `temporarily_unavailable` branch the "Try again" button below is the
          ONLY recovery a person who opened a shared Mingla link has. At the
          largest text size a 22 pt title plus 16/23 body pushed it out of the
          viewport with nothing to scroll.
        */}
        <ScrollView
          style={styles.centerScroll}
          contentContainerStyle={styles.center}
        >
          <Text style={styles.errorTitle}>{copy.title}</Text>
          <Text style={styles.errorBody}>{copy.body}</Text>
          {copy.retry ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Retry shared link"
              style={styles.retry}
              onPress={() => setAttempt((value) => value + 1)}
            >
              <Text
                style={styles.retryText}
                numberOfLines={1}
                maxFontSizeMultiplier={BUTTON_MAX_FONT_SCALE}
              >
                Try again
              </Text>
            </TouchableOpacity>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    );
  }
  if (share === null) return <SafeAreaView style={[styles.centerHost, styles.center]}><ActivityIndicator color="#EB7825" /></SafeAreaView>;

  const details = share.publicDetails;
  const heroUrl = share.media === null ? null : buildSharePortraitUrl(share.shortCode, share.version);
  const previewFacts = selectPreviewFacts(share.facts, 4);
  return (
    <SafeAreaView style={styles.page}>
      <ScrollView contentContainerStyle={styles.content}>
        {heroUrl !== null ? <Image source={{ uri: heroUrl }} style={styles.hero} accessibilityLabel={`${share.facts.kind.replace('_', ' ')}: ${share.facts.title}${previewFacts.length > 0 ? `. ${previewFacts.join('. ')}` : ''}`} /> : null}
        <Text style={styles.kind}>{share.facts.kind.replace('_', ' ')}</Text>
        <Text style={styles.title}>{share.facts.title}</Text>
        {previewFacts.length > 0 ? <Text style={styles.facts}>{previewFacts.join(' · ')}</Text> : null}
        {details?.kind === 'place' ? (
          <View style={styles.detailCard}>
            {details.description ? <Text style={styles.description}>{details.description}</Text> : null}
            {details.address ? <Text style={styles.detailText}>{details.address}</Text> : null}
            <View style={styles.actions}>
              {details.directionsUrl ? <Action label="Directions" value={details.directionsUrl} kind="https" share={share} /> : null}
              {details.phone ? <Action label="Call" value={details.phone} kind="phone" share={share} /> : null}
              {details.website ? <Action label="Website" value={details.website} kind="https" share={share} /> : null}
            </View>
          </View>
        ) : null}
        {details?.kind === 'curated' ? (
          <View style={styles.stops}>
            {details.stops.map((stop, index) => (
              <View key={`${stop.title}:${index}`} style={styles.stop}>
                {stop.imageUrl ? <Image source={{ uri: stop.imageUrl }} style={styles.stopImage} accessibilityLabel={stop.title} /> : null}
                <View style={styles.stopBody}>
                  <Text style={styles.stopOrder}>{index + 1}</Text>
                  <View style={styles.stopCopy}>
                    <Text style={styles.stopTitle}>{stop.title}</Text>
                    {[stop.category, stop.area, stop.address].filter(Boolean).length > 0 ? (
                      <Text style={styles.stopMeta}>{[stop.category, stop.area, stop.address].filter(Boolean).join(' · ')}</Text>
                    ) : null}
                    {stop.description ? <Text style={styles.stopDescription}>{stop.description}</Text> : null}
                  </View>
                </View>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export const validatedPublicActionUrl = (kind: 'https' | 'phone', value: unknown): string | null => {
  if (kind === 'https') return cleanHttpsUrl(value);
  if (typeof value !== 'string' || value.length > 40) return null;
  const trimmed = value.trim();
  if (!/^\+?[0-9().\-\s]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${digits}`;
};

function Action({ label, value, kind, share }: { label: string; value: string; kind: 'https' | 'phone'; share: ContentShareRead }) {
  const { open: openInMingla } = useOpenInMingla();
  const open = (): void => {
    const url = validatedPublicActionUrl(kind, value);
    if (url === null) {
      capture('share_failure', { failure_type: 'action_validation', reason: 'unsafe_action_url', action: label.toLowerCase(), recipient_app: 'consumer', recipient_surface: 'native_content_share' });
      return;
    }
    capture('share_destination_action', { action: label.toLowerCase(), kind: share.facts.kind, version: share.version, short_code: share.shortCode, recipient_app: 'consumer', recipient_surface: 'native_content_share', outcome: 'pressed' });
    // A link the system cannot open is toasted and logged by the helper.
    openInMingla(url, label);
  };
  return <TouchableOpacity accessibilityRole="link" accessibilityLabel={label} onPress={open} style={styles.action}><Text style={styles.actionText}>{label}</Text></TouchableOpacity>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#0C0E12' },
  // #2211 — `center` is now a CONTENT CONTAINER, not a root. `flexGrow: 1`
  // reproduces the old centring exactly while there is room and yields to
  // scrolling once there is not. EXPLICIT because RN defaults content
  // containers to `flexGrow: 0`.
  centerHost: { flex: 1, backgroundColor: '#0C0E12' },
  centerScroll: { flex: 1, overflow: 'hidden' },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 28 },
  content: { padding: 24, paddingBottom: 48 },
  hero: { width: '100%', aspectRatio: 4 / 5, borderRadius: 20, backgroundColor: '#22262C', marginBottom: 20 },
  kind: { color: '#EB7825', textTransform: 'capitalize', fontWeight: '700', fontSize: 14 },
  title: { color: 'white', fontSize: 30, lineHeight: 36, fontWeight: '700', marginTop: 8 },
  facts: { color: 'rgba(255,255,255,0.8)', fontSize: 16, lineHeight: 24, marginTop: 12 },
  detailCard: { marginTop: 24, padding: 18, borderRadius: 18, backgroundColor: '#191C22' },
  description: { color: 'white', fontSize: 16, lineHeight: 24, marginBottom: 12 },
  detailText: { color: 'rgba(255,255,255,0.72)', fontSize: 15, lineHeight: 22 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
  action: { backgroundColor: '#EB7825', borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10 },
  actionText: { color: '#111318', fontWeight: '700' },
  stops: { marginTop: 24, gap: 14 },
  stop: { overflow: 'hidden', borderRadius: 18, backgroundColor: '#191C22' },
  stopImage: { width: '100%', height: 160, backgroundColor: '#22262C' },
  stopBody: { flexDirection: 'row', padding: 16, gap: 12 },
  stopOrder: { color: '#EB7825', fontWeight: '800', fontSize: 18 },
  stopCopy: { flex: 1 },
  stopTitle: { color: 'white', fontWeight: '700', fontSize: 18 },
  stopMeta: { color: 'rgba(255,255,255,0.68)', marginTop: 5, lineHeight: 20 },
  stopDescription: { color: 'rgba(255,255,255,0.82)', marginTop: 8, lineHeight: 21 },
  errorTitle: { color: 'white', fontSize: 22, fontWeight: '700', textAlign: 'center' },
  errorBody: { color: 'rgba(255,255,255,0.72)', fontSize: 16, lineHeight: 23, textAlign: 'center', marginTop: 10 },
  closeRow: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 18, paddingTop: 8 },
  closeHit: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
  closeText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  retry: { marginTop: 20, backgroundColor: '#EB7825', borderRadius: 999, paddingHorizontal: 20, paddingVertical: 12 },
  retryText: { color: '#111318', fontWeight: '700' },
});
