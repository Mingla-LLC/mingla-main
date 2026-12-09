/**
 * #4832 C1–C3 — get a deck card's share link ready before the person taps Share.
 *
 * Seth's rule (9 Dec 2026): pre-warm ONLY when a deck card is expanded. There
 * is no "rested on top for 2.5 s" trigger.
 *
 * Every pre-warm is a real create on the server and spends the same budget as a
 * tap (20 creates per user per hour, `contentShareProxyAuth.ts`). So:
 *   - at most 6 pre-warms per rolling hour, counted in memory AND in
 *     AsyncStorage (timestamps only), so restarting the app cannot reset it;
 *     6 pre-warms + 14 taps = 20, so pre-warming alone can never push a person
 *     into a 429;
 *   - a 429 on a pre-warm stops all pre-warming for 60 minutes, silently;
 *   - never while offline, in the background, or for a request already cached
 *     or in flight.
 * The result lands in the adapter's prepared-share cache (10 min TTL, 20
 * entries), which `prepareContentShare` and the sheet's open path both read.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import type { ShareEntityKind } from '@mingla/sharing';
import {
  contentSharePrepareState, contentShareRequestKey, peekPreparedContentShare, prepareContentShare,
  trackContentShareEvent, type ContentShareIdentity, type PreparedContentShare, type ShareMessageContext,
} from './contentShareAdapter';

export const SHARE_PREWARM_LEDGER_KEY = 'mingla:share-prewarm-ledger';
export const SHARE_PREWARM_HOURLY_BUDGET = 6;
const HOUR_MS = 60 * 60 * 1000;
export const SHARE_PREWARM_RATE_LIMIT_PAUSE_MS = 60 * 60 * 1000;

let ledger: number[] | null = null;
let ledgerLoad: Promise<number[]> | null = null;
let pausedUntil = 0;

export type PrewarmOutcome =
  | 'started' | 'cached' | 'inflight' | 'offline' | 'background' | 'paused' | 'budget' | 'invalid_request';

async function loadLedger(): Promise<number[]> {
  if (ledger !== null) return ledger;
  if (!ledgerLoad) {
    ledgerLoad = AsyncStorage.getItem(SHARE_PREWARM_LEDGER_KEY)
      .then((raw) => {
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.filter((item): item is number => typeof item === 'number' && Number.isFinite(item)) : [];
      })
      .catch((error: unknown) => {
        // A broken ledger must never unlock extra pre-warms: start this session
        // from an empty in-memory count, which the budget still caps.
        console.info('[content-share] prewarm ledger unreadable', { reason: error instanceof Error ? error.name : 'unknown' });
        return [];
      });
  }
  const loaded = await ledgerLoad;
  if (ledger === null) ledger = loaded;
  return ledger;
}

function recentEntries(entries: number[], now: number): number[] {
  return entries.filter((at) => at > now - HOUR_MS && at <= now);
}

async function spendBudget(now: number): Promise<boolean> {
  const entries = recentEntries(await loadLedger(), now);
  if (entries.length >= SHARE_PREWARM_HOURLY_BUDGET) { ledger = entries; return false; }
  ledger = [...entries, now];
  void AsyncStorage.setItem(SHARE_PREWARM_LEDGER_KEY, JSON.stringify(ledger)).catch((error: unknown) => {
    console.info('[content-share] prewarm ledger not saved', { reason: error instanceof Error ? error.name : 'unknown' });
  });
  return true;
}

/**
 * Quietly prepares a share link for a deck card that was just expanded.
 * Never throws and never shows UI; the outcome is returned for tests and logs.
 */
export async function prewarmContentShare(
  kind: ShareEntityKind,
  identity: ContentShareIdentity,
  messageContext: ShareMessageContext = {},
): Promise<PrewarmOutcome> {
  if (kind !== 'place' && kind !== 'curated') return 'invalid_request';
  if (kind === 'place' && !identity.placePoolId && !identity.googlePlaceId && !identity.sourceRecordId) return 'invalid_request';
  if (kind === 'curated' && !identity.sourceRecordId && (identity.stopPlaceIds?.length ?? 0) < 2) return 'invalid_request';
  const now = Date.now();
  if (now < pausedUntil) return 'paused';
  if (AppState.currentState !== 'active') return 'background';
  const state = contentSharePrepareState(kind, identity, messageContext);
  if (state === 'hit') return 'cached';
  if (state === 'inflight') return 'inflight';
  try {
    const network = await NetInfo.fetch();
    if (network.isConnected === false || network.isInternetReachable === false) return 'offline';
  } catch (error: unknown) {
    console.info('[content-share] prewarm network check failed', { reason: error instanceof Error ? error.name : 'unknown' });
    return 'offline';
  }
  // Re-check after the await: a tap may have started the same request meanwhile.
  if (contentSharePrepareState(kind, identity, messageContext) !== 'miss') return 'inflight';
  if (!(await spendBudget(now))) return 'budget';
  const startedAt = Date.now();
  void prepareContentShare(kind, identity, 'generic', messageContext)
    .then(() => {
      trackContentShareEvent('share_link_ready', { kind, source: 'prewarm', cache: 'miss', duration_ms: Date.now() - startedAt });
    })
    .catch((error: unknown) => {
      const reason = (error as { reason?: unknown } | null)?.reason;
      if (reason === 'rate_limited') pausedUntil = Date.now() + SHARE_PREWARM_RATE_LIMIT_PAUSE_MS;
      console.info('[content-share] prewarm', { result: 'failed', failureReason: typeof reason === 'string' ? reason : 'unknown' });
    });
  return 'started';
}

/** #4832 C1 — the ready share for a request key's parts, if a pre-warm (or tap) produced one. */
export function takePrewarmedShare(
  kind: ShareEntityKind,
  identity: ContentShareIdentity,
  messageContext: ShareMessageContext = {},
): PreparedContentShare | null {
  return peekPreparedContentShare(kind, identity, messageContext);
}

export { contentShareRequestKey };

/** Test seam: forget the in-memory ledger and the 429 pause. */
export function resetContentSharePrewarmForTests(): void {
  ledger = null; ledgerLoad = null; pausedUntil = 0;
}
